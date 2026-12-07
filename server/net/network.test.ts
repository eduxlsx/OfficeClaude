// Porta de rede (listener.ts), descoberta UDP (discovery.ts) e o serviço montado (service.ts) com portas de verdade
// no 127.0.0.1: só GET/HEAD nas duas rotas públicas, 503 sem identidade, e dois "escritórios" se enxergando pela
// lista manual (como dois OfficeClaude na mesma máquina).
import dgram from 'node:dgram';
import http from 'node:http';
import net, { type AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import type { NetAnnounce, NetOfficeSummary } from '../../shared/network/types';
import type { AgentInfo } from '../../shared/types';
import type { NetworkConfig } from '../config';
import { setQuiet } from '../log';
import { broadcastOf, broadcastTargets, Discovery } from './discovery';
import { createNetHandler, defaultNetHosts, hostHeaderName, startNetListener } from './listener';
import { netAllowedHosts, NetworkService } from './service';

setQuiet(true);
const closers: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  while (closers.length) await closers.pop()!();
});

function request(port: number, path: string, method = 'GET', body?: string, extra: http.OutgoingHttpHeaders = {}): Promise<{ status: number; headers: http.IncomingHttpHeaders; body: string }> {
  return new Promise((ok, fail) => {
    const req = http.request({ host: '127.0.0.1', port, path, method, headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...extra } }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (c: Buffer) => chunks.push(c));
      res.on('end', () => ok({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks).toString('utf8') }));
    });
    req.on('error', fail);
    req.end(body);
  });
}

const PING = { app: 'officeclaude' as const, v: 1 as const, id: 'aaaaaaaaaaaaaaaa', name: 'Ana', office: 'Time', version: '0.1.0' };

async function listen(summary: () => NetOfficeSummary | undefined, ping = () => PING as typeof PING | undefined, rateLimit?: { max: number; windowMs: number }, allowedHosts?: string[]) {
  const l = startNetListener({ port: 0, host: '127.0.0.1', summary, ping, rateLimit, allowedHosts });
  closers.push(() => l.close());
  await new Promise((r) => l.server.once('listening', r));
  return (l.server.address() as AddressInfo).port;
}

