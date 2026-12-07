// Os colegas da rede: quem se anunciou na LAN (discovery.ts) mais a lista manual OFFICECLAUDE_PEERS. A cada
// NET_DEFAULTS.pollMs cada par é consultado (GET /api/net/office na porta de rede dele, timeout de
// NET_DEFAULTS.fetchTimeoutMs, corpo de no máximo NET_LIMITS.summaryBytes, validação estrita em validate.ts). Sem
// resposta nem anúncio há mais de NET_DEFAULTS.offlineAfterMs = offline (um `bye` marca na hora). O último resumo
// válido de cada par fica no cache <dataDir>/peers.json (NetPeerCacheFile), lido no start e gravado com debounce,
// e continua visível com o par offline. Par offline há mais de NET_DEFAULTS.forgetAfterMs sai do cache (os da lista
// manual nunca saem).
//
// A rede online própria (server/mesh/) é mais uma fonte, 'mesh': o resumo chega por push (onMeshSummary), já com a
// assinatura do dono conferida e validado pelo mesmo parseNetSummary; um par só da malha nunca é consultado por HTTP.
//
// A rede confia na LAN (sem autenticação nem criptografia), mas um anúncio forjado não pode derrubar a lista: ids
// novos são limitados por IP de origem (NEW_PER_IP) e por minuto (NEW_PER_MINUTE), o cache cheio despeja primeiro
// quem nunca respondeu com resumo, e um par que já respondeu e está online só aceita anúncio e bye vindos do host
// dele (o nome e o escritório exibidos vêm do resumo, não do anúncio).
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { isIdentityId, parseIdentityName } from '../../shared/network/identity';
import { NET_PUBLIC_ROUTES } from '../../shared/network/routes';
import { NET_DEFAULTS, NET_LIMITS, NET_PROTOCOL_VERSION } from '../../shared/network/types';
import type { NetAnnounce, NetMeta, NetOfficeSummary, NetPeer, NetPeerCacheFile, NetPeerSource } from '../../shared/network/types';
import { tr } from '../../shared/i18n';
import { errMsg, log } from '../log';
import { parseNetSummary } from './validate';

export interface PeerAddress {
  host: string;
  port: number;
}

/** Resultado de uma consulta: o JSON lido ou o erro curto. */
export type FetchResult = { ok: true; body: unknown } | { ok: false; error: string };
/** `headers`: cabeçalhos extras da consulta (o aviso da visita ao vivo, VISIT_HEADER). */
export type SummaryFetcher = (address: string, headers?: Record<string, string>) => Promise<FetchResult>;

export interface PeerRegistryOptions {
  /** <dataDir>/peers.json; null = só em memória. */
  file: string | null;
  /** OFFICECLAUDE_PEERS. */
  manual: readonly PeerAddress[];
  /** O id desta máquina (o próprio resumo, se aparecer, é ignorado). */
  selfId: () => string;
  fetcher?: SummaryFetcher;
  now?: () => number;
  pollMs?: number;
  offlineAfterMs?: number;
  forgetAfterMs?: number;
  /** Debounce da gravação do cache (padrão 2 s). */
  saveDelayMs?: number;
  /** Mudou algo que a página mostra (online/total, lista). */
  onChange?: () => void;
}

interface PeerState {
  id: string;
  name: string;
  office: string;
  address: string;
  sources: Set<NetPeerSource>;
  lastSeenAt?: number;
  lastCheckAt?: number;
  lastError?: string;
  /** `bye` recebido depois do último sinal de vida. */
  byeAt?: number;
  summary?: NetOfficeSummary;
  /** Veio do peers.json e ainda não deu sinal nesta execução: offline, mesmo com lastSeenAt recente. */
  cachedOnly?: boolean;
}

/** "host:porta" (IPv6 entre colchetes). */
export function formatAddress(host: string, port: number): string {
  return host.includes(':') ? `[${host}]:${port}` : `${host}:${port}`;
}

