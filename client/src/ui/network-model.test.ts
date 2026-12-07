// Painel Rede (lógica pura): ordem dos pares, presença, tamanho, agentes, tokens, uso por conta, a linha de "você",
// o estado da rede e o chip "N online".
import { afterEach, describe, expect, it } from 'vitest';
import { setLocale } from '../../../shared/i18n';
import type { NetPeer, NetPeersResponse, NetStatus } from '../../../shared/network/types';
import { samplePeerSummary } from '../../../shared/world/visit-sample';
import type { MeshStatus } from '../../../shared/network/mesh';
import { accountView, agentsText, levelText, meshPortText, meshView, networkStatusText, networkView, onlineLabel, peerView, presenceText, selfView, shortId, sizeText, sortPeers, tokensText } from './network-model';

const NOW = Date.parse('2026-12-01T12:00:05.000Z');
afterEach(() => setLocale('pt-BR'));

const status = (extra: Partial<NetStatus> = {}): NetStatus => ({ enabled: true, listening: true, port: 4849, discovery: true, discoveryPort: 4850, addresses: ['192.168.0.10'], ...extra });

function peer(id: string, name: string, online: boolean, extra: Partial<NetPeer> = {}): NetPeer {
  return { id, name, office: `Escritório de ${name}`, address: `10.0.0.${id.length}:4849`, sources: ['lan'], online, ...extra };
}

describe('textos', () => {
  it('tamanho, agentes e tokens', () => {
    expect(sizeText({ rooms: 1, floors: 1 })).toBe('1 sala · 1 andar');
    expect(sizeText({ rooms: 4, floors: 3 })).toBe('4 salas · 3 andares');
    expect(agentsText({ total: 6, working: 2, waiting: 1, idle: 3 })).toBe('6 agentes: 2 trabalhando · 1 esperando · 3 ociosos');
    expect(agentsText({ total: 1, working: 0, waiting: 0, idle: 1 })).toBe('1 agente: 1 ocioso');
    expect(agentsText({ total: 0, working: 0, waiting: 0, idle: 0 })).toBe('Nenhum agente agora');
    expect(tokensText({ day: 182_400, week: 1_204_500 })).toBe('Hoje 182,4 k · 7 dias 1,2 M tokens');
  });

  it('presença: online, offline com "visto há" e nunca respondeu', () => {
    expect(presenceText({ online: true }, NOW)).toBe('online');
    expect(presenceText({ online: false, lastSeenAt: new Date(NOW - 3 * 3_600_000).toISOString() }, NOW)).toBe('offline · visto há 3 h');
    expect(presenceText({ online: false }, NOW)).toBe('nunca respondeu');
    expect(presenceText({ online: false, lastSeenAt: 'lixo' }, NOW)).toBe('nunca respondeu');
  });

  it('chip e id curto', () => {
    expect(onlineLabel(0)).toBe('Ninguém online');
    expect(onlineLabel(1)).toBe('1 online');
    expect(onlineLabel(12)).toBe('12 online');
    expect(shortId('0123456789abcdef')).toBe('012345');
  });

  it('em inglês', () => {
    setLocale('en');
    expect(sizeText({ rooms: 4, floors: 3 })).toBe('4 rooms · 3 floors');
    expect(onlineLabel(0)).toBe('Nobody online');
  });
});