describe('porta de rede (listener.ts)', () => {
  it('GET/HEAD só em /api/net/office e /api/net/ping; o resto 404/405; sem CORS e no-store', async () => {
    const s = { marker: 1 } as unknown as NetOfficeSummary;
    const port = await listen(() => s);
    const office = await request(port, '/api/net/office');
    expect(office.status).toBe(200);
    expect(JSON.parse(office.body)).toEqual({ marker: 1 });
    expect(office.headers['cache-control']).toBe('no-store');
    expect(office.headers['access-control-allow-origin']).toBeUndefined();
    expect(office.headers['set-cookie']).toBeUndefined();
    expect(JSON.parse((await request(port, '/api/net/ping?x=1')).body)).toEqual(PING);
    const head = await request(port, '/api/net/office', 'HEAD');
    expect(head.status).toBe(200);
    expect(head.body).toBe('');
    for (const path of ['/', '/api/snapshot', '/api/stream', '/api/net/identity', '/api/net/peers', '/api/net/refresh', '/api/agents/x/terminal', '/api/permissions', '/api/messages', '/index.html']) {
      expect((await request(port, path)).status, path).toBe(404);
    }
    for (const method of ['POST', 'PUT', 'DELETE', 'PATCH']) {
      const r = await request(port, '/api/net/office', method, '{}');
      expect(r.status, method).toBe(405);
      expect(r.headers.allow).toBe('GET, HEAD');
    }
  });

  it('sem nome/escritório: 503 not_configured', async () => {
    const port = await listen(() => undefined, () => undefined);
    expect((await request(port, '/api/net/office')).status).toBe(503);
    expect(JSON.parse((await request(port, '/api/net/ping')).body)).toEqual({ error: 'not_configured' });
  });

  it('limite simples por IP', async () => {
    const port = await listen(() => undefined, () => PING, { max: 3, windowMs: 60_000 });
    const codes: number[] = [];
    for (let i = 0; i < 5; i++) codes.push((await request(port, '/api/net/ping')).status);
    expect(codes).toEqual([200, 200, 200, 429, 429]);
  });

  it('404 de varredura não gasta a cota do polling', async () => {
    const port = await listen(() => ({ marker: 1 }) as unknown as NetOfficeSummary, () => PING, { max: 20, windowMs: 60_000 });
    for (let i = 0; i < 1000; i++) {
      const r = await request(port, `/x${i % 7}`);
      if (r.status !== 404) throw new Error(`esperava 404, veio ${r.status}`);
    }
    expect((await request(port, '/api/net/office')).status).toBe(200);
  });

  it('Host: só IP literal ou nome da lista (exato); o resto 403 host_not_allowed (DNS rebinding)', async () => {
    const port = await listen(() => ({ marker: 1 }) as unknown as NetOfficeSummary, () => PING, undefined, ['maquina-ana', 'maquina-ana.local']);
    const status = async (host: string) => (await request(port, '/api/net/office', 'GET', undefined, { Host: host })).status;
    expect(await status('evil.example')).toBe(403);
    expect(JSON.parse((await request(port, '/api/net/office', 'GET', undefined, { Host: 'evil.example' })).body)).toEqual({ error: 'host_not_allowed' });
    expect(await status('maquina-ana.evil.com')).toBe(403);
    expect(await status('evil-maquina-ana')).toBe(403);
    expect(await status('maquina-ana.local.evil.com:4849')).toBe(403);
    expect(await status('192.168.1.9:4849')).toBe(200);
    expect(await status('[::1]:4849')).toBe(200);
    expect(await status('[fe80::1]:4849')).toBe(200);
    expect(await status('MAQUINA-ANA:4849')).toBe(200);
    expect(await status('maquina-ana.local')).toBe(200);
    expect(await status('maquina-ana.local.')).toBe(200);
    // Host ausente (HTTP/1.0 sem Host): 403.
    const raw = await new Promise<string>((ok, fail) => {
      const sock = net.connect(port, '127.0.0.1', () => sock.end('GET /api/net/office HTTP/1.0\r\n\r\n'));
      let data = '';
      sock.on('data', (c) => (data += c.toString('utf8')));
      sock.on('end', () => ok(data));
      sock.on('error', fail);
    });
    expect(raw.startsWith('HTTP/1.1 403')).toBe(true);
  });

  it('netAllowedHosts: nome da máquina, hosts de OFFICECLAUDE_PEERS e OFFICECLAUDE_NETWORK_ALLOWED_HOSTS', () => {
    const hosts = netAllowedHosts({ peers: [{ host: 'Maquina-Bia', port: 4849 }, { host: '10.0.0.5', port: 4849 }], allowedHosts: ['extra.corp'] });
    expect(hosts).toEqual(expect.arrayContaining(['maquina-bia', '10.0.0.5', 'extra.corp', ...defaultNetHosts()]));
    expect(hostHeaderName('[FE80::1]:4849')).toBe('fe80::1');
    expect(hostHeaderName('Maquina:4849')).toBe('maquina');
    expect(hostHeaderName('')).toBeUndefined();
    expect(hostHeaderName('[::1')).toBeUndefined();
  });

  it('porta ocupada: avisa pelo onError, sem lançar', async () => {
    const port = await listen(() => undefined);
    const err = await new Promise<NodeJS.ErrnoException>((ok) => {
      const l = startNetListener({ port, host: '127.0.0.1', summary: () => undefined, ping: () => undefined, onError: ok });
      closers.push(() => l.close());
    });
    expect(err.code).toBe('EADDRINUSE');
  });

  it('createNetHandler não depende de servidor', () => {
    expect(typeof createNetHandler({ summary: () => undefined, ping: () => undefined })).toBe('function');
  });
});

