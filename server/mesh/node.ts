// A rede online própria do OfficeClaude: uma malha ponto a ponto entre as máquinas dos membros, sem servidor de
// terceiros. Esta máquina:
// - escuta a porta TCP da malha (4852, OFFICECLAUDE_MESH_PORT) só enquanto está numa rede (tem o segredo);
// - pede a porta ao próprio roteador (portmap.ts: UPnP-IGD, NAT-PMP) e anuncia os endpoints no seu cartão assinado
//   (IP público mapeado, IPv6 global, IPs da LAN);
// - mantém até MESH_LIMITS.neighbors conexões de saída com membros (alcançáveis primeiro) e aceita até
//   MESH_LIMITS.inbound de entrada; quem não prova o segredo cai, com backoff por IP;
// - a cada `publishMs` assina o próprio resumo (o mesmo NetOfficeSummary da rede local) e manda aos vizinhos com
//   TTL; cada nó repassa o que é novo (id, seq) aos outros vizinhos com TTL-1. Assim quem está atrás de CGNAT, sem
//   porta aberta, aparece por meio dos membros alcançáveis;
// - entrega à PeerRegistry (via `onSummary`/`onBye`) os resumos aceitos, que entram como fonte 'mesh'.
// Limite honesto: se nenhum membro é alcançável (todos sem porta aberta), ninguém se conecta. status() diz isso.
import { randomBytes } from 'node:crypto';
import { connect, createServer, type Server, type Socket } from 'node:net';
import { MESH_LIMITS, type MeshAction, type MeshDirectKind, type MeshLink, type MeshMemberView, type MeshStatus } from '../../shared/network/mesh';
import { NET_DEFAULTS, type NetOfficeSummary } from '../../shared/network/types';
import { tr } from '../../shared/i18n';
import { errMsg, log } from '../log';
import { summaryBytes } from '../net/summary';
import { signText, verifyText } from './crypto';
import { MeshConn, type CloseReason } from './conn';
import { decodeInvite, encodeInvite, formatEndpoint, isPublicAddress, normalizeHost, parseEndpoint } from './invite';
import { NoPortMapper, type PortMapper } from './portmap';
import { MeshStore } from './store';
import { checkDirect, checkEnvelope, handshakeText, parseMessage, signCard, signDirect, signEnvelope, type MemberCard, type SignedDirect, type SignedEnvelope } from './wire';

/** Payload de resumo maior que isto perde agentes da lista da visita até caber (as contagens continuam reais). */
const PAYLOAD_MAX = 96 * 1024;
const MAX_PENDING_INBOUND = 16;
const DIALS_PER_TICK = 3;
const DIAL_BACKOFF_MIN_MS = 5_000;
const DIAL_BACKOFF_MAX_MS = 10 * 60_000;
const AUTH_BACKOFF_MIN_MS = 2_000;
const AUTH_BACKOFF_MAX_MS = 10 * 60_000;
/** Uma conexão de fora (IP público) recebida há menos que isto = esta máquina é alcançável. */
const INBOUND_FRESH_MS = 10 * 60_000;

export type MeshEvent =
  | { type: 'open'; outbound: boolean; memberId?: string }
  | { type: 'close'; outbound: boolean; reason: CloseReason; memberId?: string }
  | { type: 'reject'; reason: string; from?: string };

export interface MeshNodeOptions {
  port: number;
  /** Host do bind (padrão "::" com IPv4 junto; cai para 0.0.0.0). Testes usam 127.0.0.1. */
  host?: string;
  /** <dataDir>/mesh.json; null = só em memória. */
  file: string | null;
  selfId: () => string;
  /** O resumo desta máquina (undefined sem nome/escritório: nada é publicado). */
  summary: () => NetOfficeSummary | undefined;
  onSummary: (s: NetOfficeSummary, link: MeshLink) => void;
  onBye: (id: string) => void;
  /** Mensagem direta de outro membro para esta máquina (visita, empréstimo), já conferida (assinatura, anti-replay). */
  onDirect?: (from: string, kind: MeshDirectKind, body: unknown) => void;
  /** Saiu da rede (ou trocou o segredo): os pares 'mesh' saem da lista. */
  onLeave?: () => void;
  onChange?: () => void;
  now?: () => number;
  portMapper?: PortMapper;
  /** IPv4 da LAN. */
  lan?: () => string[];
  /** IPv6 globais desta máquina. */
  ipv6?: () => string[];
  /** Endpoints anunciados (substitui o cálculo; testes). */
  advertise?: () => string[];
  /** Esta máquina é alcançável (substitui o cálculo; testes). */
  reachable?: () => boolean;
  publishMs?: number;
  gossipMs?: number;
  offlineAfterMs?: number;
  onEvent?: (e: MeshEvent) => void;
}

