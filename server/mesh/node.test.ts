// Malha de verdade em 127.0.0.1, portas dadas pelo sistema. "Alcançável" aqui = anuncia o próprio endpoint; os nós
// "atrás de NAT" não anunciam nada e só ligam para fora, como quem está atrás de CGNAT.
import { randomBytes } from 'node:crypto';
import { connect, createServer, type Server, type Socket } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import type { MeshLink } from '../../shared/network/mesh';
import type { NetOfficeSummary } from '../../shared/network/types';
import { samplePeerSummary } from '../../shared/world/visit-sample';
import { setQuiet } from '../log';
import { MeshConn } from './conn';
import { newSigningKey, signText } from './crypto';
import { decodeInvite, encodeInvite } from './invite';
import { MeshNode, type MeshEvent } from './node';
import { handshakeText, signCard, signEnvelope } from './wire';

setQuiet(true);

interface TestNode {
  node: MeshNode;
  id: string;
  got: Map<string, { summary: NetOfficeSummary; link: MeshLink }>;
  byes: string[];
  events: MeshEvent[];
  dms: Array<{ from: string; kind: string; body: unknown }>;
}

const nodes: TestNode[] = [];
const servers: Server[] = [];

afterEach(async () => {
  await Promise.all(nodes.splice(0).map((n) => n.node.stop()));
  for (const s of servers.splice(0)) s.close();
});

function makeNode(id: string, name: string, reachable: boolean): TestNode {
  const got = new Map<string, { summary: NetOfficeSummary; link: MeshLink }>();
  const byes: string[] = [];
  const events: MeshEvent[] = [];
  const dms: TestNode['dms'] = [];
  const node: MeshNode = new MeshNode({
    port: 0,
    host: '127.0.0.1',
    file: null,
    selfId: () => id,
    summary: () => samplePeerSummary({ id, name, office: `Escritório ${name}`, generatedAt: new Date().toISOString() }),
    onSummary: (s, link) => got.set(s.id, { summary: s, link }),
    onBye: (x) => byes.push(x),
    onDirect: (from, kind, body) => dms.push({ from, kind, body }),
    advertise: () => (reachable ? [`127.0.0.1:${node.port}`] : []),
    reachable: () => reachable,
    publishMs: 100,
    gossipMs: 200,
    onEvent: (e) => events.push(e),
  });
  node.start();
  const t = { node, id, got, byes, events, dms };
  nodes.push(t);
  return t;
}

async function waitFor(cond: () => boolean, ms = 6_000): Promise<void> {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error('timeout esperando a condição');
    await new Promise((r) => setTimeout(r, 20));
  }
}

async function created(t: TestNode): Promise<string> {
  const r = await t.node.action({ action: 'create' });
  // O código devolvido pelo "criar" já traz o endpoint (a porta abriu antes da resposta).
  expect(r.ok && r.status.listening).toBe(true);
  const code = r.ok ? r.status.code! : '';
  expect(decodeInvite(code)!.endpoints).toHaveLength(1);
  return code;
}

const A = 'aaaaaaaaaaaaaaaa';
const B = 'bbbbbbbbbbbbbbbb';
const C = 'cccccccccccccccc';

describe('mensagem direta', { timeout: 15_000 }, () => {
  it('chega ao destino assinada, repassada por quem é alcançável, uma vez só; quem não é o destino não recebe', async () => {
    const a = makeNode(A, 'Ana', true);
    const b = makeNode(B, 'Bia', false);
    const c = makeNode(C, 'Caio', false);
    const code = await created(a);
    expect((await b.node.action({ action: 'join', code })).ok).toBe(true);
    expect((await c.node.action({ action: 'join', code })).ok).toBe(true);
    await waitFor(() => b.got.has(C) && c.got.has(B));
    // B e C não se ligam direto (nenhum dos dois é alcançável): A repassa
    expect(b.node.sendDirect(C, 'visit', { op: 'enter', floor: 'f_0123456789' })).toBe(true);
    await waitFor(() => c.dms.length > 0);
    expect(c.dms).toEqual([{ from: B, kind: 'visit', body: { op: 'enter', floor: 'f_0123456789' } }]);
    expect(a.dms).toEqual([]);
    await new Promise((r) => setTimeout(r, 300));
    expect(c.dms).toHaveLength(1);
    // grande demais não sai
    expect(b.node.sendDirect(C, 'loan', { x: 'y'.repeat(5000) })).toBe(false);
  });
});