const ADDRESS = /^(?:\[[0-9a-fA-F:.]+\]|[A-Za-z0-9.-]{1,253}):\d{1,5}$/;
const MANUAL_PREFIX = 'manual:';
/** Par da LAN que não dá sinal há mais que isto só volta a ser consultado quando se anunciar de novo. */
const LAN_POLL_WINDOW_MS = 10 * 60_000;
/** Ids distintos aceitos por IP de origem (vários OfficeClaude na mesma máquina cabem; uma enxurrada, não). */
export const NEW_PER_IP = 4;
/** Pares novos aceitos por minuto, somando todos os IPs. O excesso é ignorado em silêncio. */
export const NEW_PER_MINUTE = 30;
/** Consultas imediatas de pares novos (sem resumo) em andamento ao mesmo tempo; o resto espera o pollAll. */
export const MAX_FRESH_POLLS = 8;

/** O host de "host:porta" (sem a porta e sem os colchetes de IPv6), em minúsculas. */
export function hostOf(address: string): string {
  let h = address;
  if (h.startsWith('[')) {
    const end = h.indexOf(']');
    h = end > 0 ? h.slice(1, end) : h.slice(1);
  } else if (h.includes(':') && h.indexOf(':') === h.lastIndexOf(':')) h = h.slice(0, h.indexOf(':'));
  return h.toLowerCase();
}

/** GET http://<address>/api/net/office com timeout e limite de bytes (o fetch global do Node). */
export function createSummaryFetcher(timeoutMs: number = NET_DEFAULTS.fetchTimeoutMs, maxBytes: number = NET_LIMITS.summaryBytes): SummaryFetcher {
  return async (address, extra) => {
    try {
      const res = await fetch(`http://${address}${NET_PUBLIC_ROUTES.office}`, {
        signal: AbortSignal.timeout(timeoutMs),
        redirect: 'error',
        headers: { ...(extra ?? {}), Accept: 'application/json' },
      });
      if (!res.ok) {
        await res.body?.cancel().catch(() => {});
        return { ok: false, error: res.status === 503 ? 'not_configured' : `HTTP ${res.status}` };
      }
      const len = Number(res.headers.get('content-length'));
      if (Number.isFinite(len) && len > maxBytes) {
        await res.body?.cancel().catch(() => {});
        return { ok: false, error: 'too_large' };
      }
      const reader = res.body?.getReader();
      if (!reader) return { ok: false, error: 'empty' };
      const chunks: Uint8Array[] = [];
      let size = 0;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.length;
        if (size > maxBytes) {
          await reader.cancel().catch(() => {});
          return { ok: false, error: 'too_large' };
        }
        chunks.push(value);
      }
      try {
        return { ok: true, body: JSON.parse(Buffer.concat(chunks).toString('utf8')) };
      } catch {
        return { ok: false, error: 'invalid' };
      }
    } catch (err) {
      const e = err as { name?: string; cause?: { code?: string } };
      if (e.name === 'TimeoutError' || e.name === 'AbortError') return { ok: false, error: 'timeout' };
      return { ok: false, error: e.cause?.code ?? errMsg(err) };
    }
  };
}

const isoOf = (ms: number | undefined) => (ms === undefined ? undefined : new Date(ms).toISOString());
const msOf = (v: unknown): number | undefined => {
  if (typeof v !== 'string' || v.length > 40) return undefined;
  const t = Date.parse(v);
  return Number.isNaN(t) ? undefined : t;
};

export class PeerRegistry {
  private readonly peers = new Map<string, PeerState>();
  /** "host:porta" da lista manual -> chave em `peers`. */
  private readonly manualKeys = new Map<string, string>();
  private readonly fetcher: SummaryFetcher;
  private readonly now: () => number;
  private readonly pollMs: number;
  private readonly offlineAfter: number;
  private readonly forgetAfter: number;
  private timer?: NodeJS.Timeout;
  private saveTimer?: NodeJS.Timeout;
  private polling?: Promise<void>;
  private readonly focusing = new Set<string>();
  private lastMeta = '';
  /** IP de origem -> ids que ele anunciou (para NEW_PER_IP). */
  private readonly idsByIp = new Map<string, Set<string>>();
  /** Janela de NEW_PER_MINUTE. */
  private newWindow = { start: 0, n: 0 };
  /** Consultas imediatas de pares sem resumo em andamento. */
  private freshPolls = 0;

