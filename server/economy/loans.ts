// Empréstimos de moedas entre colegas da rede online (shared/network/social.ts). Fluxo "pedido + aceite":
//   1. quem precisa pede (valor e parcelas) -> 'requested' dos dois lados;
//   2. quem empresta escolhe os juros (15% a 40%) e aceita: as moedas saem dele na hora (guardadas) -> 'offered';
//      ou recusa -> 'declined';
//   3. quem pediu confirma: recebe as moedas -> 'active' (ou recusa: as moedas voltam a quem ia emprestar);
//   4. a cada 24 h sai uma parcela de quem pediu (mesmo sem saldo: ele fica no vermelho) e entra em quem emprestou.
// Total = valor + juros + 3% por parcela além da primeira (shared/economy.ts loanTotal).
//
// As mensagens vão assinadas pela rede online (mensagem direta 'loan'), com confirmação: cada uma fica na caixa de
// saída até o outro lado responder 'ack' (repete a cada RETRY_MS; quem recebe processa só uma vez). Cada lado só
// aceita de quem é o outro lado daquele empréstimo, e só a transição esperada. Persistido em <dataDir>/loans.json
// (0600). As moedas são do jogo.
import { randomBytes } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { installmentValue, LOAN_LIMITS, loanTotal, validInstallments, validLoanAmount, validRate } from '../../shared/economy';
import { tr } from '../../shared/i18n';
import { isIdentityId } from '../../shared/network/identity';
import type { LoanAction, LoanMessage, LoanPeer, LoansResponse, LoanStatus, LoanView } from '../../shared/network/social';
import { errMsg, log } from '../log';

/** Reenvio de mensagem sem confirmação. */
const RETRY_MS = 30_000;
/** Pedido ou proposta sem resposta há mais que isto expira (a proposta devolve as moedas). */
const EXPIRE_MS = 48 * 60 * 60_000;
/** Empréstimos guardados (os terminados mais antigos saem primeiro). */
const MAX_LOANS = 60;
const MAX_OUTBOX = 200;

export class LoanError extends Error {
  constructor(
    message: string,
    readonly status = 400,
  ) {
    super(message);
  }
}

interface Loan extends LoanView {
  /** Números das parcelas já creditadas (quem empresta) ou mandadas (quem pede). */
  got: number[];
}

interface Outgoing {
  to: string;
  msg: LoanMessage;
  nextAt: number;
  tries: number;
}

interface LoansFile {
  v: 1;
  loans: Loan[];
  outbox: Outgoing[];
}

export interface LoanServiceDeps {
  dataDir: string | null;
  /** Manda uma mensagem direta assinada ('loan'); false = sem rede online agora (fica na caixa de saída). */
  send: (to: string, msg: LoanMessage) => boolean;
  /** A rede online está ligada e esta máquina numa rede. */
  enabled: () => boolean;
  /** Colegas da rede online (para pedir). */
  peers: () => LoanPeer[];
  /** Nome de um colega pelo id. */
  nameOf: (id: string) => string | undefined;
  /** Saldo atual de moedas. */
  balance: () => number;
  /** Lança no extrato (pode deixar o saldo negativo). */
  post: (kind: 'loan_in' | 'loan_out' | 'repay_in' | 'repay_out', delta: number, ref: string) => void;
  /** Aviso na página (pedido recebido, proposta, recusa). */
  notify?: (key: string, text: string) => void;
  onChange: () => void;
  now?: () => number;
}

const newId = () => randomBytes(6).toString('hex');
const ID_RE = /^[0-9a-f]{12}$/;

export class LoanService {
  private loans: Loan[] = [];
  private outbox: Outgoing[] = [];
  private timer?: NodeJS.Timeout;
  private readonly now: () => number;
  private readonly file: string | null;

  constructor(private readonly d: LoanServiceDeps) {
    this.now = d.now ?? Date.now;
    this.file = d.dataDir ? join(d.dataDir, 'loans.json') : null;
  }

