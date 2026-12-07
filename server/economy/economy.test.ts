import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  billsPerHour, installmentValue, loanTotal, MOOD, moodDelta, moodFactor, moodLevel, sellPrice, validInstallments, validRate,
} from '../../shared/economy';
import { catalogItem } from '../../shared/office';
import type { AgentInfo } from '../../shared/types';
import { ManagerService } from '../manager/service';
import { OfficeService } from '../office/service';
import { MoodService } from './mood';

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function agent(id: string, extra: Partial<AgentInfo> = {}): AgentInfo {
  return { id, name: id, kind: 'main', status: 'working', seed: 7, look: 'f', roomId: 'r1', recent: [], tasks: [], ...extra } as AgentInfo;
}

describe('contas', () => {
  it('energia cresce com salas e móveis, cai para o mínimo sem ninguém; a copa é por pessoa', () => {
    const empty = billsPerHour({ rooms: 3, items: 0, mains: 0, subs: 0 });
    const busy = billsPerHour({ rooms: 3, items: 0, mains: 2, subs: 2 });
    const big = billsPerHour({ rooms: 8, items: 20, mains: 2, subs: 2 });
    expect(empty.coffee).toBe(0);
    expect(empty.energy).toBeLessThan(busy.energy);
    expect(big.energy).toBeGreaterThan(busy.energy);
    expect(busy.coffee).toBe(6);
  });

  it('a hora de contas fecha num lançamento; o tempo desligado não é cobrado; saldo negativo trava a loja', () => {
    let now = Date.UTC(2026, 11, 6, 9);
    const svc = new OfficeService({ dataDir: null, now: () => now, people: () => ({ mains: 2, subs: 0 }) });
    svc.billTick();
    for (let i = 0; i < 60; i++) {
      now += 60_000;
      svc.billTick();
    }
    const info = svc.info();
    expect(info.ledger?.at(-1)?.kind).toBe('bills');
    expect(info.coins).toBeLessThan(0);
    expect(info.debt).toBe(true);
    // desligado por 3 horas: nada é cobrado pelo buraco
    const before = svc.info().coins;
    now += 3 * 60 * 60_000;
    svc.billTick();
    expect(svc.info().coins).toBe(before);
    expect(() => svc.apply({ op: 'buy', sku: 'plant_small' })).toThrow(/saldo negativo/);
  });

  it('vender um móvel do inventário devolve metade do preço', () => {
    const svc = new OfficeService({ dataDir: null });
    svc.post('bonus', 200);
    svc.apply({ op: 'buy', sku: 'plant_small' });
    const price = catalogItem('plant_small')!.price;
    const after = svc.info().coins;
    svc.apply({ op: 'sell', sku: 'plant_small' });
    expect(svc.info().coins).toBe(after + sellPrice(price));
    expect(() => svc.apply({ op: 'sell', sku: 'plant_small' })).toThrow(/inventário/);
  });

  it('o extrato persiste em disco', () => {
    const dir = mkdtempSync(join(tmpdir(), 'oc-econ-'));
    dirs.push(dir);
    const a = new OfficeService({ dataDir: dir });
    a.post('bonus', 30, { ref: 'demand' });
    const b = new OfficeService({ dataDir: dir });
    b.load();
    expect(b.info().coins).toBe(30);
    expect(b.info().ledger?.[0]).toMatchObject({ kind: 'bonus', delta: 30, ref: 'demand' });
  });
});

describe('humor', () => {
  it('trabalho longo e espera derrubam, pausa levanta; o fator das moedas vai de 1 a 0,35', () => {
    const base = { workingMin: 0, broke: false, comfort: 0.3, traits: [] };
    expect(moodDelta({ ...base, status: 'working', workingMin: 90 })).toBeLessThan(moodDelta({ ...base, status: 'working' }));
    expect(moodDelta({ ...base, status: 'waiting' })).toBeLessThan(0);
    expect(moodDelta({ ...base, status: 'idle' })).toBeGreaterThan(0);
    expect(moodDelta({ ...base, status: 'idle', broke: true, traits: ['cafeina'] })).toBeLessThan(moodDelta({ ...base, status: 'idle' }));
    expect(moodFactor(90)).toBe(1);
    expect(moodFactor(0)).toBe(0.35);
    expect(moodLevel(20)).toBe('stressed');
  });

  it('MoodService: cada minuto mexe no humor, tarefa concluída anima, comemoração vale para a sala toda', () => {
    let now = Date.UTC(2026, 11, 6, 9);
    const list = [agent('a'), agent('b', { status: 'idle' }), agent('c', { roomId: 'r2' })];
    const mood = new MoodService({ dataDir: null, agents: () => list, broke: () => false, comfort: () => 0.3, now: () => now });
    mood.tick();
    const a0 = mood.moodOf('a')!;
    expect(a0).toBeLessThan(MOOD.start);
    expect(mood.moodOf('b')!).toBeGreaterThan(MOOD.start);
    list[0] = agent('a', { tasks: [{ id: '1', title: 'x', status: 'completed' }] });
    now += 60_000;
    mood.tick();
    expect(mood.moodOf('a')!).toBeGreaterThan(a0);
    const c0 = mood.moodOf('c')!;
    mood.cheer('r1', 8);
    expect(mood.moodOf('c')).toBe(c0);
    expect(mood.factor()).toBe(1);
  });
});

describe('e-mail de conclusão', () => {
  it('fim do turno de quem recebeu a demanda: um e-mail de volta ao Gestor, só uma vez', () => {
    const T = Date.UTC(2026, 11, 6, 12);
    const m = new ManagerService({ dataDir: null, agent: () => undefined, now: () => T, rand: () => 0.5 });
    m.load();
    const ana = agent('ana', { name: 'Ana', tasks: [{ id: '1', title: 't', status: 'completed' }] });
    m.onPrompt(ana, { id: 'p', at: T, kind: 'prompt', icon: '📨', text: 'x', detail: 'Corrigir o bug do login' });
    const done = m.onTurnDone(ana, 40 * 60_000);
    expect(done).toMatchObject({ source: 'done', to: 'ana', tasks: 1, minutes: 40 });
    expect(m.list().find((x) => x.source === 'prompt')?.doneAt).toBe(T);
    expect(m.onTurnDone(ana, 1000)).toBeNull();
  });
});

describe('empréstimo (contas)', () => {
  it('juros de 15% a 40% e acréscimo por parcela; parcelas somam o total', () => {
    expect(loanTotal(100, 15, 1)).toBe(115);
    expect(loanTotal(100, 15, 3)).toBe(125);
    const total = loanTotal(250, 40, 4);
    let sum = 0;
    for (let n = 1; n <= 4; n++) sum += installmentValue(total, 4, n);
    expect(sum).toBe(total);
    expect(validRate(14)).toBe(false);
    expect(validRate(40)).toBe(true);
    expect(validInstallments(7)).toBe(false);
  });
});
