import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { samplePeerSummary } from '../../shared/world/visit-sample';
import { parseMeshConfig } from './config';
import { checkProof, deriveKeys, FrameCipher, handshakeProof, newSigningKey, signText, transcriptOf, verifyText, x25519Pair, x25519Shared } from './crypto';
import { decodeInvite, encodeInvite, isPublicAddress, normalizeHost, parseEndpoint } from './invite';
import { checkEnvelope, ENVELOPE_MAX_AGE_MS, parseCard, parseMessage, signCard, signEnvelope } from './wire';

const NOW = Date.parse('2026-12-05T12:00:00.000Z');

describe('código de convite', () => {
  it('ida e volta com IPv4 e IPv6, cerca de 70 caracteres com um endpoint', () => {
    const secret = randomBytes(32);
    const code = encodeInvite({ secret, endpoints: [{ host: '203.0.113.9', port: 4852 }] });
    expect(code.startsWith('OC1-')).toBe(true);
    expect(code.length).toBeGreaterThan(60);
    expect(code.length).toBeLessThan(80);
    const back = decodeInvite(code)!;
    expect(back.secret.equals(secret)).toBe(true);
    expect(back.endpoints).toEqual([{ host: '203.0.113.9', port: 4852 }]);

    const three = encodeInvite({ secret, endpoints: [{ host: '2001:db8::1', port: 4852 }, { host: '10.0.0.2', port: 5000 }, { host: '::ffff:1.2.3.4', port: 1 }, { host: '9.9.9.9', port: 2 }] });
    expect(decodeInvite(three)!.endpoints).toEqual([
      { host: '2001:db8::1', port: 4852 },
      { host: '10.0.0.2', port: 5000 },
      { host: '1.2.3.4', port: 1 },
    ]);
  });

  it('aceita espaços, quebras de linha e minúsculas; recusa erro de digitação e lixo', () => {
    const code = encodeInvite({ secret: randomBytes(32), endpoints: [] });
    const messy = `  ${code.slice(0, 20).toLowerCase()}\n ${code.slice(20)}  `;
    expect(decodeInvite(messy)).not.toBeNull();
    const i = 10;
    const typo = code.slice(0, i) + (code[i] === 'A' ? 'B' : 'A') + code.slice(i + 1);
    expect(decodeInvite(typo)).toBeNull();
    expect(decodeInvite('OC2-AAAA')).toBeNull();
    expect(decodeInvite('OC1-!!!!')).toBeNull();
    expect(decodeInvite(42)).toBeNull();
    expect(decodeInvite(code.slice(0, -3))).toBeNull();
  });

  it('endpoints: só IP literal com porta, forma normalizada', () => {
    expect(parseEndpoint('1.2.3.4:4852')).toEqual({ host: '1.2.3.4', port: 4852 });
    expect(parseEndpoint('[2001:DB8:0:0::1]:9')).toEqual({ host: '2001:db8::1', port: 9 });
    expect(parseEndpoint('exemplo.com:4852')).toBeNull();
    expect(parseEndpoint('1.2.3.4')).toBeNull();
    expect(parseEndpoint('1.2.3.4:0')).toBeNull();
    expect(parseEndpoint('1.2.3.4:70000')).toBeNull();
    expect(normalizeHost('::ffff:10.0.0.1')).toBe('10.0.0.1');
    expect(isPublicAddress('8.8.8.8')).toBe(true);
    expect(isPublicAddress('100.70.1.1')).toBe(false);
    expect(isPublicAddress('192.168.1.5')).toBe(false);
    expect(isPublicAddress('2a00:1450::1')).toBe(true);
    expect(isPublicAddress('fe80::1')).toBe(false);
  });
});