  load(): void {
    if (!this.file || !existsSync(this.file)) return;
    try {
      const j = JSON.parse(readFileSync(this.file, 'utf8')) as Partial<LoansFile>;
      this.loans = Array.isArray(j.loans) ? j.loans.filter((l) => l && ID_RE.test(l.id) && isIdentityId(l.peer)).map((l) => ({ ...l, got: Array.isArray(l.got) ? l.got : [] })) : [];
      this.outbox = Array.isArray(j.outbox) ? j.outbox.filter((o) => o && isIdentityId(o.to) && o.msg) : [];
    } catch (err) {
      log.warn(tr('Empréstimos: não deu para ler {0} ({1}).', ['loans.json', errMsg(err)]));
    }
  }

  start(): void {
    this.timer = setInterval(() => this.tick(), 10_000);
    this.timer.unref?.();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.save();
  }

  /** GET /api/net/loans. */
  response(): LoansResponse {
    return { enabled: this.d.enabled(), loans: this.loans.map(viewOf).sort((a, b) => b.createdAt - a.createdAt), peers: this.d.peers() };
  }

  /** Quantos empréstimos esperam uma decisão desta máquina (o aviso na página). */
  pending(): number {
    return this.loans.filter((l) => (l.role === 'lender' && l.status === 'requested') || (l.role === 'borrower' && l.status === 'offered')).length;
  }

  /** POST /api/net/loans. */
  apply(raw: unknown): LoansResponse {
    const a = parseAction(raw);
    if (!a) throw new LoanError(tr('pedido inválido'));
    if (!this.d.enabled()) throw new LoanError(tr('entre numa rede online (painel Rede, aba Online) para pedir ou emprestar moedas'), 409);
    const now = this.now();
    switch (a.op) {
      case 'request': {
        if (!this.d.peers().some((p) => p.id === a.peer)) throw new LoanError(tr('esse colega não está na sua rede online'));
        if (this.loans.some((l) => l.peer === a.peer && l.role === 'borrower' && (l.status === 'requested' || l.status === 'offered'))) throw new LoanError(tr('já existe um pedido aberto com esse colega'));
        if (this.loans.filter((l) => l.status === 'requested' || l.status === 'offered' || l.status === 'active').length >= LOAN_LIMITS.open) throw new LoanError(tr('empréstimos demais em aberto'));
        const loan: Loan = { id: newId(), role: 'borrower', peer: a.peer, peerName: this.d.nameOf(a.peer) ?? '', amount: a.amount, installments: a.installments, paid: 0, status: 'requested', createdAt: now, got: [] };
        this.loans.push(loan);
        this.queue(a.peer, { op: 'request', mid: newId(), id: loan.id, amount: loan.amount, installments: loan.installments });
        break;
      }
      case 'offer': {
        const l = this.find(a.id, 'lender', 'requested');
        if (this.d.balance() < l.amount) throw new LoanError(tr('saldo insuficiente para emprestar {0} moedas', [l.amount]));
        l.rate = a.rate;
        l.total = loanTotal(l.amount, a.rate, l.installments);
        l.installment = installmentValue(l.total, l.installments, 1);
        l.status = 'offered';
        this.d.post('loan_out', -l.amount, l.id);
        this.queue(l.peer, { op: 'offer', mid: newId(), id: l.id, rate: a.rate });
        break;
      }
      case 'accept': {
        const l = this.find(a.id, 'borrower', 'offered');
        l.status = 'active';
        l.nextDueAt = now + LOAN_LIMITS.periodMs;
        this.d.post('loan_in', l.amount, l.id);
        this.queue(l.peer, { op: 'accept', mid: newId(), id: l.id });
        break;
      }
      case 'decline': {
        const l = this.loans.find((x) => x.id === a.id);
        if (!l || !((l.role === 'lender' && l.status === 'requested') || (l.role === 'borrower' && (l.status === 'offered' || l.status === 'requested')))) throw new LoanError(tr('esse empréstimo não pode ser recusado agora'));
        l.status = 'declined';
        this.queue(l.peer, { op: 'decline', mid: newId(), id: l.id });
        break;
      }
    }
    this.changed();
    return this.response();
  }