describe('malha com 3 nós locais', { timeout: 15_000 }, () => {
  it('um nó alcançável repassa entre dois que não são (TTL, sem duplicar)', async () => {
    const a = makeNode(A, 'Ana', true);
    const b = makeNode(B, 'Bia', false);
    const c = makeNode(C, 'Caio', false);
    const code = await created(a);
    expect(code.startsWith('OC1-')).toBe(true);
    // Código sem endereço de membro nenhum é recusado ao entrar.
    const empty = await c.node.action({ action: 'join', code: encodeInvite({ secret: decodeInvite(code)!.secret, endpoints: [] }) });
    expect(empty.ok).toBe(false);
    expect((await b.node.action({ action: 'join', code })).ok).toBe(true);
    expect((await c.node.action({ action: 'join', code })).ok).toBe(true);

    await waitFor(() => c.got.has(B) && b.got.has(C) && a.got.has(B) && a.got.has(C));
    expect(c.got.get(B)!.link).toBe('relay');
    expect(b.got.get(C)!.link).toBe('relay');
    expect(a.got.get(B)!.link).toBe('direct');
    expect(c.got.get(A)!.link).toBe('direct');
    expect(c.got.get(B)!.summary.name).toBe('Bia');
    expect(c.got.get(B)!.summary.level).toBe(7);

    const st = c.node.status();
    expect(st.joined).toBe(true);
    expect(st.anyReachable).toBe(true);
    expect(st.reachable).toBe(false);
    expect(st.neighbors).toBe(1);
    expect(st.members.map((m) => [m.id, m.link, m.online]).sort()).toEqual([
      [A, 'direct', true],
      [B, 'relay', true],
    ]);
    // Nenhuma rejeição no caminho normal (repasse sem laço nem duplicata aceita).
    expect([...a.events, ...b.events, ...c.events].filter((e) => e.type === 'reject')).toEqual([]);

    // B sai: o bye assinado chega a C pelo repasse.
    await b.node.action({ action: 'leave' });
    await waitFor(() => c.byes.includes(B));
    expect(b.node.status().joined).toBe(false);
  });

  it('código novo: quem só tem o antigo fica de fora', async () => {
    const a = makeNode(A, 'Ana', true);
    const b = makeNode(B, 'Bia', false);
    const old = await created(a);
    await a.node.action({ action: 'rotate' });
    await waitFor(() => a.node.status().listening);
    const fresh = a.node.inviteCode();
    expect(fresh).not.toBe(old);
    // O segredo antigo, apontando para onde A escuta agora (a porta muda nos testes, que usam a porta 0).
    const stale = encodeInvite({ secret: decodeInvite(old)!.secret, endpoints: decodeInvite(fresh)!.endpoints });
    await b.node.action({ action: 'join', code: stale });
    await waitFor(() => b.events.some((e) => e.type === 'close' && e.outbound && e.reason === 'auth'));
    expect(a.got.has(B)).toBe(false);
  });
});

