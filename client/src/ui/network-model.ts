// O que o painel "Rede" mostra, sem DOM (testável): uma linha por máquina (você no topo, depois os colegas, online
// primeiro), com escritório, salas e andares, agentes, tokens, uso 5h/semanal por conta e versão. Tudo sai do que o
// servidor local devolve em GET /api/net/peers (o resumo de cada par, validado pelo servidor e guardado em
// peers.json). Os textos que vieram de um par (nome, escritório) são só texto: o painel os põe com textContent.
import type { MeshLink, MeshPortStatus, MeshStatus } from '../../../shared/network/mesh';
import type { NetAccountUsage, NetOfficeSummary, NetPeer, NetPeersResponse, NetStatus } from '../../../shared/network/types';
import { tr } from '../../../shared/i18n';
import { PEER_TOOL_ACCOUNTS } from '../../../shared/world/office-from-peer';
import { FIVE_HOURS_MS, formatInt, formatTokens, relativeTime, usageLevel, usageWindowView, WEEK_MS, type UsageLevel } from './format';

export interface UsageBarView {
  /** "5 h" ou "semana". */
  label: string;
  /** 0–100; null = renovada depois da leitura (desconhecido). */
  pct: number | null;
  level: UsageLevel;
  /** "1 h 29 min", "amanhã, 13:49" ou "renovada". */
  reset: string;
  summary: string;
}

export interface AccountView {
  id: string;
  /** "C · Claude Code · Max". */
  label: string;
  bars: UsageBarView[];
  /** Sem números (tap não instalado) ou antigos. */
  note: string | null;
}

export interface PeerView {
  /** NetIdentity.id do par (ou "manual:host:porta"). */
  id: string;
  self: boolean;
  online: boolean;
  name: string;
  office: string;
  /** "online", "offline · visto há 3 h", "nunca respondeu". */
  status: string;
  /** "host:porta" (o próprio: os endereços da LAN). */
  address: string;
  /** "4 salas · 3 andares"; null sem resumo. */
  size: string | null;
  agents: { total: number; working: number; waiting: number; idle: number } | null;
  /** "6 agentes: 2 trabalhando · 1 esperando · 3 ociosos". */
  agentsText: string | null;
  /** "Hoje 182,4 k · 7 dias 1,2 M tokens". */
  tokensText: string | null;
  accounts: AccountView[];
  /** "v0.1.0". */
  version: string | null;
  /** "Nível 7"; null sem nível no resumo. */
  level: string | null;
  /** Erro curto da última consulta (só offline). */
  error: string | null;
  /** Há andares para desenhar (o resumo guardado). */
  canVisit: boolean;
}

/** "1 sala"/"3 salas" · "1 andar"/"2 andares". */
export function sizeText(size: NetOfficeSummary['size']): string {
  const rooms = size.rooms === 1 ? tr('1 sala') : tr('{0} salas', [formatInt(size.rooms)]);
  const floors = size.floors === 1 ? tr('1 andar') : tr('{0} andares', [formatInt(size.floors)]);
  return `${rooms} · ${floors}`;
}

/** "6 agentes: 2 trabalhando · 1 esperando · 3 ociosos" (sem as partes zeradas); "Nenhum agente agora". */
export function agentsText(a: NetOfficeSummary['agents']): string {
  if (a.total <= 0) return tr('Nenhum agente agora');
  const head = a.total === 1 ? tr('1 agente') : tr('{0} agentes', [formatInt(a.total)]);
  const parts: string[] = [];
  if (a.working > 0) parts.push(tr('{0} trabalhando', [formatInt(a.working)]));
  if (a.waiting > 0) parts.push(tr('{0} esperando', [formatInt(a.waiting)]));
  if (a.idle > 0) parts.push(a.idle === 1 ? tr('1 ocioso') : tr('{0} ociosos', [formatInt(a.idle)]));
  return parts.length ? `${head}: ${parts.join(' · ')}` : head;
}