  constructor(private readonly o: PeerRegistryOptions) {
    this.fetcher = o.fetcher ?? createSummaryFetcher();
    this.now = o.now ?? Date.now;
    this.pollMs = o.pollMs ?? NET_DEFAULTS.pollMs;
    this.offlineAfter = o.offlineAfterMs ?? NET_DEFAULTS.offlineAfterMs;
    this.forgetAfter = o.forgetAfterMs ?? NET_DEFAULTS.forgetAfterMs;
    for (const m of o.manual) {
      const address = formatAddress(m.host, m.port);
      const key = `${MANUAL_PREFIX}${address}`;
      this.manualKeys.set(address, key);
      this.peers.set(key, { id: key, name: m.host, office: '', address, sources: new Set(['manual']) });
    }
  }

  /** Lê o cache (peers.json). Pares do cache entram offline até darem sinal. */
  load(): void {
    if (!this.o.file) return;
    let raw: unknown;
    try {
      raw = JSON.parse(readFileSync(this.o.file, 'utf8'));
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') log.warn(tr('Rede: não consegui ler o cache dos pares {0} ({1}); começo sem ele.', [this.o.file, errMsg(err)]));
      return;
    }
    const r = raw as Partial<NetPeerCacheFile> | null;
    if (!r || r.v !== NET_PROTOCOL_VERSION || !Array.isArray(r.peers)) return;
    const now = this.now();
    for (const p of r.peers.slice(0, NET_LIMITS.peers)) {
      if (!p || typeof p !== 'object' || !isIdentityId(p.id)) continue;
      if (p.id === this.o.selfId()) continue;
      const sources = new Set<NetPeerSource>((Array.isArray(p.sources) ? p.sources : []).filter((s): s is NetPeerSource => s === 'lan' || s === 'manual' || s === 'mesh'));
      // Par só da malha pode não ter endereço (chega por repasse).
      if (typeof p.address !== 'string' || !(ADDRESS.test(p.address) || (p.address === '' && sources.has('mesh')))) continue;
      const lastSeen = msOf(p.lastSeenAt);
      const summary = p.summary ? (parseNetSummary(p.summary, p.id) ?? undefined) : undefined;
      // O que veio da lista manual só vale se o endereço continua nela.
      const manualKey = this.manualKeys.get(p.address);
      if (manualKey) sources.add('manual');
      else sources.delete('manual');
      if (!sources.size) sources.add('lan');
      if (!manualKey && lastSeen !== undefined && now - lastSeen > this.forgetAfter) continue;
      const state: PeerState = {
        id: p.id,
        name: parseIdentityName(p.name) ?? summary?.name ?? p.address,
        office: parseIdentityName(p.office) ?? summary?.office ?? '',
        address: p.address,
        sources,
        lastSeenAt: lastSeen,
        lastCheckAt: msOf(p.lastCheckAt),
        summary,
        cachedOnly: true,
      };
      if (manualKey) {
        this.peers.delete(manualKey);
        this.manualKeys.set(p.address, p.id);
      }
      this.peers.set(p.id, state);
    }
  }

  /** Começa a consultar (agora e a cada pollMs). */
  start(): void {
    if (this.timer) return;
    void this.pollAll();
    this.timer = setInterval(() => void this.pollAll(), this.pollMs);
    this.timer.unref?.();
  }

  async stop(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
    await this.polling?.catch(() => {});
    this.flush();
  }

