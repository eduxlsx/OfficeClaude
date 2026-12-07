// A rede do OfficeClaude montada: identidade local, resumo (projeção pura em summary.ts), porta de rede só leitura
// (listener.ts), descoberta UDP (discovery.ts) e pares com cache (peers.ts). server/index.ts cria um NetworkService,
// liga `start()`/`stop()` e entrega `routes` à API local e `identityMeta`/`networkMeta` ao Office (meta do snapshot).
// OFFICECLAUDE_NETWORK=0: nada abre (nem porta, nem UDP, nem consulta); a identidade continua (nome e escritório
// aparecem na página) e /api/net/peers responde com a rede desligada.
//
// A rede online própria (server/mesh/, porta TCP 4852) também mora aqui: ela publica o mesmo resumo, assinado, e os
// resumos dos membros entram na PeerRegistry como fonte 'mesh'. OFFICECLAUDE_MESH_PORT=0 desliga só ela.
import { networkInterfaces } from 'node:os';
import { join } from 'node:path';
import type { MeshAction, MeshDirectKind, MeshStatus } from '../../shared/network/mesh';
import { VISIT_HEADER, VISIT_OPS, type GuestInfo, type LoanPeer, type LoansResponse, type VisitMessage, type VisitPing } from '../../shared/network/social';
import type { NetIdentityMeta, NetMeta, NetOfficeSummary, NetPeersResponse, NetPing, NetStatus } from '../../shared/network/types';
import type { OfficeSnapshot } from '../../shared/types';
import { tr } from '../../shared/i18n';
import type { NetworkConfig } from '../config';
import { errMsg, log } from '../log';
import type { MeshConfig } from '../mesh/config';
import { isGlobalIpv6 } from '../mesh/invite';
import { MeshNode, type MeshActionResult, type MeshEvent } from '../mesh/node';
import { NoPortMapper, RouterPortMapper, type PortMapper } from '../mesh/portmap';
import { lanAddresses } from '../remote/tls';
import { Discovery } from './discovery';
import { IdentityStore } from './identity';
import { NetIds } from './ids';
import { defaultNetHosts, startNetListener, type NetListener } from './listener';
import { PeerRegistry, type SummaryFetcher } from './peers';
import { createNetRoutes } from './routes';
import { netPing, projectNetSummary } from './summary';
import { FLOOR_ID_RE, parseVisitHeader, VisitTracker } from './visits';

export interface NetworkServiceOptions {
  config: NetworkConfig;
  /** Pasta de dados (identity.json e peers.json). null = só em memória (testes). */
  dataDir: string | null;
  version: string;
  snapshot: () => Pick<OfficeSnapshot, 'rooms' | 'agents' | 'accounts'>;
  tokens: () => { day: number; week: number };
  /** Algo da meta mudou (identidade, online/total, estado da porta): republicar o snapshot. */
  onChange?: () => void;
  /** Um colega entrou para visitar este escritório (o aviso na página). */
  onGuest?: (g: { id: string; name: string; office: string }) => void;
  now?: () => number;
  fetcher?: SummaryFetcher;
  /** Host do bind da porta de rede (padrão 0.0.0.0; testes usam 127.0.0.1). */
  bindHost?: string;
  /** IPs da LAN para mostrar (padrão lanAddresses()). */
  addresses?: () => string[];
  /** Rede online própria (OFFICECLAUDE_MESH_PORT); ausente = desligada. */
  mesh?: MeshConfig;
  /** Testes: host do bind da malha, mapeador de porta e endpoints anunciados. */
  meshHost?: string;
  meshPortMapper?: PortMapper;
  meshAdvertise?: () => string[];
  meshReachable?: () => boolean;
  meshPublishMs?: number;
  onMeshEvent?: (e: MeshEvent) => void;
}

/** IPv6 globais (2000::/3) desta máquina, para anunciar direto na rede online. */
export function globalIpv6(): string[] {
  const out: string[] = [];
  for (const list of Object.values(networkInterfaces())) {
    for (const a of list ?? []) if (a.family === 'IPv6' && !a.internal && isGlobalIpv6(a.address) && !out.includes(a.address)) out.push(a.address);
  }
  return out;
}

/**
 * Nomes aceitos no Host da porta de rede (contra DNS rebinding; IPs literais sempre valem): o desta máquina (com e
 * sem .local), os hosts de OFFICECLAUDE_PEERS e OFFICECLAUDE_NETWORK_ALLOWED_HOSTS.
 */
export function netAllowedHosts(c: Pick<NetworkConfig, 'peers' | 'allowedHosts'>): string[] {
  const out = new Set(defaultNetHosts());
  for (const p of c.peers) out.add(p.host.toLowerCase());
  for (const h of c.allowedHosts) out.add(h.toLowerCase());
  return [...out];
}

