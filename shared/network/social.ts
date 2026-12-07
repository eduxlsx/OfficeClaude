// CONTRATO das visitas vistas e dos empréstimos entre colegas (PLANO.md, seção 4). Tipos puros, sem Node nem DOM.
//
// Visita vista: quem visita o escritório de um colega avisa o anfitrião (mensagem direta assinada na rede online, ou
// um cabeçalho na consulta da rede local) de que entrou, em qual andar está (o id opaco "f_..." que o próprio
// anfitrião publicou) e de que saiu. O anfitrião desenha o boneco do visitante andando pelo escritório e mostra um
// aviso. Só o id da identidade e o andar circulam; o nome vem do resumo que o visitante já publica.
//
// Empréstimo: um colega pede moedas a outro (valor e parcelas); quem empresta escolhe os juros (15% a 40%) e aceita
// ou recusa; quem pediu confirma; as parcelas saem sozinhas a cada 24 h. Só na rede online (mensagens assinadas). As
// moedas são do jogo: nada de dinheiro de verdade.

/** Rotas LOCAIS (porta da interface; mesma trava de /api/net/*). */
export const SOCIAL_LOCAL_ROUTES = {
  /** POST VisitPing -> 204: a visita aberta avisa o anfitrião (a cada ~2 s) e pede o resumo dele ao vivo. */
  visit: '/api/net/visit',
  /** GET -> LoansResponse. POST LoanAction -> LoansResponse (400 {error}). */
  loans: '/api/net/loans',
} as const;

/** Cabeçalho da consulta da rede local com a visita: "<id da identidade>;<op>;<id do andar ou vazio>". */
export const VISIT_HEADER = 'x-officeclaude-visit';

export type VisitOp = 'enter' | 'move' | 'leave';
export const VISIT_OPS: readonly VisitOp[] = ['enter', 'move', 'leave'];

/** Corpo de POST /api/net/visit (da página para o próprio servidor). */
export interface VisitPing {
  /** NetPeer.id do anfitrião. */
  peer: string;
  op: VisitOp;
  /** Id opaco do andar onde o visitante está ("f_..."), se estiver num andar. */
  floor?: string;
}

/** Corpo da mensagem direta 'visit' (de visitante para anfitrião). */
export interface VisitMessage {
  op: VisitOp;
  floor?: string;
}

/** Um visitante no escritório desta máquina (meta.guests do snapshot). */
export interface GuestInfo {
  /** "guest:" + NetIdentity.id do visitante. */
  id: string;
  /** Nome do visitante (do resumo dele; só texto). */
  name: string;
  office: string;
  /** Sala local onde ele está (id local: só vai para a própria página), ou ausente (andando pelo prédio). */
  roomId?: string;
  /** Desde quando está aqui (ms). */
  since: number;
}

export const GUEST_ID_PREFIX = 'guest:';
/** Sem notícia do visitante há mais que isto, ele foi embora. */
export const GUEST_TIMEOUT_MS = 15_000;
/** Intervalo do aviso da visita e da consulta ao vivo. */
export const VISIT_PING_MS = 2_000;

// ---------------------------------------------------------------------------------------------------------------
// Empréstimos
// ---------------------------------------------------------------------------------------------------------------

export type LoanRole = 'borrower' | 'lender';
/**
 * - requested: pedido feito, esperando quem empresta.
 * - offered: quem empresta aceitou com os juros (as moedas já saíram dele, guardadas até a confirmação).
 * - active: quem pediu confirmou e recebeu; parcelas correndo.
 * - paid: tudo pago. declined: recusado (ou a proposta recusada, com as moedas devolvidas). expired: sem resposta.
 */
export type LoanStatus = 'requested' | 'offered' | 'active' | 'paid' | 'declined' | 'expired';

export interface LoanView {
  id: string;
  role: LoanRole;
  /** NetIdentity.id do outro lado. */
  peer: string;
  peerName: string;
  amount: number;
  installments: number;
  /** Juros escolhidos por quem empresta (15..40), a partir de 'offered'. */
  rate?: number;
  /** Total com juros e acréscimo do parcelamento (a partir de 'offered'). */
  total?: number;
  /** Valor de cada parcela. */
  installment?: number;
  /** Parcelas já pagas. */
  paid: number;
  status: LoanStatus;
  createdAt: number;
  /** Próxima parcela (ms), com o empréstimo ativo. */
  nextDueAt?: number;
}

/** Um colega da rede online a quem dá para pedir. */
export interface LoanPeer {
  id: string;
  name: string;
  office: string;
  online: boolean;
}

export interface LoansResponse {
  /** A rede online está ligada e esta máquina está numa rede. */
  enabled: boolean;
  loans: LoanView[];
  peers: LoanPeer[];
}

export type LoanAction =
  | { op: 'request'; peer: string; amount: number; installments: number }
  | { op: 'offer'; id: string; rate: number }
  | { op: 'accept'; id: string }
  | { op: 'decline'; id: string };

/** Corpo da mensagem direta 'loan'. `mid` = id da mensagem (a confirmação 'ack' cita ele). */
export type LoanMessage =
  | { op: 'request'; mid: string; id: string; amount: number; installments: number }
  | { op: 'offer'; mid: string; id: string; rate: number }
  | { op: 'accept'; mid: string; id: string }
  | { op: 'decline'; mid: string; id: string }
  | { op: 'pay'; mid: string; id: string; n: number; value: number }
  | { op: 'ack'; mid: string };
