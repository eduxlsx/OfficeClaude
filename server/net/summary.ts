// O resumo que esta máquina publica na porta de rede (GET /api/net/office): projeção PURA, campo a campo (whitelist),
// do OfficeSnapshot. Dados reais desta máquina, nada inventado nem inflado. NUNCA saem: caminhos, nomes de pasta/sala,
// títulos de sessão, prompts, o conteúdo das atividades, tarefas, e-mails, organização, configDir e ids locais de
// sala/agente/conta. Os testes (summary.test.ts) conferem a lista exata de chaves e um canário.
//
// - Salas e agentes do modo demonstração ("demo:") ficam de fora; só agentes main/sub com status working, waiting,
//   idle ou shell (shell sai como idle). done/offline não contam.
// - Um andar = uma sala com agentes; os ids são opacos (ids.ts) e o rótulo é um nome fictício de
//   shared/world/floor-names.ts (sorteado pelo id opaco, sem repetir no resumo).
// - Nome do personagem: o atual (sorteado ou editado, decisão do usuário); aparência achatada
//   (shared/world/appearance-flat.ts), que já aplica as peças escolhidas pelo usuário, sem levar a semente.
// - Ao vivo: só o verbo do que está fazendo (digitando, gravando...), o tipo de trabalho, os traços e o humor; nunca
//   o texto, o arquivo nem o comando da atividade.
// - Contas: só rótulo opaco ("c1"...), ferramenta, sigla, plano e o uso de 5h/semanal.
// - Limites de NET_LIMITS (andares, agentes por andar, agentes no total, contas e bytes do JSON).
import type { AppearanceParts } from '../../shared/appearance';
import { hash32 } from '../../shared/hash';
import { parseCharacterName } from '../../shared/appearance';
import { NAME_POOL, pickName } from '../../shared/names';
import { netActOf } from '../../shared/network/live';
import { workTypeOf } from '../../shared/worktype';
import { traitsFor } from '../../shared/world/persona-traits';
import { NET_APP, NET_LEVEL, NET_LIMITS, NET_PROTOCOL_VERSION } from '../../shared/network/types';
import type { NetAccountUsage, NetAgent, NetAgentCounts, NetAgentStatus, NetFloor, NetOfficeSummary, NetPing, NetProvider } from '../../shared/network/types';
import { isDemoId } from '../../shared/timeline';
import type { AccountInfo, AgentInfo, OfficeSnapshot, UsageWindow } from '../../shared/types';
import { flattenAppearance } from '../../shared/world/appearance-flat';
import { FLOOR_NAME_IDS } from '../../shared/world/floor-names';
import type { NetIdSource } from './ids';

/** O que o resumo recebe. Do snapshot só o que é lido campo a campo abaixo. */
export interface NetSummaryInput {
  snapshot: Pick<OfficeSnapshot, 'rooms' | 'agents' | 'accounts'>;
  identity: { id: string; name: string; office: string };
  /** Versão do OfficeClaude (package.json). */
  version: string;
  /** Tokens de agentes reais (tokens.ts). */
  tokens: { day: number; week: number };
  /** Nível real do escritório (progressão local); fora de NET_LEVEL ou ausente = o campo não sai. */
  level?: number;
}

const PROVIDERS: readonly NetProvider[] = ['claude', 'codex', 'opencode', 'grok', 'external'];
const providerOf = (p: string | undefined): NetProvider => (p && (PROVIDERS as readonly string[]).includes(p) ? (p as NetProvider) : 'claude');

/** Status que aparecem na rede ('shell' vira 'idle'); undefined = o agente não sai. */
export function netStatus(s: string): NetAgentStatus | undefined {
  if (s === 'working' || s === 'waiting' || s === 'idle') return s;
  if (s === 'shell') return 'idle';
  return undefined;
}

const encoder = new TextEncoder();

/** Bytes do JSON (UTF-8), o que o par mede ao receber. */
export function summaryBytes(s: NetOfficeSummary): number {
  return encoder.encode(JSON.stringify(s)).length;
}

const OTHER_LOOK: Record<'f' | 'm', ReadonlySet<string>> = {
  f: new Set(NAME_POOL.filter((p) => p.look === 'm').map((p) => p.name)),
  m: new Set(NAME_POOL.filter((p) => p.look === 'f').map((p) => p.name)),
};

interface Candidate {
  a: AgentInfo;
  id: string;
  status: NetAgentStatus;
}

interface FloorCandidate {
  id: string;
  agents: Candidate[];
}

const byId = <T extends { id: string }>(x: T, y: T) => (x.id < y.id ? -1 : x.id > y.id ? 1 : 0);