describe('handshake', { timeout: 15_000 }, () => {
  it('segredo errado: a conexão cai e o IP entra em backoff', async () => {
    const a = makeNode(A, 'Ana', true);
    const code = await created(a);
    const ep = decodeInvite(code)!.endpoints[0];
    const x = makeNode(B, 'Intrusa', false);
    await x.node.action({ action: 'join', code: encodeInvite({ secret: randomBytes(32), endpoints: [ep] }) });
    await waitFor(() => x.events.some((e) => e.type === 'close' && e.outbound && e.reason === 'auth'));
    await waitFor(() => a.events.some((e) => e.type === 'close' && !e.outbound && !e.memberId));
    expect(a.got.has(B)).toBe(false);
    expect(x.got.has(A)).toBe(false);
    // Backoff: a próxima conexão do mesmo IP cai na hora, sem handshake.
    const closedFast = await new Promise<boolean>((resolve) => {
      const s = connect({ host: ep.host, port: ep.port });
      const t = setTimeout(() => {
        s.destroy();
        resolve(false);
      }, 1_000);
      s.on('close', () => {
        clearTimeout(t);
        resolve(true);
      });
      s.on('error', () => {});
    });
    expect(closedFast).toBe(true);
  });

  it('replay: um quadro cifrado repetido no meio do caminho derruba a conexão', async () => {
    const a = makeNode(A, 'Ana', true);
    const code = await created(a);
    const inv = decodeInvite(code)!;
    const target = inv.endpoints[0];
    // Proxy que repete o primeiro quadro cifrado (o hello) de quem liga.
    const proxy = createServer((client: Socket) => {
      const up = connect({ host: target.host, port: target.port });
      up.on('data', (d) => client.write(d));
      up.on('close', () => client.destroy());
      up.on('error', () => client.destroy());
      client.on('close', () => up.destroy());
      client.on('error', () => up.destroy());
      let buf = Buffer.alloc(0);
      let n = 0;
      client.on('data', (d: Buffer) => {
        buf = Buffer.concat([buf, d]);
        while (buf.length >= 4 && buf.length >= 4 + buf.readUInt32BE(0)) {
          const len = buf.readUInt32BE(0);
          const frame = buf.subarray(0, 4 + len);
          buf = buf.subarray(4 + len);
          up.write(frame);
          if (n++ === 2) up.write(frame);
        }
      });
    });
    servers.push(proxy);
    await new Promise<void>((r) => proxy.listen(0, '127.0.0.1', () => r()));
    const port = (proxy.address() as { port: number }).port;
    const b = makeNode(B, 'Bia', false);
    await b.node.action({ action: 'join', code: encodeInvite({ secret: inv.secret, endpoints: [{ host: '127.0.0.1', port }] }) });
    await waitFor(() => a.events.some((e) => e.type === 'close' && !e.outbound && e.reason === 'replay'));
  });

  it('resumo forjado por um membro legítimo é recusado; o dele mesmo passa', async () => {
    const a = makeNode(A, 'Ana', true);
    const b = makeNode(B, 'Bia', false);
    const code = await created(a);
    await b.node.action({ action: 'join', code });
    await waitFor(() => a.got.has(B));
    const inv = decodeInvite(code)!;
    const M = 'dddddddddddddddd';
    const key = newSigningKey();
    const now = Date.now();
    const sock = connect({ host: inv.endpoints[0].host, port: inv.endpoints[0].port });
    const conn = new MeshConn(sock, true, inv.secret, {
      onOpen: (c) => {
        c.send({ t: 'hello', card: signCard(key, { id: M, endpoints: [], reachable: false, at: now }), auth: signText(key, handshakeText(c.transcript!)), members: [] });
        // Forjado: o id de B assinado com a chave de M.
        const fake = samplePeerSummary({ id: B, name: 'Impostora', generatedAt: new Date(now).toISOString() });
        c.send({ t: 'env', env: signEnvelope(key, { id: B, seq: now + 1, kind: 'summary', payload: JSON.stringify(fake) }), ttl: 4 });
        // O próprio, legítimo.
        const own = samplePeerSummary({ id: M, name: 'Mila', generatedAt: new Date(now).toISOString() });
        c.send({ t: 'env', env: signEnvelope(key, { id: M, seq: now + 2, kind: 'summary', payload: JSON.stringify(own) }), ttl: 4 });
      },
      onMessage: () => {},
      onClose: () => {},
    });
    await waitFor(() => a.got.has(M));
    expect(a.events.some((e) => e.type === 'reject' && e.reason === 'pin' && e.from === M)).toBe(true);
    expect(a.got.get(B)!.summary.name).toBe('Bia');
    // O resumo de M chega a B pelo repasse de A.
    await waitFor(() => b.got.has(M));
    expect(b.got.get(B)).toBeUndefined();
    conn.close('local');
  });
});
