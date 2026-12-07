// Empréstimo entre dois colegas com a "rede" em memória: as mensagens vão de um serviço ao outro na hora (ou se perdem,
// para testar o reenvio).
import { describe, expect, it } from 'vitest';
import { installmentValue, LOAN_LIMITS, loanTotal } from '../../shared/economy';
import type { LoanMessage } from '../../shared/network/social';
import { setQuiet } from '../log';
import { LoanError, LoanService, parseMessage } from './loans';
import { VisitTracker, parseVisitHeader } from '../net/visits';

setQuiet(true);

const ANA = 'aaaaaaaaaaaaaaaa';
const BIA = 'bbbbbbbbbbbbbbbb';

function pair(opts: { drop?: () => boolean } = {}) {
  const clock = { now: Date.UTC(2026, 11, 7, 12) };
  const coins = { [ANA]: 100, [BIA]: 500 } as Record<string, number>;
  const ledger: Record<string, Array<{ kind: string; delta: number }>> = { [ANA]: [], [BIA]: [] };
  const svcs: Record<string, LoanService> = {};
  const make = (self: string, other: string, name: string) =>
    new LoanService({
      dataDir: null,
      send: (to: string, msg: LoanMessage) => {
        if (opts.drop?.()) return true;
        // entrega depois (como a rede), para não reentrar no meio da ação
        queueMicrotask(() => svcs[to]?.onMessage(self, JSON.parse(JSON.stringify(msg))));
        return true;
      },
      enabled: () => true,
      peers: () => [{ id: other, name, office: 'X', online: true }],
      nameOf: (id) => (id === other ? name : undefined),
      balance: () => coins[self],
      post: (kind, delta) => {
        coins[self] += delta;
        ledger[self].push({ kind, delta });
      },
      onChange: () => {},
      now: () => clock.now,
    });
  svcs[ANA] = make(ANA, BIA, 'Bia');
  svcs[BIA] = make(BIA, ANA, 'Ana');
  const flush = () => new Promise((r) => setTimeout(r, 0));
  return { clock, coins, ledger, ana: svcs[ANA], bia: svcs[BIA], flush };
}