/** Quanto tempo o resumo montado vale (vários pares pedindo ao mesmo tempo não refazem a projeção). */
const SUMMARY_TTL_MS = 2_000;

export class NetworkService {
  readonly identity: IdentityStore;
  readonly peers: PeerRegistry;
  private readonly ids = new NetIds();
  private readonly now: () => number;
  private listener?: NetListener;
  private discovery?: Discovery;
  private listenError?: string;
  private discoveryError?: string;
  private cached?: { at: number; summary: NetOfficeSummary };
  private levelSource?: () => number | undefined;
  /** A rede online; undefined com a rede desligada ou OFFICECLAUDE_MESH_PORT=0. */
  readonly mesh?: MeshNode;
  /** Quem está visitando este escritório agora (a visita vista). */
  readonly visits: VisitTracker;
  private visitTimer?: NodeJS.Timeout;
  /** Mensagens diretas da rede online por tipo (o empréstimo é ligado de fora, server/economy/loans.ts). */
  private readonly direct = new Map<MeshDirectKind, (from: string, body: unknown) => void>();
  private loansRoute?: () => { get(): LoansResponse; post(body: unknown): LoansResponse } | undefined;

  constructor(private readonly o: NetworkServiceOptions) {
    this.now = o.now ?? Date.now;
    this.visits = new VisitTracker({ now: this.now, roomOf: (f) => this.ids.roomOf(f), onChange: () => o.onChange?.(), onArrive: (g) => o.onGuest?.(g) });
    this.direct.set('visit', (from, body) => this.onVisitMessage(from, body));
    this.identity = new IdentityStore({
      file: o.dataDir ? join(o.dataDir, 'identity.json') : null,
      now: this.now,
      onChange: () => {
        this.cached = undefined;
        // Nome novo: os colegas ficam sabendo já, sem esperar o próximo anúncio.
        this.discovery?.announce();
        o.onChange?.();
      },
    });
    this.peers = new PeerRegistry({
      file: o.dataDir ? join(o.dataDir, 'peers.json') : null,
      manual: o.config.peers,
      selfId: () => this.identity.get().id,
      fetcher: o.fetcher,
      now: this.now,
      onChange: () => o.onChange?.(),
    });
    const mc = o.mesh;
    if (o.config.enabled && mc && mc.port > 0) {
      this.mesh = new MeshNode({
        port: mc.port,
        host: o.meshHost,
        file: o.dataDir ? join(o.dataDir, 'mesh.json') : null,
        selfId: () => this.identity.get().id,
        summary: () => this.summary(),
        onSummary: (s, link) => this.peers.onMeshSummary(s, link === 'direct' ? (this.meshAddress(s.id) ?? '') : ''),
        onBye: (id) => this.peers.onMeshBye(id),
        onDirect: (from, kind, body) => this.direct.get(kind)?.(from, body),
        onLeave: () => this.peers.dropMesh(),
        onChange: () => o.onChange?.(),
        now: this.now,
        portMapper: o.meshPortMapper ?? (mc.portMap ? new RouterPortMapper(() => this.addresses(), () => o.onChange?.()) : new NoPortMapper()),
        lan: () => this.addresses(),
        ipv6: globalIpv6,
        advertise: o.meshAdvertise,
        reachable: o.meshReachable,
        publishMs: o.meshPublishMs,
        onEvent: o.onMeshEvent,
      });
    }
  }

  /**
   * Gancho do nível do escritório (progressão local, ligado por outra parte do servidor). Sem gancho, ou devolvendo
   * undefined, o resumo sai sem `level`.
   */
  setLevelSource(fn: () => number | undefined): void {
    this.levelSource = fn;
    this.cached = undefined;
  }

  /** Lê identity.json e peers.json (antes de start). */
  load(): void {
    this.identity.load();
    this.peers.load();
  }