describe('contas', () => {
  it('rótulo com sigla, ferramenta e plano; barras de 5 h e da semana com nível', () => {
    const fetchedAt = Date.parse('2026-12-01T12:00:00.000Z');
    const v = accountView({ id: 'c1', provider: 'claude', short: 'C', plan: 'Max', fiveHour: 42, fiveHourResetsAt: '2026-12-01T14:00:00.000Z', sevenDay: 85, sevenDayResetsAt: '2026-12-04T09:00:00.000Z', status: 'ok' }, fetchedAt, NOW);
    expect(v.label).toBe('C · Claude Code · Max');
    expect(v.bars.map((b) => [b.label, b.pct, b.level])).toEqual([
      ['5 h', 42, 'ok'],
      ['semana', 85, 'crit'],
    ]);
    expect(v.note).toBeNull();
  });

  it('sem números: nota; janela que já reiniciou: desconhecido; ferramenta desconhecida vira Claude Code', () => {
    expect(accountView({ id: 'c2', provider: 'codex', short: 'X', status: 'none' }, NOW, NOW)).toMatchObject({ label: 'X · Codex', bars: [], note: 'sem dados de uso' });
    const renewed = accountView({ id: 'c1', provider: 'claude', fiveHour: 90, fiveHourResetsAt: '2026-12-01T11:00:00.000Z', status: 'stale' }, NOW - 7_200_000, NOW);
    expect(renewed.bars[0]).toMatchObject({ pct: null, reset: 'renovada' });
    expect(renewed.note).toBe('números antigos');
    expect(accountView({ id: 'c3', provider: 'gemini' as never, status: 'ok', fiveHour: 10 }, NOW, NOW).label).toBe('Claude Code');
  });
});

describe('linhas', () => {
  it('par com resumo: escritório, tamanho, agentes, tokens, contas, versão e Visitar', () => {
    const s = samplePeerSummary();
    const v = peerView(peer(s.id, s.name, true, { office: s.office, summary: s, lastSeenAt: s.generatedAt }), NOW);
    expect(v).toMatchObject({
      self: false,
      online: true,
      name: 'Helena',
      office: 'Estúdio Norte',
      status: 'online',
      size: '4 salas · 3 andares',
      agentsText: '6 agentes: 2 trabalhando · 1 esperando · 3 ociosos',
      version: 'v0.1.0',
      canVisit: true,
      error: null,
    });
    expect(v.accounts).toHaveLength(2);
  });

  it('par manual que nunca respondeu: sem resumo nem Visitar; erro só offline', () => {
    const v = peerView({ id: 'manual:10.0.0.9:4849', name: '', office: '', address: '10.0.0.9:4849', sources: ['manual'], online: false, lastError: 'ECONNREFUSED' }, NOW);
    expect(v).toMatchObject({ name: '10.0.0.9:4849', status: 'nunca respondeu', size: null, canVisit: false, error: 'ECONNREFUSED', accounts: [] });
    expect(peerView(peer('ab', 'Ana', true, { lastError: 'timeout' }), NOW).error).toBeNull();
  });

  it('você: endereços da LAN com a porta, sem Visitar', () => {
    const v = selfView(samplePeerSummary({ name: 'Eu' }), status({ addresses: ['192.168.0.10', '10.8.0.2'] }), NOW);
    expect(v).toMatchObject({ self: true, online: true, name: 'Eu', status: 'você', address: '192.168.0.10:4849, 10.8.0.2:4849', canVisit: false });
    expect(selfView(samplePeerSummary(), status({ listening: false }), NOW).online).toBe(false);
  });

  it('ordem: online primeiro, depois por nome sem acento/maiúscula', () => {
    const list = sortPeers([peer('1', 'zeca', true), peer('2', 'Álvaro', false), peer('3', 'beatriz', true), peer('4', 'alice', false)]);
    expect(list.map((p) => p.name)).toEqual(['beatriz', 'zeca', 'alice', 'Álvaro']);
  });
});

describe('networkView e estado', () => {
  it('você no topo, contagens dos colegas', () => {
    const r: NetPeersResponse = { network: status(), self: samplePeerSummary({ name: 'Eu' }), peers: [peer('1', 'Bia', false), peer('2', 'Caio', true)] };
    const v = networkView(r, NOW);
    expect(v.rows.map((x) => x.name)).toEqual(['Eu', 'Caio', 'Bia']);
    expect([v.online, v.total]).toEqual([1, 2]);
    expect(v.status).toBe('Publicando na porta 4849 · descoberta na LAN ligada (UDP 4850)');
    expect(v.warning).toBeNull();
  });

  it('rede desligada, porta que não abriu e descoberta desligada', () => {
    expect(networkStatusText(status({ enabled: false })).status).toMatch(/OFFICECLAUDE_NETWORK=0/);
    const bad = networkStatusText(status({ listening: false, discovery: false, error: 'EADDRINUSE 4849' }));
    expect(bad.status).toBe('Porta 4849 indisponível · descoberta na LAN desligada');
    expect(bad.warning).toBe('Problema na rede: EADDRINUSE 4849');
    expect(networkView({ network: status({ enabled: false }), peers: [] }, NOW).rows).toEqual([]);
  });
});

