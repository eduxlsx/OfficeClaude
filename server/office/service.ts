// Escritório montável e progressão (moedas e níveis), do lado do servidor.
//   <dataDir>/office.json   modo, áreas, móveis postos, fixações de projeto e inventário (shared/office.ts)
//   <dataDir>/progress.json XP, moedas ganhas e gastas, o que de cada dia já virou crédito (shared/progress.ts) e o
//                           extrato da economia (contas por hora, vendas, empréstimos, bônus: shared/economy.ts)
// Os créditos vêm SÓ das estatísticas reais do dia (server/history/daystats.ts): tarefas concluídas, prompts,
// subagentes, chamadas de ferramenta e dias com uso. Nada daqui vai para a rede, exceto o nível (número real).
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { IncomingMessage, ServerResponse } from 'node:http';
import {
  AREA_TYPES, areaItems, catalogItem, MAX_RESIDENTS, newId, OFFICE_LIMITS, OFFICE_MODES, ownedItems, parseItems, parseOffice,
  type AreaType, type OfficeArea, type OfficeLayout, type OfficeMode, type PlacedItem,
} from '../../shared/office';
import {
  AREA_TYPE_LEVEL, AREA_TYPE_PRICE, creditFor, EXPAND_LEVEL, EXPAND_PRICE, levelForXp, maxAreas, MODE_LEVEL, progressInfo,
  type DayWork, type ProgressInfo,
} from '../../shared/progress';
import { addDays, RETENTION_DAYS } from '../../shared/daystats';
import {
  BILL_GAP_MS, BILL_KINDS, BILL_PERIOD_MS, billsPerHour, comfortOf, LEDGER_MAX, sellPrice,
  type BillKind, type LedgerEntry, type LedgerKind,
} from '../../shared/economy';
import { tr } from '../../shared/i18n';
import { randomBytes } from 'node:crypto';
import { pickName } from '../../shared/names';
import { parseCharacterName } from '../../shared/appearance';
import { errMsg, log } from '../log';

/** O que o serviço precisa das estatísticas do dia (DayStatsService). */
export interface StatsReader {
  readonly tz: string;
  today(tz?: string): string;
  days(tz: string): { days: string[] };
  day(day: string, tz: string, source?: 'real' | 'demo'): { stats: { totals: { counts: Record<string, number>; sessions: number; subagents: number } } } | null;
}

interface ProgressFile {
  v: 1;
  xp: number;
  earned: number;
  spent: number;
  credited: Record<string, DayWork>;
  /** Entradas e saídas fora da loja (contas, vendas, empréstimos, bônus). */
  in: number;
  out: number;
  log: LedgerEntry[];
  /** Contas correndo: o que já se acumulou de cada uma na hora atual. */
  bills: { acc: Record<BillKind, number>; hour: number; last: number };
}

const LEDGER_KINDS: readonly LedgerKind[] = ['bills', 'sale', 'loan_in', 'loan_out', 'repay_in', 'repay_out', 'bonus', 'mood'];
const emptyAcc = (): Record<BillKind, number> => ({ energy: 0, coffee: 0, water: 0, snack: 0 });

function parseLedger(raw: unknown): LedgerEntry[] {
  if (!Array.isArray(raw)) return [];
  const out: LedgerEntry[] = [];
  for (const e of raw.slice(-LEDGER_MAX)) {
    if (!e || typeof e !== 'object') continue;
    const r = e as Record<string, unknown>;
    if (!Number.isSafeInteger(r.at) || !Number.isSafeInteger(r.delta) || !LEDGER_KINDS.includes(r.kind as LedgerKind)) continue;
    const entry: LedgerEntry = { at: r.at as number, kind: r.kind as LedgerKind, delta: r.delta as number };
    if (typeof r.ref === 'string' && r.ref.length <= 80) entry.ref = r.ref;
    if (r.parts && typeof r.parts === 'object') {
      const parts: Partial<Record<BillKind, number>> = {};
      for (const k of BILL_KINDS) {
        const v = (r.parts as Record<string, unknown>)[k];
        if (Number.isSafeInteger(v)) parts[k] = v as number;
      }
      entry.parts = parts;
    }
    out.push(entry);
  }
  return out;
}

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

