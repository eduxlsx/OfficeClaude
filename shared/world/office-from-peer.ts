// O escritório de um par da rede como escritório desenhável: transforma os andares do `NetOfficeSummary` que o par
// publica (GET /api/net/office, guardado pelo servidor local em peers.json) num `OfficeSnapshot` que o `Sim` do
// escritório sabe desenhar (a visita, client/src/world/visit/). Só LÊ o que veio do par: nada daqui sai. Puro (sem
// Node nem DOM).
// - Uma sala por andar, na ordem recebida: `id` = id opaco do andar, nome = rótulo traduzido do nome fictício
//   (`floorLabel`), `path` vazio, semente = `hash32(id do andar)`.
// - Um agente por agente do andar, com o id opaco prefixado (`peer:`, também no `parentId` e na conta): os ids da
//   visita nunca se misturam com os do escritório local (a carteira da vida social guarda os `peer:` à parte).
//   Sem tarefas, shells, título nem modelo; a atividade é só o verbo do ao vivo (digitando, gravando...), sem conteúdo; estatísticas zeradas; os tempos são "agora", porque nenhum
//   tempo vem do par. Semente = `hash32(id opaco)`, a mesma da aparência achatada que o par mandou.
// - Contas fictícias, uma por ferramenta ("Claude Code", "Codex"...), sem e-mail, plano nem uso.
// - Par offline (`hidden`): as salas ficam, sem ninguém (a cena apaga as luzes).
// - Só os campos conhecidos são copiados, um a um (nada de espalhar o objeto do par, que pode ser defeituoso ou
//   malicioso): campo a mais não entra no escritório. Peças fora do formato e nomes inválidos são descartados;
//   status, tipo, ferramenta e look desconhecidos (de uma versão mais nova) viram o padrão.
import { PART_KEYS, parseAppearanceParts, parseCharacterName, type AppearanceParts } from '../appearance';
import { hash32 } from '../hash';
import { tr } from '../i18n';
import { NET_LIMITS, type NetAgent, type NetFloor } from '../network/types';
import { PEER_ID_PREFIX } from '../network/routes';
import type { AccountInfo, AgentInfo, AgentStatus, OfficeSnapshot, Provider, RoomInfo } from '../types';
import { activityOfAct, isNetAct, isWorkType, workTypeLabel } from '../network/live';
import { TRAIT_IDS, type TraitId } from './traits';
import { floorLabel } from './floor-labels';

export { PEER_ID_PREFIX };

/** Id opaco do par no escritório da visita: "a_1b2c3d4e" → "peer:a_1b2c3d4e". */
export function peerId(id: string): string {
  return PEER_ID_PREFIX + id;
}

/** É um id da visita (agente, conta) e não do escritório local? */
export function isPeerId(id: string): boolean {
  return id.startsWith(PEER_ID_PREFIX);
}

/** Contas fictícias da visita, uma por ferramenta: só o nome da ferramenta, a letra e a cor (sem e-mail nem uso). */
export const PEER_TOOL_ACCOUNTS: Readonly<Record<Provider, { short: string; name: string; color: string }>> = {
  claude: { short: 'C', name: 'Claude Code', color: '#f08a3c' },
  codex: { short: 'X', name: 'Codex', color: '#a77bf3' },
  opencode: { short: 'O', name: 'OpenCode', color: '#5ab0a0' },
  grok: { short: 'G', name: 'Grok Build', color: '#9aa4b2' },
  external: { short: 'E', name: tr('Externo'), color: '#7f8c99' },
};
const PROVIDERS: readonly Provider[] = ['claude', 'codex', 'opencode', 'grok', 'external'];
/** Status que existem na rede; um que esta versão não conhece vira 'idle' (passeia, sem prometer nada). */
const STATUSES: readonly AgentStatus[] = ['working', 'waiting', 'idle'];

export interface OfficeFromPeerOptions {
  /** Versão do OfficeClaude do par (vai em `meta.version`). */
  version: string;
  /** Par offline: as salas ficam, sem ninguém. */
  hidden?: boolean;
}