interface Member {
  id: string;
  card?: MemberCard;
  summary?: NetOfficeSummary;
  env?: SignedEnvelope;
  lastSeq: number;
  lastSeenAt?: number;
  bye?: boolean;
}

/** Backoff por chave (IP ou endpoint): dobra a cada falha, até o máximo. */
export class Backoff {
  private readonly m = new Map<string, { until: number; delay: number }>();
  constructor(
    private readonly min: number,
    private readonly max: number,
  ) {}
  blocked(key: string, now: number): boolean {
    const e = this.m.get(key);
    return !!e && now < e.until;
  }
  fail(key: string, now: number): void {
    if (this.m.size > 4096) for (const [k, v] of this.m) if (now >= v.until) this.m.delete(k);
    const e = this.m.get(key);
    const delay = e ? Math.min(this.max, e.delay * 2) : this.min;
    this.m.set(key, { until: now + delay, delay });
  }
  ok(key: string): void {
    this.m.delete(key);
  }
}

export type MeshActionResult = { ok: true; status: MeshStatus } | { ok: false; status: number; error: string };

export class MeshNode {
  readonly store: MeshStore;
  private server?: Server;
  private listening = false;
  /** Porta de fato (com port 0 nos testes, a que o sistema deu). */
  private boundPort = 0;
  private listenError?: string;
  private readonly conns = new Set<MeshConn>();
  private readonly members = new Map<string, Member>();
  private readonly dialBackoff = new Backoff(DIAL_BACKOFF_MIN_MS, DIAL_BACKOFF_MAX_MS);
  private readonly authBackoff = new Backoff(AUTH_BACKOFF_MIN_MS, AUTH_BACKOFF_MAX_MS);
  /** Endpoints que se revelaram esta própria máquina. */
  private readonly selfEndpoints = new Set<string>();
  private readonly portMapper: PortMapper;
  private readonly now: () => number;
  private timers: NodeJS.Timeout[] = [];
  private inboundPublicAt = 0;
  private ownSeq = 0;
  /** Mensagens diretas já vistas ("id:seq" -> quando), para não processar nem repassar duas vezes. */
  private readonly seenDirect = new Map<string, number>();
  private lastPublishAt = 0;
  private card?: MemberCard;
  private up = false;
  private stopped = false;

  constructor(private readonly o: MeshNodeOptions) {
    this.now = o.now ?? Date.now;
    this.store = new MeshStore(o.file);
    this.portMapper = o.portMapper ?? new NoPortMapper();
  }

  /** Porta TCP escutando (ou a configurada, antes do bind). */
  get port(): number {
    return this.boundPort || this.o.port;
  }

  get joined(): boolean {
    return !!this.store.state.secret;
  }

  /** Lê o mesh.json e, se esta máquina está numa rede, sobe a malha. */
  start(): void {
    this.store.load();
    for (const c of this.store.state.cards) this.members.set(c.id, { id: c.id, card: c, lastSeq: 0 });
    if (this.joined) void this.bringUp();
  }

  async stop(): Promise<void> {
    this.stopped = true;
    await this.bringDown(true);
    this.store.flush();
  }