describe('descoberta (discovery.ts)', () => {
  it('broadcast por interface e destinos', () => {
    expect(broadcastOf('192.168.1.23', '255.255.255.0')).toBe('192.168.1.255');
    expect(broadcastOf('10.1.2.3', '255.0.0.0')).toBe('10.255.255.255');
    expect(broadcastOf('x', '255.0.0.0')).toBeUndefined();
    const t = broadcastTargets({
      eth0: [{ address: '192.168.1.23', netmask: '255.255.255.0', family: 'IPv4', internal: false, mac: '', cidr: null }],
      lo: [{ address: '127.0.0.1', netmask: '255.0.0.0', family: 'IPv4', internal: true, mac: '', cidr: null }],
      v6: [{ address: 'fe80::1', netmask: 'ffff::', family: 'IPv6', internal: false, mac: '', cidr: null, scopeid: 1 }],
    } as unknown as ReturnType<typeof import('node:os').networkInterfaces>);
    expect(t).toEqual(['255.255.255.255', '192.168.1.255']);
  });

  it('anuncia, recebe anúncios válidos de outros (com o IP), ignora o próprio e lixo; manda bye ao parar', async () => {
    // Porta livre para o teste.
    const probe = dgram.createSocket('udp4');
    await new Promise<void>((r) => probe.bind(0, '127.0.0.1', () => r()));
    const port = (probe.address() as AddressInfo).port;
    await new Promise<void>((r) => probe.close(() => r()));

    const got: Array<{ a: NetAnnounce; ip: string }> = [];
    const me = { id: 'aaaaaaaaaaaaaaaa', name: 'Ana', office: 'Time', port: 4849 };
    const d = new Discovery({ port, self: () => me, onAnnounce: (a, ip) => got.push({ a, ip }), targets: () => ['127.0.0.1'], intervalMs: 60_000 });
    d.start();
    closers.push(() => d.stop());
    await new Promise((r) => setTimeout(r, 100));
    expect(d.active()).toBe(true);
    // O próprio anúncio (que já saiu no start) é ignorado.
    expect(got).toEqual([]);

    const other = dgram.createSocket('udp4');
    closers.push(() => new Promise<void>((r) => other.close(() => r())));
    const send = (msg: string) => new Promise<void>((r) => other.send(msg, port, '127.0.0.1', () => r()));
    await send('lixo');
    await send(JSON.stringify({ app: 'officeclaude', v: 1, id: 'bbbbbbbbbbbbbbbb', name: 'Bia', office: 'Fin', port: 4859 }));
    await new Promise((r) => setTimeout(r, 100));
    expect(got).toEqual([{ a: { app: 'officeclaude', v: 1, id: 'bbbbbbbbbbbbbbbb', name: 'Bia', office: 'Fin', port: 4859 }, ip: '127.0.0.1' }]);
  });
});

const T0 = Date.UTC(2026, 11, 5, 12);
const agent = (id: string, roomId: string): AgentInfo =>
  ({ id, kind: 'main', roomId, name: 'Nome editado', look: 'm', role: 'x', sessionId: 's', account: '.claude', status: 'working', recent: [], tasks: [], startedAt: T0, lastEventAt: T0, statusSince: T0, stats: { toolCalls: 0, tokensIn: 0, tokensOut: 0, subagents: 0 }, seed: 7 }) as AgentInfo;

async function freePort(): Promise<number> {
  const s = http.createServer();
  await new Promise<void>((r) => s.listen(0, '127.0.0.1', () => r()));
  const port = (s.address() as AddressInfo).port;
  await new Promise<void>((r) => s.close(() => r()));
  return port;
}

function service(cfg: Partial<NetworkConfig>, snapshot = { rooms: [] as never[], agents: [] as AgentInfo[], accounts: [] as never[] }) {
  const config: NetworkConfig = { enabled: true, port: 0, discoveryPort: 0, peers: [], allowedHosts: [], rateLimit: 600, warnings: [], ...cfg };
  const s = new NetworkService({ config, dataDir: null, version: '0.1.0', snapshot: () => snapshot, tokens: () => ({ day: 3, week: 30 }), bindHost: '127.0.0.1', addresses: () => ['192.168.0.10'] });
  s.load();
  closers.push(() => s.stop());
  return s;
}