/** O `OfficeSnapshot` do escritório de um par (o que a cena da visita publica com `store.pushReplay`). */
export function officeFromPeer(floors: readonly NetFloor[] | unknown, now: number, opts: OfficeFromPeerOptions): OfficeSnapshot {
  const { rooms, agents } = build(floors, !!opts.hidden, now);
  return {
    rev: 1,
    serverTime: now,
    rooms,
    agents,
    accounts: toolAccounts(agents),
    meta: {
      demo: false,
      sources: [],
      startedAt: now,
      version: String(opts.version),
      terminal: false,
      messages: false,
    },
  };
}

/**
 * Aplica um resumo novo do mesmo par ao snapshot da visita: quem continua no mesmo status guarda o `statusSince`
 * (e todos guardam o `startedAt`); o andar que continua guarda a vaga e o `createdAt`, e o andar novo entra depois dos
 * outros. Devolve o MESMO objeto quando nada do escritório mudou (o personagem não "pula").
 */
export function applyPeerUpdate(snapshot: OfficeSnapshot, floors: readonly NetFloor[] | unknown, now: number, hidden = false): OfficeSnapshot {
  const fresh = build(floors, hidden, now);
  const prevRooms = new Map(snapshot.rooms.map((r) => [r.id, r]));
  let nextSlot = snapshot.rooms.reduce((m, r) => Math.max(m, r.slot + 1), 0);
  const rooms = fresh.rooms.map((r) => {
    const prev = prevRooms.get(r.id);
    return prev ? { ...r, name: r.name, slot: prev.slot, createdAt: prev.createdAt } : { ...r, slot: nextSlot++ };
  });
  const prevAgents = new Map(snapshot.agents.map((a) => [a.id, a]));
  const agents = fresh.agents.map((a) => {
    const prev = prevAgents.get(a.id);
    if (!prev) return a;
    const same = prev.status === a.status;
    // a mesma ação continua a mesma atividade (não "recomeça" a cada resumo)
    const act = a.activity && prev.activity?.id === a.activity.id ? { activity: prev.activity, recent: prev.recent } : {};
    return { ...a, ...act, startedAt: prev.startedAt, statusSince: same ? prev.statusSince : now, lastEventAt: same ? prev.lastEventAt : now };
  });
  const accounts = toolAccounts(agents);
  if (sameJson([rooms, agents, accounts], [snapshot.rooms, snapshot.agents, snapshot.accounts])) return snapshot;
  return { ...snapshot, rev: snapshot.rev + 1, serverTime: now, rooms, agents, accounts };
}

// ------------------------------------------------------------------------------------------------- internos

/** Salas (vaga = ordem recebida) e agentes dos andares, com os limites da rede e sem ids repetidos. */
function build(floors: unknown, hidden: boolean, now: number): { rooms: RoomInfo[]; agents: AgentInfo[] } {
  const rooms: RoomInfo[] = [];
  const kept: Array<{ roomId: string; agent: NetAgent }> = [];
  const floorIds = new Set<string>();
  const agentIds = new Set<string>();
  for (const f of Array.isArray(floors) ? (floors as unknown[]) : []) {
    if (rooms.length >= NET_LIMITS.floors) break;
    if (!f || typeof f !== 'object') continue;
    const floor = f as Partial<NetFloor>;
    if (!isId(floor.id) || floorIds.has(floor.id)) continue;
    floorIds.add(floor.id);
    rooms.push({ id: floor.id, name: floorLabel(typeof floor.label === 'string' ? floor.label : ''), path: '', slot: rooms.length, seed: hash32(floor.id), createdAt: now });
    if (hidden || !Array.isArray(floor.agents)) continue;
    let onFloor = 0;
    for (const a of floor.agents as unknown[]) {
      if (onFloor >= NET_LIMITS.agentsPerFloor || kept.length >= NET_LIMITS.agentsTotal) break;
      if (!a || typeof a !== 'object') continue;
      const agent = a as NetAgent;
      if (!isId(agent.id) || agentIds.has(agent.id)) continue;
      agentIds.add(agent.id);
      kept.push({ roomId: floor.id, agent });
      onFloor++;
    }
  }
  const agents = kept.map(({ roomId, agent }) => agentInfo(agent, roomId, now, agentIds));
  return { rooms, agents };
}