  /** POST /api/net/mesh. */
  async action(a: MeshAction): Promise<MeshActionResult> {
    switch (a.action) {
      case 'create':
        await this.reset(randomBytes(32), []);
        log.info(tr('   Rede online: rede nova criada; compartilhe o código pela aba Online do painel Rede.'));
        break;
      case 'join': {
        const inv = decodeInvite(a.code);
        if (!inv) return { ok: false, status: 400, error: tr('código de convite inválido (confira se copiou inteiro, começando com OC1-)') };
        if (!inv.endpoints.length) return { ok: false, status: 400, error: tr('este código não traz o endereço de nenhum membro; peça um código novo a quem está na rede') };
        await this.reset(inv.secret, inv.endpoints.map(formatEndpoint));
        log.info(tr('   Rede online: entrando na rede com o código recebido.'));
        break;
      }
      case 'rotate':
        if (!this.joined) return { ok: false, status: 409, error: tr('este computador não está em nenhuma rede online') };
        await this.reset(randomBytes(32), []);
        log.info(tr('   Rede online: código novo gerado; quem só tem o antigo saiu da rede.'));
        break;
      case 'leave':
        await this.bringDown(true);
        this.clearNetwork();
        this.store.state.secret = undefined;
        this.store.flush();
        this.o.onLeave?.();
        log.info(tr('   Rede online: este computador saiu da rede.'));
        break;
    }
    this.o.onChange?.();
    return { ok: true, status: this.status() };
  }

  status(): MeshStatus {
    const now = this.now();
    const members: MeshMemberView[] = [];
    let anyReachable = this.reachable();
    for (const m of this.members.values()) {
      if (m.card?.reachable) anyReachable = true;
      const online = this.isOnline(m, now);
      const v: MeshMemberView = {
        id: m.id,
        name: m.summary?.name ?? '',
        office: m.summary?.office ?? '',
        online,
        link: this.linkOf(m.id, now),
        reachable: !!m.card?.reachable,
      };
      if (m.summary?.level !== undefined) v.level = m.summary.level;
      if (m.lastSeenAt) v.lastSeenAt = new Date(m.lastSeenAt).toISOString();
      members.push(v);
    }
    members.sort((a, b) => Number(b.online) - Number(a.online) || (a.name || a.id).localeCompare(b.name || b.id));
    const out: MeshStatus = {
      enabled: true,
      joined: this.joined,
      port: this.port,
      listening: this.listening,
      portMap: this.portMapper.status(),
      ipv6: this.ipv6().length > 0,
      reachable: this.joined && this.reachable(),
      neighbors: [...this.conns].filter((c) => c.isOpen && c.memberId).length,
      anyReachable: this.joined && anyReachable,
      members,
    };
    if (this.joined) out.code = this.inviteCode();
    if (this.listenError) out.error = this.listenError;
    return out;
  }

  /** O primeiro endpoint do cartão de um membro (para mostrar), ou o que esta máquina discou para chegar nele. */
  memberEndpoint(id: string): string | undefined {
    const ep = this.members.get(id)?.card?.endpoints[0];
    if (ep) return ep;
    return this.ready().find((x) => x.memberId === id && x.dialed)?.dialed;
  }

  /** Código de convite com os melhores endpoints conhecidos: alcançáveis e públicos primeiro. */
  inviteCode(): string {
    const secret = this.store.state.secret;
    if (!secret) return '';
    const pool: { ep: string; score: number }[] = [];
    const add = (ep: string, reachable: boolean) => {
      const e = parseEndpoint(ep);
      if (!e || pool.some((p) => p.ep === ep)) return;
      pool.push({ ep, score: (reachable ? 2 : 0) + (isPublicAddress(e.host) ? 1 : 0) });
    };
    for (const ep of this.endpoints()) add(ep, this.reachable());
    for (const m of this.members.values()) for (const ep of m.card?.endpoints ?? []) add(ep, !!m.card?.reachable);
    for (const ep of this.store.state.seeds) add(ep, false);
    pool.sort((a, b) => b.score - a.score);
    return encodeInvite({ secret, endpoints: pool.slice(0, MESH_LIMITS.codeEndpoints).map((p) => parseEndpoint(p.ep)!) });
  }

