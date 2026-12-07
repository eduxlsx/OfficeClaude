// Descoberta automática na LAN (UDP, OFFICECLAUDE_DISCOVERY_PORT, 4850): a cada NET_DEFAULTS.announceMs esta máquina
// anuncia {app, v, id, name, office, port} por broadcast (255.255.255.255 e o broadcast de cada interface IPv4) e
// escuta os anúncios dos colegas. Quem recebe usa o IP de origem do datagrama + `port` para puxar o resumo
// (peers.ts). Ao desligar sai um `bye`. Anúncios são validados estritamente (validate.ts) e o próprio id é ignorado.
// Sem nome/escritório configurados, esta máquina não se anuncia (mas continua ouvindo os colegas).
// Em rede corporativa o broadcast pode não atravessar VLANs/VPN: para isso existe OFFICECLAUDE_PEERS.
import dgram from 'node:dgram';
import { networkInterfaces } from 'node:os';
import { NET_APP, NET_DEFAULTS, NET_PROTOCOL_VERSION, type NetAnnounce } from '../../shared/network/types';
import { parseNetAnnounce } from './validate';

export interface DiscoveryOptions {
  port: number;
  /** O que anunciar agora; undefined = não anunciar (identidade incompleta). */
  self: () => { id: string; name: string; office: string; port: number } | undefined;
  /** Um anúncio válido de outra máquina, com o IP de origem. */
  onAnnounce: (a: NetAnnounce, address: string) => void;
  onListening?: () => void;
  onError?: (err: NodeJS.ErrnoException) => void;
  intervalMs?: number;
  /** Destinos do broadcast (padrão: broadcastTargets()). */
  targets?: () => string[];
  /** Fábrica do socket (testes). */
  createSocket?: () => dgram.Socket;
}

/** Endereço de broadcast de uma interface IPv4 (endereço | ~máscara). */
export function broadcastOf(address: string, netmask: string): string | undefined {
  const a = address.split('.').map(Number);
  const m = netmask.split('.').map(Number);
  if (a.length !== 4 || m.length !== 4 || [...a, ...m].some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return undefined;
  return a.map((x, i) => (x | (~m[i] & 255)) & 255).join('.');
}

/** 255.255.255.255 e o broadcast de cada interface IPv4 externa (sem repetir). */
export function broadcastTargets(ifaces = networkInterfaces()): string[] {
  const out = new Set<string>(['255.255.255.255']);
  for (const list of Object.values(ifaces)) {
    for (const i of list ?? []) {
      if (i.family !== 'IPv4' || i.internal) continue;
      const b = broadcastOf(i.address, i.netmask);
      if (b && b !== i.address) out.add(b);
    }
  }
  return [...out];
}

export class Discovery {
  private socket?: dgram.Socket;
  private timer?: NodeJS.Timeout;
  private bound = false;

  constructor(private readonly o: DiscoveryOptions) {}

  /** Escutando de fato (bind deu certo). */
  active(): boolean {
    return this.bound;
  }

  start(): void {
    if (this.socket) return;
    const s = this.o.createSocket ? this.o.createSocket() : dgram.createSocket({ type: 'udp4', reuseAddr: true });
    this.socket = s;
    s.on('error', (err: NodeJS.ErrnoException) => {
      this.o.onError?.(err);
      if (!this.bound) this.stopTimer();
    });
    s.on('message', (msg, rinfo) => {
      const a = parseNetAnnounce(msg);
      if (!a) return;
      if (a.id === this.o.self()?.id) return;
      this.o.onAnnounce(a, rinfo.address);
    });
    s.on('listening', () => {
      this.bound = true;
      try {
        s.setBroadcast(true);
      } catch (err) {
        this.o.onError?.(err as NodeJS.ErrnoException);
      }
      this.o.onListening?.();
      this.announce();
      this.timer = setInterval(() => this.announce(), this.o.intervalMs ?? NET_DEFAULTS.announceMs);
      this.timer.unref?.();
    });
    s.bind(this.o.port);
  }

  /** Anuncia agora (ex.: logo depois de a pessoa escolher o nome). */
  announce(bye = false): void {
    const s = this.socket;
    const me = this.o.self();
    if (!s || !this.bound || !me) return;
    const msg: NetAnnounce = { app: NET_APP, v: NET_PROTOCOL_VERSION, id: me.id, name: me.name, office: me.office, port: me.port, ...(bye ? { bye: true as const } : {}) };
    const data = Buffer.from(JSON.stringify(msg));
    for (const target of (this.o.targets ?? broadcastTargets)()) {
      s.send(data, this.o.port, target, (err) => {
        // Interface sem rota para o broadcast (VPN, cabo solto): só ignora este destino.
        if (err && (err as NodeJS.ErrnoException).code !== 'ENETUNREACH' && (err as NodeJS.ErrnoException).code !== 'EHOSTUNREACH') this.o.onError?.(err as NodeJS.ErrnoException);
      });
    }
  }

  /** Para de anunciar, manda o `bye` e fecha o socket. */
  stop(): Promise<void> {
    this.stopTimer();
    const s = this.socket;
    this.socket = undefined;
    if (!s) return Promise.resolve();
    return new Promise((ok) => {
      const close = () => {
        this.bound = false;
        try {
          s.close(() => ok());
        } catch {
          ok();
        }
      };
      if (!this.bound || !this.o.self()) return close();
      const me = this.o.self()!;
      const data = Buffer.from(JSON.stringify({ app: NET_APP, v: NET_PROTOCOL_VERSION, id: me.id, name: me.name, office: me.office, port: me.port, bye: true }));
      const targets = (this.o.targets ?? broadcastTargets)();
      let left = targets.length;
      if (!left) return close();
      const done = () => {
        if (--left === 0) close();
      };
      for (const t of targets) s.send(data, this.o.port, t, done);
      setTimeout(close, 300).unref?.();
    });
  }

  private stopTimer(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
  }
}