function agentInfo(a: NetAgent, roomId: string, now: number, present: ReadonlySet<string>): AgentInfo {
  const id = peerId(a.id);
  const kind = a.kind === 'sub' ? 'sub' : 'main';
  const provider: Provider = (PROVIDERS as readonly string[]).includes(a.provider) ? a.provider : 'claude';
  const status: AgentStatus = (STATUSES as readonly string[]).includes(a.status) ? a.status : 'idle';
  const info: AgentInfo = {
    id,
    kind,
    provider,
    roomId,
    name: parseCharacterName(a.name) ?? tr('Agente'),
    look: a.look === 'f' ? 'f' : 'm',
    role: kind === 'sub' ? tr('Subagente') : tr('Agente principal'),
    sessionId: id,
    account: peerId(provider),
    status,
    recent: [],
    tasks: [],
    startedAt: now,
    lastEventAt: now,
    statusSince: now,
    stats: { toolCalls: 0, tokensIn: 0, tokensOut: 0, subagents: 0 },
    seed: hash32(a.id),
  };
  // o pai só vale se estiver no resumo
  if (kind === 'sub' && isId(a.parentId) && a.parentId !== a.id && present.has(a.parentId)) info.parentId = peerId(a.parentId);
  const parts = partsOf(a.parts);
  if (parts) info.parts = parts;
  // ao vivo: o verbo vira uma atividade sem conteúdo (o personagem anima digitando, gravando...), a função entra no
  // papel, e os traços e o humor reais do colega substituem os da semente
  const work = isWorkType(a.role) ? a.role : undefined;
  if (work) info.role = `${info.role} · ${workTypeLabel(work)}`;
  if (isNetAct(a.act)) {
    info.activity = activityOfAct(a.act, work, now, `${id}:${a.act}`);
    info.recent = [info.activity];
  }
  if (Array.isArray(a.traits)) {
    const traits = [...new Set(a.traits.filter((t): t is TraitId => typeof t === 'string' && (TRAIT_IDS as readonly string[]).includes(t)))].slice(0, 3);
    if (traits.length) info.traits = traits;
  }
  if (typeof a.mood === 'number' && Number.isFinite(a.mood)) info.mood = Math.round(Math.min(100, Math.max(0, a.mood)));
  return info;
}

/** Só as peças conhecidas e no formato (uma peça estranha cai sozinha; as outras ficam); nenhuma = sem `parts`. */
function partsOf(raw: unknown): AppearanceParts | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const src = raw as Record<string, unknown>;
  const out: AppearanceParts = {};
  for (const k of PART_KEYS) {
    if (!Object.prototype.hasOwnProperty.call(src, k)) continue;
    const one = parseAppearanceParts({ [k]: src[k] });
    if (one) Object.assign(out, one);
  }
  return Object.keys(out).length ? out : undefined;
}

/** Uma conta fictícia por ferramenta (Claude Code sempre; as outras só com agente), na mesma ordem. */
function toolAccounts(agents: readonly AgentInfo[]): AccountInfo[] {
  return PROVIDERS.filter((p) => p === 'claude' || agents.some((a) => a.provider === p)).map((p) => ({
    id: peerId(p),
    provider: p,
    short: PEER_TOOL_ACCOUNTS[p].short,
    name: PEER_TOOL_ACCOUNTS[p].name,
    color: PEER_TOOL_ACCOUNTS[p].color,
    configDir: '',
    sessions: agents.filter((a) => a.kind === 'main' && a.provider === p).length,
    usageStatus: 'disabled' as const,
  }));
}

function isId(v: unknown): v is string {
  return typeof v === 'string' && v.length > 0 && v.length <= 64;
}

function sameJson(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}