function readJsonFile(file: string | null): unknown {
  if (!file) return undefined;
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') log.warn(tr('{0} ilegível ({1}); começando do padrão.', [file, errMsg(err)]));
    return undefined;
  }
}

function writeJsonFile(file: string | null, data: unknown): void {
  if (!file) return;
  try {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(`${file}.tmp`, JSON.stringify(data, null, 2), { mode: 0o600 });
    renameSync(`${file}.tmp`, file);
  } catch (err) {
    log.warn(tr('Não consegui gravar {0}: {1}', [file, errMsg(err)]));
  }
}

function parseDayWork(raw: unknown): DayWork | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const n = (k: string) => (Number.isFinite(r[k]) && (r[k] as number) >= 0 ? Math.floor(r[k] as number) : 0);
  return { tasks: n('tasks'), prompts: n('prompts'), subagents: n('subagents'), toolCalls: n('toolCalls'), active: r.active === true };
}

function parseProgress(raw: unknown): ProgressFile {
  const base: ProgressFile = { v: 1, xp: 0, earned: 0, spent: 0, credited: {}, in: 0, out: 0, log: [], bills: { acc: emptyAcc(), hour: 0, last: 0 } };
  if (!raw || typeof raw !== 'object') return base;
  const r = raw as Record<string, unknown>;
  const num = (v: unknown) => (Number.isFinite(v) && (v as number) >= 0 ? Math.floor(v as number) : 0);
  const credited: Record<string, DayWork> = {};
  if (r.credited && typeof r.credited === 'object') {
    for (const [day, w] of Object.entries(r.credited as Record<string, unknown>)) {
      const dw = DAY_RE.test(day) ? parseDayWork(w) : null;
      if (dw) credited[day] = dw;
    }
  }
  const earned = num(r.earned);
  const b = r.bills && typeof r.bills === 'object' ? (r.bills as Record<string, unknown>) : {};
  const rawAcc = b.acc && typeof b.acc === 'object' ? (b.acc as Record<string, unknown>) : {};
  const acc = emptyAcc();
  for (const k of BILL_KINDS) acc[k] = Number.isFinite(rawAcc[k]) ? Math.max(0, rawAcc[k] as number) : 0;
  const fin = (v: unknown) => (Number.isFinite(v) && (v as number) >= 0 ? (v as number) : 0);
  return {
    v: 1,
    xp: num(r.xp),
    earned,
    spent: Math.min(num(r.spent), earned + num(r.in)),
    credited,
    in: num(r.in),
    out: num(r.out),
    log: parseLedger(r.log),
    bills: { acc, hour: Math.min(fin(b.hour), 1), last: num(b.last) },
  };
}

/** Erro de uma operação, com a mensagem para a página (já traduzida). */
export class OfficeError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

export interface OfficeServiceDeps {
  /** Pasta de dados; null = só em memória (testes). */
  dataDir: string | null;
  stats?: StatsReader;
  /** Chamado quando o escritório ou a progressão mudam (republica o snapshot). */
  onChange?: () => void;
  now?: () => number;
  /** Quem está no escritório agora (agentes reais presentes), para as contas da copa e da energia. */
  people?: () => { mains: number; subs: number };
  /** Fator das moedas pelo humor da equipe (1 = cheio, até 0,5). */
  moodFactor?: () => number;
}

export type OfficeOp =
  | { op: 'mode'; mode: OfficeMode }
  | { op: 'addArea'; type: AreaType }
  | { op: 'removeArea'; id: string }
  | { op: 'setType'; id: string; type: AreaType }
  | { op: 'rename'; id: string; name: string }
  | { op: 'expand'; id: string }
  | { op: 'items'; id: string; items: PlacedItem[] }
  | { op: 'reset'; id: string }
  | { op: 'buy'; sku: string }
  | { op: 'sell'; sku: string }
  | { op: 'pin'; roomId: string; areaId: string | null };

