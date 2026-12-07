import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { catalogItem, defaultItems, defaultOffice, parseOffice } from '../../shared/office';
import { xpForLevel } from '../../shared/progress';
import { OfficeError, OfficeService, type StatsReader } from './service';

/** Estatísticas falsas: contadores reais por dia. */
function fakeStats(days: Record<string, { tasks?: number; prompts?: number; subagents?: number; tools?: number; sessions?: number }>, today: string): StatsReader & { days_: typeof days } {
  return {
    tz: 'UTC',
    days_: days,
    today: () => today,
    days() {
      return { days: Object.keys(this.days_).sort().reverse() };
    },
    day(day) {
      const d = this.days_[day];
      if (!d) return null;
      return {
        stats: {
          totals: { counts: { tasksDone: d.tasks ?? 0, prompts: d.prompts ?? 0, toolCalls: d.tools ?? 0 }, sessions: d.sessions ?? 1, subagents: d.subagents ?? 0 },
        },
      };
    },
  };
}

function rich(svc: OfficeService, stats: ReturnType<typeof fakeStats>, xp: number): void {
  // um dia com tarefas o bastante para chegar ao XP pedido
  stats.days_['2026-12-01'] = { tasks: Math.ceil(xp / 10), sessions: 1 };
  svc.credit();
}