describe('nível do escritório', () => {
  it('aparece na linha do par quando o resumo traz; fora da faixa, nada', () => {
    const s = samplePeerSummary({ generatedAt: new Date(NOW).toISOString() });
    expect(peerView(peer(s.id, s.name, true, { summary: s }), NOW).level).toBe('Nível 7');
    const { level: _l, ...noLevel } = s;
    expect(peerView(peer(s.id, s.name, true, { summary: noLevel }), NOW).level).toBeNull();
    expect(levelText(0)).toBeNull();
    expect(levelText(51)).toBeNull();
    expect(levelText(2.5)).toBeNull();
    expect(levelText(50)).toBe('Nível 50');
  });
});

describe('aba Online (meshView)', () => {
  const mesh = (extra: Partial<MeshStatus> = {}): MeshStatus => ({
    enabled: true,
    joined: true,
    code: 'OC1-ABC',
    port: 4852,
    listening: true,
    portMap: { state: 'upnp', externalIp: '203.0.113.10' },
    ipv6: false,
    reachable: true,
    neighbors: 2,
    anyReachable: true,
    members: [
      { id: '0123456789abcdef', name: 'Helena', office: 'Estúdio', online: true, level: 7, link: 'direct', reachable: true, lastSeenAt: new Date(NOW - 3_000).toISOString() },
      { id: '2468ace013579bdf', name: '', office: '', online: true, link: 'relay', reachable: false },
      { id: '13579bdf2468ace0', name: 'Júlia', office: 'Casa', online: false, link: 'relay', reachable: false, lastSeenAt: new Date(NOW - 2 * 3_600_000).toISOString() },
    ],
    ...extra,
  });

  it('membros com direto / via repasse, nível e o nome provisório de quem ainda não mandou resumo', () => {
    const v = meshView(mesh(), NOW);
    expect(v.joined).toBe(true);
    expect(v.code).toBe('OC1-ABC');
    expect(v.online).toBe(2);
    expect(v.rows.map((r) => [r.name, r.link, r.level, r.online])).toEqual([
      ['Helena', 'direto', 'Nível 7', true],
      ['Membro 2468ac', 'via repasse', null, true],
      ['Júlia', 'sem conexão', null, false],
    ]);
    expect(v.status).toContain('porta 4852');
    expect(v.status).toContain('2 conexões');
    expect(v.port).toBe('Porta 4852 aberta no roteador por UPnP (IP público 203.0.113.10).');
    expect(v.warning).toBeNull();
  });

  it('aviso honesto: ninguém alcançável', () => {
    const v = meshView(mesh({ reachable: false, anyReachable: false, neighbors: 0, portMap: { state: 'failed', detail: 'no_igd; no_natpmp' } }), NOW);
    expect(v.warning).toContain('abra a porta TCP 4852');
    expect(v.warning).toContain('Tailscale');
    expect(v.port).toContain('não abriu a porta 4852');
  });

  it('fora da rede, desligada e CGNAT', () => {
    expect(meshView(mesh({ joined: false, code: undefined, members: [] }), NOW)).toMatchObject({ joined: false, code: null, rows: [] });
    expect(meshView(mesh({ enabled: false }), NOW)).toMatchObject({ enabled: false, joined: false });
    expect(meshPortText({ state: 'cgnat', externalIp: '100.64.3.2' }, 4852)).toContain('CGNAT');
    expect(meshPortText({ state: 'off' }, 4852)).toBe('');
  });
});