export class OfficeService {
  private layout: OfficeLayout;
  private progress: ProgressFile;
  private readonly officeFile: string | null;
  private readonly progressFile: string | null;
  private timer: ReturnType<typeof setInterval> | null = null;
  private backfilled = false;
  /** O primeiro crédito (os dias guardados de antes) não sofre o fator do humor. */
  private backfilledOnce = false;

  constructor(private readonly deps: OfficeServiceDeps) {
    this.officeFile = deps.dataDir ? join(deps.dataDir, 'office.json') : null;
    this.progressFile = deps.dataDir ? join(deps.dataDir, 'progress.json') : null;
    this.layout = parseOffice(undefined);
    this.progress = parseProgress(undefined);
  }

  load(): void {
    this.layout = parseOffice(readJsonFile(this.officeFile));
    this.progress = parseProgress(readJsonFile(this.progressFile));
  }

  /** Credita agora e a cada minuto; as contas correm a cada minuto também. */
  start(): void {
    this.credit();
    this.billTick();
    this.timer = setInterval(() => {
      this.credit();
      this.billTick();
    }, 60_000);
    this.timer.unref?.();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  office(): OfficeLayout {
    return this.layout;
  }

  info(): ProgressInfo {
    const p = this.progress;
    const base = progressInfo(p.xp, p.earned, p.spent, this.streak(), p.in - p.out);
    const pending = Math.round(BILL_KINDS.reduce((t, k) => t + p.bills.acc[k], 0));
    return {
      ...base,
      debt: base.coins < 0,
      ledger: p.log.slice(-40),
      bills: { perHour: billsPerHour(this.billInput()), hour: Math.round(p.bills.hour * 100) / 100, pending },
      moodFactor: this.deps.moodFactor?.() ?? 1,
    };
  }

  /** Saldo atual (pode ser negativo). */
  balance(): number {
    return this.coins();
  }

  // ------------------------------------------------------------------------------------------- economia

  /** Salas abertas e móveis comprados postos (para a energia). */
  private billInput() {
    const all = [this.layout.manager, this.layout.meeting, ...this.layout.areas];
    let items = 0;
    for (const a of all) for (const n of ownedItems(a.type, a.span, areaItems(a)).values()) items += n;
    const ppl = this.deps.people?.() ?? { mains: 0, subs: 0 };
    return { rooms: all.length, items, mains: ppl.mains, subs: ppl.subs };
  }

  /** Conforto 0..1: plantas e decoração por sala (humor). */
  comfort(): number {
    const all = [this.layout.manager, this.layout.meeting, ...this.layout.areas];
    let decor = 0;
    for (const a of all) {
      for (const it of areaItems(a)) {
        const c = catalogItem(it.sku)?.category;
        if (c === 'decor' || c === 'plants' || c === 'manager' || c === 'wall') decor++;
      }
    }
    return comfortOf(decor, all.length);
  }

  /** Lança no extrato (entrada > 0, saída < 0) e grava. */
  post(kind: LedgerKind, delta: number, extra: { ref?: string; parts?: Partial<Record<BillKind, number>> } = {}): void {
    delta = Math.trunc(delta);
    if (!delta) return;
    const p = this.progress;
    if (delta > 0) p.in += delta;
    else p.out += -delta;
    p.log.push({ at: this.now(), kind, delta, ...(extra.ref ? { ref: extra.ref.slice(0, 80) } : {}), ...(extra.parts ? { parts: extra.parts } : {}) });
    if (p.log.length > LEDGER_MAX) p.log.splice(0, p.log.length - LEDGER_MAX);
    this.saveProgress();
    this.deps.onChange?.();
  }

  /** Tira moedas (empréstimo dado); false se o saldo não cobre. */
  withdraw(kind: LedgerKind, amount: number, ref?: string): boolean {
    if (amount <= 0 || amount > this.coins()) return false;
    this.post(kind, -amount, { ref });
    return true;
  }

  private now(): number {
    return this.deps.now?.() ?? Date.now();
  }

  /** Um minuto de contas: acumula e, fechada a hora, lança uma conta só. O tempo desligado não conta. */
  billTick(): void {
    const b = this.progress.bills;
    const now = this.now();
    const dt = now - b.last;
    b.last = now;
    if (dt <= 0 || dt > BILL_GAP_MS) return;
    const rate = billsPerHour(this.billInput());
    for (const k of BILL_KINDS) b.acc[k] += (rate[k] * dt) / BILL_PERIOD_MS;
    b.hour += dt / BILL_PERIOD_MS;
    if (b.hour < 1) return;
    const parts: Partial<Record<BillKind, number>> = {};
    let total = 0;
    for (const k of BILL_KINDS) {
      const v = Math.round(b.acc[k]);
      if (v > 0) parts[k] = v;
      total += v;
    }
    b.acc = emptyAcc();
    b.hour = 0;
    if (total > 0) this.post('bills', -total, { parts });
    else this.saveProgress();
  }

  level(): number {
    return levelForXp(this.progress.xp);
  }

  // ------------------------------------------------------------------------------------------- créditos

  private workOf(day: string): DayWork | null {
    const s = this.deps.stats;
    if (!s) return null;
    const r = s.day(day, s.tz, 'real');
    if (!r) return null;
    const t = r.stats.totals;
    const c = t.counts;
    return {
      tasks: Math.floor(c.tasksDone ?? 0),
      prompts: Math.floor(c.prompts ?? 0),
      subagents: Math.floor(t.subagents ?? 0),
      toolCalls: Math.floor(c.toolCalls ?? 0),
      active: (t.sessions ?? 0) > 0 || (c.prompts ?? 0) > 0,
    };
  }

  /** Dias seguidos com uso terminando hoje (ou ontem, se hoje ainda não teve uso). */
  private streak(): number {
    const s = this.deps.stats;
    if (!s) return 0;
    let day = s.today(s.tz);
    if (!this.progress.credited[day]?.active) day = addDays(day, -1);
    let n = 0;
    while (this.progress.credited[day]?.active && n < 366) {
      n++;
      day = addDays(day, -1);
    }
    return n;
  }

  /**
   * Transforma em crédito o que cada dia tem a mais do que já foi creditado. Na primeira vez percorre os dias
   * guardados (até RETENTION_DAYS); depois, só ontem e hoje.
   */
  credit(): void {
    const s = this.deps.stats;
    if (!s) return;
    let days: string[];
    try {
      const today = s.today(s.tz);
      days = this.backfilled ? [addDays(today, -1), today] : s.days(s.tz).days.slice().reverse();
    } catch (err) {
      log.warnOnce('progress-days', tr('Progressão: não consegui ler os dias ({0}).', [errMsg(err)]));
      return;
    }
    this.backfilled = true;
    const before = this.progress.xp;
    const beforeEarned = this.progress.earned;
    const factor = this.backfilledOnce ? Math.max(0.5, Math.min(1, this.deps.moodFactor?.() ?? 1)) : 1;
    let lost = 0;
    for (const day of days) {
      if (!DAY_RE.test(day)) continue;
      const now = this.workOf(day);
      if (!now) continue;
      const done = this.progress.credited[day];
      // dias seguidos até este (contando este, se tem uso)
      let streak = now.active ? 1 : 0;
      for (let d = addDays(day, -1); streak > 0 && this.progress.credited[d]?.active && streak < 366; d = addDays(d, -1)) streak++;
      const c = creditFor(now, done, streak);
      this.progress.xp += c.xp;
      this.progress.earned += c.coins;
      // mau humor rende menos: o crédito entra cheio e a perda sai no extrato (dá para ver quanto custou)
      if (factor < 1 && c.coins > 0) lost += Math.round(c.coins * (1 - factor));
      // guarda o maior visto (um contador que volta não desconta e não credita duas vezes)
      this.progress.credited[day] = {
        tasks: Math.max(now.tasks, done?.tasks ?? 0),
        prompts: Math.max(now.prompts, done?.prompts ?? 0),
        subagents: Math.max(now.subagents, done?.subagents ?? 0),
        toolCalls: Math.max(now.toolCalls, done?.toolCalls ?? 0),
        active: now.active || !!done?.active,
      };
    }
    // esquece o que passou da retenção das estatísticas (o crédito já foi dado)
    const oldest = addDays(s.today(s.tz), -RETENTION_DAYS - 2);
    for (const day of Object.keys(this.progress.credited)) if (day < oldest) delete this.progress.credited[day];
    this.backfilledOnce = true;
    if (lost > 0) this.post('mood', -lost);
    if (this.progress.xp !== before || this.progress.earned !== beforeEarned) {
      this.saveProgress();
      this.deps.onChange?.();
    }
  }

  // ------------------------------------------------------------------------------------------- operações

  private coins(): number {
    return this.progress.earned - this.progress.spent + this.progress.in - this.progress.out;
  }

  private spend(amount: number): void {
    if (this.coins() < 0) throw new OfficeError(402, tr('saldo negativo: venda móveis ou peça um empréstimo antes de comprar'));
    if (amount > this.coins()) throw new OfficeError(402, tr('moedas insuficientes: faltam {0}', [String(amount - this.coins())]));
    this.progress.spent += amount;
  }

  private needLevel(level: number): void {
    if (this.level() < level) throw new OfficeError(403, tr('liberado no nível {0}', [String(level)]));
  }

  /** Guarda no inventário os móveis comprados da área e a volta ao kit padrão. */
  private storeItems(a: OfficeArea): void {
    if (!a.items) return;
    const inv = this.layout.inventory;
    for (const [sku, n] of ownedItems(a.type, a.span, a.items)) inv[sku] = Math.min((inv[sku] ?? 0) + n, OFFICE_LIMITS.inventoryEach);
    delete a.items;
  }

  private area(id: unknown) {
    const L = this.layout;
    const a = typeof id !== 'string' ? undefined : id === L.manager.id ? L.manager : id === L.meeting.id ? L.meeting : L.areas.find((x) => x.id === id);
    if (!a) throw new OfficeError(404, tr('sala não encontrada'));
    return a;
  }

  /** Uma sala que não é a do Gestor (essa é fixa: não sai, não muda de tipo nem vira dupla). */
  private movable(id: unknown) {
    const a = this.area(id);
    if (a.type === 'manager') throw new OfficeError(400, tr('a sala do Gestor é fixa'));
    if (a.type === 'meeting') throw new OfficeError(400, tr('a sala de reuniões é fixa'));
    return a;
  }

  /** Aplica uma operação vinda da página (já como JSON); lança OfficeError se não pode. */
  apply(raw: unknown): { office: OfficeLayout; progress: ProgressInfo } {
    if (!raw || typeof raw !== 'object') throw new OfficeError(400, tr('operação inválida'));
    const r = raw as Record<string, unknown>;
    const L = this.layout;
    const spentBefore = this.progress.spent;
    switch (r.op) {
      case 'mode': {
        if (!OFFICE_MODES.includes(r.mode as OfficeMode)) throw new OfficeError(400, tr('modo inválido'));
        this.needLevel(MODE_LEVEL[r.mode as OfficeMode]);
        L.mode = r.mode as OfficeMode;
        break;
      }
      case 'addArea': {
        const type = r.type as AreaType;
        if (!AREA_TYPES.includes(type)) throw new OfficeError(400, tr('tipo de sala inválido'));
        this.needLevel(AREA_TYPE_LEVEL[type]);
        if (L.areas.length >= Math.min(maxAreas(this.level()), OFFICE_LIMITS.areas)) throw new OfficeError(403, tr('sem lote livre no prédio: suba de nível para abrir mais salas'));
        this.spend(AREA_TYPE_PRICE[type]);
        L.areas.push({ id: newId('a'), type, span: 1 });
        break;
      }
      case 'removeArea': {
        const a = this.movable(r.id);
        if (L.areas.length <= 1) throw new OfficeError(400, tr('o escritório precisa de ao menos uma sala'));
        this.storeItems(a);
        L.areas = L.areas.filter((x) => x !== a);
        for (const [room, id] of Object.entries(L.pins)) if (id === a.id) delete L.pins[room];
        break;
      }
      case 'setType': {
        const a = this.movable(r.id);
        const type = r.type as AreaType;
        if (!AREA_TYPES.includes(type)) throw new OfficeError(400, tr('tipo de sala inválido'));
        this.needLevel(AREA_TYPE_LEVEL[type]);
        // o kit padrão muda com o tipo: os móveis voltam ao padrão do novo tipo, e os comprados ao inventário
        if (type !== a.type) this.storeItems(a);
        a.type = type;
        break;
      }
      case 'rename': {
        const a = this.area(r.id);
        const name = typeof r.name === 'string' ? r.name.replace(/[\u0000-\u001f\u007f]/g, '').replace(/\s+/g, ' ').trim().slice(0, OFFICE_LIMITS.name) : '';
        if (name) a.name = name;
        else delete a.name;
        break;
      }
      case 'expand': {
        const a = this.movable(r.id);
        if (a.span === 2) throw new OfficeError(400, tr('a sala já é dupla'));
        this.needLevel(EXPAND_LEVEL);
        this.spend(EXPAND_PRICE);
        a.span = 2;
        break;
      }
      case 'items': {
        const a = this.area(r.id);
        const items = parseItems(r.items, a.span, a.type !== 'meeting');
        if (!items) throw new OfficeError(400, tr('móveis inválidos: algum fica fora da sala, em cima de outro ou na passagem, ou falta uma mesa'));
        // o que entra além do kit padrão sai do inventário; o que sai volta para ele
        const before = ownedItems(a.type, a.span, areaItems(a));
        const after = ownedItems(a.type, a.span, items);
        const inv = { ...L.inventory };
        for (const sku of new Set([...before.keys(), ...after.keys()])) {
          const delta = (after.get(sku) ?? 0) - (before.get(sku) ?? 0);
          const have = inv[sku] ?? 0;
          if (delta > have) throw new OfficeError(402, tr('falta comprar: {0}', [catalogItem(sku)?.name ?? sku]));
          const left = Math.min(have - delta, OFFICE_LIMITS.inventoryEach);
          if (left > 0) inv[sku] = left;
          else delete inv[sku];
        }
        L.inventory = inv;
        a.items = items;
        break;
      }
      case 'reset': {
        // volta aos móveis padrão do tipo; os comprados voltam para o inventário
        this.storeItems(this.area(r.id));
        break;
      }
      case 'buy': {
        const c = typeof r.sku === 'string' ? catalogItem(r.sku) : undefined;
        if (!c) throw new OfficeError(404, tr('móvel desconhecido'));
        this.needLevel(c.level);
        if ((L.inventory[c.sku] ?? 0) >= OFFICE_LIMITS.inventoryEach) throw new OfficeError(400, tr('inventário cheio para este móvel'));
        this.spend(c.price);
        L.inventory[c.sku] = (L.inventory[c.sku] ?? 0) + 1;
        break;
      }
      case 'sell': {
        const c = typeof r.sku === 'string' ? catalogItem(r.sku) : undefined;
        if (!c) throw new OfficeError(404, tr('móvel desconhecido'));
        const have = L.inventory[c.sku] ?? 0;
        if (have <= 0) throw new OfficeError(400, tr('guarde o móvel no inventário antes de vender'));
        if (have > 1) L.inventory[c.sku] = have - 1;
        else delete L.inventory[c.sku];
        this.post('sale', sellPrice(c.price), { ref: c.sku });
        break;
      }
      case 'addResident': {
        const list = L.residents ?? [];
        if (list.length >= MAX_RESIDENTS) throw new OfficeError(400, tr('o escritório já tem {0} moradores', [MAX_RESIDENTS]));
        const id = `r_${randomBytes(4).toString('hex')}`;
        const used = new Set(list.map((x) => x.name));
        const picked = pickName(id, used);
        const look = r.look === 'f' || r.look === 'm' ? r.look : picked.look;
        let name = picked.name;
        if (r.name !== undefined && r.name !== '') {
          const n = parseCharacterName(r.name);
          if (!n) throw new OfficeError(400, tr('nome inválido'));
          name = n;
        }
        L.residents = [...list, { id, name, look, seed: randomBytes(4).readUInt32LE(0), since: Date.now() }];
        break;
      }
      case 'removeResident': {
        const list = L.residents ?? [];
        if (!list.some((x) => x.id === r.id)) throw new OfficeError(404, tr('morador não encontrado'));
        L.residents = list.filter((x) => x.id !== r.id);
        break;
      }
      case 'pin': {
        if (typeof r.roomId !== 'string' || !r.roomId || r.roomId.length > 1024) throw new OfficeError(400, tr('sala de projeto inválida'));
        if (r.areaId === null || r.areaId === '') delete L.pins[r.roomId];
        else {
          const a = this.movable(r.areaId);
          if (!(r.roomId in L.pins) && Object.keys(L.pins).length >= OFFICE_LIMITS.pins) throw new OfficeError(400, tr('fixações demais'));
          L.pins[r.roomId] = a.id;
        }
        break;
      }
      default:
        throw new OfficeError(400, tr('operação inválida'));
    }
    this.layout = parseOffice(L);
    this.saveOffice();
    if (this.progress.spent !== spentBefore) this.saveProgress();
    this.deps.onChange?.();
    return { office: this.layout, progress: this.info() };
  }

  private saveOffice(): void {
    writeJsonFile(this.officeFile, this.layout);
  }

  private saveProgress(): void {
    writeJsonFile(this.progressFile, this.progress);
  }
}

/**
 * Rotas /api/office (só o próprio computador; a trava fica em http/app.ts):
 *   GET  /api/office  -> { office, progress }
 *   POST /api/office  {op, ...} -> { office, progress } | 4xx { error }
 */
export function createOfficeRoutes(
  svc: OfficeService,
  io: { readJson(req: IncomingMessage): Promise<unknown>; sendJson(res: ServerResponse, status: number, body: unknown): void },
  /** "Limpar conversas paradas" ({op:'clearIdle'}): tira do escritório os principais ociosos e diz quantos saíram. */
  clearIdle?: () => number,
): (req: IncomingMessage, res: ServerResponse) => void {
  return (req, res) => {
    const method = req.method ?? 'GET';
    if (method === 'GET' || method === 'HEAD') {
      io.sendJson(res, 200, { office: svc.office(), progress: svc.info() });
      return;
    }
    if (method !== 'POST') {
      req.resume();
      res.setHeader('Allow', 'GET, POST');
      io.sendJson(res, 405, { error: tr('método não permitido') });
      return;
    }
    io.readJson(req)
      .then((body) => {
        if (clearIdle && body && typeof body === 'object' && (body as { op?: unknown }).op === 'clearIdle') {
          io.sendJson(res, 200, { office: svc.office(), progress: svc.info(), cleared: clearIdle() });
          return;
        }
        io.sendJson(res, 200, svc.apply(body));
      })
      .catch((err: unknown) => {
        if (err instanceof OfficeError) io.sendJson(res, err.status, { error: err.message });
        else io.sendJson(res, 400, { error: errMsg(err) });
      });
  };
}