  /** Mensagem direta 'loan' de outro membro (já conferida a assinatura). */
  onMessage(from: string, raw: unknown): void {
    const m = parseMessage(raw);
    if (!m) return;
    if (m.op === 'ack') {
      const before = this.outbox.length;
      this.outbox = this.outbox.filter((o) => !(o.to === from && o.msg.mid === m.mid));
      if (this.outbox.length !== before) this.save();
      return;
    }
    // Confirma sempre (mesmo repetida): a outra ponta para de reenviar.
    this.d.send(from, { op: 'ack', mid: m.mid });
    const now = this.now();
    switch (m.op) {
      case 'request': {
        if (this.loans.some((l) => l.id === m.id)) return;
        if (this.loans.filter((l) => l.peer === from && l.status === 'requested').length >= 3) return;
        this.loans.push({ id: m.id, role: 'lender', peer: from, peerName: this.d.nameOf(from) ?? '', amount: m.amount, installments: m.installments, paid: 0, status: 'requested', createdAt: now, got: [] });
        this.d.notify?.(`req:${m.id}`, tr('💰 {0} pediu um empréstimo de {1} moedas: responda no Banco', [this.d.nameOf(from) || tr('Um colega'), m.amount]));
        break;
      }
      case 'offer': {
        const l = this.loans.find((x) => x.id === m.id && x.peer === from && x.role === 'borrower');
        if (!l || l.status !== 'requested') return;
        l.rate = m.rate;
        l.total = loanTotal(l.amount, m.rate, l.installments);
        l.installment = installmentValue(l.total, l.installments, 1);
        l.status = 'offered';
        this.d.notify?.(`offer:${l.id}`, tr('💰 {0} topou emprestar {1} moedas com {2}% de juros: confirme no Banco', [l.peerName || tr('Um colega'), l.amount, m.rate]));
        break;
      }
      case 'accept': {
        const l = this.loans.find((x) => x.id === m.id && x.peer === from && x.role === 'lender');
        if (!l || l.status !== 'offered') return;
        l.status = 'active';
        l.nextDueAt = now + LOAN_LIMITS.periodMs;
        break;
      }
      case 'decline': {
        const l = this.loans.find((x) => x.id === m.id && x.peer === from);
        if (!l || (l.status !== 'requested' && l.status !== 'offered')) return;
        // a proposta recusada devolve as moedas guardadas
        if (l.role === 'lender' && l.status === 'offered') this.d.post('loan_in', l.amount, l.id);
        l.status = 'declined';
        this.d.notify?.(`decline:${l.id}`, tr('{0} recusou o empréstimo de {1} moedas', [l.peerName || tr('Um colega'), l.amount]));
        break;
      }
      case 'pay': {
        const l = this.loans.find((x) => x.id === m.id && x.peer === from && x.role === 'lender');
        if (!l || (l.status !== 'active' && l.status !== 'paid') || l.got.includes(m.n) || m.n < 1 || m.n > l.installments) return;
        const value = l.total !== undefined ? installmentValue(l.total, l.installments, m.n) : m.value;
        l.got.push(m.n);
        l.paid = l.got.length;
        this.d.post('repay_in', value, l.id);
        if (l.paid >= l.installments) {
          l.status = 'paid';
          l.nextDueAt = undefined;
        } else l.nextDueAt = now + LOAN_LIMITS.periodMs;
        break;
      }
    }
    this.changed();
  }

  /** A cada 10 s: parcelas vencidas, expirações e reenvio da caixa de saída. */
  tick(): void {
    const now = this.now();
    let changed = false;
    for (const l of this.loans) {
      if (l.role === 'borrower' && l.status === 'active' && l.nextDueAt !== undefined && now >= l.nextDueAt && l.total !== undefined) {
        const n = l.paid + 1;
        const value = installmentValue(l.total, l.installments, n);
        l.got.push(n);
        l.paid = n;
        this.d.post('repay_out', -value, l.id);
        this.queue(l.peer, { op: 'pay', mid: newId(), id: l.id, n, value });
        if (l.paid >= l.installments) {
          l.status = 'paid';
          l.nextDueAt = undefined;
        } else l.nextDueAt += LOAN_LIMITS.periodMs;
        changed = true;
      }
      if ((l.status === 'requested' || l.status === 'offered') && now - l.createdAt > EXPIRE_MS) {
        if (l.role === 'lender' && l.status === 'offered') this.d.post('loan_in', l.amount, l.id);
        l.status = 'expired';
        changed = true;
      }
    }
    for (const o of this.outbox) {
      if (now < o.nextAt) continue;
      o.tries++;
      o.nextAt = now + RETRY_MS * Math.min(8, o.tries);
      this.d.send(o.to, o.msg);
    }
    if (changed) this.changed();
  }

