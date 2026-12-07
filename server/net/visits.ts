// Quem está visitando este escritório agora (a "visita vista"). Os colegas avisam pela rede online (mensagem direta
// assinada 'visit') ou pela consulta da rede local (cabeçalho VISIT_HEADER, conferido pelo IP do par). Cada aviso
// renova a presença; sem aviso há GUEST_TIMEOUT_MS, o visitante foi embora. A lista vai na meta do snapshot só para a
// própria página (que desenha o boneco do visitante e mostra o aviso). Nada daqui sai pela rede.
import { GUEST_ID_PREFIX, GUEST_TIMEOUT_MS, VISIT_OPS, type GuestInfo, type VisitOp } from '../../shared/network/social';
import { isIdentityId } from '../../shared/network/identity';

/** Andar opaco publicado por esta máquina ("f_" + 10 hex). */
export const FLOOR_ID_RE = /^f_[0-9a-f]{10}$/;

export interface VisitTrackerOptions {
  now?: () => number;
  /** A sala local de um andar opaco (NetIds.roomOf). */
  roomOf: (floor: string) => string | undefined;
  onChange: () => void;
  /** Um colega acabou de entrar (o aviso na página). */
  onArrive?: (g: { id: string; name: string; office: string }) => void;
}

interface Guest {
  id: string;
  name: string;
  office: string;
  roomId?: string;
  since: number;
  at: number;
}

/** Máximo de visitantes ao mesmo tempo (cada um vira um boneco). */
const MAX_GUESTS = 12;

export class VisitTracker {
  private readonly guests = new Map<string, Guest>();
  private readonly now: () => number;

  constructor(private readonly o: VisitTrackerOptions) {
    this.now = o.now ?? Date.now;
  }

  get count(): number {
    return this.guests.size;
  }

  /** Um aviso de visita de `peer` (já autenticado por quem chama), com o nome e o escritório que ele publica. */
  touch(peer: string, who: { name: string; office: string }, op: VisitOp, floor?: string): void {
    if (!isIdentityId(peer) || !VISIT_OPS.includes(op)) return;
    if (op === 'leave') {
      if (this.guests.delete(peer)) this.o.onChange();
      return;
    }
    const now = this.now();
    const roomId = floor && FLOOR_ID_RE.test(floor) ? this.o.roomOf(floor) : undefined;
    const g = this.guests.get(peer);
    if (!g) {
      if (this.guests.size >= MAX_GUESTS) return;
      this.guests.set(peer, { id: peer, name: who.name.slice(0, 40), office: who.office.slice(0, 40), roomId, since: now, at: now });
      this.o.onArrive?.({ id: peer, name: who.name.slice(0, 40), office: who.office.slice(0, 40) });
      this.o.onChange();
      return;
    }
    g.at = now;
    if (who.name) g.name = who.name.slice(0, 40);
    if (g.roomId !== roomId) {
      g.roomId = roomId;
      this.o.onChange();
    }
  }

  /** Tira quem não avisa há GUEST_TIMEOUT_MS (chamar a cada segundo). */
  sweep(): void {
    const now = this.now();
    let changed = false;
    for (const [k, g] of this.guests) {
      if (now - g.at > GUEST_TIMEOUT_MS) {
        this.guests.delete(k);
        changed = true;
      }
    }
    if (changed) this.o.onChange();
  }

  list(): GuestInfo[] {
    return [...this.guests.values()].map((g) => ({ id: GUEST_ID_PREFIX + g.id, name: g.name, office: g.office, ...(g.roomId ? { roomId: g.roomId } : {}), since: g.since }));
  }
}

/** Cabeçalho da consulta da rede local: "<id>;<op>;<andar>" -> partes, ou null. */
export function parseVisitHeader(v: string): { id: string; op: VisitOp; floor?: string } | null {
  const [id, op, floor] = v.split(';');
  if (!isIdentityId(id) || !VISIT_OPS.includes(op as VisitOp)) return null;
  if (floor && !FLOOR_ID_RE.test(floor)) return null;
  return { id, op: op as VisitOp, ...(floor ? { floor } : {}) };
}
