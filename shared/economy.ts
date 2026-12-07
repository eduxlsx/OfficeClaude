// Economia do escritório: contas (energia e copa), humor dos personagens, venda de móveis e empréstimos entre
// jogadores. Funções PURAS, usadas pelo servidor (server/economy/*, server/office/service.ts) e pela página (painel
// Banco, gaveta). As moedas são as da progressão (progress.json): ganhas pelo trabalho real, gastas na loja e agora
// também nas contas, nos empréstimos e nas vendas. O saldo pode ficar negativo; no vermelho a loja trava.
import type { TraitId } from './world/traits';

// ------------------------------------------------------------------------------------------------ contas

/** Preços por hora (moedas). */
export const BILL_RATES = {
  /** Energia fixa do prédio (recepção, copa, corredor). */
  energyBase: 4,
  /** Energia por sala aberta (inclui a do Gestor e a de reuniões). */
  energyRoom: 2.5,
  /** Energia por móvel comprado posto numa sala (luminárias, telas, frigobar...). */
  energyItem: 0.12,
  /** Sem ninguém trabalhando (luzes baixas): fração da energia. */
  standby: 0.45,
  /** Copa por agente principal presente: café, água e lanche. */
  coffee: 2,
  water: 0.6,
  snack: 1.5,
  /** Subagente consome metade. */
  subShare: 0.5,
} as const;

export type BillKind = 'energy' | 'coffee' | 'water' | 'snack';
export const BILL_KINDS: readonly BillKind[] = ['energy', 'coffee', 'water', 'snack'];

export interface BillInput {
  /** Salas abertas (todas as áreas, inclusive as fixas). */
  rooms: number;
  /** Móveis comprados postos nas salas. */
  items: number;
  /** Agentes principais e subagentes presentes (não demo, não offline). */
  mains: number;
  subs: number;
}

/** Custo por hora de cada conta agora. */
export function billsPerHour(i: BillInput): Record<BillKind, number> {
  const people = i.mains + i.subs * BILL_RATES.subShare;
  const energyFull = BILL_RATES.energyBase + i.rooms * BILL_RATES.energyRoom + i.items * BILL_RATES.energyItem;
  return {
    energy: round2(people > 0 ? energyFull : energyFull * BILL_RATES.standby),
    coffee: round2(people * BILL_RATES.coffee),
    water: round2(people * BILL_RATES.water),
    snack: round2(people * BILL_RATES.snack),
  };
}

/** Uma hora de contas fechada vira um lançamento a cada BILL_PERIOD_MS. */
export const BILL_PERIOD_MS = 60 * 60_000;
/** Depois de desligado mais que isto, o tempo parado não é cobrado (o servidor fora não gasta). */
export const BILL_GAP_MS = 5 * 60_000;

// ------------------------------------------------------------------------------------------------ extrato

export type LedgerKind = 'bills' | 'sale' | 'loan_in' | 'loan_out' | 'repay_in' | 'repay_out' | 'bonus' | 'mood';

/** Lançamento do extrato (texto montado na página, pelo tipo e pelos números). */
export interface LedgerEntry {
  at: number;
  kind: LedgerKind;
  /** + entra, - sai. */
  delta: number;
  /** Detalhe curto sem texto livre: sku vendido, nome do colega (já público na rede), número da parcela. */
  ref?: string;
  /** Contas: quanto foi de cada uma. */
  parts?: Partial<Record<BillKind, number>>;
}

export const LEDGER_MAX = 120;

// ------------------------------------------------------------------------------------------------ venda

/** Vender um móvel do inventário devolve esta fração do preço. */
export const SELL_FACTOR = 0.35;

export function sellPrice(price: number): number {
  return Math.max(1, Math.floor(price * SELL_FACTOR));
}

// ------------------------------------------------------------------------------------------------ humor

/** Humor de 0 a 100. Abaixo de STRESSED o personagem fica estressado e reclama. */
export const MOOD = { start: 72, min: 0, max: 100, stressed: 35, bad: 50, good: 70 } as const;

export type MoodLevel = 'great' | 'good' | 'meh' | 'bad' | 'stressed';

export function moodLevel(m: number): MoodLevel {
  if (m >= 85) return 'great';
  if (m >= MOOD.good) return 'good';
  if (m >= MOOD.bad) return 'meh';
  if (m >= MOOD.stressed) return 'bad';
  return 'stressed';
}

export const MOOD_EMOJI: Readonly<Record<MoodLevel, string>> = { great: '😄', good: '🙂', meh: '😐', bad: '😒', stressed: '😫' };

