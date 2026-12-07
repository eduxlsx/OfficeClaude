// Validação estrita do que chega de outra máquina da rede (anúncio UDP e resumo GET /api/net/office). Um par pode ser
// defeituoso ou malicioso: tudo é conferido por tipo e limite (NET_LIMITS) e COPIADO campo a campo; campos extras
// são descartados e qualquer coisa fora do formato derruba o pacote inteiro (null). Textos passam por
// parseIdentityName/parseCharacterName (sem controles nem marcas de direção); a página ainda os mostra só como texto.
import { isNetAct, isWorkType } from '../../shared/network/live';
import { TRAIT_IDS, type TraitId } from '../../shared/world/traits';
import { parseAppearanceParts, parseCharacterName } from '../../shared/appearance';
import { isIdentityId, parseIdentityName } from '../../shared/network/identity';
import { NET_APP, NET_LEVEL, NET_LIMITS, NET_PROTOCOL_VERSION } from '../../shared/network/types';
import type {
  NetAccountUsage,
  NetAgent,
  NetAgentCounts,
  NetAgentStatus,
  NetAnnounce,
  NetFloor,
  NetOfficeSummary,
  NetProvider,
} from '../../shared/network/types';
import { FLOOR_NAME_IDS } from '../../shared/world/floor-names';

type Rec = Record<string, unknown>;

const rec = (v: unknown): Rec | undefined => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Rec) : undefined);
const COUNT_MAX = 1_000_000;
const TOKENS_MAX = 1e15;
const isCount = (v: unknown, max = COUNT_MAX): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= max;
const isPort = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v > 0 && v < 65536;
const STATUSES: readonly NetAgentStatus[] = ['working', 'waiting', 'idle'];
const PROVIDERS: readonly NetProvider[] = ['claude', 'codex', 'opencode', 'grok', 'external'];
const FLOOR_ID = /^f_[0-9a-f]{10}$/;
const AGENT_ID = /^a_[0-9a-f]{8}$/;
const ACCOUNT_ID = /^c[0-9]{1,2}$/;
const VERSION = /^[0-9A-Za-z.+-]{1,32}$/;
const ISO_MAX = 40;

function iso(v: unknown): string | undefined {
  return typeof v === 'string' && v.length <= ISO_MAX && !Number.isNaN(Date.parse(v)) ? v : undefined;
}

