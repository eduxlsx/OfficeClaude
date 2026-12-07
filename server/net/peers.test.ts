// Pares da rede (peers.ts) com um "fetch" falso e relógio falso: anúncio, consulta, offline, bye, lista manual e cache.
import { readFileSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { NetAnnounce, NetOfficeSummary } from '../../shared/network/types';
import { setQuiet } from '../log';
import { tempDir } from '../test/fixtures';
import { createSummaryFetcher, formatAddress, hostOf, MAX_FRESH_POLLS, NEW_PER_IP, NEW_PER_MINUTE, PeerRegistry, type FetchResult } from './peers';

setQuiet(true);
const SELF = 'ffffffffffffffff';
const A = 'aaaaaaaaaaaaaaaa';
const B = 'bbbbbbbbbbbbbbbb';

function summary(id: string, name = 'Ana', office = 'Time Azul'): NetOfficeSummary {
  return {
    app: 'officeclaude',
    v: 1,
    id,
    name,
    office,
    version: '0.1.0',
    generatedAt: '2026-12-05T12:00:00.000Z',
    size: { rooms: 1, floors: 0 },
    agents: { total: 0, working: 0, waiting: 0, idle: 0 },
    tokens: { day: 5, week: 50 },
    accounts: [],
    floors: [],
  };
}

const ann = (id: string, extra: Partial<NetAnnounce> = {}): NetAnnounce => ({ app: 'officeclaude', v: 1, id, name: 'Ana', office: 'Time Azul', port: 4849, ...extra });

const dirs: Array<{ cleanup: () => void }> = [];
afterEach(() => {
  while (dirs.length) dirs.pop()!.cleanup();
});

function setup(o: { manual?: Array<{ host: string; port: number }>; file?: string | null } = {}) {
  let now = Date.UTC(2026, 11, 5, 12);
  const replies = new Map<string, FetchResult>();
  const calls: string[] = [];
  let changes = 0;
  const reg = new PeerRegistry({
    file: o.file ?? null,
    manual: o.manual ?? [],
    selfId: () => SELF,
    now: () => now,
    saveDelayMs: 1,
    fetcher: async (address) => {
      calls.push(address);
      return replies.get(address) ?? { ok: false, error: 'ECONNREFUSED' };
    },
    onChange: () => changes++,
  });
  return {
    reg,
    replies,
    calls,
    changes: () => changes,
    tick: (ms: number) => {
      now += ms;
    },
  };
}

const flush = () => new Promise((r) => setTimeout(r, 5));

describe('PeerRegistry', () => {
  it('anúncio: entra online, é consultado na hora e guarda o resumo', async () => {
    const t = setup();
    t.replies.set('192.168.0.7:4849', { ok: true, body: summary(A, 'Ana', 'Time Azul') });
    t.reg.onAnnounce(ann(A), '192.168.0.7');
    await flush();
    const [p] = t.reg.list();
    expect(p).toMatchObject({ id: A, name: 'Ana', office: 'Time Azul', address: '192.168.0.7:4849', sources: ['lan'], online: true });
    expect(p.summary?.tokens).toEqual({ day: 5, week: 50 });
    expect(t.reg.meta(true, true)).toEqual({ enabled: true, listening: true, online: 1, total: 1 });
    expect(t.changes()).toBeGreaterThan(0);
  });

  it('sem resposta nem anúncio por mais de 45 s: offline (o resumo fica); bye marca na hora', async () => {
    const t = setup();
    t.replies.set('192.168.0.7:4849', { ok: true, body: summary(A) });
    t.reg.onAnnounce(ann(A), '192.168.0.7');
    await flush();
    t.replies.delete('192.168.0.7:4849');
    t.tick(30_000);
    await t.reg.refresh();
    expect(t.reg.list()[0]).toMatchObject({ online: true, lastError: 'ECONNREFUSED' });
    t.tick(20_000);
    await t.reg.refresh();
    expect(t.reg.list()[0].online).toBe(false);
    expect(t.reg.list()[0].summary).toBeDefined();
    // Volta a se anunciar: online de novo; depois manda bye.
    t.reg.onAnnounce(ann(A), '192.168.0.7');
    expect(t.reg.list()[0].online).toBe(true);
    t.reg.onAnnounce(ann(A, { bye: true }), '192.168.0.7');
    expect(t.reg.list()[0].online).toBe(false);
  });

  it('o próprio id (anúncio ou resumo) é ignorado; resumo inválido ou de outro id não entra', async () => {
    const t = setup();
    t.reg.onAnnounce(ann(SELF), '192.168.0.2');
    expect(t.reg.list()).toEqual([]);
    t.replies.set('192.168.0.8:4849', { ok: true, body: summary(B) });
    t.reg.onAnnounce(ann(A), '192.168.0.8');
    await flush();
    expect(t.reg.list()[0]).toMatchObject({ id: A, lastError: 'invalid' });
    expect(t.reg.list()[0].summary).toBeUndefined();
    t.replies.set('192.168.0.8:4849', { ok: true, body: { ...summary(A), floors: 'x' } });
    await t.reg.refresh();
    expect(t.reg.list()[0].lastError).toBe('invalid');
  });

  it('lista manual: entra antes de responder ("manual:host:porta") e troca de chave pelo id real', async () => {
    const t = setup({ manual: [{ host: '10.0.0.5', port: 4849 }] });
    expect(t.reg.list()).toEqual([expect.objectContaining({ id: 'manual:10.0.0.5:4849', online: false, sources: ['manual'] })]);
    await t.reg.refresh();
    expect(t.reg.list()[0].lastError).toBe('ECONNREFUSED');
    t.replies.set('10.0.0.5:4849', { ok: true, body: summary(A, 'Bia', 'Financeiro') });
    await t.reg.refresh();
    expect(t.reg.list()).toEqual([expect.objectContaining({ id: A, name: 'Bia', office: 'Financeiro', address: '10.0.0.5:4849', sources: ['manual'], online: true })]);
    // O mesmo par também anunciado pela LAN: um só registro, com as duas fontes, e o endereço manual fica.
    t.reg.onAnnounce(ann(A, { name: 'Bia', office: 'Financeiro' }), '192.168.1.9');
    expect(t.reg.list()).toEqual([expect.objectContaining({ id: A, sources: ['lan', 'manual'], address: '10.0.0.5:4849' })]);
  });

  it('ordem: online primeiro, depois por nome', async () => {
    const t = setup();
    t.replies.set('192.168.0.1:4849', { ok: true, body: summary(A, 'Zeca') });
    t.reg.onAnnounce(ann(A, { name: 'Zeca' }), '192.168.0.1');
    t.reg.onAnnounce(ann(B, { name: 'Ana' }), '192.168.0.2');
    t.reg.onAnnounce(ann(B, { name: 'Ana', bye: true }), '192.168.0.2');
    await flush();
    expect(t.reg.list().map((p) => p.name)).toEqual(['Zeca', 'Ana']);
  });

  it('cache peers.json: grava o último resumo, relê offline e esquece quem sumiu há mais de 30 dias', async () => {
    const tmp = tempDir();
    dirs.push(tmp);
    const file = join(tmp.dir, 'peers.json');
    const t = setup({ file });
    t.replies.set('192.168.0.7:4849', { ok: true, body: summary(A) });
    t.reg.onAnnounce(ann(A), '192.168.0.7');
    await flush();
    t.reg.flush();
    const saved = JSON.parse(readFileSync(file, 'utf8'));
    expect(saved.v).toBe(1);
    expect(saved.peers[0]).toMatchObject({ id: A, address: '192.168.0.7:4849', summary: { id: A } });

    const u = setup({ file });
    u.reg.load();
    const [p] = u.reg.list();
    expect(p).toMatchObject({ id: A, name: 'Ana', summary: { tokens: { day: 5, week: 50 } } });
    // Relido: offline até dar sinal nesta execução (mesmo com o lastSeen recente), e o resumo continua.
    expect(u.reg.list()[0].online).toBe(false);
    u.tick(60_000);
    expect(u.reg.list()[0].online).toBe(false);
    u.tick(31 * 24 * 3_600_000);
    await u.reg.refresh();
    expect(u.reg.list()).toEqual([]);

    // Cache estragado ou de outra versão: começa vazio, sem erro.
    writeFileSync(file, '{ quebrado');
    const w = setup({ file });
    w.reg.load();
    expect(w.reg.list()).toEqual([]);
    writeFileSync(file, JSON.stringify({ v: 9, peers: [{ id: A }] }));
    w.reg.load();
    expect(w.reg.list()).toEqual([]);
  });

  it('formatAddress: IPv6 entre colchetes', () => {
    expect(formatAddress('10.0.0.1', 4849)).toBe('10.0.0.1:4849');
    expect(formatAddress('::1', 4849)).toBe('[::1]:4849');
  });
});

describe('PeerRegistry: anúncios forjados (enxurrada, outro IP, bye alheio)', () => {
  const rid = (i: number) => (0x1000000000000000n + BigInt(i) * 7919n).toString(16).padStart(16, '0').slice(-16);

  it('300 ids aleatórios de IPs variados não tiram do mapa um par que já tem resumo (mesmo visto há tempo)', async () => {
    const t = setup();
    t.replies.set('192.168.0.7:4849', { ok: true, body: summary(A) });
    t.reg.onAnnounce(ann(A), '192.168.0.7');
    await flush();
    expect(t.reg.list()[0].summary).toBeDefined();
    for (let i = 0; i < 300; i++) {
      t.tick(2_100); // abaixo de NEW_PER_MINUTE por minuto, para chegar ao limite do cache
      t.reg.onAnnounce(ann(rid(i), { name: `Falso ${i}` }), `10.${(i >> 8) & 255}.${i & 255}.1`);
    }
    await flush();
    const list = t.reg.list();
    expect(list.length).toBeLessThanOrEqual(256);
    expect(list.length).toBeGreaterThan(200);
    expect(list.find((p) => p.id === A)).toMatchObject({ id: A, summary: { id: A } });
  });

  it('limites: 4 ids por IP de origem, 30 pares novos por minuto, no máximo 8 consultas imediatas', async () => {
    const t = setup();
    for (let i = 0; i < 10; i++) t.reg.onAnnounce(ann(rid(i)), '192.168.0.50');
    expect(t.reg.list()).toHaveLength(NEW_PER_IP);
    expect(t.calls.length).toBeLessThanOrEqual(MAX_FRESH_POLLS);
    await flush();

    const u = setup();
    for (let i = 0; i < 50; i++) u.reg.onAnnounce(ann(rid(100 + i)), `192.168.1.${i + 1}`);
    expect(u.reg.list()).toHaveLength(NEW_PER_MINUTE);
    expect(u.calls).toHaveLength(MAX_FRESH_POLLS);
    await flush();
    u.tick(60_000);
    u.reg.onAnnounce(ann(rid(200)), '192.168.2.1');
    expect(u.reg.list()).toHaveLength(NEW_PER_MINUTE + 1);
  });

  it('cache cheio só de pares online com resumo: o anúncio novo fica de fora', async () => {
    const t = setup();
    for (let i = 0; i < 256; i++) {
      if (i % NEW_PER_MINUTE === 0) t.tick(60_000);
      const ip = `10.1.${i >> 8}.${i & 255}`;
      t.replies.set(`${ip}:4849`, { ok: true, body: summary(rid(i)) });
      t.reg.onAnnounce(ann(rid(i)), ip);
      await flush();
    }
    // Todos renovam o sinal numa consulta.
    t.tick(60_000);
    await t.reg.refresh();
    expect(t.reg.list().filter((p) => p.online && p.summary)).toHaveLength(256);
    t.reg.onAnnounce(ann(B), '10.9.9.9');
    expect(t.reg.list().some((p) => p.id === B)).toBe(false);
    expect(t.reg.list()).toHaveLength(256);
  });

  it('bye de outro IP não deixa offline; anúncio do mesmo id por outro IP não troca o endereço enquanto o original responde', async () => {
    const t = setup();
    t.replies.set('192.168.0.7:4849', { ok: true, body: summary(A, 'Ana', 'Time Azul') });
    t.reg.onAnnounce(ann(A), '192.168.0.7');
    await flush();
    t.reg.onAnnounce(ann(A, { bye: true }), '192.168.0.66');
    expect(t.reg.list()[0].online).toBe(true);
    t.replies.set('192.168.0.66:4849', { ok: true, body: summary(A, 'Impostor', 'Golpe') });
    t.reg.onAnnounce(ann(A, { name: 'Impostor', office: 'Golpe' }), '192.168.0.66');
    await flush();
    await t.reg.refresh();
    expect(t.reg.list()[0]).toMatchObject({ address: '192.168.0.7:4849', name: 'Ana', office: 'Time Azul', online: true });
    // Do próprio IP, o anúncio não troca o nome exibido (vale o do resumo) e o bye vale.
    t.reg.onAnnounce(ann(A, { name: 'Outro nome' }), '192.168.0.7');
    expect(t.reg.list()[0].name).toBe('Ana');
    t.reg.onAnnounce(ann(A, { bye: true }), '192.168.0.7');
    expect(t.reg.list()[0].online).toBe(false);
  });

  it('o colega mudou de IP: com o endereço antigo offline, o anúncio do IP novo vale', async () => {
    const t = setup();
    t.replies.set('192.168.0.7:4849', { ok: true, body: summary(A) });
    t.reg.onAnnounce(ann(A), '192.168.0.7');
    await flush();
    t.replies.delete('192.168.0.7:4849');
    t.tick(50_000);
    await t.reg.refresh();
    expect(t.reg.list()[0].online).toBe(false);
    t.replies.set('192.168.0.8:4849', { ok: true, body: summary(A, 'Ana', 'Time Novo') });
    t.reg.onAnnounce(ann(A), '192.168.0.8');
    await flush();
    expect(t.reg.list()[0]).toMatchObject({ address: '192.168.0.8:4849', office: 'Time Novo', online: true });
  });

  it('hostOf: sem porta e sem colchetes', () => {
    expect(hostOf('192.168.0.7:4849')).toBe('192.168.0.7');
    expect(hostOf('[FE80::1]:4849')).toBe('fe80::1');
    expect(hostOf('Maquina-Ana:4849')).toBe('maquina-ana');
  });

  it('cache recém-gravado (lastSeenAt de agora): offline logo depois do load; online depois de uma consulta boa', async () => {
    const tmp = tempDir();
    dirs.push(tmp);
    const file = join(tmp.dir, 'peers.json');
    const t = setup({ file });
    t.replies.set('192.168.0.7:4849', { ok: true, body: summary(A) });
    t.reg.onAnnounce(ann(A), '192.168.0.7');
    await flush();
    t.reg.flush();
    const u = setup({ file });
    u.reg.load();
    expect(u.reg.list()[0]).toMatchObject({ id: A, online: false });
    expect(u.reg.meta(true, true).online).toBe(0);
    u.replies.set('192.168.0.7:4849', { ok: true, body: summary(A) });
    await u.reg.refresh();
    expect(u.reg.list()[0].online).toBe(true);
  });
});

describe('createSummaryFetcher (servidor HTTP de verdade)', () => {
  let server: http.Server;
  let base = '';
  let mode = '';
  const hits: string[] = [];
  const fetcher = createSummaryFetcher(300, 128 * 1024);

  beforeAll(async () => {
    server = http.createServer((req, res) => {
      hits.push(req.url ?? '');
      if (mode === 'chunked') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        const piece = 'x'.repeat(10 * 1024);
        let sent = 0;
        const push = (): void => {
          while (sent < 200 * 1024) {
            sent += piece.length;
            if (!res.write(piece)) {
              res.once('drain', push);
              return;
            }
          }
          res.end();
        };
        push();
      } else if (mode === 'length') {
        res.writeHead(200, { 'Content-Type': 'application/json', 'Content-Length': '200000' });
        res.write('{');
      } else if (mode === 'hang') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.write('{"a":');
      } else if (mode === 'redirect') {
        res.writeHead(302, { Location: '/api/net/office?segunda=1' });
        res.end();
      } else {
        const body = JSON.stringify({ ok: 1 });
        res.writeHead(200, { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) });
        res.end(body);
      }
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
    base = `127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(async () => {
    server.closeAllConnections();
    await new Promise<void>((r) => server.close(() => r()));
  });

  it('200 KB em chunked sem Content-Length: too_large', async () => {
    mode = 'chunked';
    expect(await fetcher(base)).toEqual({ ok: false, error: 'too_large' });
  });

  it('Content-Length de 200000: too_large', async () => {
    mode = 'length';
    expect(await fetcher(base)).toEqual({ ok: false, error: 'too_large' });
  });

  it('resposta que nunca termina: timeout em menos de ~1 s', async () => {
    mode = 'hang';
    const t0 = Date.now();
    expect(await fetcher(base)).toEqual({ ok: false, error: 'timeout' });
    expect(Date.now() - t0).toBeLessThan(1_000);
  });

  it('302: erro, sem seguir o redirecionamento', async () => {
    mode = 'redirect';
    hits.length = 0;
    const r = await fetcher(base);
    expect(r.ok).toBe(false);
    await new Promise((res) => setTimeout(res, 50));
    expect(hits).toEqual(['/api/net/office']);
  });

  it('JSON válido: ok', async () => {
    mode = 'ok';
    expect(await fetcher(base)).toEqual({ ok: true, body: { ok: 1 } });
  });
});