  /**
   * Manda uma mensagem direta assinada a um membro: pela conexão direta com ele, se houver; senão pelos vizinhos, que
   * repassam (TTL). false = esta máquina não está numa rede, o corpo é grande demais ou não há vizinho nenhum.
   */
  sendDirect(to: string, kind: MeshDirectKind, body: unknown): boolean {
    if (!this.up || !this.joined || to === this.o.selfId()) return false;
    const text = JSON.stringify(body);
    if (text.length > MESH_LIMITS.directBytes) return false;
    const dm = signDirect(this.store.state.signKey, { id: this.o.selfId(), to, seq: this.nextSeq(), kind, body: text });
    this.seenDirect.set(`${dm.id}:${dm.seq}`, this.now());
    return this.routeDirect(dm, MESH_LIMITS.ttl, undefined);
  }

  /** O membro está online (resumo recente) na rede online. */
  memberOnline(id: string): boolean {
    const m = this.members.get(id);
    return !!m && this.isOnline(m, this.now());
  }

  /** Publica o resumo agora (visita ao vivo), no máximo a cada `minMs`. */
  publishSoon(minMs = 2_000): void {
    if (!this.up || this.now() - this.lastPublishAt < minMs) return;
    this.tick();
  }

  // -------------------------------------------------------------------------------------------------------------
  // Ciclo de vida
  // -------------------------------------------------------------------------------------------------------------

  private async reset(secret: Buffer, seeds: string[]): Promise<void> {
    await this.bringDown(true);
    this.clearNetwork();
    this.o.onLeave?.();
    this.store.state.secret = secret;
    this.store.state.seeds = seeds;
    this.store.flush();
    // Espera a porta abrir: o código devolvido já leva os endpoints desta máquina.
    if (!this.stopped) await this.bringUp();
  }

  private clearNetwork(): void {
    this.members.clear();
    this.store.state.seeds = [];
    this.store.state.cards = [];
    this.selfEndpoints.clear();
    this.card = undefined;
  }

  private bringUp(): Promise<void> {
    if (this.up) return Promise.resolve();
    this.up = true;
    const listening = new Promise<void>((resolve) => this.listen(undefined, resolve));
    this.portMapper.start(this.o.port);
    const publishMs = this.o.publishMs ?? NET_DEFAULTS.pollMs;
    const every = (ms: number, fn: () => void) => {
      const t = setInterval(fn, ms);
      t.unref?.();
      this.timers.push(t);
    };
    every(publishMs, () => this.tick());
    every(this.o.gossipMs ?? 60_000, () => this.gossip());
    const first = setTimeout(() => this.tick(), 50);
    first.unref?.();
    this.timers.push(first);
    return listening;
  }

  private async bringDown(sayBye: boolean): Promise<void> {
    if (!this.up) return;
    this.up = false;
    for (const t of this.timers) clearInterval(t);
    this.timers = [];
    if (sayBye) {
      const s = this.o.summary();
      if (s) {
        const env = signEnvelope(this.store.state.signKey, { id: this.o.selfId(), seq: this.nextSeq(), kind: 'bye' });
        for (const c of this.ready()) c.send({ t: 'env', env, ttl: MESH_LIMITS.ttl });
      }
      for (const c of this.ready()) c.send({ t: 'bye' });
    }
    for (const c of [...this.conns]) c.close('local');
    this.conns.clear();
    const server = this.server;
    this.server = undefined;
    this.listening = false;
    this.boundPort = 0;
    if (server) await new Promise<void>((r) => server.close(() => r()));
    await this.portMapper.stop();
  }

