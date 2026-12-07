// Cliente das rotas locais da rede (/api/net/*): respostas válidas, erros do servidor, validação antes do PUT e o
// cliente de demonstração.
import { describe, expect, it, vi } from 'vitest';
import { errorMessage, httpNetworkClient, mockNetworkClient } from './network';

const identity = { identity: { id: '0123456789abcdef', name: 'Ana', office: 'Dados', createdAt: 'x', updatedAt: 'y' }, configured: true };

function fakeFetch(res: { status?: number; body?: unknown; throws?: boolean }) {
  return vi.fn(async (_url: RequestInfo | URL, _init?: RequestInit) => {
    if (res.throws) throw new Error('rede');
    const status = res.status ?? 200;
    return { ok: status >= 200 && status < 300, status, json: async () => res.body } as Response;
  });
}

describe('httpNetworkClient', () => {
  it('GET identidade e pares: só aceita o formato esperado', async () => {
    expect(await httpNetworkClient(fakeFetch({ body: identity })).identity()).toEqual(identity);
    expect(await httpNetworkClient(fakeFetch({ body: { identity: {} } })).identity()).toBeNull();
    expect(await httpNetworkClient(fakeFetch({ status: 403, body: identity })).identity()).toBeNull();
    expect(await httpNetworkClient(fakeFetch({ throws: true })).identity()).toBeNull();
    const peers = { network: { enabled: true, listening: true, port: 4849, discovery: true, discoveryPort: 4850, addresses: [] }, peers: [] };
    expect(await httpNetworkClient(fakeFetch({ body: peers })).peers()).toEqual(peers);
    expect(await httpNetworkClient(fakeFetch({ body: { peers: 'x' } })).peers()).toBeNull();
  });

  it('PUT identidade: valida antes, manda o texto normalizado e mostra o erro do servidor', async () => {
    const f = fakeFetch({ body: identity });
    const r = await httpNetworkClient(f).saveIdentity({ name: '  Ana  ', office: 'Dados' });
    expect(r).toEqual({ ok: true, response: identity });
    expect(f).toHaveBeenCalledWith('/api/net/identity', expect.objectContaining({ method: 'PUT', body: JSON.stringify({ name: 'Ana', office: 'Dados' }) }));
    const none = fakeFetch({ body: identity });
    expect((await httpNetworkClient(none).saveIdentity({ name: '', office: 'x' })).ok).toBe(false);
    expect(none).not.toHaveBeenCalled();
    const bad = await httpNetworkClient(fakeFetch({ status: 400, body: { error: { code: 'invalid', message: 'nome inválido' } } })).saveIdentity({ name: 'Ana', office: 'Dados' });
    expect(bad).toEqual({ ok: false, error: 'nome inválido' });
    const down = await httpNetworkClient(fakeFetch({ throws: true })).saveIdentity({ name: 'Ana', office: 'Dados' });
    expect(down.ok).toBe(false);
  });

  it('refresh: POST e o resultado', async () => {
    const f = fakeFetch({ status: 202 });
    expect(await httpNetworkClient(f).refresh()).toBe(true);
    expect(f).toHaveBeenCalledWith('/api/net/refresh', expect.objectContaining({ method: 'POST' }));
    expect(await httpNetworkClient(fakeFetch({ status: 403 })).refresh()).toBe(false);
  });

  it('errorMessage', () => {
    expect(errorMessage({ error: 'x' }, 'p')).toBe('x');
    expect(errorMessage({ error: { message: 'y' } }, 'p')).toBe('y');
    expect(errorMessage(null, 'p')).toBe('p');
  });
});

describe('mockNetworkClient', () => {
  it('começa sem identidade; salvar configura; pares de exemplo (um online, um offline)', async () => {
    const c = mockNetworkClient(() => Date.parse('2026-12-01T12:00:00Z'));
    expect((await c.identity())?.configured).toBe(false);
    expect((await c.saveIdentity({ name: 'Eu', office: 'Casa' })).ok).toBe(true);
    expect((await c.identity())?.identity).toMatchObject({ name: 'Eu', office: 'Casa' });
    const r = (await c.peers())!;
    expect(r.self?.name).toBe('Eu');
    expect(r.peers.map((p) => p.online)).toEqual([true, false]);
    expect(r.peers[1].summary?.floors.every((f) => f.agents.length === 0)).toBe(true);
  });
});

describe('rede online (aba Online)', () => {
  it('http: GET e POST em /api/net/mesh; erro do servidor vira mensagem', async () => {
    const st = { enabled: true, joined: true, code: 'OC1-X', port: 4852, listening: true, portMap: { state: 'upnp' }, ipv6: false, reachable: true, neighbors: 0, anyReachable: true, members: [] };
    const ok = fakeFetch({ body: st });
    const c = httpNetworkClient(ok as unknown as typeof fetch);
    expect(await c.mesh()).toEqual(st);
    expect(await c.meshAction({ action: 'create' })).toEqual({ ok: true, status: st });
    expect(ok.mock.calls[1][0]).toBe('/api/net/mesh');
    expect(JSON.parse(String(ok.mock.calls[1][1]?.body))).toEqual({ action: 'create' });
    const bad = httpNetworkClient(fakeFetch({ status: 400, body: { error: 'código ruim' } }) as unknown as typeof fetch);
    expect(await bad.meshAction({ action: 'join', code: 'x' })).toEqual({ ok: false, error: 'código ruim' });
    expect(await httpNetworkClient(fakeFetch({ body: { nada: 1 } }) as unknown as typeof fetch).mesh()).toBeNull();
    expect(await httpNetworkClient(fakeFetch({ throws: true }) as unknown as typeof fetch).mesh()).toBeNull();
  });

  it('demonstração: criar, entrar, gerar código novo e sair', async () => {
    const c = mockNetworkClient(() => Date.parse('2026-12-01T12:00:00.000Z'));
    expect((await c.mesh())?.joined).toBe(false);
    expect((await c.meshAction({ action: 'rotate' })).ok).toBe(false);
    const made = await c.meshAction({ action: 'create' });
    expect(made.ok && made.status.code?.startsWith('OC1-')).toBe(true);
    expect(made.ok && made.status.members.length).toBe(3);
    expect((await c.meshAction({ action: 'join', code: 'lixo' })).ok).toBe(false);
    expect((await c.meshAction({ action: 'leave' })).ok).toBe(true);
    expect((await c.mesh())?.joined).toBe(false);
  });
});
