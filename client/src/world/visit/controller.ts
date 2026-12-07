// O miolo da visita, sem DOM (testável): o resumo do colega vira o escritório do `Sim` (shared/world/office-from-peer.ts)
// e cada resumo novo (o poll de /api/net/peers) é aplicado como atualização, para os personagens não "pularem". Nada sai
// daqui: a visita só lê o que o servidor local já guardou do par.
import type { NetPeer } from '../../../../shared/network/types';
import type { OfficeSnapshot } from '../../../../shared/types';
import { applyPeerUpdate, officeFromPeer } from '../../../../shared/world/office-from-peer';
import type { VisitLight } from '../sim/sim';
import { peerFloors, visitLightOf } from './model';

export interface VisitControllerDeps {
  /** Publica o escritório da visita (o `store.pushReplay` do mundo da visita). */
  push(snap: OfficeSnapshot): void;
  now(): number;
  /** Algo mudou (faixa, painel, luzes). */
  changed?(): void;
}

export class PeerVisitController {
  readonly id: string;
  /** O par como está agora (o último que chegou do servidor local). */
  peer: NetPeer;
  snapshot: OfficeSnapshot;
  /** O par sumiu da lista do servidor (esquecido): a visita continua com o último que viu. */
  gone = false;

  constructor(
    peer: NetPeer,
    private readonly deps: VisitControllerDeps,
  ) {
    this.id = peer.id;
    this.peer = structuredClone(peer);
    this.snapshot = officeFromPeer(peerFloors(this.peer), deps.now(), { version: this.peer.summary?.version ?? '', hidden: !this.peer.online });
    deps.push(this.snapshot);
  }

  get light(): VisitLight {
    return visitLightOf(this.peer);
  }

  /** O par de novo, vindo de um poll (`undefined` = sumiu da lista). Outro id é ignorado. */
  update(peer: NetPeer | undefined): void {
    if (!peer) {
      if (!this.gone) {
        this.gone = true;
        this.deps.changed?.();
      }
      return;
    }
    if (peer.id !== this.id) return;
    this.gone = false;
    this.peer = structuredClone(peer);
    const next = applyPeerUpdate(this.snapshot, peerFloors(this.peer), this.deps.now(), !this.peer.online);
    if (next !== this.snapshot) {
      this.snapshot = next;
      this.deps.push(next);
    }
    this.deps.changed?.();
  }
}