  /** Abre a porta da malha; `done` é chamado quando ela abre ou falha de vez. */
  private listen(hostOverride: string | undefined, done: () => void): void {
    const host = hostOverride ?? this.o.host ?? '::';
    const server = createServer((sock) => this.accept(sock));
    this.server = server;
    server.on('error', (err: NodeJS.ErrnoException) => {
      if (!this.o.host && host === '::' && (err.code === 'EAFNOSUPPORT' || err.code === 'EADDRNOTAVAIL')) {
        server.close();
        if (this.server === server) this.listen('0.0.0.0', done);
        else done();
        return;
      }
      done();
      this.listening = false;
      this.listenError = `${err.code ?? errMsg(err)} ${this.o.port}`;
      log.warn(
        err.code === 'EADDRINUSE'
          ? tr('   Rede online: a porta {0} já está em uso; defina OFFICECLAUDE_MESH_PORT.', [this.o.port])
          : tr('   Rede online: não deu para escutar na porta {0} ({1}).', [this.o.port, errMsg(err)]),
      );
      this.o.onChange?.();
    });
    server.listen({ port: this.o.port, host, ...(host === '::' ? { ipv6Only: false } : {}) }, () => {
      done();
      if (this.server !== server) return;
      const addr = server.address();
      this.boundPort = typeof addr === 'object' && addr ? addr.port : this.o.port;
      this.listening = true;
      this.listenError = undefined;
      log.info(tr('   Rede online: conexões cifradas na porta TCP {0}.', [this.port]));
      this.o.onChange?.();
    });
  }

  // -------------------------------------------------------------------------------------------------------------
  // Conexões
  // -------------------------------------------------------------------------------------------------------------

  private accept(sock: Socket): void {
    const secret = this.store.state.secret;
    const ip = normalizeHost(sock.remoteAddress ?? '') ?? '';
    const now = this.now();
    const inbound = [...this.conns].filter((c) => !c.outbound);
    if (!secret || !this.up || !ip || this.authBackoff.blocked(ip, now) || inbound.length >= MESH_LIMITS.inbound || inbound.filter((c) => !c.isOpen).length >= MAX_PENDING_INBOUND) {
      sock.destroy();
      return;
    }
    this.track(new MeshConn(sock, false, secret, this.events(), this.now));
  }

  private dial(endpoint: string): void {
    const secret = this.store.state.secret;
    const e = parseEndpoint(endpoint);
    if (!secret || !e) return;
    this.dialBackoff.fail(endpoint, this.now());
    const sock = connect({ host: e.host, port: e.port });
    this.track(new MeshConn(sock, true, secret, this.events(), this.now, endpoint));
  }

  private track(c: MeshConn): void {
    this.conns.add(c);
  }

  private events() {
    return {
      onOpen: (c: MeshConn) => this.onOpen(c),
      onMessage: (c: MeshConn, m: unknown) => this.onMessage(c, m),
      onClose: (c: MeshConn, r: CloseReason) => this.onClose(c, r),
    };
  }

  private onOpen(c: MeshConn): void {
    const key = this.store.state.signKey;
    c.send({ t: 'hello', card: this.ownCard(), auth: signText(key, handshakeText(c.transcript!)), members: this.knownCards() });
  }

  private onClose(c: MeshConn, reason: CloseReason): void {
    this.conns.delete(c);
    const ip = normalizeHost(c.remoteIp) ?? c.remoteIp;
    // Quem ligou para cá e não chegou ao hello (não provou o segredo, mandou lixo, sumiu no meio): backoff por IP.
    if (!c.outbound && !c.memberId && reason !== 'local') this.authBackoff.fail(ip, this.now());
    this.o.onEvent?.({ type: 'close', outbound: c.outbound, reason, memberId: c.memberId });
    if (c.memberId) this.o.onChange?.();
  }

  private onMessage(c: MeshConn, raw: unknown): void {
    const msg = parseMessage(raw);
    if (!msg) return;
    if (msg.t === 'bye') return c.close('local');
    if (msg.t === 'hello') return this.onHello(c, msg.card, msg.auth, msg.members);
    // Antes do hello, nada mais vale.
    if (!c.memberId) return;
    if (msg.t === 'cards') return this.mergeCards(msg.members);
    if (msg.t === 'env') return this.onEnvelope(c, msg.env, msg.ttl);
    if (msg.t === 'dm') return this.onDirect(c, msg.dm, msg.ttl);
  }