/** Texto curto de um par (sigla, plano): imprimível e no tamanho. */
function smallText(v: unknown, max: number): string | undefined {
  if (typeof v !== 'string') return undefined;
  const t = v.normalize('NFC').trim();
  if (!t || [...t].length > max || /[\p{Cc}\u2028\u2029\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/u.test(t)) return undefined;
  return t;
}

function pct(v: unknown): number | undefined {
  return typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 100 ? v : undefined;
}

/** Anúncio UDP (Buffer cru do datagrama). null = ignorar. */
export function parseNetAnnounce(raw: Buffer | string): NetAnnounce | null {
  const size = typeof raw === 'string' ? Buffer.byteLength(raw) : raw.length;
  if (size === 0 || size > NET_LIMITS.announceBytes) return null;
  let j: unknown;
  try {
    j = JSON.parse(typeof raw === 'string' ? raw : raw.toString('utf8'));
  } catch {
    return null;
  }
  const r = rec(j);
  if (!r || r.app !== NET_APP || r.v !== NET_PROTOCOL_VERSION || !isIdentityId(r.id) || !isPort(r.port)) return null;
  const name = parseIdentityName(r.name);
  const office = parseIdentityName(r.office);
  if (!name || !office) return null;
  if (r.bye !== undefined && r.bye !== true) return null;
  return { app: NET_APP, v: NET_PROTOCOL_VERSION, id: r.id, name, office, port: r.port, ...(r.bye === true ? { bye: true as const } : {}) };
}

function parseAgent(raw: unknown): NetAgent | null {
  const r = rec(raw);
  if (!r || typeof r.id !== 'string' || !AGENT_ID.test(r.id)) return null;
  if (r.kind !== 'main' && r.kind !== 'sub') return null;
  if (!STATUSES.includes(r.status as NetAgentStatus)) return null;
  if (r.look !== 'f' && r.look !== 'm') return null;
  const name = parseCharacterName(r.name);
  const parts = parseAppearanceParts(r.parts);
  if (!name || !parts) return null;
  // Ferramenta desconhecida (par mais novo) vira 'claude'; o resto do agente vale.
  const provider: NetProvider = PROVIDERS.includes(r.provider as NetProvider) ? (r.provider as NetProvider) : 'claude';
  const out: NetAgent = { id: r.id, kind: r.kind, provider, status: r.status as NetAgentStatus, look: r.look, name, parts };
  if (r.kind === 'sub' && typeof r.parentId === 'string' && AGENT_ID.test(r.parentId)) out.parentId = r.parentId;
  // ao vivo (opcionais): valor fora do formato só cai, o agente continua
  if (isNetAct(r.act)) out.act = r.act;
  if (isWorkType(r.role)) out.role = r.role;
  if (Array.isArray(r.traits) && r.traits.length <= 4) {
    const traits = [...new Set(r.traits.filter((t): t is TraitId => typeof t === 'string' && (TRAIT_IDS as readonly string[]).includes(t)))];
    if (traits.length) out.traits = traits;
  }
  if (typeof r.mood === 'number' && Number.isInteger(r.mood) && r.mood >= 0 && r.mood <= 100) out.mood = r.mood;
  return out;
}

function parseFloor(raw: unknown): NetFloor | null {
  const r = rec(raw);
  if (!r || typeof r.id !== 'string' || !FLOOR_ID.test(r.id)) return null;
  if (typeof r.label !== 'string' || !(FLOOR_NAME_IDS as readonly string[]).includes(r.label)) return null;
  if (!Array.isArray(r.agents) || r.agents.length > NET_LIMITS.agentsPerFloor) return null;
  const agents: NetAgent[] = [];
  for (const a of r.agents) {
    const agent = parseAgent(a);
    if (!agent) return null;
    agents.push(agent);
  }
  return { id: r.id, label: r.label, agents };
}

function parseAccount(raw: unknown): NetAccountUsage | null {
  const r = rec(raw);
  if (!r || typeof r.id !== 'string' || !ACCOUNT_ID.test(r.id)) return null;
  if (r.status !== 'ok' && r.status !== 'stale' && r.status !== 'none') return null;
  const provider: NetProvider = PROVIDERS.includes(r.provider as NetProvider) ? (r.provider as NetProvider) : 'claude';
  // Percentual presente e fora de 0..100 = conta (e resumo) recusada.
  if ((r.fiveHour !== undefined && pct(r.fiveHour) === undefined) || (r.sevenDay !== undefined && pct(r.sevenDay) === undefined)) return null;
  const out: NetAccountUsage = { id: r.id, provider, status: r.status };
  const short = smallText(r.short, 3);
  if (short) out.short = short;
  const plan = smallText(r.plan, 24);
  if (plan) out.plan = plan;
  const five = pct(r.fiveHour);
  if (five !== undefined) {
    out.fiveHour = five;
    const at = iso(r.fiveHourResetsAt);
    if (at) out.fiveHourResetsAt = at;
  }
  const week = pct(r.sevenDay);
  if (week !== undefined) {
    out.sevenDay = week;
    const at = iso(r.sevenDayResetsAt);
    if (at) out.sevenDayResetsAt = at;
  }
  return out;
}

/**
 * Resumo de um par (o JSON já lido, com o tamanho conferido por quem baixou). `expectId`: o id que se esperava
 * (de um anúncio); outro id = recusado. null = inválido.
 */
export function parseNetSummary(raw: unknown, expectId?: string): NetOfficeSummary | null {
  const r = rec(raw);
  if (!r || r.app !== NET_APP || r.v !== NET_PROTOCOL_VERSION || !isIdentityId(r.id)) return null;
  if (expectId && r.id !== expectId) return null;
  const name = parseIdentityName(r.name);
  const office = parseIdentityName(r.office);
  const generatedAt = iso(r.generatedAt);
  if (!name || !office || !generatedAt || typeof r.version !== 'string' || !VERSION.test(r.version)) return null;

  const size = rec(r.size);
  if (!size || !isCount(size.rooms) || !isCount(size.floors)) return null;
  const ag = rec(r.agents);
  if (!ag || !isCount(ag.total) || !isCount(ag.working) || !isCount(ag.waiting) || !isCount(ag.idle)) return null;
  const counts: NetAgentCounts = { total: ag.total, working: ag.working, waiting: ag.waiting, idle: ag.idle };
  if (counts.working + counts.waiting + counts.idle !== counts.total) return null;
  const tk = rec(r.tokens);
  if (!tk || !isCount(tk.day, TOKENS_MAX) || !isCount(tk.week, TOKENS_MAX)) return null;

  if (!Array.isArray(r.accounts) || r.accounts.length > NET_LIMITS.accounts) return null;
  const accounts: NetAccountUsage[] = [];
  for (const a of r.accounts) {
    const acc = parseAccount(a);
    if (!acc) return null;
    accounts.push(acc);
  }

  if (!Array.isArray(r.floors) || r.floors.length > NET_LIMITS.floors) return null;
  const floors: NetFloor[] = [];
  const agentIds = new Set<string>();
  const floorIds = new Set<string>();
  let total = 0;
  for (const f of r.floors) {
    const floor = parseFloor(f);
    if (!floor || floorIds.has(floor.id)) return null;
    floorIds.add(floor.id);
    for (const a of floor.agents) {
      if (agentIds.has(a.id)) return null;
      agentIds.add(a.id);
    }
    total += floor.agents.length;
    if (total > NET_LIMITS.agentsTotal) return null;
    floors.push(floor);
  }
  // A lista da visita nunca tem mais agentes que a contagem.
  if (total > counts.total) return null;
  // Nível: opcional; presente e fora da faixa (ou não inteiro) = resumo recusado.
  if (r.level !== undefined && !isLevel(r.level)) return null;

  return {
    app: NET_APP,
    v: NET_PROTOCOL_VERSION,
    id: r.id,
    name,
    office,
    version: r.version,
    generatedAt,
    size: { rooms: size.rooms, floors: size.floors },
    agents: counts,
    tokens: { day: tk.day, week: tk.week },
    accounts,
    floors,
    ...(isLevel(r.level) ? { level: r.level } : {}),
  };
}

/** Inteiro de NET_LEVEL.min a NET_LEVEL.max. */
export function isLevel(v: unknown): v is number {
  return typeof v === 'number' && Number.isInteger(v) && v >= NET_LEVEL.min && v <= NET_LEVEL.max;
}