/** Percentual 0..100 com uma casa decimal, ou undefined. */
function pct(v: unknown): number | undefined {
  if (typeof v !== 'number' || !Number.isFinite(v)) return undefined;
  return Math.round(Math.min(100, Math.max(0, v)) * 10) / 10;
}

function isoOf(ms: unknown): string | undefined {
  return typeof ms === 'number' && Number.isFinite(ms) && ms > 0 ? new Date(ms).toISOString() : undefined;
}

/** Texto curto vindo do próprio escritório (sigla, plano): só imprimível e cortado. */
function shortText(v: unknown, max: number): string | undefined {
  if (typeof v !== 'string') return undefined;
  const t = v.replace(/[\u0000-\u001f\u007f-\u009f]/g, '').trim();
  return t ? [...t].slice(0, max).join('') : undefined;
}

/** As janelas de 5 h e semanal de uma conta (Codex: pelos medidores `windows` quando não há fiveHour/sevenDay). */
function windowsOf(a: AccountInfo): { five?: UsageWindow; week?: UsageWindow } {
  const u = a.usage;
  if (!u || u.noQuota) return {};
  let five = u.fiveHour;
  let week = u.sevenDay;
  for (const w of u.windows ?? []) {
    const win: UsageWindow = { utilization: w.usedPercent, ...(typeof w.resetsAt === 'number' ? { resetsAt: w.resetsAt } : {}) };
    if (!five && w.windowMinutes === 300) five = win;
    if (!week && w.windowMinutes === 10_080) week = win;
  }
  return { five, week };
}

function toAccount(a: AccountInfo, index: number): NetAccountUsage {
  const out: NetAccountUsage = { id: `c${index + 1}`, provider: providerOf(a.provider), status: a.usageStatus === 'ok' ? 'ok' : a.usageStatus === 'stale' ? 'stale' : 'none' };
  const short = shortText(a.short, 3);
  if (short) out.short = short;
  const plan = shortText(a.plan, 24);
  if (plan) out.plan = plan;
  const { five, week } = windowsOf(a);
  const f = pct(five?.utilization);
  if (f !== undefined) {
    out.fiveHour = f;
    const r = isoOf(five?.resetsAt);
    if (r) out.fiveHourResetsAt = r;
  }
  const w = pct(week?.utilization);
  if (w !== undefined) {
    out.sevenDay = w;
    const r = isoOf(week?.resetsAt);
    if (r) out.sevenDayResetsAt = r;
  }
  return out;
}

/** Rótulo fictício de cada andar, sorteado pelo id opaco, sem repetir enquanto houver nomes livres. */
function floorLabels(ids: readonly string[]): Map<string, string> {
  const out = new Map<string, string>();
  const used = new Set<string>();
  const n = FLOOR_NAME_IDS.length;
  for (const id of ids) {
    const start = hash32(id) % n;
    let label: string = FLOOR_NAME_IDS[start];
    for (let i = 0; i < n; i++) {
      const cand = FLOOR_NAME_IDS[(start + i) % n];
      if (!used.has(cand)) {
        label = cand;
        break;
      }
    }
    used.add(label);
    out.set(id, label);
  }
  return out;
}

/**
 * Nome de cada agente: o nome atual (sorteado ou editado, decisão do usuário); fora do formato ou repetido no resumo,
 * pickName(id opaco) do mesmo look.
 */
function assignNames(cands: readonly Candidate[]): Map<string, string> {
  const names = new Map<string, string>();
  const used = new Set<string>();
  for (const c of cands) {
    const look = c.a.look === 'f' ? 'f' : 'm';
    const current = parseCharacterName(c.a.name);
    const name = current && !used.has(current) ? current : pickName(c.id, new Set([...used, ...OTHER_LOOK[look]])).name;
    names.set(c.id, name);
    used.add(name);
  }
  return names;
}

/**
 * Monta o resumo. `ids` dá os ids opacos (ids.ts; chame `sweep()` depois). Pura: mesma entrada e mesmos ids, mesmo
 * resultado.
 */