  private onDirect(from: MeshConn, dm: SignedDirect, ttl: number): void {
    const now = this.now();
    if (this.seenDirect.size > 4096) for (const [k, at] of this.seenDirect) if (now - at > 11 * 60_000) this.seenDirect.delete(k);
    const r = checkDirect(dm, { selfId: this.o.selfId(), pinned: (id) => this.store.state.pins.get(id), seen: (k) => this.seenDirect.has(k), now });
    if (!r.ok) {
      if (r.reason !== 'seen' && r.reason !== 'self') this.o.onEvent?.({ type: 'reject', reason: `dm_${r.reason}`, from: from.memberId });
      return;
    }
    this.seenDirect.set(`${dm.id}:${dm.seq}`, now);
    if (dm.to === this.o.selfId()) {
      this.o.onDirect?.(dm.id, dm.kind, r.body);
      return;
    }
    if (ttl > 1) this.routeDirect(dm, ttl - 1, from);
  }

  /** Entrega ao destino pela conexão direta; sem ela, a todos os vizinhos (menos quem mandou), que repassam. */
  private routeDirect(dm: SignedDirect, ttl: number, from: MeshConn | undefined): boolean {
    const ready = this.ready();
    const direct = ready.find((c) => c.memberId === dm.to);
    if (direct) {
      direct.send({ t: 'dm', dm, ttl });
      return true;
    }
    let sent = false;
    for (const c of ready) {
      if (c === from || c.memberId === dm.id) continue;
      c.send({ t: 'dm', dm, ttl });
      sent = true;
    }
    return sent;
  }

  private onHello(c: MeshConn, card: MemberCard, auth: string, members: MemberCard[]): void {
    if (c.memberId || !c.transcript) return;
    if (!verifyText(card.pub, handshakeText(c.transcript), auth)) {
      this.o.onEvent?.({ type: 'reject', reason: 'hello_auth' });
      return c.close('auth');
    }
    if (card.id === this.o.selfId()) {
      if (c.dialed) this.selfEndpoints.add(c.dialed);
      return c.close('local');
    }
    const pins = this.store.state.pins;
    const pinned = pins.get(card.id);
    if (pinned && pinned !== card.pub) {
      this.o.onEvent?.({ type: 'reject', reason: 'hello_pin', from: card.id });
      return c.close('auth');
    }
    if (!this.members.has(card.id) && this.members.size >= MESH_LIMITS.members) return c.close('local');
    if (!pinned) pins.set(card.id, card.pub);
    c.memberId = card.id;
    this.authBackoff.ok(normalizeHost(c.remoteIp) ?? c.remoteIp);
    if (c.dialed) this.dialBackoff.ok(c.dialed);
    if (!c.outbound && isPublicAddress(c.remoteIp)) this.inboundPublicAt = this.now();
    this.upsertCard(card);
    // Duas conexões com o mesmo membro (os dois ligaram ao mesmo tempo): fica a de quem ligou com o menor id.
    const self = this.o.selfId();
    const initiatorOf = (x: MeshConn) => (x.outbound ? self : x.memberId!);
    for (const other of [...this.conns]) {
      if (other === c || other.memberId !== card.id || !other.isOpen) continue;
      const keepNew = initiatorOf(c) < initiatorOf(other);
      (keepNew ? other : c).close('local');
      if (!keepNew) return;
    }
    this.mergeCards(members);
    this.o.onEvent?.({ type: 'open', outbound: c.outbound, memberId: card.id });
    // O vizinho novo recebe já o resumo desta máquina e os últimos que ela conhece (TTL 1: ele não repassa).
    const own = this.ownEnvelope();
    if (own) c.send({ t: 'env', env: own, ttl: MESH_LIMITS.ttl });
    for (const m of this.members.values()) if (m.env && m.id !== card.id && m.env.kind === 'summary' && this.isOnline(m, this.now())) c.send({ t: 'env', env: m.env, ttl: 1 });
    this.store.save();
    this.o.onChange?.();
  }