/** O que mexe no humor num minuto. */
export interface MoodTick {
  status: 'working' | 'waiting' | 'idle' | 'shell';
  /** Minutos seguidos trabalhando (sem pausa). */
  workingMin: number;
  /** Saldo negativo: sem café na copa. */
  broke: boolean;
  /** Conforto do escritório 0..1 (móveis de decoração e plantas por sala). */
  comfort: number;
  traits: readonly TraitId[];
}

/** Variação do humor em um minuto. */
export function moodDelta(t: MoodTick): number {
  const has = (x: TraitId) => t.traits.includes(x);
  let d = 0;
  if (t.status === 'working') {
    d -= 0.08;
    if (t.workingMin > 45) d -= has('calma') ? 0.15 : 0.3;
    if (has('competicao')) d += 0.04;
  } else if (t.status === 'waiting') {
    d -= has('calma') ? 0.15 : 0.35;
  } else {
    // pausa: descansa (café ajuda quem é viciado, soneca ajuda quem gosta)
    d += 0.5;
    if (has('sonecas')) d += 0.2;
    if (has('cafeina')) d += t.broke ? -0.3 : 0.2;
  }
  if (t.broke) d -= has('economia') ? 0.08 : 0.2;
  // escritório confortável ajuda um pouco o tempo todo; sem móveis, atrapalha
  d += (t.comfort - 0.3) * 0.1;
  return round2(d);
}

export const MOOD_EVENTS = { task: 4, turnDone: 2, demandDone: 6, celebrate: 8, motivate: 5 } as const;

/** Turno (projeto) que levou pelo menos isto: a sala comemora com o sino (e a copa paga a festa). */
export const CELEBRATE_MS = 30 * 60_000;
/** Trabalho seguido há pelo menos isto: o Gestor passa para motivar a equipe. */
export const MOTIVATE_MS = 20 * 60_000;
/** Bônus em moedas: demanda concluída e comemoração de projeto longo. */
export const BONUS = { demandDone: 10, celebrate: 12 } as const;
/** A festa da comemoração (refrigerante, salgado e suco) sai da copa. */
export const PARTY_COST = 15;

export function clampMood(m: number): number {
  return Math.max(MOOD.min, Math.min(MOOD.max, Math.round(m * 100) / 100));
}

/** Fator das moedas pelo humor: 1 com humor bom, até 0,5 estressado. */
export function moodFactor(m: number): number {
  if (m >= MOOD.good) return 1;
  if (m <= 10) return 0.35;
  return round2(0.35 + ((m - 10) / (MOOD.good - 10)) * 0.65);
}

/** Conforto 0..1: móveis de decoração/plantas por sala (3 por sala = 1). */
export function comfortOf(decor: number, rooms: number): number {
  if (rooms <= 0) return 0;
  return Math.max(0, Math.min(1, decor / (rooms * 3)));
}

// ------------------------------------------------------------------------------------------------ empréstimos

export const LOAN_LIMITS = {
  minAmount: 10,
  maxAmount: 5000,
  minRate: 15,
  maxRate: 40,
  maxInstallments: 6,
  /** Acréscimo por parcela além da primeira (pontos percentuais). */
  perInstallment: 5,
  /** Uma parcela a cada... */
  periodMs: 24 * 60 * 60_000,
  /** Empréstimos abertos ao mesmo tempo (os dois lados). */
  open: 20,
} as const;

/** Total a devolver: valor + juros + acréscimo do parcelamento. */
export function loanTotal(amount: number, ratePct: number, installments: number): number {
  const extra = Math.max(0, installments - 1) * LOAN_LIMITS.perInstallment;
  return Math.ceil(amount * (1 + (ratePct + extra) / 100));
}

/** Valor da parcela n (1..installments): divide o total, a última leva o resto. */
export function installmentValue(total: number, installments: number, n: number): number {
  const base = Math.floor(total / installments);
  return n === installments ? total - base * (installments - 1) : base;
}

export function validLoanAmount(v: unknown): v is number {
  return typeof v === 'number' && Number.isInteger(v) && v >= LOAN_LIMITS.minAmount && v <= LOAN_LIMITS.maxAmount;
}

export function validRate(v: unknown): v is number {
  return typeof v === 'number' && Number.isInteger(v) && v >= LOAN_LIMITS.minRate && v <= LOAN_LIMITS.maxRate;
}

export function validInstallments(v: unknown): v is number {
  return typeof v === 'number' && Number.isInteger(v) && v >= 1 && v <= LOAN_LIMITS.maxInstallments;
}

function round2(v: number): number {
  return Math.round(v * 100) / 100;
}