describe('empréstimo entre colegas', () => {
  it('pedido, juros de quem empresta, confirmação, parcelas a cada 24 h com o acréscimo do parcelamento', async () => {
    const { clock, coins, ledger, ana, bia, flush } = pair();
    ana.apply({ op: 'request', peer: BIA, amount: 200, installments: 3 });
    await flush();
    const asked = bia.response().loans[0];
    expect(asked).toMatchObject({ role: 'lender', status: 'requested', amount: 200, installments: 3, peerName: 'Ana' });
    expect(bia.pending()).toBe(1);
    // juros fora da faixa: recusado
    expect(() => bia.apply({ op: 'offer', id: asked.id, rate: 50 })).toThrow(LoanError);
    bia.apply({ op: 'offer', id: asked.id, rate: 20 });
    await flush();
    expect(coins[BIA]).toBe(300); // as moedas saem de quem empresta já na proposta
    const total = loanTotal(200, 20, 3);
    expect(total).toBe(Math.ceil(200 * (1 + (20 + 2 * LOAN_LIMITS.perInstallment) / 100)));
    expect(ana.response().loans[0]).toMatchObject({ status: 'offered', rate: 20, total });
    expect(ana.pending()).toBe(1);
    ana.apply({ op: 'accept', id: asked.id });
    await flush();
    expect(coins[ANA]).toBe(300);
    expect(bia.response().loans[0].status).toBe('active');
    // primeira parcela em 24 h
    clock.now += LOAN_LIMITS.periodMs - 1000;
    ana.tick();
    expect(coins[ANA]).toBe(300);
    clock.now += 2000;
    ana.tick();
    await flush();
    expect(coins[ANA]).toBe(300 - installmentValue(total, 3, 1));
    expect(coins[BIA]).toBe(300 + installmentValue(total, 3, 1));
    for (let i = 0; i < 2; i++) {
      clock.now += LOAN_LIMITS.periodMs;
      ana.tick();
      await flush();
    }
    expect(coins[ANA]).toBe(300 - total);
    expect(coins[BIA]).toBe(300 + total);
    expect(ana.response().loans[0].status).toBe('paid');
    expect(bia.response().loans[0]).toMatchObject({ status: 'paid', paid: 3 });
    expect(ledger[ANA].map((x) => x.kind)).toEqual(['loan_in', 'repay_out', 'repay_out', 'repay_out']);
    // parcela repetida (reenvio) não credita duas vezes
    bia.onMessage(ANA, { op: 'pay', mid: 'abcdefabcdef', id: asked.id, n: 3, value: 999 });
    expect(coins[BIA]).toBe(300 + total);
  });

  it('proposta recusada devolve as moedas; sem saldo não dá para emprestar; só o outro lado mexe no empréstimo', async () => {
    const { coins, ana, bia, flush } = pair();
    ana.apply({ op: 'request', peer: BIA, amount: 400, installments: 1 });
    await flush();
    const id = bia.response().loans[0].id;
    bia.apply({ op: 'offer', id, rate: 15 });
    await flush();
    expect(coins[BIA]).toBe(100);
    // um terceiro tentando aceitar no lugar da Ana: ignorado
    bia.onMessage('cccccccccccccccc', { op: 'accept', mid: '0123456789ab', id });
    expect(bia.response().loans[0].status).toBe('offered');
    ana.apply({ op: 'decline', id });
    await flush();
    expect(coins[BIA]).toBe(500);
    expect(bia.response().loans[0].status).toBe('declined');
    ana.apply({ op: 'request', peer: BIA, amount: 600, installments: 2 });
    await flush();
    const id2 = bia.response().loans.find((l) => l.status === 'requested')!.id;
    expect(() => bia.apply({ op: 'offer', id: id2, rate: 30 })).toThrow(/saldo insuficiente/);
  });

  it('mensagem perdida fica na caixa de saída e é reenviada até a confirmação', async () => {
    let lose = true;
    const { clock, ana, bia, flush } = pair({ drop: () => lose });
    ana.apply({ op: 'request', peer: BIA, amount: 50, installments: 1 });
    await flush();
    expect(bia.response().loans).toHaveLength(0);
    lose = false;
    clock.now += 31_000;
    ana.tick();
    await flush();
    expect(bia.response().loans).toHaveLength(1);
    // o reenvio seguinte (já confirmado) não duplica
    clock.now += 600_000;
    ana.tick();
    await flush();
    expect(bia.response().loans).toHaveLength(1);
  });

  it('mensagens fora do formato são descartadas', () => {
    expect(parseMessage({ op: 'request', mid: 'x', id: 'abcdefabcdef', amount: 10, installments: 1 })).toBeNull();
    expect(parseMessage({ op: 'request', mid: 'abcdefabcdef', id: 'abcdefabcdef', amount: 1e9, installments: 1 })).toBeNull();
    expect(parseMessage({ op: 'pay', mid: 'abcdefabcdef', id: 'abcdefabcdef', n: 9, value: 10 })).toBeNull();
    expect(parseMessage({ op: 'ack', mid: 'abcdefabcdef' })).toEqual({ op: 'ack', mid: 'abcdefabcdef' });
  });
});

describe('visita vista', () => {
  it('quem avisa aparece (na sala do andar), renova, sai no leave ou depois do tempo sem aviso', () => {
    const clock = { now: 1_000_000 };
    let changes = 0;
    const v = new VisitTracker({ now: () => clock.now, roomOf: (f) => (f === 'f_0123456789' ? '/p/loja' : undefined), onChange: () => changes++ });
    v.touch(ANA, { name: 'Ana', office: 'Time' }, 'enter');
    expect(v.list()).toEqual([{ id: `guest:${ANA}`, name: 'Ana', office: 'Time', since: clock.now }]);
    v.touch(ANA, { name: 'Ana', office: 'Time' }, 'move', 'f_0123456789');
    expect(v.list()[0].roomId).toBe('/p/loja');
    clock.now += 10_000;
    v.sweep();
    expect(v.count).toBe(1);
    clock.now += 16_000;
    v.sweep();
    expect(v.count).toBe(0);
    v.touch(BIA, { name: 'Bia', office: 'Y' }, 'enter');
    v.touch(BIA, { name: 'Bia', office: 'Y' }, 'leave');
    expect(v.count).toBe(0);
    expect(changes).toBeGreaterThanOrEqual(4);
    expect(parseVisitHeader(`${ANA};move;f_0123456789`)).toEqual({ id: ANA, op: 'move', floor: 'f_0123456789' });
    expect(parseVisitHeader(`${ANA};move;/etc/passwd`)).toBeNull();
    expect(parseVisitHeader('x;enter;')).toBeNull();
  });
});