  start(): void {
    const c = this.o.config;
    if (!c.enabled) return;
    for (const w of c.warnings) log.warn(tr('   Rede: {0}.', [w]));
    this.listener = startNetListener({
      port: c.port,
      host: this.o.bindHost,
      summary: () => this.summary(),
      ping: () => this.ping(),
      rateLimit: { max: c.rateLimit, windowMs: 60_000 },
      allowedHosts: netAllowedHosts(c),
      visit: (value, ip) => this.onLanVisit(value, ip),
      onListening: () => {
        this.listenError = undefined;
        log.info(tr('   Rede: resumo só leitura em http://0.0.0.0:{0}/api/net/office ({1}).', [c.port, this.addresses().map((a) => `${a}:${c.port}`).join(', ') || tr('sem IP de rede local')]));
        this.o.onChange?.();
      },
      onError: (err) => {
        this.listenError = `${err.code ?? errMsg(err)} ${c.port}`;
        log.warn(
          err.code === 'EADDRINUSE'
            ? tr('   Rede: a porta {0} já está em uso; os colegas não vão ver este escritório (defina OFFICECLAUDE_NETWORK_PORT).', [c.port])
            : tr('   Rede: não deu para escutar na porta {0} ({1}); os colegas não vão ver este escritório.', [c.port, errMsg(err)]),
        );
        this.o.onChange?.();
      },
    });
    if (c.discoveryPort > 0) {
      this.discovery = new Discovery({
        port: c.discoveryPort,
        self: () => {
          const id = this.identity.get();
          return this.identity.configured() ? { id: id.id, name: id.name, office: id.office, port: c.port } : undefined;
        },
        onAnnounce: (a, ip) => this.peers.onAnnounce(a, ip),
        onListening: () => {
          this.discoveryError = undefined;
          log.info(tr('   Rede: descoberta automática na porta UDP {0}.', [c.discoveryPort]));
          this.o.onChange?.();
        },
        onError: (err) => {
          const first = !this.discoveryError;
          this.discoveryError = `${err.code ?? errMsg(err)} UDP ${c.discoveryPort}`;
          if (first) log.warn(tr('   Rede: descoberta automática com problema ({0}); use OFFICECLAUDE_PEERS=host:porta para achar os colegas.', [this.discoveryError]));
          this.o.onChange?.();
        },
      });
      this.discovery.start();
    } else log.info(tr('   Rede: descoberta automática desligada (OFFICECLAUDE_DISCOVERY_PORT=0); só os pares de OFFICECLAUDE_PEERS.'));
    if (c.peers.length) log.info(tr('   Rede: {0} par(es) manual(is) em OFFICECLAUDE_PEERS.', [c.peers.length]));
    this.peers.start();
    // visitantes que somem e, com visita, o resumo publicado mais vezes (ao vivo para quem visita)
    this.visitTimer = setInterval(() => {
      this.visits.sweep();
      if (this.visits.count) this.mesh?.publishSoon(2_500);
    }, 1_000);
    this.visitTimer.unref?.();
    for (const w of this.o.mesh?.warnings ?? []) log.warn(tr('   Rede online: {0}.', [w]));
    this.mesh?.start();
  }

  async stop(): Promise<void> {
    if (this.visitTimer) clearInterval(this.visitTimer);
    await this.mesh?.stop();
    await this.discovery?.stop();
    await this.listener?.close();
    await this.peers.stop();
  }

  /** O resumo que esta máquina publica; undefined sem nome/escritório (a porta responde 503). */
  summary(): NetOfficeSummary | undefined {
    if (!this.identity.configured()) return undefined;
    const now = this.now();
    if (this.cached && now - this.cached.at < SUMMARY_TTL_MS) return this.cached.summary;
    let level: number | undefined;
    try {
      level = this.levelSource?.();
    } catch {
      level = undefined;
    }
    const summary = projectNetSummary({ snapshot: this.o.snapshot(), identity: this.identity.get(), version: this.o.version, tokens: this.o.tokens(), level }, this.ids, now);
    this.ids.sweep();
    this.cached = { at: now, summary };
    return summary;
  }

  ping(): NetPing | undefined {
    return this.identity.configured() ? netPing(this.identity.get(), this.o.version) : undefined;
  }

  status(): NetStatus {
    const c = this.o.config;
    const listening = !!this.listener?.listening();
    const discovery = !!this.discovery?.active() && !this.discoveryError;
    const error = c.enabled ? (this.listenError ?? this.discoveryError) : undefined;
    return {
      enabled: c.enabled,
      listening,
      port: c.port,
      discovery,
      discoveryPort: c.discoveryPort,
      ...(error ? { error } : {}),
      addresses: c.enabled ? this.addresses() : [],
    };
  }

  identityMeta(): NetIdentityMeta {
    return this.identity.meta();
  }

  networkMeta(): NetMeta {
    return this.peers.meta(this.o.config.enabled, !!this.listener?.listening());
  }

  peersResponse(): NetPeersResponse {
    const self = this.o.config.enabled ? this.summary() : undefined;
    return { network: this.status(), ...(self ? { self } : {}), peers: this.o.config.enabled ? this.peers.list() : [] };
  }

