// Moedas e níveis do escritório. Vêm só de trabalho real dos agentes (as estatísticas do dia que o servidor já grava)
// e liberam móveis, tipos de sala, salas extras, salas duplas e o modo "todos juntos". Puro.
import type { AreaType, OfficeMode } from './office';
import { CATALOG, catalogItem } from './office';

export const MAX_LEVEL = 50;

/** XP acumulado para chegar ao nível n (nível 1 = 0). */
export function xpForLevel(n: number): number {
  if (n <= 1) return 0;
  return Math.round(100 * Math.pow(n - 1, 1.5));
}

export function levelForXp(xp: number): number {
  let n = 1;
  while (n < MAX_LEVEL && xp >= xpForLevel(n + 1)) n++;
  return n;
}

/** Contadores reais de um dia que viram créditos (de DayStats.totals). */
export interface DayWork {
  tasks: number;
  prompts: number;
  subagents: number;
  toolCalls: number;
  /** O dia teve ao menos uma sessão trabalhando. */
  active: boolean;
}

export const REWARDS = {
  task: { xp: 10, coins: 10 },
  prompt: { xp: 4, coins: 3 },
  subagent: { xp: 8, coins: 6 },
  /** A cada 10 chamadas de ferramenta. */
  tools10: { xp: 1, coins: 1 },
  /** Primeiro uso do dia, mais o bônus por dia seguido (até 7). */
  day: { xp: 20, coins: 15 },
  streakEach: { xp: 5, coins: 5 },
  streakMax: 7,
} as const;

export interface Credit {
  xp: number;
  coins: number;
}

/**
 * Crédito da diferença entre o que o dia tem agora (`now`) e o que já foi creditado (`done`). Nunca negativo: se um
 * contador voltar (arquivo apagado), nada é descontado. `streak` = dias seguidos com uso, contando este.
 */
export function creditFor(now: DayWork, done: DayWork | undefined, streak: number): Credit {
  const d = (k: 'tasks' | 'prompts' | 'subagents') => Math.max(0, now[k] - (done?.[k] ?? 0));
  const tools = Math.max(0, Math.floor(now.toolCalls / 10) - Math.floor((done?.toolCalls ?? 0) / 10));
  let xp = d('tasks') * REWARDS.task.xp + d('prompts') * REWARDS.prompt.xp + d('subagents') * REWARDS.subagent.xp + tools * REWARDS.tools10.xp;
  let coins = d('tasks') * REWARDS.task.coins + d('prompts') * REWARDS.prompt.coins + d('subagents') * REWARDS.subagent.coins + tools * REWARDS.tools10.coins;
  if (now.active && !done?.active) {
    const s = Math.max(0, Math.min(REWARDS.streakMax, streak) - 1);
    xp += REWARDS.day.xp + s * REWARDS.streakEach.xp;
    coins += REWARDS.day.coins + s * REWARDS.streakEach.coins;
  }
  return { xp, coins };
}

// ------------------------------------------------------------------------------------------------ desbloqueios

/** Nível que libera cada tipo de sala. */
export const AREA_TYPE_LEVEL: Readonly<Record<AreaType, number>> = { code: 1, general: 1, writing: 2, design: 3, video: 5, manager: 1, meeting: 1 };
/** Preço de abrir uma sala nova de cada tipo. */
export const AREA_TYPE_PRICE: Readonly<Record<AreaType, number>> = { code: 120, general: 100, writing: 150, design: 200, video: 300, manager: 0, meeting: 0 };
/** Nível que libera cada modo do escritório. */
export const MODE_LEVEL: Readonly<Record<OfficeMode, number>> = { typed: 1, project: 1, open: 4 };
/** Quantas salas o escritório pode ter em cada nível (lotes do prédio). */
export function maxAreas(level: number): number {
  if (level >= 20) return 12;
  if (level >= 15) return 10;
  if (level >= 10) return 8;
  if (level >= 6) return 6;
  if (level >= 3) return 4;
  if (level >= 2) return 3;
  return 2;
}
/** Sala dupla (expansão): nível e preço. */
export const EXPAND_LEVEL = 8;
export const EXPAND_PRICE = 400;

/** O que vem a seguir: próximas liberações, para o aviso de nível novo e a barra do topo. */
export interface Unlock {
  level: number;
  /** Texto em português (a página traduz). */
  what: string;
}

export function unlocksAt(level: number): Unlock[] {
  const out: Unlock[] = [];
  const names: Record<AreaType, string> = { code: 'sala de código', video: 'sala de vídeo', design: 'sala de design', writing: 'sala de redação', general: 'sala geral', manager: 'sala do Gestor', meeting: 'sala de reuniões' };
  for (const [t, l] of Object.entries(AREA_TYPE_LEVEL) as Array<[AreaType, number]>) if (l === level && l > 1) out.push({ level, what: names[t] });
  if (MODE_LEVEL.open === level) out.push({ level, what: 'modo todos juntos' });
  if (EXPAND_LEVEL === level) out.push({ level, what: 'sala dupla' });
  if (maxAreas(level) > maxAreas(level - 1)) out.push({ level, what: 'mais um lote no prédio' });
  for (const c of CATALOG) if (c.level === level && level > 1) out.push({ level, what: c.name });
  return out;
}

/** Nível que libera um móvel do catálogo (Infinity se o sku não existe). */
export function itemLevel(sku: string): number {
  return catalogItem(sku)?.level ?? Infinity;
}

import type { BillKind, LedgerEntry } from './economy';

// ------------------------------------------------------------------------------------------------ estado

/** Estado da progressão que vai para a página (meta.progress). */
export interface ProgressInfo {
  level: number;
  xp: number;
  /** XP do começo do nível atual e do próximo (barra). */
  levelXp: number;
  nextXp: number;
  coins: number;
  /** Total já ganho (nunca desce) e já gasto. */
  earned: number;
  spent: number;
  /** Dias seguidos com uso (até hoje). */
  streak: number;
  /** Saldo negativo: a loja trava até sair do vermelho (vender móveis ou pedir empréstimo). */
  debt?: boolean;
  /** Últimos lançamentos do extrato (contas, vendas, empréstimos, bônus), mais novos no fim. */
  ledger?: LedgerEntry[];
  /** Contas agora: custo por hora de cada uma, quanto já correu da hora atual (0..1) e o acumulado. */
  bills?: { perHour: Record<BillKind, number>; hour: number; pending: number };
  /** Fator das moedas pelo humor médio da equipe agora (1 = cheio). */
  moodFactor?: number;
}

/** coins = ganho - gasto + net (net: entradas - saídas do extrato). Pode ficar negativo. */
export function progressInfo(xp: number, earned: number, spent: number, streak: number, net = 0): ProgressInfo {
  const level = levelForXp(xp);
  return {
    level,
    xp,
    levelXp: xpForLevel(level),
    nextXp: level >= MAX_LEVEL ? xpForLevel(level) : xpForLevel(level + 1),
    coins: earned - spent + net,
    earned,
    spent,
    streak,
  };
}