  private onEnvelope(from: MeshConn, env: SignedEnvelope, ttl: number): void {
    const now = this.now();
    const pins = this.store.state.pins;
    const known = this.members.get(env.id);
    if (!known && this.members.size >= MESH_LIMITS.members) return;
    const r = checkEnvelope(env, { selfId: this.o.selfId(), pinned: (id) => pins.get(id), lastSeq: (id) => this.members.get(id)?.lastSeq ?? 0, now });
    if (!r.ok) {
      if (r.reason !== 'old_seq' && r.reason !== 'self') this.o.onEvent?.({ type: 'reject', reason: r.reason, from: from.memberId });
      return;
    }
    if (!pins.has(env.id)) {
      pins.set(env.id, env.pub);
      this.store.save();
    }
    const m = known ?? { id: env.id, lastSeq: 0 };
    this.members.set(env.id, m);
    m.lastSeq = env.seq;
    if (env.kind === 'summary' && r.summary) {
      m.env = env;
      m.summary = r.summary;
      m.lastSeenAt = now;
      m.bye = false;
      this.o.onSummary(r.summary, this.linkOf(env.id, now));
    } else if (env.kind === 'bye') {
      m.bye = true;
      m.env = undefined;
      this.o.onBye(env.id);
    }
    // Repasse: aos outros vizinhos já apresentados, com TTL-1.
    if (ttl > 1) for (const c of this.ready()) if (c !== from && c.memberId !== env.id) c.send({ t: 'env', env, ttl: ttl - 1 });
    this.o.onChange?.();
  }

  // -------------------------------------------------------------------------------------------------------------
  // Cartões
  // -------------------------------------------------------------------------------------------------------------

  private upsertCard(card: MemberCard): void {
    const m = this.members.get(card.id) ?? { id: card.id, lastSeq: 0 };
    if (!m.card || card.at >= m.card.at) m.card = card;
    this.members.set(card.id, m);
    this.store.state.cards = [...this.members.values()].map((x) => x.card).filter((x): x is MemberCard => !!x).slice(0, MESH_LIMITS.members);
    this.store.save();
  }

  private mergeCards(cards: MemberCard[]): void {
    const pins = this.store.state.pins;
    const self = this.o.selfId();
    for (const card of cards) {
      if (card.id === self) continue;
      const pinned = pins.get(card.id);
      if (pinned && pinned !== card.pub) continue;
      if (!this.members.has(card.id) && this.members.size >= MESH_LIMITS.members) continue;
      if (!pinned) pins.set(card.id, card.pub);
      this.upsertCard(card);
    }
  }

  private ownCard(): MemberCard {
    const endpoints = this.endpoints();
    const reachable = this.reachable();
    const c = this.card;
    if (c && c.reachable === reachable && c.endpoints.join(',') === endpoints.join(',') && c.id === this.o.selfId()) return c;
    this.card = signCard(this.store.state.signKey, { id: this.o.selfId(), endpoints, reachable, at: this.now() });
    return this.card;
  }

  private knownCards(): MemberCard[] {
    const out = [this.ownCard()];
    for (const m of this.members.values()) if (m.card && out.length < MESH_LIMITS.members) out.push(m.card);
    return out;
  }

  // -------------------------------------------------------------------------------------------------------------
  // Laço: publicar, religar, fofocar
  // -------------------------------------------------------------------------------------------------------------

  private tick(): void {
    if (!this.up) return;
    this.lastPublishAt = this.now();
    const env = this.ownEnvelope();
    if (env) for (const c of this.ready()) c.send({ t: 'env', env, ttl: MESH_LIMITS.ttl });
    this.dialMore();
  }

  private gossip(): void {
    if (!this.up) return;
    const msg = { t: 'cards', members: this.knownCards() };
    for (const c of this.ready()) c.send(msg);
  }