  private find(id: string, role: Loan['role'], status: LoanStatus): Loan {
    const l = this.loans.find((x) => x.id === id && x.role === role);
    if (!l) throw new LoanError(tr('empréstimo não encontrado'), 404);
    if (l.status !== status) throw new LoanError(tr('esse empréstimo não está mais esperando isso'));
    return l;
  }

  private queue(to: string, msg: LoanMessage): void {
    const now = this.now();
    const sent = this.d.send(to, msg);
    this.outbox.push({ to, msg, nextAt: now + (sent ? RETRY_MS : 5_000), tries: sent ? 1 : 0 });
    if (this.outbox.length > MAX_OUTBOX) this.outbox.splice(0, this.outbox.length - MAX_OUTBOX);
  }

  private changed(): void {
    // guarda os abertos e os terminados mais recentes
    if (this.loans.length > MAX_LOANS) {
      const open = (l: Loan) => l.status === 'requested' || l.status === 'offered' || l.status === 'active';
      const done = this.loans.filter((l) => !open(l)).sort((a, b) => a.createdAt - b.createdAt);
      const drop = new Set(done.slice(0, this.loans.length - MAX_LOANS).map((l) => l.id));
      this.loans = this.loans.filter((l) => !drop.has(l.id));
    }
    for (const l of this.loans) if (!l.peerName) l.peerName = this.d.nameOf(l.peer) ?? '';
    this.save();
    this.d.onChange();
  }

  private save(): void {
    if (!this.file) return;
    try {
      mkdirSync(dirname(this.file), { recursive: true });
      const tmp = `${this.file}.tmp`;
      const body: LoansFile = { v: 1, loans: this.loans, outbox: this.outbox };
      writeFileSync(tmp, JSON.stringify(body), { mode: 0o600 });
      renameSync(tmp, this.file);
      try {
        chmodSync(this.file, 0o600);
      } catch {
        /* Windows */
      }
    } catch (err) {
      log.warn(tr('Empréstimos: não deu para salvar ({0}).', [errMsg(err)]));
    }
  }
}

function viewOf(l: Loan): LoanView {
  const { got: _got, ...v } = l;
  void _got;
  return { ...v };
}

type Rec = Record<string, unknown>;
const rec = (v: unknown): Rec | undefined => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Rec) : undefined);

export function parseAction(raw: unknown): LoanAction | null {
  const r = rec(raw);
  if (!r) return null;
  switch (r.op) {
    case 'request':
      return isIdentityId(r.peer) && validLoanAmount(r.amount) && validInstallments(r.installments) ? { op: 'request', peer: r.peer, amount: r.amount as number, installments: r.installments as number } : null;
    case 'offer':
      return typeof r.id === 'string' && ID_RE.test(r.id) && validRate(r.rate) ? { op: 'offer', id: r.id, rate: r.rate as number } : null;
    case 'accept':
    case 'decline':
      return typeof r.id === 'string' && ID_RE.test(r.id) ? { op: r.op, id: r.id } : null;
    default:
      return null;
  }
}

const MID_RE = /^[0-9a-f]{12}$/;

export function parseMessage(raw: unknown): LoanMessage | null {
  const r = rec(raw);
  if (!r || typeof r.mid !== 'string' || !MID_RE.test(r.mid)) return null;
  const mid = r.mid;
  if (r.op === 'ack') return { op: 'ack', mid };
  if (typeof r.id !== 'string' || !ID_RE.test(r.id)) return null;
  const id = r.id;
  switch (r.op) {
    case 'request':
      return validLoanAmount(r.amount) && validInstallments(r.installments) ? { op: 'request', mid, id, amount: r.amount as number, installments: r.installments as number } : null;
    case 'offer':
      return validRate(r.rate) ? { op: 'offer', mid, id, rate: r.rate as number } : null;
    case 'accept':
    case 'decline':
      return { op: r.op, mid, id };
    case 'pay':
      return typeof r.n === 'number' && Number.isInteger(r.n) && r.n >= 1 && r.n <= LOAN_LIMITS.maxInstallments && typeof r.value === 'number' && Number.isFinite(r.value) && r.value > 0 && r.value <= 1e6 ? { op: 'pay', mid, id, n: r.n, value: r.value } : null;
    default:
      return null;
  }
}