export function tokensText(t: NetOfficeSummary['tokens']): string {
  return tr('Hoje {0} · 7 dias {1} tokens', [formatTokens(t.day), formatTokens(t.week)]);
}

function iso(s: string | undefined): number | undefined {
  if (!s) return undefined;
  const t = Date.parse(s);
  return Number.isFinite(t) ? t : undefined;
}

function bar(label: string, pct: number | undefined, resetsAt: string | undefined, fetchedAt: number, now: number, windowMs: number): UsageBarView | null {
  if (pct === undefined || !Number.isFinite(pct)) return null;
  const v = usageWindowView({ utilization: pct, resetsAt: iso(resetsAt) }, fetchedAt, now, windowMs);
  if (!v) return null;
  return { label, pct: v.pct, level: usageLevel(v.pct ?? 0), reset: v.reset, summary: `${label}: ${v.summary}` };
}

/** Uma conta do resumo: rótulo (sigla, ferramenta, plano) e as barras de 5 h e da semana. */
export function accountView(a: NetAccountUsage, fetchedAt: number, now: number): AccountView {
  const tool = PEER_TOOL_ACCOUNTS[a.provider]?.name ?? PEER_TOOL_ACCOUNTS.claude.name;
  const label = [a.short, tool, a.plan].filter((x): x is string => typeof x === 'string' && x.length > 0).join(' · ');
  const bars = [bar(tr('5 h'), a.fiveHour, a.fiveHourResetsAt, fetchedAt, now, FIVE_HOURS_MS), bar(tr('semana'), a.sevenDay, a.sevenDayResetsAt, fetchedAt, now, WEEK_MS)].filter(
    (b): b is UsageBarView => !!b,
  );
  const note = a.status === 'none' || !bars.length ? tr('sem dados de uso') : a.status === 'stale' ? tr('números antigos') : null;
  return { id: a.id, label, bars, note };
}

/** "Nível 7"; null fora de 1..50 ou ausente. */
export function levelText(level: unknown): string | null {
  return typeof level === 'number' && Number.isInteger(level) && level >= 1 && level <= 50 ? tr('Nível {0}', [level]) : null;
}

function fromSummary(s: NetOfficeSummary | undefined, now: number): Pick<PeerView, 'size' | 'agents' | 'agentsText' | 'tokensText' | 'accounts' | 'version' | 'level' | 'canVisit'> {
  if (!s) return { size: null, agents: null, agentsText: null, tokensText: null, accounts: [], version: null, level: null, canVisit: false };
  const fetchedAt = iso(s.generatedAt) ?? now;
  return {
    size: sizeText(s.size),
    agents: { ...s.agents },
    agentsText: agentsText(s.agents),
    tokensText: tokensText(s.tokens),
    accounts: (Array.isArray(s.accounts) ? s.accounts : []).map((a) => accountView(a, fetchedAt, now)),
    version: s.version ? `v${s.version}` : null,
    level: levelText(s.level),
    canVisit: Array.isArray(s.floors) && s.floors.length > 0,
  };
}

/** Texto de presença: "online", "offline · visto há 3 h" ou "nunca respondeu". */
export function presenceText(peer: Pick<NetPeer, 'online' | 'lastSeenAt'>, now: number): string {
  if (peer.online) return tr('online');
  const seen = iso(peer.lastSeenAt);
  return seen === undefined ? tr('nunca respondeu') : tr('offline · visto {0}', [relativeTime(seen, now)]);
}

/** Uma linha de colega. */
export function peerView(peer: NetPeer, now: number): PeerView {
  return {
    id: peer.id,
    self: false,
    online: peer.online,
    name: peer.name || peer.summary?.name || peer.address,
    office: peer.office || peer.summary?.office || '',
    status: presenceText(peer, now),
    address: peer.address,
    error: peer.online ? null : (peer.lastError ?? null),
    ...fromSummary(peer.summary, now),
  };
}