describe('handshake e quadros cifrados', () => {
  function pair(secretI: Buffer, secretR: Buffer) {
    const i = x25519Pair();
    const r = x25519Pair();
    const nI = randomBytes(32);
    const nR = randomBytes(32);
    const t = transcriptOf(nI, i.publicRaw, nR, r.publicRaw);
    const sI = x25519Shared(i.privateKey, r.publicRaw)!;
    const sR = x25519Shared(r.privateKey, i.publicRaw)!;
    return { t, kI: deriveKeys(secretI, sI, t), kR: deriveKeys(secretR, sR, t) };
  }

  it('mesmo segredo: as duas pontas derivam as mesmas chaves e as provas conferem', () => {
    const s = randomBytes(32);
    const { t, kI, kR } = pair(s, s);
    expect(kI.i2r.equals(kR.i2r)).toBe(true);
    expect(kI.r2i.equals(kR.r2i)).toBe(true);
    expect(kI.i2r.equals(kI.r2i)).toBe(false);
    expect(checkProof(s, 'responder', t, handshakeProof(s, 'responder', t))).toBe(true);
    // A prova de um lado não serve para o outro.
    expect(checkProof(s, 'initiator', t, handshakeProof(s, 'responder', t))).toBe(false);
  });

  it('segredo errado: prova recusada e as chaves não abrem os quadros', () => {
    const { t, kI, kR } = pair(randomBytes(32), randomBytes(32));
    const good = randomBytes(32);
    expect(checkProof(good, 'responder', t, handshakeProof(randomBytes(32), 'responder', t))).toBe(false);
    const frame = new FrameCipher(kI.i2r).seal(Buffer.from('{"t":"bye"}'));
    expect(new FrameCipher(kR.i2r).open(frame)).toBeNull();
  });

  it('anti-replay: quadro repetido, fora de ordem ou alterado é recusado', () => {
    const key = randomBytes(32);
    const tx = new FrameCipher(key);
    const rx = new FrameCipher(key);
    const f0 = tx.seal(Buffer.from('a'));
    const f1 = tx.seal(Buffer.from('b'));
    const f2 = tx.seal(Buffer.from('c'));
    expect(rx.open(f0)?.toString()).toBe('a');
    expect(rx.open(f0)).toBeNull(); // replay
    expect(rx.open(f2)).toBeNull(); // pulou o 1
    const bad = Buffer.from(f1);
    bad[bad.length - 1] ^= 1;
    expect(rx.open(bad)).toBeNull(); // alterado
    expect(rx.open(f1)?.toString()).toBe('b');
    expect(rx.open(f2)?.toString()).toBe('c');
  });

  it('chave X25519 de ordem baixa (segredo todo zero) é recusada', () => {
    expect(x25519Shared(x25519Pair().privateKey, Buffer.alloc(32))).toBeNull();
  });

  it('ed25519: assina e confere; texto ou chave diferentes não conferem', () => {
    const k = newSigningKey();
    const sig = signText(k, 'oi');
    expect(verifyText(k.pub, 'oi', sig)).toBe(true);
    expect(verifyText(k.pub, 'oi!', sig)).toBe(false);
    expect(verifyText(newSigningKey().pub, 'oi', sig)).toBe(false);
  });
});