  private dialMore(): void {
    const now = this.now();
    const outbound = [...this.conns].filter((c) => c.outbound);
    let room = Math.min(MESH_LIMITS.neighbors - outbound.length, DIALS_PER_TICK);
    if (room <= 0) return;
    const connected = new Set([...this.conns].map((c) => c.memberId).filter(Boolean));
    const busy = new Set(outbound.map((c) => c.dialed));
    const mine = new Set(this.endpoints());
    const candidates: { ep: string; score: number }[] = [];
    const add = (ep: string, score: number) => {
      if (mine.has(ep) || this.selfEndpoints.has(ep) || busy.has(ep) || this.dialBackoff.blocked(ep, now) || candidates.some((x) => x.ep === ep)) return;
      candidates.push({ ep, score });
    };
    for (const m of this.members.values()) {
      if (connected.has(m.id) || !m.card) continue;
      for (const ep of m.card.endpoints) add(ep, (m.card.reachable ? 2 : 0) + (this.isOnline(m, now) ? 1 : 0));
    }
    // As sementes do código só enquanto não há vizinho nenhum (depois, os cartões dizem por onde ir).
    if (!connected.size) for (const ep of this.store.state.seeds) add(ep, 3);
    candidates.sort((a, b) => b.score - a.score);
    for (const c of candidates) {
      if (room-- <= 0) break;
      this.dial(c.ep);
    }
  }

  private ownEnvelope(): SignedEnvelope | undefined {
    let s = this.o.summary();
    if (!s || s.id !== this.o.selfId()) return undefined;
    // Resumo grande demais para um quadro: a lista da visita encurta (contagens reais ficam).
    if (summaryBytes(s) > PAYLOAD_MAX) {
      const floors = s.floors.map((f) => ({ ...f, agents: [...f.agents] }));
      s = { ...s, floors };
      while (summaryBytes(s) > PAYLOAD_MAX && floors.length) {
        const last = floors[floors.length - 1];
        last.agents.pop();
        if (!last.agents.length) floors.pop();
      }
    }
    return signEnvelope(this.store.state.signKey, { id: s.id, seq: this.nextSeq(), kind: 'summary', payload: JSON.stringify(s) });
  }

  private nextSeq(): number {
    this.ownSeq = Math.max(this.ownSeq + 1, this.now());
    return this.ownSeq;
  }

  // -------------------------------------------------------------------------------------------------------------
  // Estado
  // -------------------------------------------------------------------------------------------------------------

  /** Conexões abertas e já apresentadas (hello). */
  private ready(): MeshConn[] {
    return [...this.conns].filter((c) => c.isOpen && c.memberId);
  }

  private isOnline(m: Member, now: number): boolean {
    return !!m.lastSeenAt && !m.bye && now - m.lastSeenAt <= (this.o.offlineAfterMs ?? NET_DEFAULTS.offlineAfterMs);
  }

  private linkOf(id: string, now: number): MeshLink {
    if (this.ready().some((c) => c.memberId === id)) return 'direct';
    const m = this.members.get(id);
    return m && this.isOnline(m, now) ? 'relay' : 'none';
  }

  private ipv6(): string[] {
    try {
      return this.o.ipv6?.() ?? [];
    } catch {
      return [];
    }
  }

  private reachable(): boolean {
    if (this.o.reachable) return this.o.reachable();
    const st = this.portMapper.status().state;
    return st === 'upnp' || st === 'natpmp' || (this.inboundPublicAt > 0 && this.now() - this.inboundPublicAt < INBOUND_FRESH_MS);
  }

  /** Onde esta máquina aceita conexões: IP público mapeado, IPv6 global e IPs da LAN (no máximo 4). */
  endpoints(): string[] {
    if (!this.listening && !this.o.advertise) return [];
    if (this.o.advertise) return this.o.advertise().slice(0, MESH_LIMITS.endpoints);
    const port = this.port;
    const out: string[] = [];
    const push = (host: string) => {
      const ep = formatEndpoint({ host, port });
      if (!out.includes(ep) && parseEndpoint(ep)) out.push(ep);
    };
    const st = this.portMapper.status();
    if ((st.state === 'upnp' || st.state === 'natpmp') && st.externalIp) push(st.externalIp);
    for (const ip of this.ipv6()) push(normalizeHost(ip) ?? ip);
    for (const ip of this.o.lan?.() ?? []) push(ip);
    return out.slice(0, MESH_LIMITS.endpoints);
  }
}