/** A linha de "você", a partir do resumo que esta máquina publica. */
export function selfView(self: NetOfficeSummary, network: NetStatus, now: number): PeerView {
  return {
    id: self.id,
    self: true,
    online: network.enabled && network.listening,
    name: self.name,
    office: self.office,
    status: tr('você'),
    address: network.addresses.map((a) => `${a}:${network.port}`).join(', '),
    error: null,
    ...fromSummary(self, now),
    canVisit: false,
  };
}

/** Online primeiro, depois por nome (sem diferenciar maiúsculas e acentos), depois pelo id. */
export function sortPeers(peers: readonly NetPeer[]): NetPeer[] {
  const key = (p: NetPeer) => (p.name || p.address).toLocaleLowerCase();
  return [...peers].sort((a, b) => Number(b.online) - Number(a.online) || key(a).localeCompare(key(b), undefined, { sensitivity: 'base' }) || a.id.localeCompare(b.id));
}

export interface NetworkView {
  /** "Rede ligada · porta 4849 · descoberta na LAN ligada" ou o motivo de estar desligada. */
  status: string;
  /** Problema a destacar (bind que falhou). */
  warning: string | null;
  rows: PeerView[];
  online: number;
  total: number;
}

/** O estado da rede numa frase. */
export function networkStatusText(n: NetStatus): { status: string; warning: string | null } {
  if (!n.enabled) return { status: tr('Rede desligada (OFFICECLAUDE_NETWORK=0): este computador não aparece para os colegas e não procura ninguém.'), warning: null };
  const parts = [n.listening ? tr('Publicando na porta {0}', [n.port]) : tr('Porta {0} indisponível', [n.port])];
  parts.push(n.discovery ? tr('descoberta na LAN ligada (UDP {0})', [n.discoveryPort]) : tr('descoberta na LAN desligada'));
  return { status: parts.join(' · '), warning: n.error ? tr('Problema na rede: {0}', [n.error]) : null };
}

/** Tudo o que o painel desenha. */
export function networkView(r: NetPeersResponse, now: number): NetworkView {
  const peers = sortPeers(r.peers);
  const rows = [...(r.self ? [selfView(r.self, r.network, now)] : []), ...peers.map((p) => peerView(p, now))];
  const online = peers.filter((p) => p.online).length;
  return { ...networkStatusText(r.network), rows, online, total: peers.length };
}

/** "Ninguém online", "1 online", "3 online". */
export function onlineLabel(n: number): string {
  if (n <= 0) return tr('Ninguém online');
  return n === 1 ? tr('1 online') : tr('{0} online', [formatInt(n)]);
}

/** Id curto para mostrar (os 6 primeiros caracteres). */
export function shortId(id: string): string {
  return id.slice(0, 6);
}

// ---------------------------------------------------------------------------------------------------------------
// Aba Online (rede online própria, GET /api/net/mesh)
// ---------------------------------------------------------------------------------------------------------------

export interface MeshMemberRow {
  id: string;
  /** Nome do último resumo; sem resumo ainda, "Membro 0123ab". */
  name: string;
  office: string;
  online: boolean;
  /** "online" ou "offline · visto há 3 h". */
  status: string;
  /** "direto", "via repasse" ou "sem conexão". */
  link: string;
  level: string | null;
  reachable: boolean;
}

export interface MeshView {
  enabled: boolean;
  joined: boolean;
  /** "Rede online ligada · porta 4852 · 2 conexões". */
  status: string;
  /** Como ficou a porta no roteador. */
  port: string;
  /** Aviso honesto (ninguém alcançável, porta com problema); null sem nada a dizer. */
  warning: string | null;
  code: string | null;
  rows: MeshMemberRow[];
  online: number;
  total: number;
}