  /** As rotas /api/net/* da porta local. */
  routes() {
    return createNetRoutes({
      identity: () => this.identity.response(),
      updateIdentity: (body) => this.identity.update(body),
      peers: () => this.peersResponse(),
      refresh: () => (this.o.config.enabled ? this.peers.refresh() : Promise.resolve()),
      mesh: () => this.meshStatus(),
      meshAction: (a) => this.meshAction(a),
      visit: (p) => this.visitPing(p),
      loans: () => this.loansRoute?.(),
    });
  }

  // ----------------------------------------------------------------------------------------------------------- visitas

  /** Visitantes para a meta do snapshot (só a própria página). */
  guests(): GuestInfo[] {
    return this.visits.list();
  }

  /**
   * POST /api/net/visit (a visita aberta nesta página, a cada ~2 s): avisa o anfitrião (rede online: mensagem direta;
   * rede local: o aviso vai na consulta) e consulta o resumo dele agora, para a visita ficar ao vivo.
   */
  visitPing(p: VisitPing): void {
    if (!this.o.config.enabled || !this.identity.configured()) return;
    const self = this.identity.get().id;
    const msg: VisitMessage = { op: p.op, ...(p.floor ? { floor: p.floor } : {}) };
    if (this.mesh?.memberOnline(p.peer)) this.mesh.sendDirect(p.peer, 'visit', msg);
    this.peers.focus(p.peer, { [VISIT_HEADER]: `${self};${p.op};${p.floor ?? ''}` });
  }

  /** Mensagem direta 'visit' de um membro da rede online. */
  private onVisitMessage(from: string, body: unknown): void {
    const b = body && typeof body === 'object' ? (body as Record<string, unknown>) : undefined;
    if (!b || !VISIT_OPS.includes(b.op as VisitMessage['op'])) return;
    const floor = typeof b.floor === 'string' && FLOOR_ID_RE.test(b.floor) ? b.floor : undefined;
    const who = this.peers.nameOf(from) ?? { name: '', office: '' };
    this.visits.touch(from, who, b.op as VisitMessage['op'], floor);
  }

  /** Aviso de visita na consulta da rede local: vale só de um par conhecido da LAN, vindo do IP dele. */
  private onLanVisit(value: string, ip: string): void {
    const v = parseVisitHeader(value);
    if (!v) return;
    const who = this.peers.lanPeerAt(v.id, ip);
    if (!who) return;
    this.visits.touch(v.id, who, v.op, v.floor);
  }

  // ----------------------------------------------------------------------------------------------------- mensagens

  /** Liga o tratamento de um tipo de mensagem direta (o empréstimo). */
  onDirect(kind: MeshDirectKind, fn: (from: string, body: unknown) => void): void {
    this.direct.set(kind, fn);
  }

  /** Manda uma mensagem direta assinada pela rede online; false sem rede online. */
  sendDirect(to: string, kind: MeshDirectKind, body: unknown): boolean {
    return !!this.mesh?.sendDirect(to, kind, body);
  }

  /** A rede online está ligada e esta máquina numa rede. */
  meshJoined(): boolean {
    return !!this.mesh?.joined;
  }

  /** Membros da rede online (para pedir empréstimo). */
  meshPeers(): LoanPeer[] {
    if (!this.mesh) return [];
    return this.mesh.status().members.filter((m) => m.name).map((m) => ({ id: m.id, name: m.name, office: m.office, online: m.online }));
  }

  /** Liga as rotas de empréstimo (o serviço mora em server/economy/loans.ts). */
  setLoansRoute(fn: () => { get(): LoansResponse; post(body: unknown): LoansResponse } | undefined): void {
    this.loansRoute = fn;
  }

  /** GET /api/net/mesh. */
  meshStatus(): MeshStatus {
    if (this.mesh) return this.mesh.status();
    return {
      enabled: false,
      joined: false,
      port: this.o.mesh?.port ?? 0,
      listening: false,
      portMap: { state: 'off' },
      ipv6: false,
      reachable: false,
      neighbors: 0,
      anyReachable: false,
      members: [],
    };
  }

  /** POST /api/net/mesh. */
  async meshAction(a: MeshAction): Promise<MeshActionResult> {
    if (!this.mesh) return { ok: false, status: 409, error: tr('a rede online está desligada (OFFICECLAUDE_NETWORK=0 ou OFFICECLAUDE_MESH_PORT=0)') };
    return this.mesh.action(a);
  }

  /** Um endpoint do cartão do membro (para mostrar na lista); undefined sem cartão. */
  private meshAddress(id: string): string | undefined {
    return this.mesh?.memberEndpoint(id);
  }

  private addresses(): string[] {
    try {
      return (this.o.addresses ?? lanAddresses)();
    } catch {
      return [];
    }
  }
}
