// Escritório montável e progressão (moedas e níveis), do lado do servidor.
//   <dataDir>/office.json   modo, áreas, móveis postos, fixações de projeto e inventário (shared/office.ts)
//   <dataDir>/progress.json XP, moedas ganhas e gastas e o que de cada dia já virou crédito (shared/progress.ts)
// Os créditos vêm SÓ das estatísticas reais do dia (server/history/daystats.ts): tarefas concluídas, prompts,
// subagentes, chamadas de ferramenta e dias com uso. Nada daqui vai para a rede, exceto o nível (número real).
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { IncomingMessage, ServerResponse } from 'node:http';
import {
  AREA_TYPES, areaItems, catalogItem, newId, OFFICE_LIMITS, OFFICE_MODES, ownedItems, parseItems, parseOffice,
  type AreaType, type OfficeArea, type OfficeLayout, type OfficeMode, type PlacedItem,
} from '../../shared/office';
import {
  AREA_TYPE_LEVEL, AREA_TYPE_PRICE, creditFor, EXPAND_LEVEL, EXPAND_PRICE, levelForXp, maxAreas, MODE_LEVEL, progressInfo,
  type DayWork, type ProgressInfo,
} from '../../shared/progress';
import { addDays, RETENTION_DAYS } from '../../shared/daystats';
import { tr } from '../../shared/i18n';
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
  const base: ProgressFile = { v: 1, xp: 0, earned: 0, spent: 0, credited: {} };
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
  return { v: 1, xp: num(r.xp), earned, spent: Math.min(num(r.spent), earned), credited };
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
  | { op: 'pin'; roomId: string; areaId: string | null };

export class OfficeService {
  private layout: OfficeLayout;
  private progress: ProgressFile;
  private readonly officeFile: string | null;
  private readonly progressFile: string | null;
  private timer: ReturnType<typeof setInterval> | null = null;
  private backfilled = false;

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

  /** Credita agora e a cada minuto. */
  start(): void {
    this.credit();
    this.timer = setInterval(() => this.credit(), 60_000);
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
    return progressInfo(this.progress.xp, this.progress.earned, this.progress.spent, this.streak());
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
    if (this.progress.xp !== before || this.progress.earned !== beforeEarned) {
      this.saveProgress();
      this.deps.onChange?.();
    }
  }

  // ------------------------------------------------------------------------------------------- operações

  private coins(): number {
    return this.progress.earned - this.progress.spent;
  }

  private spend(amount: number): void {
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
    const a = typeof id !== 'string' ? undefined : id === this.layout.manager.id ? this.layout.manager : this.layout.areas.find((x) => x.id === id);
    if (!a) throw new OfficeError(404, tr('sala não encontrada'));
    return a;
  }

  /** Uma sala que não é a do Gestor (essa é fixa: não sai, não muda de tipo nem vira dupla). */
  private movable(id: unknown) {
    const a = this.area(id);
    if (a.type === 'manager') throw new OfficeError(400, tr('a sala do Gestor é fixa'));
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
        const items = parseItems(r.items, a.span);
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
      .then((body) => io.sendJson(res, 200, svc.apply(body)))
      .catch((err: unknown) => {
        if (err instanceof OfficeError) io.sendJson(res, err.status, { error: err.message });
        else io.sendJson(res, 400, { error: errMsg(err) });
      });
  };
}