export function meshLinkText(link: MeshLink): string {
  if (link === 'direct') return tr('direto');
  if (link === 'relay') return tr('via repasse');
  return tr('sem conexão');
}

/** Estado da porta no roteador numa frase. */
export function meshPortText(p: MeshPortStatus, port: number): string {
  switch (p.state) {
    case 'upnp':
      return p.externalIp ? tr('Porta {0} aberta no roteador por UPnP (IP público {1}).', [port, p.externalIp]) : tr('Porta {0} aberta no roteador por UPnP.', [port]);
    case 'natpmp':
      return p.externalIp ? tr('Porta {0} aberta no roteador por NAT-PMP (IP público {1}).', [port, p.externalIp]) : tr('Porta {0} aberta no roteador por NAT-PMP.', [port]);
    case 'cgnat':
      return tr('O roteador abriu a porta {0}, mas o provedor usa CGNAT (IP {1}): ela não chega à internet.', [port, p.externalIp ?? '?']);
    case 'pending':
      return tr('Pedindo ao roteador para abrir a porta {0} (UPnP, NAT-PMP)…', [port]);
    case 'failed':
      return p.detail === 'disabled'
        ? tr('Pedido de porta ao roteador desligado (OFFICECLAUDE_MESH_UPNP=0).')
        : tr('O roteador não abriu a porta {0} (UPnP e NAT-PMP desligados ou indisponíveis).', [port]);
    default:
      return '';
  }
}

/** Tudo o que a aba Online desenha. */
export function meshView(st: MeshStatus, now: number): MeshView {
  if (!st.enabled) {
    return {
      enabled: false,
      joined: false,
      status: tr('Rede online desligada (OFFICECLAUDE_MESH_PORT=0 ou OFFICECLAUDE_NETWORK=0).'),
      port: '',
      warning: null,
      code: null,
      rows: [],
      online: 0,
      total: 0,
    };
  }
  const rows: MeshMemberRow[] = st.members.map((m) => ({
    id: m.id,
    name: m.name || tr('Membro {0}', [shortId(m.id)]),
    office: m.office,
    online: m.online,
    status: presenceText({ online: m.online, lastSeenAt: m.lastSeenAt }, now),
    link: meshLinkText(m.online ? m.link : 'none'),
    level: levelText(m.level),
    reachable: m.reachable,
  }));
  const online = rows.filter((r) => r.online).length;
  if (!st.joined) {
    return { enabled: true, joined: false, status: tr('Fora de qualquer rede online. Crie uma rede ou entre com o código de um colega.'), port: '', warning: st.error ? tr('Problema na rede online: {0}', [st.error]) : null, code: null, rows: [], online: 0, total: 0 };
  }
  const parts = [st.listening ? tr('Rede online ligada · porta {0}', [st.port]) : tr('Porta {0} indisponível', [st.port])];
  parts.push(st.neighbors === 1 ? tr('1 conexão') : tr('{0} conexões', [st.neighbors]));
  if (st.reachable) parts.push(tr('alcançável pela internet'));
  if (st.ipv6) parts.push(tr('IPv6 anunciado'));
  let warning: string | null = null;
  if (st.error) warning = tr('Problema na rede online: {0}', [st.error]);
  else if (!st.anyReachable)
    warning = tr(
      'Ninguém desta rede online é alcançável pela internet agora, e sem isso não há como se conectar sem um terceiro. Para resolver: abra a porta TCP {0} no roteador (ou ligue o UPnP), use uma VPN como o Tailscale, ou peça a um membro com IP público para entrar.',
      [st.port],
    );
  else if (!st.reachable && st.neighbors === 0 && rows.length > 0) warning = tr('Este computador não é alcançável de fora e ainda não conectou a nenhum membro; tentando de novo a cada 15 s.');
  return { enabled: true, joined: true, status: parts.join(' · '), port: meshPortText(st.portMap, st.port), warning, code: st.code ?? null, rows, online, total: rows.length };
}