describe('NetworkService', () => {
  it('dois escritórios na mesma máquina se enxergam pela lista manual; rotas locais', async () => {
    const pa = await freePort();
    const a = service({ port: pa }, { rooms: [{ id: '/p/x', name: 'x', path: '/p/x', slot: 0, seed: 1, createdAt: T0 }] as never[], agents: [agent('.claude:1', '/p/x')], accounts: [] });
    a.identity.update({ name: 'Ana', office: 'Time Azul' });
    a.start();
    const b = service({ port: await freePort(), peers: [{ host: '127.0.0.1', port: pa }] });
    b.identity.update({ name: 'Bia', office: 'Financeiro' });
    b.start();
    await new Promise((r) => setTimeout(r, 50));
    await b.peers.refresh();
    const res = b.peersResponse();
    expect(res.network).toMatchObject({ enabled: true, listening: true, discovery: false, addresses: ['192.168.0.10'] });
    expect(res.self).toMatchObject({ name: 'Bia', office: 'Financeiro' });
    expect(res.peers).toHaveLength(1);
    expect(res.peers[0]).toMatchObject({ id: a.identity.get().id, name: 'Ana', office: 'Time Azul', online: true, sources: ['manual'] });
    expect(res.peers[0].summary).toMatchObject({ agents: { total: 1, working: 1 }, tokens: { day: 3, week: 30 }, size: { rooms: 1, floors: 1 } });
    expect(JSON.stringify(res.peers[0].summary)).not.toContain('/p/x');
    // o nome atual do personagem sai (decisão do usuário: os colegas veem quem é quem no ao vivo)
    expect(res.peers[0].summary?.floors[0].agents[0].name).toBe('Nome editado');
    expect(b.networkMeta()).toEqual({ enabled: true, listening: true, online: 1, total: 1 });
    expect(b.identityMeta()).toMatchObject({ name: 'Bia', office: 'Financeiro', configured: true });

    // Rotas locais (a trava de porta/Host fica em http/app.ts).
    const routes = b.routes();
    const srv = http.createServer((req, resp) => routes(req, resp, new URL(req.url ?? '/', 'http://localhost')));
    await new Promise<void>((r) => srv.listen(0, '127.0.0.1', () => r()));
    closers.push(() => new Promise<void>((r) => srv.close(() => r())));
    const port = (srv.address() as AddressInfo).port;
    expect(JSON.parse((await request(port, '/api/net/identity')).body)).toMatchObject({ configured: true, identity: { name: 'Bia' } });
    const put = await request(port, '/api/net/identity', 'PUT', JSON.stringify({ name: 'Beatriz', office: 'Financeiro' }));
    expect(put.status).toBe(200);
    expect(JSON.parse(put.body).identity.name).toBe('Beatriz');
    expect((await request(port, '/api/net/identity', 'PUT', JSON.stringify({ name: '', office: 'x' }))).status).toBe(400);
    expect((await request(port, '/api/net/identity', 'POST', '{}')).status).toBe(405);
    expect(JSON.parse((await request(port, '/api/net/peers')).body).peers).toHaveLength(1);
    expect((await request(port, '/api/net/refresh', 'POST')).status).toBe(202);
    expect((await request(port, '/api/net/refresh')).status).toBe(405);
    expect((await request(port, '/api/net/xyz')).status).toBe(404);
  });

  it('sem identidade a porta responde 503; OFFICECLAUDE_NETWORK=0 não abre nada', async () => {
    const port = await freePort();
    const s = service({ port });
    s.start();
    await new Promise((r) => setTimeout(r, 50));
    expect((await request(port, '/api/net/office')).status).toBe(503);
    expect(s.summary()).toBeUndefined();

    const off = service({ enabled: false, port: await freePort() });
    off.identity.update({ name: 'Ana', office: 'X' });
    off.start();
    expect(off.status()).toMatchObject({ enabled: false, listening: false, addresses: [] });
    expect(off.peersResponse()).toEqual({ network: off.status(), peers: [] });
    expect(off.networkMeta()).toEqual({ enabled: false, listening: false, online: 0, total: 0 });
  });
});
