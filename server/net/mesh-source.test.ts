// A rede online como fonte de pares ('mesh'), o campo `level` do resumo (gancho setLevelSource, projeção e validação)
// e as rotas locais /api/net/mesh.
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import type { MeshStatus } from '../../shared/network/mesh';
import { samplePeerSummary } from '../../shared/world/visit-sample';
import type { NetworkConfig } from '../config';
import { setQuiet } from '../log';
import { PeerRegistry, type FetchResult } from './peers';
import { parseMeshAction } from './routes';
import { NetworkService, type NetworkServiceOptions } from './service';
import { parseNetSummary } from './validate';

setQuiet(true);
const SELF = 'ffffffffffffffff';
const A = 'aaaaaaaaaaaaaaaa';
const T0 = Date.parse('2026-12-05T12:00:00.000Z');
const closers: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  while (closers.length) await closers.pop()!();
});

const cfg = (over: Partial<NetworkConfig> = {}): NetworkConfig => ({ enabled: true, port: 0, discoveryPort: 0, peers: [], allowedHosts: [], rateLimit: 600, warnings: [], ...over });
const service = (over: Partial<NetworkServiceOptions> = {}) =>
  new NetworkService({ config: cfg(), dataDir: null, version: '0.1.0', snapshot: () => ({ rooms: [], agents: [], accounts: [] }), tokens: () => ({ day: 0, week: 0 }), ...over });

describe('level no resumo', () => {
  it('parseNetSummary: opcional, inteiro de 1 a 50; fora disso o resumo é recusado', () => {
    const s = samplePeerSummary();
    expect(parseNetSummary(s)?.level).toBe(7);
    const { level: _drop, ...noLevel } = s;
    expect(parseNetSummary(noLevel)).not.toBeNull();
    expect('level' in parseNetSummary(noLevel)!).toBe(false);
    for (const bad of [0, 51, 3.5, '7', -1, null]) expect(parseNetSummary({ ...s, level: bad }), String(bad)).toBeNull();
    expect(parseNetSummary({ ...s, level: 1 })?.level).toBe(1);
    expect(parseNetSummary({ ...s, level: 50 })?.level).toBe(50);
  });

  it('NetworkService: sem gancho o resumo sai sem level; com gancho, o valor real (fora da faixa não sai)', () => {
    let level: number | undefined = 12;
    const svc = service({ config: cfg({ enabled: false }), now: () => T0 });
    svc.identity.update({ name: 'Ana', office: 'Time' });
    expect('level' in svc.summary()!).toBe(false);
    svc.setLevelSource(() => level);
    expect(svc.summary()!.level).toBe(12);
    level = 99;
    svc.setLevelSource(() => level);
    expect('level' in svc.summary()!).toBe(false);
    svc.setLevelSource(() => {
      throw new Error('x');
    });
    expect('level' in svc.summary()!).toBe(false);
  });
});

describe("PeerRegistry: fonte 'mesh'", () => {
  function registry() {
    let now = T0;
    const calls: string[] = [];
    const reg = new PeerRegistry({
      file: null,
      manual: [],
      selfId: () => SELF,
      now: () => now,
      fetcher: async (address): Promise<FetchResult> => {
        calls.push(address);
        return { ok: false, error: 'timeout' };
      },
    });
    return { reg, calls, advance: (ms: number) => (now += ms) };
  }

  it('resumo por push entra online, nunca é consultado por HTTP e sai com dropMesh', async () => {
    const { reg, calls, advance } = registry();
    reg.onMeshSummary(samplePeerSummary({ id: A, name: 'Helena' }), '203.0.113.9:4852');
    expect(reg.list()[0]).toMatchObject({ id: A, name: 'Helena', sources: ['mesh'], online: true, address: '203.0.113.9:4852' });
    await reg.refresh();
    expect(calls).toEqual([]);
    reg.onMeshBye(A);
    expect(reg.list()[0].online).toBe(false);
    reg.onMeshSummary(samplePeerSummary({ id: A }), '');
    expect(reg.list()[0].online).toBe(true);
    advance(60_000);
    expect(reg.list()[0].online).toBe(false);
    reg.dropMesh();
    expect(reg.list()).toEqual([]);
  });

  it('o próprio resumo é ignorado; par da LAN que também está na malha fica com as duas fontes', () => {
    const { reg } = registry();
    reg.onMeshSummary(samplePeerSummary({ id: SELF }), '');
    expect(reg.list()).toEqual([]);
    reg.onAnnounce({ app: 'officeclaude', v: 1, id: A, name: 'Ana', office: 'Time', port: 4849 }, '192.168.0.5');
    reg.onMeshSummary(samplePeerSummary({ id: A }), '');
    expect(reg.list()[0]).toMatchObject({ sources: ['lan', 'mesh'], address: '192.168.0.5:4849' });
    reg.dropMesh();
    expect(reg.list()[0].sources).toEqual(['lan']);
  });
});