describe('cartões e envelopes assinados', () => {
  const ka = newSigningKey();
  const kb = newSigningKey();
  const A = '0123456789abcdef';
  const B = '89abcdef01234567';
  const summaryOf = (id: string, name = 'Helena') => JSON.stringify(samplePeerSummary({ id, name, generatedAt: new Date(NOW).toISOString() }));
  const ctx = (pins: Record<string, string> = {}, last: Record<string, number> = {}) => ({ selfId: 'ffffffffffffffff', pinned: (id: string) => pins[id], lastSeq: (id: string) => last[id] ?? 0, now: NOW });

  it('cartão válido passa; endpoint ou assinatura alterados derrubam', () => {
    const card = signCard(ka, { id: A, endpoints: ['1.2.3.4:4852'], reachable: true, at: NOW });
    expect(parseCard(JSON.parse(JSON.stringify(card)))).toEqual(card);
    expect(parseCard({ ...card, endpoints: ['6.6.6.6:4852'] })).toBeNull();
    expect(parseCard({ ...card, reachable: false })).toBeNull();
    expect(parseCard({ ...card, endpoints: ['evil.example:1'] })).toBeNull();
  });

  it('resumo assinado pelo dono é aceito e passa pelo parseNetSummary', () => {
    const env = signEnvelope(ka, { id: A, seq: NOW, kind: 'summary', payload: summaryOf(A) });
    const r = checkEnvelope(env, ctx({ [A]: ka.pub }));
    expect(r.ok && r.summary?.id).toBe(A);
    expect(r.ok && r.summary?.level).toBe(7);
  });

  it('resumo forjado: outro membro assinando pelo id de A é recusado (chave fixada)', () => {
    const forged = signEnvelope(kb, { id: A, seq: NOW, kind: 'summary', payload: summaryOf(A, 'Impostor') });
    expect(checkEnvelope(forged, ctx({ [A]: ka.pub }))).toEqual({ ok: false, reason: 'pin' });
    // Payload trocado depois de assinado.
    const env = signEnvelope(ka, { id: A, seq: NOW, kind: 'summary', payload: summaryOf(A) });
    expect(checkEnvelope({ ...env, payload: summaryOf(A, 'Outra') }, ctx({ [A]: ka.pub }))).toEqual({ ok: false, reason: 'sig' });
    // Resumo de B dentro do envelope de A.
    const mixed = signEnvelope(ka, { id: A, seq: NOW, kind: 'summary', payload: summaryOf(B) });
    expect(checkEnvelope(mixed, ctx({ [A]: ka.pub }))).toEqual({ ok: false, reason: 'invalid' });
  });

  it('replay de envelope: seq repetido, antigo ou do futuro é recusado', () => {
    const env = signEnvelope(ka, { id: A, seq: NOW, kind: 'summary', payload: summaryOf(A) });
    expect(checkEnvelope(env, ctx({}, { [A]: NOW }))).toEqual({ ok: false, reason: 'old_seq' });
    const old = signEnvelope(ka, { id: A, seq: NOW - ENVELOPE_MAX_AGE_MS - 1, kind: 'summary', payload: summaryOf(A) });
    expect(checkEnvelope(old, ctx())).toEqual({ ok: false, reason: 'stale' });
    const future = signEnvelope(ka, { id: A, seq: NOW + 11 * 60_000, kind: 'summary', payload: summaryOf(A) });
    expect(checkEnvelope(future, ctx())).toEqual({ ok: false, reason: 'future' });
  });

  it('resumo com caminho ou campo fora do contrato não passa (o mesmo parseNetSummary)', () => {
    const bad = JSON.stringify({ ...samplePeerSummary({ id: A }), level: 99 });
    expect(checkEnvelope(signEnvelope(ka, { id: A, seq: NOW, kind: 'summary', payload: bad }), ctx())).toEqual({ ok: false, reason: 'invalid' });
    const extra = JSON.stringify({ ...samplePeerSummary({ id: A, generatedAt: new Date(NOW).toISOString() }), cwd: '/home/ana/segredo' });
    const r = checkEnvelope(signEnvelope(ka, { id: A, seq: NOW, kind: 'summary', payload: extra }), ctx());
    expect(r.ok).toBe(true);
    expect(JSON.stringify(r.ok && r.summary)).not.toContain('segredo');
  });

  it('mensagens: tipo e TTL conferidos', () => {
    const env = signEnvelope(ka, { id: A, seq: NOW, kind: 'bye' });
    expect(parseMessage({ t: 'env', env, ttl: 2 })).toEqual({ t: 'env', env, ttl: 2 });
    expect(parseMessage({ t: 'env', env, ttl: 0 })).toBeNull();
    expect(parseMessage({ t: 'env', env, ttl: 99 })).toBeNull();
    expect(parseMessage({ t: 'xyz' })).toBeNull();
    expect(parseMessage({ t: 'bye' })).toEqual({ t: 'bye' });
  });
});

describe('parseMeshConfig', () => {
  it('padrão 4852; 0 desliga; inválida avisa', () => {
    expect(parseMeshConfig({})).toEqual({ port: 4852, portMap: true, warnings: [] });
    expect(parseMeshConfig({ OFFICECLAUDE_MESH_PORT: '0' }).port).toBe(0);
    expect(parseMeshConfig({ OFFICECLAUDE_MESH_UPNP: '0' }).portMap).toBe(false);
    const bad = parseMeshConfig({ OFFICECLAUDE_MESH_PORT: 'x' });
    expect(bad.port).toBe(4852);
    expect(bad.warnings).toHaveLength(1);
  });
});
