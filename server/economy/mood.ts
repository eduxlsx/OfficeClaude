// Humor dos personagens, do lado do servidor (vale para as moedas, então não pode depender de qual página está aberta).
// A cada minuto, cada agente real presente ganha ou perde humor (shared/economy.ts moodDelta): trabalho longo sem
// pausa, espera de permissão e saldo negativo (sem café) derrubam; pausa, conforto, tarefa concluída e comemoração
// levantam. Os traços de personalidade (shared/world/persona-traits.ts) mudam o quanto. O humor médio dos principais
// presentes vira o fator das moedas (OfficeService.credit).
//   <dataDir>/mood.json  { v: 1, moods: { <agentId>: { m, at } } }  (0600; some depois de 7 dias sem ver o agente)
// Nada daqui vai para a rede além do número 0..100 de cada personagem do resumo.
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { clampMood, MOOD, MOOD_EVENTS, moodDelta, moodFactor, MOTIVATE_MS } from '../../shared/economy';
import type { AgentInfo } from '../../shared/types';
import { traitsFor } from '../../shared/world/persona-traits';
import { errMsg, log } from '../log';
import { tr } from '../../shared/i18n';

const KEEP_MS = 7 * 24 * 60 * 60_000;
const MAX = 2000;

interface Rec {
  m: number;
  at: number;
  /** Começo do trabalho sem pausa (ms) ou 0. */
  workSince: number;
  /** Tarefas concluídas já contadas. */
  done: number;
  /** O Gestor já passou para motivar neste trecho de trabalho. */
  motivated?: boolean;
}

export interface MoodDeps {
  dataDir: string | null;
  /** Agentes reais (sem demo). */
  agents: () => AgentInfo[];
  broke: () => boolean;
  comfort: () => number;
  onChange?: () => void;
  now?: () => number;
}

export class MoodService {
  private readonly file: string | null;
  private readonly recs = new Map<string, Rec>();
  private timer: ReturnType<typeof setInterval> | null = null;
  private dirty = false;

  constructor(private readonly deps: MoodDeps) {
    this.file = deps.dataDir ? join(deps.dataDir, 'mood.json') : null;
  }

  private now(): number {
    return this.deps.now?.() ?? Date.now();
  }

  load(): void {
    if (!this.file) return;
    try {
      const raw = JSON.parse(readFileSync(this.file, 'utf8')) as { moods?: Record<string, { m?: unknown; at?: unknown }> };
      const now = this.now();
      for (const [id, r] of Object.entries(raw.moods ?? {})) {
        if (typeof id !== 'string' || id.length > 200 || !Number.isFinite(r?.m) || !Number.isSafeInteger(r?.at)) continue;
        if (now - (r.at as number) > KEEP_MS) continue;
        this.recs.set(id, { m: clampMood(r.m as number), at: r.at as number, workSince: 0, done: -1 });
        if (this.recs.size >= MAX) break;
      }
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') log.warn(tr('{0} ilegível ({1}); começando do padrão.', [this.file, errMsg(err)]));
    }
  }

  start(): void {
    this.timer = setInterval(() => this.tick(), 60_000);
    this.timer.unref?.();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.save();
  }

  private rec(a: AgentInfo, now: number): Rec {
    let r = this.recs.get(a.id);
    if (!r) {
      // subagente começa no humor do principal
      const parent = a.parentId ? this.recs.get(a.parentId) : undefined;
      r = { m: parent?.m ?? MOOD.start, at: now, workSince: 0, done: -1 };
      this.recs.set(a.id, r);
    }
    return r;
  }

  private present(): AgentInfo[] {
    return this.deps.agents().filter((a) => a.status !== 'offline' && a.status !== 'done');
  }

  /** Um minuto de humor. */
  tick(): void {
    const now = this.now();
    const broke = this.deps.broke();
    const comfort = this.deps.comfort();
    for (const a of this.present()) {
      const r = this.rec(a, now);
      const status = a.status === 'working' || a.status === 'waiting' || a.status === 'shell' ? a.status : 'idle';
      if (status === 'working') r.workSince ||= now;
      else {
        r.workSince = 0;
        r.motivated = false;
      }
      // tarefa demorada: o Gestor passa na mesa e anima (a página mostra a visita dele)
      if (r.workSince && !r.motivated && now - r.workSince >= MOTIVATE_MS) {
        r.motivated = true;
        r.m += MOOD_EVENTS.motivate;
      }
      const done = a.tasks.filter((t) => t.status === 'completed').length;
      if (r.done >= 0 && done > r.done) r.m += (done - r.done) * MOOD_EVENTS.task;
      r.done = done;
      r.m = clampMood(r.m + moodDelta({ status, workingMin: r.workSince ? (now - r.workSince) / 60_000 : 0, broke, comfort, traits: traitsFor(a.seed) }));
      r.at = now;
    }
    for (const [id, r] of this.recs) if (now - r.at > KEEP_MS) this.recs.delete(id);
    this.dirty = true;
    this.save();
    this.deps.onChange?.();
  }

  moodOf(id: string): number | undefined {
    return this.recs.get(id)?.m;
  }

  /** Soma (ou tira) humor de um agente agora. */
  bump(id: string, delta: number): void {
    const r = this.recs.get(id);
    if (!r) return;
    r.m = clampMood(r.m + delta);
    r.at = this.now();
    this.dirty = true;
    this.deps.onChange?.();
  }

  /** Comemoração (turno longo concluído) ou motivação do Gestor: todos os presentes da sala ganham. */
  cheer(roomId: string, delta: number): void {
    for (const a of this.present()) if (a.roomId === roomId) this.bump(a.id, delta);
  }

  turnDone(a: AgentInfo): void {
    this.bump(a.id, MOOD_EVENTS.turnDone);
  }

  /** Média dos principais presentes (undefined sem ninguém). */
  average(): number | undefined {
    const ms = this.present()
      .filter((a) => a.kind === 'main')
      .map((a) => this.recs.get(a.id)?.m)
      .filter((m): m is number => m !== undefined);
    return ms.length ? ms.reduce((t, m) => t + m, 0) / ms.length : undefined;
  }

  factor(): number {
    const avg = this.average();
    return avg === undefined ? 1 : moodFactor(avg);
  }

  private save(): void {
    if (!this.file || !this.dirty) return;
    this.dirty = false;
    const moods: Record<string, { m: number; at: number }> = {};
    for (const [id, r] of this.recs) moods[id] = { m: Math.round(r.m * 100) / 100, at: r.at };
    try {
      mkdirSync(dirname(this.file), { recursive: true });
      writeFileSync(`${this.file}.tmp`, JSON.stringify({ v: 1, moods }), { mode: 0o600 });
      renameSync(`${this.file}.tmp`, this.file);
    } catch (err) {
      log.warn(tr('Não consegui gravar {0}: {1}', [this.file, errMsg(err)]));
    }
  }
}
