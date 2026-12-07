// Tokens do resumo de rede: entrada + saída de todos os agentes REAIS, hoje e nos últimos 7 dias corridos (hoje e os 6
// anteriores), lidos do "Meu dia" (server/history/daystats.ts) sempre com a fonte `real`: agentes do modo
// demonstração nunca entram. Valores exatos (inteiros), sem inflar nem arredondar. Os dias passados não mudam: ficam
// guardados; o de hoje é relido a cada `ttlMs`.
import { addDays } from '../../shared/daystats';
import type { DayStatsService } from '../history/daystats';

export interface NetTokensOptions {
  stats: Pick<DayStatsService, 'day' | 'today' | 'tz'>;
  now?: () => number;
  /** Quanto tempo o total de hoje vale antes de reler (padrão 15 s). */
  ttlMs?: number;
}

export class NetTokens {
  private readonly past = new Map<string, number>();
  private todayCache?: { key: string; at: number; value: number };
  private readonly now: () => number;
  private readonly ttl: number;

  constructor(private readonly o: NetTokensOptions) {
    this.now = o.now ?? Date.now;
    this.ttl = o.ttlMs ?? 15_000;
  }

  read(): { day: number; week: number } {
    const today = this.o.stats.today();
    const now = this.now();
    let day: number;
    if (this.todayCache && this.todayCache.key === today && now - this.todayCache.at < this.ttl) day = this.todayCache.value;
    else {
      day = this.dayTotal(today);
      this.todayCache = { key: today, at: now, value: day };
    }
    let week = day;
    const keep = new Set<string>();
    for (let i = 1; i < 7; i++) {
      const key = addDays(today, -i);
      keep.add(key);
      let v = this.past.get(key);
      if (v === undefined) {
        v = this.dayTotal(key);
        this.past.set(key, v);
      }
      week += v;
    }
    for (const k of this.past.keys()) if (!keep.has(k)) this.past.delete(k);
    return { day, week };
  }

  private dayTotal(key: string): number {
    const r = this.o.stats.day(key, this.o.stats.tz, 'real');
    if (!r) return 0;
    const c = r.stats.totals.counts;
    const n = (v: number) => (Number.isFinite(v) && v > 0 ? Math.floor(v) : 0);
    return n(c.tokensIn) + n(c.tokensOut);
  }
}
