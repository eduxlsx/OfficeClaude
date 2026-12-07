// Aba "Banco" do painel do escritório: o saldo (que pode ficar negativo), as contas do escritório por hora (energia,
// café, água e lanche), o humor da equipe (quanto ele deixa render), o extrato e os empréstimos entre colegas da rede
// online (pedir, propor os juros, aceitar, parcelas). Nomes de colegas chegam da rede: só como texto (h/textContent).
import { BILL_KINDS, LOAN_LIMITS, loanTotal, installmentValue, type BillKind, type LedgerEntry } from '../../../../shared/economy';
import { tr } from '../../../../shared/i18n';
import type { LoanAction, LoansResponse, LoanView } from '../../../../shared/network/social';
import type { ProgressInfo } from '../../../../shared/progress';
import { h } from '../dom';
import { formatInt, relativeTime } from '../format';

export interface BankDeps {
  progress: ProgressInfo;
  loans: LoansResponse | null;
  busy: boolean;
  act(a: LoanAction, ok: string): void;
  now: number;
}

const BILL_NAMES: Readonly<Record<BillKind, string>> = {
  energy: tr('Energia'),
  coffee: tr('Café'),
  water: tr('Água'),
  snack: tr('Lanches'),
};

/** Texto de um lançamento do extrato. */
export function ledgerLabel(e: LedgerEntry): string {
  switch (e.kind) {
    case 'bills':
      return e.ref === 'party' ? tr('Festa da comemoração') : tr('Contas do escritório');
    case 'sale':
      return tr('Venda de móvel');
    case 'loan_in':
      return tr('Empréstimo recebido');
    case 'loan_out':
      return tr('Empréstimo concedido');
    case 'repay_in':
      return tr('Parcela recebida');
    case 'repay_out':
      return tr('Parcela paga');
    case 'bonus':
      return e.ref === 'celebrate' ? tr('Bônus: projeto longo concluído') : e.ref === 'demand' ? tr('Bônus: demanda concluída') : tr('Bônus');
    case 'mood':
      return tr('Perda pelo mau humor da equipe');
    default:
      return tr('Lançamento');
  }
}

function money(n: number): string {
  const v = Math.round(n * 10) / 10;
  return (v > 0 ? '+' : '') + formatInt(v);
}

export function renderBank(body: HTMLElement, d: BankDeps): void {
  const p = d.progress;
  body.replaceChildren();
  // ---- saldo
  if (p.coins < 0) body.append(h('p', { class: 'ui-office__msg is-bad', text: tr('Saldo negativo: a loja travou. Venda móveis (aba Loja) ou peça um empréstimo a um colega.') }));
  // ---- contas
  const bills = p.bills;
  if (bills) {
    const total = BILL_KINDS.reduce((s, k) => s + (bills.perHour[k] ?? 0), 0);
    body.append(
      h('h3', { class: 'ui-office__h', text: tr('Contas por hora') }),
      h(
        'ul',
        { class: 'ui-bank__bills' },
        ...BILL_KINDS.map((k) => h('li', {}, h('span', { text: BILL_NAMES[k] }), h('span', { class: 'ui-bank__num', text: tr('{0} moedas', [formatDecimal(bills.perHour[k] ?? 0)]) }))),
        h('li', { class: 'ui-bank__total' }, h('span', { text: tr('Total') }), h('span', { class: 'ui-bank__num', text: tr('{0} moedas/h', [formatDecimal(total)]) })),
      ),
      h('p', { class: 'ui-office__note', text: tr('Quanto maior o escritório, mais energia; café, água e lanches por quem está trabalhando. Sem ninguém produzindo, a conta continua: é prejuízo.') }),
    );
  }
  if (typeof p.moodFactor === 'number') {
    const pct = Math.round(p.moodFactor * 100);
    body.append(h('p', { class: 'ui-office__note' + (pct < 100 ? ' is-bad' : ''), text: pct < 100 ? tr('Humor da equipe: as tarefas rendem {0}% das moedas.', [pct]) : tr('Humor da equipe em dia: as tarefas rendem todas as moedas.') }));
  }
  // ---- empréstimos
  body.append(h('h3', { class: 'ui-office__h', text: tr('Empréstimos') }));
  body.append(...loansSection(d));
  // ---- extrato
  const ledger = p.ledger ?? [];
  body.append(h('h3', { class: 'ui-office__h', text: tr('Extrato') }));
  if (!ledger.length) body.append(h('p', { class: 'ui-office__note', text: tr('Nada lançado ainda.') }));
  else
    body.append(
      h(
        'ul',
        { class: 'ui-bank__ledger' },
        ...[...ledger]
          .reverse()
          .slice(0, 30)
          .map((e) =>
            h(
              'li',
              { class: e.delta < 0 ? 'is-out' : 'is-in' },
              h('span', { class: 'ui-bank__what', text: ledgerLabel(e) }),
              h('span', { class: 'ui-bank__when', text: relativeTime(e.at, d.now) }),
              h('span', { class: 'ui-bank__num', text: money(e.delta) }),
            ),
          ),
      ),
    );
}