describe('OfficeService', () => {
  it('credita só o delta dos dias reais, com bônus de dias seguidos, e grava em disco', () => {
    const dir = mkdtempSync(join(tmpdir(), 'oc-office-'));
    const stats = fakeStats({ '2026-12-04': { tasks: 2, prompts: 5 }, '2026-12-05': { tasks: 1 } }, '2026-12-05');
    const svc = new OfficeService({ dataDir: dir, stats });
    svc.load();
    svc.credit();
    // dia 4: 20 + 20 + 20 (dia) ; dia 5: 10 + 20 + 5 (2º dia seguido)
    expect(svc.info().xp).toBe(60 + 35);
    svc.credit();
    expect(svc.info().xp).toBe(95);
    stats.days_['2026-12-05'] = { tasks: 3 };
    svc.credit();
    expect(svc.info().xp).toBe(115);
    expect(svc.info().streak).toBe(2);
    const saved = JSON.parse(readFileSync(join(dir, 'progress.json'), 'utf8'));
    expect(saved.xp).toBe(115);
    // recarregar não credita de novo
    const again = new OfficeService({ dataDir: dir, stats });
    again.load();
    again.credit();
    expect(again.info().xp).toBe(115);
  });

  it('comprar, pôr e guardar móveis passa pelo inventário e pelas moedas', () => {
    const stats = fakeStats({}, '2026-12-05');
    const svc = new OfficeService({ dataDir: null, stats });
    expect(() => svc.apply({ op: 'buy', sku: 'stool' })).toThrow(OfficeError);
    rich(svc, stats, 500);
    const coins = svc.info().coins;
    svc.apply({ op: 'buy', sku: 'stool' });
    expect(svc.info().coins).toBe(coins - catalogItem('stool')!.price);
    expect(svc.office().inventory).toEqual({ stool: 1 });
    const area = svc.office().areas[0];
    const items = [...defaultItems('code', 1), { id: 'unova', sku: 'stool', x: 9, y: 9 }];
    svc.apply({ op: 'items', id: area.id, items });
    expect(svc.office().inventory).toEqual({});
    // sem inventário, uma 2ª banqueta não entra
    expect(() => svc.apply({ op: 'items', id: area.id, items: [...items, { id: 'uoutra', sku: 'stool', x: 9, y: 8 }] })).toThrow(/comprar/);
    // tirar a banqueta devolve ao inventário
    svc.apply({ op: 'items', id: area.id, items: items.filter((i) => i.id !== 'unova') });
    expect(svc.office().inventory).toEqual({ stool: 1 });
    // móveis inválidos (sem mesa) são recusados
    expect(() => svc.apply({ op: 'items', id: area.id, items: [{ id: 'us', sku: 'stool', x: 9, y: 9 }] })).toThrow(/inválidos/);
  });

  it('o kit padrão da sala é de graça: tirar e voltar ao padrão não gera móveis no inventário', () => {
    const stats = fakeStats({}, '2026-12-05');
    const svc = new OfficeService({ dataDir: null, stats });
    const area = svc.office().areas[0];
    const kit = defaultItems('code', 1);
    const desk = kit.find((i) => i.sku === 'workstation')!;
    for (let round = 0; round < 3; round++) {
      svc.apply({ op: 'items', id: area.id, items: kit.filter((i) => i !== desk) });
      svc.apply({ op: 'reset', id: area.id });
    }
    expect(svc.office().inventory).toEqual({});
  });

  it('a sala do Gestor é fixa: mobília e nome mudam, mas não sai, não muda de tipo nem vira dupla', () => {
    const stats = fakeStats({}, '2026-12-05');
    const svc = new OfficeService({ dataDir: null, stats });
    rich(svc, stats, xpForLevel(9));
    const id = svc.office().manager.id;
    expect(svc.office().manager.type).toBe('manager');
    expect(() => svc.apply({ op: 'removeArea', id })).toThrow(/fixa/);
    expect(() => svc.apply({ op: 'setType', id, type: 'code' })).toThrow(/fixa/);
    expect(() => svc.apply({ op: 'expand', id })).toThrow(/fixa/);
    expect(() => svc.apply({ op: 'pin', roomId: '/p', areaId: id })).toThrow(/fixa/);
    svc.apply({ op: 'rename', id, name: 'Diretoria' });
    expect(svc.office().manager.name).toBe('Diretoria');
    // o aquário comprado entra na sala do Gestor e volta ao inventário no Padrão
    svc.apply({ op: 'buy', sku: 'aquarium' });
    const items = [...defaultItems('manager', 1), { id: 'uaqua', sku: 'aquarium', x: 10, y: 8 }];
    svc.apply({ op: 'items', id, items });
    expect(svc.office().inventory).toEqual({});
    svc.apply({ op: 'reset', id });
    expect(svc.office().inventory).toEqual({ aquarium: 1 });
    // a sala do Gestor não conta nos lotes
    expect(svc.office().areas).toHaveLength(1);
  });

  it('salas por nível, lotes, preço, modo e fixações', () => {
    const stats = fakeStats({}, '2026-12-05');
    const svc = new OfficeService({ dataDir: null, stats });
    expect(() => svc.apply({ op: 'addArea', type: 'video' })).toThrow(/nível 5/);
    expect(() => svc.apply({ op: 'mode', mode: 'open' })).toThrow(/nível 4/);
    rich(svc, stats, xpForLevel(5) + 10);
    // as salas ficaram caras: um bônus para pagar as três (o nível não muda)
    svc.post('bonus', 3000);
    expect(svc.level()).toBe(5);
    svc.apply({ op: 'addArea', type: 'video' });
    svc.apply({ op: 'addArea', type: 'design' });
    expect(svc.office().areas.map((a) => a.type)).toEqual(['code', 'video', 'design']);
    svc.apply({ op: 'addArea', type: 'writing' });
    expect(() => svc.apply({ op: 'addArea', type: 'general' })).toThrow(/lote/);
    svc.apply({ op: 'mode', mode: 'open' });
    expect(svc.office().mode).toBe('open');
    const video = svc.office().areas[1];
    svc.apply({ op: 'pin', roomId: '/proj/filme', areaId: video.id });
    expect(svc.office().pins).toEqual({ '/proj/filme': video.id });
    svc.apply({ op: 'removeArea', id: video.id });
    expect(svc.office().pins).toEqual({});
    expect(() => svc.apply({ op: 'expand', id: svc.office().areas[0].id })).toThrow(/nível 8/);
    svc.apply({ op: 'rename', id: svc.office().areas[0].id, name: '  Fábrica   de código ' });
    expect(svc.office().areas[0].name).toBe('Fábrica de código');
  });

  it('moradores: o servidor cria e remove; o arquivo inválido é descartado', () => {
    const svc = new OfficeService({ dataDir: null });
    svc.apply({ op: 'addResident', name: 'Zeca' });
    svc.apply({ op: 'addResident' });
    const list = svc.office().residents!;
    expect(list.map((r) => r.name)[0]).toBe('Zeca');
    expect(list).toHaveLength(2);
    expect(() => svc.apply({ op: 'addResident', name: '\u0000' })).toThrow();
    svc.apply({ op: 'removeResident', id: list[0].id });
    expect(svc.office().residents!.map((r) => r.id)).toEqual([list[1].id]);
    expect(parseOffice({ ...defaultOffice(), residents: [{ id: 'x', name: 'A', look: 'f', seed: 1, since: 1 }] }).residents).toBeUndefined();
  });

});