  /** Anúncio UDP de um colega (já validado). `ip` é o IP de origem do pacote. */
  onAnnounce(a: NetAnnounce, ip: string): void {
    if (a.id === this.o.selfId()) return;
    const now = this.now();
    const from = ip.toLowerCase();
    const address = formatAddress(ip, a.port);
    let p = this.peers.get(a.id);
    if (!p) {
      if (!this.admitNew(a.id, from, now)) return;
      p = { id: a.id, name: a.name, office: a.office, address, sources: new Set(['lan']) };
      this.peers.set(a.id, p);
      if (a.bye) p.byeAt = now;
      else p.lastSeenAt = now;
      this.changed();
      if (!a.bye) this.pollFresh(p.id);
      return;
    }
    const manual = p.sources.has('manual');
    const fromHost = hostOf(p.address) === from;
    // Quem já respondeu com resumo só aceita anúncio de outro IP se não for manual e estiver offline (o colega
    // mudou de IP e o endereço antigo parou de responder). Senão é outra máquina usando o id dele: ignora.
    const trusted = fromHost || !p.summary || (!manual && !this.isOnline(p, now));
    if (!trusted) {
      if (!a.bye && !p.sources.has('lan')) {
        p.sources.add('lan');
        this.changed();
      }
      return;
    }
    p.sources.add('lan');
    if (a.bye) {
      // Bye só do próprio host; num par manual com nome DNS, quem decide é a consulta.
      if (fromHost) p.byeAt = now;
      this.changed();
      return;
    }
    // Com resumo, o nome e o escritório exibidos são os do resumo (a consulta atualiza).
    if (!p.summary) {
      p.name = a.name;
      p.office = a.office;
    }
    // Um par da lista manual mantém o endereço manual (é por onde se chega a ele de fato).
    const moved = !manual && p.address !== address;
    if (moved) p.address = address;
    p.lastSeenAt = now;
    p.byeAt = undefined;
    p.cachedOnly = undefined;
    this.changed();
    if (moved) {
      if (p.summary) void this.poll(p.id);
      else this.pollFresh(p.id);
    }
  }

  /**
   * Resumo de um membro da rede online (server/mesh/node.ts): assinatura e parseNetSummary já conferidos. `address`
   * = um endpoint do cartão dele ("ip:porta"), ou '' quando ele só chega por repasse.
   */
  onMeshSummary(summary: NetOfficeSummary, address: string): void {
    if (summary.id === this.o.selfId()) return;
    const now = this.now();
    let p = this.peers.get(summary.id);
    if (!p) {
      if (this.peers.size >= NET_LIMITS.peers + this.manualKeys.size && !this.evictOne(now)) return;
      p = { id: summary.id, name: summary.name, office: summary.office, address, sources: new Set(['mesh']) };
      this.peers.set(summary.id, p);
    }
    p.sources.add('mesh');
    if (!p.address || (!p.sources.has('lan') && !p.sources.has('manual') && address)) p.address = address;
    p.summary = summary;
    p.name = summary.name;
    p.office = summary.office;
    p.lastSeenAt = now;
    p.lastError = undefined;
    p.byeAt = undefined;
    p.cachedOnly = undefined;
    this.changed();
  }

  /** Bye assinado de um membro da rede online: offline na hora. */
  onMeshBye(id: string): void {
    const p = this.peers.get(id);
    if (!p?.sources.has('mesh')) return;
    p.byeAt = this.now();
    this.changed();
  }

  /** Esta máquina saiu da rede online (ou trocou o segredo): a fonte 'mesh' sai; quem só vinha dela sai da lista. */
  dropMesh(): void {
    let any = false;
    for (const [k, p] of this.peers) {
      if (!p.sources.delete('mesh')) continue;
      any = true;
      if (!p.sources.size) this.peers.delete(k);
    }
    if (any) this.changed();
  }

  /** Consulta todos agora (POST /api/net/refresh). */
  refresh(): Promise<void> {
    return this.pollAll();
  }