function formatDecimal(n: number): string {
  return (Math.round(n * 10) / 10).toLocaleString(undefined, { maximumFractionDigits: 1 });
}

function loansSection(d: BankDeps): HTMLElement[] {
  const r = d.loans;
  if (!r) return [h('p', { class: 'ui-office__note', text: tr('Carregando…') })];
  if (!r.enabled) return [h('p', { class: 'ui-office__note', text: tr('Entre numa rede online (painel Rede, aba Online) para pedir ou emprestar moedas aos colegas.') })];
  const out: HTMLElement[] = [];
  out.push(requestForm(d, r));
  const open = r.loans.filter((l) => l.status === 'requested' || l.status === 'offered' || l.status === 'active');
  const done = r.loans.filter((l) => !open.includes(l)).slice(0, 5);
  if (!open.length && !done.length) out.push(h('p', { class: 'ui-office__note', text: tr('Nenhum empréstimo ainda.') }));
  if (open.length || done.length) out.push(h('ul', { class: 'ui-bank__loans' }, ...[...open, ...done].map((l) => loanRow(l, d))));
  return out;
}

function requestForm(d: BankDeps, r: LoansResponse): HTMLElement {
  const peers = r.peers.filter((p) => p.online);
  if (!peers.length) return h('p', { class: 'ui-office__note', text: tr('Nenhum colega da rede online está conectado agora.') });
  const who = h('select', { class: 'ui-input', attrs: { 'aria-label': tr('Pedir a') } }, ...peers.map((p) => h('option', { attrs: { value: p.id }, text: `${p.name} · ${p.office}` }))) as HTMLSelectElement;
  const amount = h('input', { class: 'ui-input ui-bank__amount', attrs: { type: 'number', min: String(LOAN_LIMITS.minAmount), max: String(LOAN_LIMITS.maxAmount), step: '10', value: '100', 'aria-label': tr('Valor') } }) as HTMLInputElement;
  const parts = h('select', { class: 'ui-input', attrs: { 'aria-label': tr('Parcelas') } }, ...Array.from({ length: LOAN_LIMITS.maxInstallments }, (_, i) => h('option', { attrs: { value: String(i + 1) }, text: i ? tr('{0}x (+{1}%)', [i + 1, i * LOAN_LIMITS.perInstallment]) : tr('1x') }))) as HTMLSelectElement;
  const hint = h('p', { class: 'ui-office__note' });
  const update = () => {
    const a = Math.round(Number(amount.value));
    const n = Number(parts.value);
    const lo = loanTotal(a, LOAN_LIMITS.minRate, n);
    const hi = loanTotal(a, LOAN_LIMITS.maxRate, n);
    hint.textContent = Number.isFinite(a) && a >= LOAN_LIMITS.minAmount ? tr('Quem empresta escolhe os juros (15% a 40%): você devolve de {0} a {1} moedas, uma parcela a cada 24 h.', [formatInt(lo), formatInt(hi)]) : tr('De {0} a {1} moedas.', [LOAN_LIMITS.minAmount, LOAN_LIMITS.maxAmount]);
  };
  amount.addEventListener('input', update);
  parts.addEventListener('change', update);
  update();
  const send = h('button', {
    class: 'ui-btn ui-btn--sm',
    type: 'button',
    text: tr('Pedir empréstimo'),
    on: {
      click: () => {
        const a = Math.round(Number(amount.value));
        if (!(a >= LOAN_LIMITS.minAmount && a <= LOAN_LIMITS.maxAmount)) return;
        d.act({ op: 'request', peer: who.value, amount: a, installments: Number(parts.value) }, tr('Pedido enviado. Quando o colega responder, confirme aqui.'));
      },
    },
  }) as HTMLButtonElement;
  send.disabled = d.busy;
  return h('div', { class: 'ui-bank__form' }, h('div', { class: 'ui-bank__row' }, who, amount, parts, send), hint);
}

