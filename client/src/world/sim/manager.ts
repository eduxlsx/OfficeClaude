// O Gestor no mundo: o boneco da própria pessoa, com sala fixa (shared/office.ts, MANAGER_AREA_ID). Fica fora de
// `Sim.chars` (não vem do snapshot de agentes, não entra no resumo da rede nem na vida social automática), mas anda
// pelo mesmo prédio, reserva lugares como os agentes e manda os e-mails de demanda (o envelope voando). Aqui ficam só
// as regras puras: quem ele é para o desenho e o que faz no intervalo; os passos ficam no Sim.
import { tr } from '../../../../shared/i18n';
import { MANAGER_ID, type ManagerProfile } from '../../../../shared/manager';
import type { AgentInfo } from '../../../../shared/types';

/** Intervalo entre duas saídas da mesa (café, lanche, supervisão, reunião). */
export const MANAGER_BREAK_MS: readonly [number, number] = [40_000, 120_000];
/** Quanto tempo digitando o e-mail antes do envelope sair. */
export const MANAGER_TYPE_MS = 1_500;

export type ManagerActivity = 'coffee' | 'snack' | 'supervise' | 'motivate' | 'meeting' | 'stroll';

/** Peso de cada saída (supervisionar e reunião só valem com gente trabalhando). */
const WEIGHTS: Readonly<Record<ManagerActivity, number>> = {
  coffee: 3,
  snack: 2,
  supervise: 4,
  /** Tarefa demorada: quase sempre a prioridade. */
  motivate: 12,
  meeting: 2,
  stroll: 1,
};

/** Sorteia a próxima saída entre as possíveis agora (null = nenhuma). */
export function pickManagerActivity(rng: () => number, avail: Partial<Record<ManagerActivity, boolean>>): ManagerActivity | null {
  const list = (Object.keys(WEIGHTS) as ManagerActivity[]).filter((k) => avail[k]);
  const total = list.reduce((s, k) => s + WEIGHTS[k], 0);
  if (!total) return null;
  let r = rng() * total;
  for (const k of list) {
    r -= WEIGHTS[k];
    if (r < 0) return k;
  }
  return list[list.length - 1];
}

/** Próxima saída daqui a quanto tempo. */
export function managerBreakMs(rng: () => number): number {
  return MANAGER_BREAK_MS[0] + rng() * (MANAGER_BREAK_MS[1] - MANAGER_BREAK_MS[0]);
}

/** O Gestor como "agente" do Sim, só para desenhar e para o rótulo (nome da pessoa ou "Gestor"). */
export function managerInfo(profile: ManagerProfile, name: string, roomId: string, now: number): AgentInfo {
  return {
    id: MANAGER_ID,
    kind: 'main',
    provider: 'claude',
    roomId,
    name: name.trim() || tr('Gestor'),
    look: profile.look,
    ...(profile.parts && Object.keys(profile.parts).length ? { parts: profile.parts } : {}),
    role: tr('Gestor'),
    sessionId: MANAGER_ID,
    account: '',
    status: 'working',
    recent: [],
    tasks: [],
    startedAt: now,
    lastEventAt: now,
    statusSince: now,
    stats: { toolCalls: 0, tokensIn: 0, tokensOut: 0, subagents: 0 },
    seed: profile.seed,
  };
}