describe('rotas /api/net/mesh', () => {
  async function serve(svc: NetworkService) {
    const handler = svc.routes();
    const server = http.createServer((req, res) => handler(req, res, new URL(req.url ?? '/', 'http://localhost')));
    closers.push(() => new Promise<void>((r) => server.close(() => r())));
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
    return (server.address() as AddressInfo).port;
  }
  function call(port: number, method: string, body?: unknown): Promise<{ status: number; body: Record<string, unknown> }> {
    return new Promise((ok, fail) => {
      const req = http.request({ host: '127.0.0.1', port, path: '/api/net/mesh', method, headers: body ? { 'Content-Type': 'application/json' } : {} }, (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => ok({ status: res.statusCode ?? 0, body: JSON.parse(Buffer.concat(chunks).toString('utf8') || 'null') }));
      });
      req.on('error', fail);
      req.end(body ? JSON.stringify(body) : undefined);
    });
  }

  it('parseMeshAction', () => {
    expect(parseMeshAction({ action: 'create' })).toEqual({ action: 'create' });
    expect(parseMeshAction({ action: 'join', code: 'OC1-X' })).toEqual({ action: 'join', code: 'OC1-X' });
    expect(parseMeshAction({ action: 'join' })).toBeUndefined();
    expect(parseMeshAction({ action: 'rm -rf' })).toBeUndefined();
    expect(parseMeshAction(null)).toBeUndefined();
  });

  it('malha desligada (porta 0): GET responde desligada e POST 409', async () => {
    const port = await serve(service({ mesh: { port: 0, portMap: false, warnings: [] } }));
    const g = await call(port, 'GET');
    expect(g.status).toBe(200);
    expect((g.body as unknown as MeshStatus).enabled).toBe(false);
    expect((await call(port, 'POST', { action: 'create' })).status).toBe(409);
    expect((await call(port, 'DELETE')).status).toBe(405);
  });

  it('criar, código inválido, gerar código novo e sair; o código só aparece com joined', async () => {
    // Porta 1 na config só para ligar a malha; o bind de verdade usa a porta 0 abaixo.
    const svc = service({ mesh: { port: 1, portMap: false, warnings: [] }, meshHost: '127.0.0.1' });
    const mesh = svc.mesh!;
    (mesh as unknown as { o: { port: number } }).o.port = 0;
    mesh.start();
    closers.push(() => mesh.stop());
    const port = await serve(svc);
    const first = (await call(port, 'GET')).body;
    expect(first).toMatchObject({ enabled: true, joined: false });
    expect(first.code).toBeUndefined();
    const made = await call(port, 'POST', { action: 'create' });
    expect(made.status).toBe(200);
    expect(made.body.joined).toBe(true);
    expect(made.body.code).toMatch(/^OC1-[A-Z2-7]+$/);
    expect((await call(port, 'POST', { action: 'join', code: 'OC1-NAOEXISTE' })).status).toBe(400);
    const rotated = await call(port, 'POST', { action: 'rotate' });
    expect(rotated.body.code).not.toBe(made.body.code);
    const left = await call(port, 'POST', { action: 'leave' });
    expect(left.body).toMatchObject({ joined: false });
    expect(left.body.code).toBeUndefined();
    expect((await call(port, 'POST', { action: 'rotate' })).status).toBe(409);
    expect((await call(port, 'POST', { nada: 1 })).status).toBe(400);
  });

  it('o resumo do serviço não leva o segredo nem o código', async () => {
    const svc = service({ mesh: { port: 1, portMap: false, warnings: [] } });
    svc.identity.update({ name: 'Ana', office: 'Time' });
    const json = JSON.stringify(svc.summary());
    expect(json).not.toContain('OC1-');
    expect(json).not.toContain('secret');
    expect(json).not.toContain('signKey');
  });
});