/** "em 5 min", "em 23 h". */
function untilText(ms: number): string {
  if (ms <= 60_000) return tr('agora');
  if (ms < 3_600_000) return tr('em {0} min', [Math.ceil(ms / 60_000)]);
  return tr('em {0} h', [Math.ceil(ms / 3_600_000)]);
}

function statusText(l: LoanView, now: number): string {
  switch (l.status) {
    case 'requested':
      return l.role === 'lender' ? tr('pediu a você') : tr('esperando a resposta');
    case 'offered':
      return l.role === 'borrower' ? tr('topou com {0}% de juros', [l.rate ?? 0]) : tr('esperando a confirmação (moedas guardadas)');
    case 'active':
      return tr('parcelas {0}/{1} · próxima {2}', [l.paid, l.installments, l.nextDueAt ? untilText(l.nextDueAt - now) : '—']);
    case 'paid':
      return tr('quitado');
    case 'declined':
      return tr('recusado');
    case 'expired':
      return tr('expirou');
  }
}

function loanRow(l: LoanView, d: BankDeps): HTMLElement {
  const title = l.role === 'borrower' ? tr('De {0}: {1} moedas em {2}x', [l.peerName || tr('colega'), formatInt(l.amount), l.installments]) : tr('Para {0}: {1} moedas em {2}x', [l.peerName || tr('colega'), formatInt(l.amount), l.installments]);
  const li = h('li', { class: `ui-bank__loan is-${l.status}` }, h('strong', { text: title }), h('span', { class: 'ui-bank__status', text: statusText(l, d.now) }));
  if (l.total !== undefined) li.append(h('span', { class: 'ui-bank__terms', text: tr('Total {0} ({1}x de ~{2})', [formatInt(l.total), l.installments, formatInt(l.installment ?? 0)]) }));
  const btn = (text: string, a: LoanAction, ok: string, primary = false) => {
    const b = h('button', { class: 'ui-btn ui-btn--sm' + (primary ? ' ui-btn--primary' : ''), type: 'button', text, on: { click: () => d.act(a, ok) } }) as HTMLButtonElement;
    b.disabled = d.busy;
    return b;
  };
  if (l.role === 'lender' && l.status === 'requested') {
    const rate = h('input', { class: 'ui-bank__rate', attrs: { type: 'range', min: String(LOAN_LIMITS.minRate), max: String(LOAN_LIMITS.maxRate), step: '1', value: '20', 'aria-label': tr('Juros') } }) as HTMLInputElement;
    const label = h('span', { class: 'ui-bank__terms' });
    const upd = () => {
      const r = Number(rate.value);
      const total = loanTotal(l.amount, r, l.installments);
      label.textContent = tr('{0}% de juros · recebe {1} ({2}x de ~{3})', [r, formatInt(total), l.installments, formatInt(installmentValue(total, l.installments, 1))]);
    };
    rate.addEventListener('input', upd);
    upd();
    const lend = h('button', { class: 'ui-btn ui-btn--sm ui-btn--primary', type: 'button', text: tr('Emprestar'), on: { click: () => d.act({ op: 'offer', id: l.id, rate: Number(rate.value) }, tr('Proposta enviada: as moedas ficam guardadas até a confirmação.')) } }) as HTMLButtonElement;
    lend.disabled = d.busy || d.progress.coins < l.amount;
    if (d.progress.coins < l.amount) lend.title = tr('saldo insuficiente');
    li.append(h('div', { class: 'ui-bank__row' }, rate, label), h('div', { class: 'ui-bank__row' }, lend, btn(tr('Recusar'), { op: 'decline', id: l.id }, tr('Pedido recusado.'))));
  } else if (l.role === 'borrower' && l.status === 'offered') {
    li.append(h('div', { class: 'ui-bank__row' }, btn(tr('Aceitar'), { op: 'accept', id: l.id }, tr('Empréstimo recebido!'), true), btn(tr('Recusar'), { op: 'decline', id: l.id }, tr('Proposta recusada.'))));
  } else if (l.role === 'borrower' && l.status === 'requested') {
    li.append(h('div', { class: 'ui-bank__row' }, btn(tr('Cancelar pedido'), { op: 'decline', id: l.id }, tr('Pedido cancelado.'))));
  }
  return li;
}
