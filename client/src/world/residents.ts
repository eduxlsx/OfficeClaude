// Moradores do escritório (OfficeLayout.residents): personagens sem sessão que vivem lá só para a vida social. Viram
// agentes ociosos só no mundo desta página (depois das salas por tipo e das demandas do Gestor), então jogam, conversam
// e tomam café com a equipe, mas não aparecem na lista lateral, não recebem demandas, não rendem moedas e não entram no
// resumo da rede (o servidor nem sabe que eles andam pelo prédio).
import type { AgentInfo, OfficeSnapshot, RoomInfo } from '../../../shared/types';
import type { OfficeResident } from '../../../shared/office';
import { tr } from '../../../shared/i18n';
import { flattenAppearance } from '../../../shared/world/appearance-flat';

export const RESIDENT_PREFIX = 'resident:';

export function isResident(agentId: string): boolean {
  return agentId.startsWith(RESIDENT_PREFIX);
}

/** A sala onde os moradores "moram": a geral, senão a primeira sala de trabalho, senão a de reuniões. */
function homeRoom(rooms: readonly RoomInfo[]): RoomInfo | undefined {
  const work = rooms.filter((r) => r.area && r.area.type !== 'manager' && r.area.type !== 'meeting');
  return work.find((r) => r.area?.type === 'general') ?? work[0] ?? rooms.find((r) => !r.area) ?? rooms.find((r) => r.area?.type === 'meeting');
}

/** Ciclo do morador: ~20 min acordado (passeia, joga, conversa) e ~10 min cochilando (LONG_IDLE_MS = 10 min). */
const RHYTHM_MS = 30 * 60_000;

/**
 * "Ocioso desde" de mentira que volta a zero a cada ciclo, com fase própria por morador: sem isso, depois de 10 min
 * todos cochilariam para sempre (o mundo trata ocioso há muito tempo como cochilo).
 */
function restSince(r: OfficeResident, now: number): number {
  return Math.max(r.since, now - ((now + (r.seed % RHYTHM_MS)) % RHYTHM_MS));
}

export function residentInfo(r: OfficeResident, roomId: string, now = Date.now()): AgentInfo {
  const since = restSince(r, now);
  return {
    id: RESIDENT_PREFIX + r.id,
    kind: 'main',
    provider: 'claude',
    roomId,
    name: r.name,
    look: r.look,
    parts: flattenAppearance(r.seed, undefined, r.look),
    role: tr('Morador do escritório'),
    sessionId: RESIDENT_PREFIX + r.id,
    account: '',
    status: 'idle',
    recent: [],
    tasks: [],
    startedAt: r.since,
    lastEventAt: since,
    statusSince: since,
    stats: { toolCalls: 0, tokensIn: 0, tokensOut: 0, subagents: 0 },
    seed: r.seed,
  };
}

/** O snapshot (já com as salas do modo atual) com os moradores ociosos na sala deles. */
export function withResidents(snap: OfficeSnapshot, now = Date.now()): OfficeSnapshot {
  const list = snap.meta.office?.residents;
  if (!list?.length) return snap;
  const home = homeRoom(snap.rooms);
  if (!home) return snap;
  return { ...snap, agents: [...snap.agents, ...list.map((r) => residentInfo(r, home.id, now))] };
}