  /** Pares conhecidos: online primeiro, depois por nome. */
  list(): NetPeer[] {
    const now = this.now();
    return [...this.peers.values()]
      .map((p) => this.view(p, now))
      .sort((a, b) => Number(b.online) - Number(a.online) || a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
  }

  meta(enabled: boolean, listening: boolean): NetMeta {
    const now = this.now();
    let online = 0;
    for (const p of this.peers.values()) if (this.isOnline(p, now)) online++;
    return { enabled, listening, online, total: this.peers.size };
  }

  /** Grava o cache agora (desligando). */
  flush(): void {
    if (this.saveTimer) clearTimeout(this.saveTimer);
    this.saveTimer = undefined;
    if (!this.o.file) return;
    const now = this.now();
    const peers = [...this.peers.values()].filter((p) => isIdentityId(p.id)).map((p) => this.view(p, now));
    const data: NetPeerCacheFile = { v: NET_PROTOCOL_VERSION, peers };
    try {
      mkdirSync(dirname(this.o.file), { recursive: true });
      const tmp = `${this.o.file}.tmp`;
      writeFileSync(tmp, `${JSON.stringify(data)}\n`, { mode: 0o600 });
      renameSync(tmp, this.o.file);
    } catch (err) {
      log.warnOnce(`peers-save:${errMsg(err)}`, tr('Rede: não consegui gravar o cache dos pares {0} ({1}).', [this.o.file, errMsg(err)]));
    }
  }

  private isOnline(p: PeerState, now: number): boolean {
    if (p.lastSeenAt === undefined || p.cachedOnly) return false;
    if (p.byeAt !== undefined && p.byeAt >= p.lastSeenAt) return false;
    return now - p.lastSeenAt <= this.offlineAfter;
  }

  private view(p: PeerState, now: number): NetPeer {
    const out: NetPeer = {
      id: p.id,
      name: p.name,
      office: p.office,
      address: p.address,
      sources: [...p.sources].sort() as NetPeerSource[],
      online: this.isOnline(p, now),
    };
    if (p.lastSeenAt !== undefined) out.lastSeenAt = isoOf(p.lastSeenAt);
    if (p.lastCheckAt !== undefined) out.lastCheckAt = isoOf(p.lastCheckAt);
    if (p.lastError) out.lastError = p.lastError;
    if (p.summary) out.summary = p.summary;
    return out;
  }

  private pollAll(): Promise<void> {
    if (this.polling) return this.polling;
    const now = this.now();
    this.forget(now);
    const keys = [...this.peers.values()]
      // Só quem tem endereço HTTP (LAN ou manual): par só da malha chega por push.
      .filter((p) => p.sources.has('manual') || (p.sources.has('lan') && p.lastSeenAt !== undefined && now - p.lastSeenAt <= LAN_POLL_WINDOW_MS && !(p.byeAt !== undefined && p.byeAt >= p.lastSeenAt)))
      .map((p) => p.id);
    this.polling = Promise.all(keys.map((k) => this.poll(k)))
      .then(() => this.changed())
      .finally(() => {
        this.polling = undefined;
      });
    return this.polling;
  }

  /**
   * Visita ao vivo: consulta este par agora (só quem tem endereço da rede local ou manual), levando o aviso da visita.
   * No máximo uma consulta em andamento por par.
   */
  focus(id: string, headers?: Record<string, string>): void {
    const p = this.peers.get(id);
    if (!p || !(p.sources.has('manual') || p.sources.has('lan')) || this.focusing.has(id)) return;
    this.focusing.add(id);
    void this.poll(id, headers).finally(() => this.focusing.delete(id));
  }

  /** O par é da rede local (ou manual) e o IP dele é este. */
  lanPeerAt(id: string, ip: string): { name: string; office: string } | undefined {
    const p = this.peers.get(id);
    if (!p || !(p.sources.has('manual') || p.sources.has('lan'))) return undefined;
    const a = hostOf(p.address).replace(/^\[|\]$/g, '').toLowerCase();
    const b = ip.replace(/^::ffff:/, '').toLowerCase();
    return a === b ? { name: p.name, office: p.office } : undefined;
  }

  /** Nome e escritório de um par conhecido (de qualquer fonte). */
  nameOf(id: string): { name: string; office: string } | undefined {
    const p = this.peers.get(id);
    return p ? { name: p.name || p.summary?.name || '', office: p.office || p.summary?.office || '' } : undefined;
  }

  private async poll(key: string, headers?: Record<string, string>): Promise<void> {
    const p = this.peers.get(key);
    if (!p) return;
    const address = p.address;
    const r = await this.fetcher(address, headers);
    const cur = this.peers.get(key);
    if (!cur || cur.address !== address) return;
    cur.lastCheckAt = this.now();
    if (!r.ok) {
      cur.lastError = r.error.slice(0, 60);
      this.changed();
      return;
    }
    const known = isIdentityId(key) ? key : undefined;
    const summary = parseNetSummary(r.body);
    if (!summary) {
      cur.lastError = 'invalid';
      this.changed();
      return;
    }
    if (summary.id === this.o.selfId()) {
      cur.lastError = 'self';
      this.changed();
      return;
    }
    let target = cur;
    if (known !== summary.id) {
      // Endereço manual que respondeu pela primeira vez (ou passou a ser outra máquina): troca a chave pelo id real.
      if (!cur.sources.has('manual')) {
        cur.lastError = 'invalid';
        this.changed();
        return;
      }
      this.peers.delete(key);
      const existing = this.peers.get(summary.id);
      target = existing ?? { ...cur, id: summary.id };
      target.sources.add('manual');
      target.address = address;
      this.peers.set(summary.id, target);
      this.manualKeys.set(address, summary.id);
    }
    target.summary = summary;
    target.name = summary.name;
    target.office = summary.office;
    target.lastSeenAt = this.now();
    target.lastCheckAt = target.lastSeenAt;
    target.lastError = undefined;
    target.byeAt = undefined;
    target.cachedOnly = undefined;
    this.changed();
  }

  /** Tira do cache quem está offline há mais de forgetAfter (nunca os da lista manual). */
  private forget(now: number): void {
    for (const [k, p] of this.peers) {
      if (p.sources.has('manual')) continue;
      const last = p.lastSeenAt ?? p.lastCheckAt ?? 0;
      if (now - last > this.forgetAfter) this.peers.delete(k);
    }
  }

  /** Id novo vindo de `ip`: cabe nos limites (por IP, por minuto e no cache)? Se couber, já conta nos limites. */
  private admitNew(id: string, ip: string, now: number): boolean {
    let ids = this.idsByIp.get(ip);
    if (ids) for (const k of ids) if (!this.peers.has(k)) ids.delete(k);
    if (ids && ids.size >= NEW_PER_IP) return false;
    if (now - this.newWindow.start >= 60_000) this.newWindow = { start: now, n: 0 };
    if (this.newWindow.n >= NEW_PER_MINUTE) return false;
    if (this.peers.size >= NET_LIMITS.peers + this.manualKeys.size && !this.evictOne(now)) return false;
    this.newWindow.n++;
    if (!ids) {
      if (this.idsByIp.size >= 4096) {
        for (const [k, v] of this.idsByIp) if (![...v].some((x) => this.peers.has(x))) this.idsByIp.delete(k);
      }
      ids = new Set();
      this.idsByIp.set(ip, ids);
    }
    ids.add(id);
    return true;
  }

  /** Consulta imediata de um par sem resumo, se não houver MAX_FRESH_POLLS em andamento (senão espera o pollAll). */
  private pollFresh(key: string): void {
    if (this.freshPolls >= MAX_FRESH_POLLS) return;
    this.freshPolls++;
    void this.poll(key).finally(() => {
      this.freshPolls--;
    });
  }

  /**
   * Cache cheio: sai primeiro o par da LAN que nunca respondeu com resumo (o visto há mais tempo), depois o par com
   * resumo que está offline (idem). Se sobrarem só manuais e pares online com resumo, ninguém sai (false) e o
   * anúncio novo é que fica de fora.
   */
  private evictOne(now: number): boolean {
    let bare: PeerState | undefined;
    let stale: PeerState | undefined;
    const older = (x: PeerState, y: PeerState | undefined) => !y || (x.lastSeenAt ?? 0) < (y.lastSeenAt ?? 0);
    for (const p of this.peers.values()) {
      if (p.sources.has('manual')) continue;
      if (!p.summary) {
        if (older(p, bare)) bare = p;
      } else if (!this.isOnline(p, now) && older(p, stale)) stale = p;
    }
    const out = bare ?? stale;
    if (!out) return false;
    this.peers.delete(out.id);
    return true;
  }

  private changed(): void {
    if (this.o.file && !this.saveTimer) {
      this.saveTimer = setTimeout(() => this.flush(), this.o.saveDelayMs ?? 2_000);
      this.saveTimer.unref?.();
    }
    const m = this.meta(true, true);
    const key = `${m.online}/${m.total}`;
    if (key !== this.lastMeta) {
      this.lastMeta = key;
      this.o.onChange?.();
    }
  }
}