export function projectNetSummary(input: NetSummaryInput, ids: NetIdSource, now: number): NetOfficeSummary {
  const snap = input.snapshot;
  const roomIds: string[] = [];
  for (const r of snap.rooms) if (!isDemoId(r.id) && !roomIds.includes(r.id)) roomIds.push(r.id);
  const rooms = new Set(roomIds);

  const counts: NetAgentCounts = { total: 0, working: 0, waiting: 0, idle: 0 };
  const byRoom = new Map<string, Candidate[]>();
  for (const a of snap.agents) {
    if (isDemoId(a.id) || isDemoId(a.roomId) || !rooms.has(a.roomId)) continue;
    if (a.kind !== 'main' && a.kind !== 'sub') continue;
    const status = netStatus(a.status);
    if (!status) continue;
    counts.total++;
    counts[status]++;
    const c: Candidate = { a, id: ids.agentId(a.id), status };
    const list = byRoom.get(a.roomId);
    if (list) list.push(c);
    else byRoom.set(a.roomId, [c]);
  }

  // Andares e agentes ordenados pelo id opaco (aleatório): principais antes dos subagentes, para um corte pelos
  // limites levar os subagentes primeiro.
  const floors: FloorCandidate[] = [];
  for (const roomId of roomIds) {
    const list = byRoom.get(roomId);
    if (!list?.length) continue;
    const mains = list.filter((c) => c.a.kind === 'main').sort(byId);
    const subs = list.filter((c) => c.a.kind === 'sub').sort(byId);
    floors.push({ id: ids.floorId(roomId), agents: [...mains, ...subs] });
  }
  floors.sort(byId);
  const totalFloors = floors.length;

  const kept: FloorCandidate[] = [];
  let budget: number = NET_LIMITS.agentsTotal;
  for (const f of floors.slice(0, NET_LIMITS.floors)) {
    if (budget <= 0) break;
    const agents = f.agents.slice(0, Math.min(NET_LIMITS.agentsPerFloor, budget));
    budget -= agents.length;
    kept.push({ id: f.id, agents });
  }

  const accounts = snap.accounts
    .filter((a) => !isDemoId(a.id))
    .slice(0, NET_LIMITS.accounts)
    .map(toAccount);

  const lv = input.level;
  const level = typeof lv === 'number' && Number.isInteger(lv) && lv >= NET_LEVEL.min && lv <= NET_LEVEL.max ? lv : undefined;

  const build = (): NetOfficeSummary => {
    const all = kept.flatMap((f) => f.agents);
    const names = assignNames(all);
    const labels = floorLabels(kept.map((f) => f.id));
    const opaqueOf = new Map(all.map((c) => [c.a.id, c.id]));
    return {
      app: NET_APP,
      v: NET_PROTOCOL_VERSION,
      id: input.identity.id,
      name: input.identity.name,
      office: input.identity.office,
      version: input.version,
      generatedAt: new Date(now).toISOString(),
      size: { rooms: roomIds.length, floors: totalFloors },
      agents: { ...counts },
      tokens: { day: nonNegative(input.tokens.day), week: nonNegative(input.tokens.week) },
      accounts: accounts.map((a) => ({ ...a })),
      floors: kept.map((f): NetFloor => ({ id: f.id, label: labels.get(f.id)!, agents: f.agents.map((c) => toNetAgent(c, opaqueOf, names.get(c.id)!)) })),
      ...(level !== undefined ? { level } : {}),
    };
  };

  let summary = build();
  // Acima do limite de bytes: tira agentes do fim (subagentes do último andar primeiro) até caber. As contagens e o
  // tamanho do escritório continuam os reais; só a lista para a visita encurta.
  while (summaryBytes(summary) > NET_LIMITS.summaryBytes && kept.length) {
    const last = kept[kept.length - 1];
    last.agents.pop();
    if (!last.agents.length) kept.pop();
    summary = build();
  }
  return summary;
}

function nonNegative(n: number): number {
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
}

function toNetAgent(c: Candidate, opaqueOf: ReadonlyMap<string, string>, name: string): NetAgent {
  const a = c.a;
  const parent = a.kind === 'sub' && a.parentId ? opaqueOf.get(a.parentId) : undefined;
  const look = a.look === 'f' ? 'f' : 'm';
  const parts: AppearanceParts = flattenAppearance(a.seed, a.parts, look);
  // função: o tipo de trabalho da atividade atual ou da mais recente que diz algo (só o tipo, nunca o conteúdo)
  const role = (a.activity && workTypeOf(a.activity)) || [...(a.recent ?? [])].reverse().map((x) => workTypeOf(x)).find(Boolean);
  return {
    id: c.id,
    kind: a.kind,
    ...(parent ? { parentId: parent } : {}),
    provider: providerOf(a.provider),
    status: c.status,
    look,
    name,
    parts,
    act: netActOf(a.status, a.activity),
    ...(role ? { role } : {}),
    traits: traitsFor(a.seed),
    ...(typeof a.mood === 'number' && Number.isFinite(a.mood) ? { mood: Math.round(Math.min(100, Math.max(0, a.mood))) } : {}),
  };
}

/** GET /api/net/ping: só quem é. */
export function netPing(identity: { id: string; name: string; office: string }, version: string): NetPing {
  return { app: NET_APP, v: NET_PROTOCOL_VERSION, id: identity.id, name: identity.name, office: identity.office, version };
}
