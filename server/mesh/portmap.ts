// Abre a porta da rede online no roteador desta máquina: UPnP-IGD primeiro, NAT-PMP de reserva. Renova o lease a
// cada RENEW_MS e remove o mapeamento ao sair da rede ou desligar. Só fala com o roteador da LAN (upnp.ts, natpmp.ts).
// O IP "externo" informado pelo roteador pode ser privado ou CGNAT (100.64/10, provedor com NAT próprio): aí a porta
// não chega à internet e o estado vira 'cgnat'.
import type { MeshPortStatus } from '../../shared/network/mesh';
import { isPrivateIpv4 } from './invite';
import { gatewayGuesses, natpmpMap, natpmpUnmap } from './natpmp';
import { upnpMap, upnpUnmap, type IgdService } from './upnp';

/** Lease pedido ao roteador (s). */
export const LEASE_SEC = 3_600;
/** Renovação (bem antes do lease vencer); também é o intervalo para tentar de novo depois de falhar. */
export const RENEW_MS = 20 * 60_000;

export interface PortMapper {
  start(port: number): void;
  stop(): Promise<void>;
  status(): MeshPortStatus;
}

type Active = { kind: 'upnp'; svc: IgdService } | { kind: 'natpmp'; gateway: string };

export class RouterPortMapper implements PortMapper {
  private st: MeshPortStatus = { state: 'off' };
  private timer?: NodeJS.Timeout;
  private active?: Active;
  private port = 0;
  private running = false;
  private busy?: Promise<void>;

  constructor(
    private readonly lan: () => string[],
    private readonly onChange: () => void,
  ) {}

  start(port: number): void {
    if (this.running) return;
    this.running = true;
    this.port = port;
    this.st = { state: 'pending' };
    this.onChange();
    void this.attempt();
    this.timer = setInterval(() => void this.attempt(), RENEW_MS);
    this.timer.unref?.();
  }

  async stop(): Promise<void> {
    if (!this.running) return;
    this.running = false;
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
    await this.busy?.catch(() => {});
    const a = this.active;
    this.active = undefined;
    if (a?.kind === 'upnp') await upnpUnmap(a.svc, this.port);
    else if (a?.kind === 'natpmp') await natpmpUnmap(a.gateway, this.port);
    this.st = { state: 'off' };
  }

  status(): MeshPortStatus {
    return { ...this.st };
  }

  private attempt(): Promise<void> {
    if (this.busy) return this.busy;
    this.busy = this.run().finally(() => {
      this.busy = undefined;
    });
    return this.busy;
  }

  private async run(): Promise<void> {
    const port = this.port;
    const up = await upnpMap(port, LEASE_SEC);
    if (!this.running) return;
    if (up.ok) {
      this.active = { kind: 'upnp', svc: up.service };
      this.set(classify('upnp', up.externalIp));
      return;
    }
    const gws = [...(up.routerIp ? [up.routerIp] : []), ...gatewayGuesses(this.lan())].filter((g, i, a) => a.indexOf(g) === i);
    const pmp = await natpmpMap(gws, port, LEASE_SEC);
    if (!this.running) return;
    if (pmp.ok) {
      this.active = { kind: 'natpmp', gateway: pmp.gateway };
      this.set(classify('natpmp', pmp.externalIp));
      return;
    }
    this.active = undefined;
    this.set({ state: 'failed', detail: `${up.error}; ${pmp.error}`.slice(0, 60) });
  }

  private set(s: MeshPortStatus): void {
    const changed = JSON.stringify(s) !== JSON.stringify(this.st);
    this.st = s;
    if (changed) this.onChange();
  }
}

/** Mapeado, mas com IP externo privado/CGNAT = não chega à internet. */
export function classify(kind: 'upnp' | 'natpmp', externalIp: string | undefined): MeshPortStatus {
  if (externalIp && isPrivateIpv4(externalIp)) return { state: 'cgnat', externalIp, detail: kind };
  return externalIp ? { state: kind, externalIp } : { state: kind };
}

/** Sem roteador (testes, ou malha só na LAN). */
export class NoPortMapper implements PortMapper {
  private on = false;
  start(): void {
    this.on = true;
  }
  async stop(): Promise<void> {
    this.on = false;
  }
  status(): MeshPortStatus {
    return this.on ? { state: 'failed', detail: 'disabled' } : { state: 'off' };
  }
}
