import { describe, expect, it } from 'vitest';
import {
  AREA_TYPES, CATALOG, catalogItem, defaultItems, defaultOffice, deskCount, newId, parseItems, parseOffice, placementProblem,
  type PlacedItem,
} from './office';
import { WorkTypeTracker, workTypeOf } from './worktype';
import { creditFor, levelForXp, maxAreas, progressInfo, unlocksAt, xpForLevel } from './progress';

describe('office: catálogo e padrões', () => {
  it('skus únicos e itens de parede sem altura', () => {
    const skus = CATALOG.map((c) => c.sku);
    expect(new Set(skus).size).toBe(skus.length);
    for (const c of CATALOG) if (c.mount === 'wall') expect(c.h).toBe(0);
  });

  it('os padrões de todos os tipos, simples e duplos, cabem e têm 6 ou mais mesas', () => {
    for (const t of AREA_TYPES)
      for (const span of [1, 2]) {
        const items = defaultItems(t, span);
        expect(parseItems(items, span), `${t} span ${span}`).not.toBeNull();
        expect(deskCount(items)).toBeGreaterThanOrEqual(span === 2 ? 18 : 6);
      }
  });

  it('placementProblem: fora do piso, na passagem da porta, sobreposto e na parede da placa', () => {
    const desk: PlacedItem = { id: 'u1', sku: 'workstation', x: 1, y: 3 };
    expect(placementProblem(desk, [], 1)).toBeNull();
    expect(placementProblem({ ...desk, x: 15 }, [], 1)).toBe('outside');
    expect(placementProblem({ id: 'u2', sku: 'stool', x: 7, y: 10 }, [], 1)).toBe('reserved');
    expect(placementProblem({ id: 'u3', sku: 'stool', x: 2, y: 4 }, [desk], 1)).toBe('overlap');
    expect(placementProblem({ id: 'u4', sku: 'poster', x: 8, y: 0 }, [], 1)).toBe('reserved');
    expect(placementProblem({ id: 'u5', sku: 'poster', x: 13, y: 0 }, [], 1)).toBeNull();
    expect(placementProblem({ id: 'u6', sku: 'stool', x: 20, y: 4 }, [], 2)).toBeNull();
  });

  it('parseItems recusa sobreposição, id repetido, sku desconhecido e sala sem mesa', () => {
    const a: PlacedItem = { id: 'u1', sku: 'workstation', x: 1, y: 3 };
    expect(parseItems([a, { ...a, id: 'u2' }], 1)).toBeNull();
    expect(parseItems([a, { ...a, x: 10 }], 1)).toBeNull();
    expect(parseItems([a, { id: 'u3', sku: 'nave', x: 10, y: 3 }], 1)).toBeNull();
    expect(parseItems([{ id: 'u3', sku: 'stool', x: 10, y: 3 }], 1)).toBeNull();
    expect(parseItems([{ ...a, v: 'neon', d: 'left' }], 1)).toEqual([{ id: 'u1', sku: 'workstation', x: 1, y: 3 }]);
  });

  it('parseOffice volta ao padrão no que não confere e limpa fixações e inventário', () => {
    expect(parseOffice(null)).toEqual(defaultOffice());
    const o = parseOffice({
      mode: 'open',
      areas: [{ id: 'adesign', type: 'design', span: 2, name: ' Estúdio\u0007 ' }, { id: 'X', type: 'code' }, { id: 'adesign', type: 'code' }],
      pins: { '/proj/a': 'adesign', '/proj/b': 'anada' },
      inventory: { stool: 3, nave: 1, sofa: -1 },
    });
    expect(o.mode).toBe('open');
    expect(o.areas).toEqual([{ id: 'adesign', type: 'design', span: 2, name: 'Estúdio' }]);
    expect(o.pins).toEqual({ '/proj/a': 'adesign' });
    expect(o.inventory).toEqual({ stool: 3 });
  });

  it('newId gera ids válidos', () => {
    expect(newId('u')).toMatch(/^u[a-z0-9]{10}$/);
    expect(catalogItem('workstation')?.desk).toBe(true);
  });
});

describe('worktype', () => {
  const act = (kind: string, detail = '', tool = '', text = '') => ({ id: Math.random().toString(), kind: kind as never, detail, tool, text });

  it('classifica por extensão, comando e ferramenta', () => {
    expect(workTypeOf(act('edit', 'src/App.tsx'))).toBe('code');
    expect(workTypeOf(act('edit', 'docs/guia.md'))).toBe('writing');
    expect(workTypeOf(act('write', 'arte/logo.svg'))).toBe('design');
    expect(workTypeOf(act('run', 'ffmpeg -i in.mov out.mp4'))).toBe('video');
    expect(workTypeOf(act('run', 'npm test'))).toBe('code');
    expect(workTypeOf(act('run', 'pandoc a.md -o a.docx'))).toBe('writing');
    expect(workTypeOf(act('mcp', '', 'mcp__figma__get_design_context'))).toBe('design');
    expect(workTypeOf(act('think'))).toBeUndefined();
    expect(workTypeOf(act('respond', 'src/a.ts'))).toBeUndefined();
  });

  it('histerese: troca só com 2 sinais seguidos ou depois de 90 s', () => {
    const t = new WorkTypeTracker();
    expect(t.observe(act('edit', 'a.ts'), 0)).toBe('code');
    expect(t.observe(act('edit', 'a.md'), 1)).toBe('code');
    expect(t.observe(act('edit', 'a.ts'), 2)).toBe('code');
    expect(t.observe(act('edit', 'b.md'), 3)).toBe('code');
    expect(t.observe(act('edit', 'c.md'), 4)).toBe('writing');
    const same = act('edit', 'x.png');
    t.observe(same, 5);
    expect(t.observe(same, 6)).toBe('writing'); // o mesmo id não conta duas vezes
    expect(t.observe(act('edit', 'y.png'), 100_000)).toBe('design');
  });
});

describe('progress', () => {
  it('curva de nível crescente e inversa', () => {
    expect(xpForLevel(1)).toBe(0);
    expect(xpForLevel(2)).toBe(100);
    for (let n = 2; n < 50; n++) {
      expect(xpForLevel(n + 1)).toBeGreaterThan(xpForLevel(n));
      expect(levelForXp(xpForLevel(n))).toBe(n);
      expect(levelForXp(xpForLevel(n) - 1)).toBe(n - 1);
    }
    expect(levelForXp(1e12)).toBe(50);
  });

  it('crédito só do delta, sem descontar quando um contador volta', () => {
    const now = { tasks: 5, prompts: 10, subagents: 2, toolCalls: 95, active: true };
    const first = creditFor(now, undefined, 1);
    expect(first).toEqual({ xp: 50 + 40 + 16 + 9 + 20, coins: 50 + 30 + 12 + 9 + 15 });
    expect(creditFor(now, now, 1)).toEqual({ xp: 0, coins: 0 });
    expect(creditFor({ ...now, tasks: 6, toolCalls: 101 }, now, 1)).toEqual({ xp: 11, coins: 11 });
    expect(creditFor({ ...now, tasks: 1 }, now, 1)).toEqual({ xp: 0, coins: 0 });
    // sequência de dias: bônus a partir do 2º dia, até 7
    expect(creditFor({ ...now, tasks: 0, prompts: 0, subagents: 0, toolCalls: 0 }, undefined, 3).xp).toBe(30);
    expect(creditFor({ ...now, tasks: 0, prompts: 0, subagents: 0, toolCalls: 0 }, undefined, 30).xp).toBe(50);
  });

  it('lotes, liberações e moedas', () => {
    expect(maxAreas(1)).toBe(2);
    expect(maxAreas(50)).toBe(12);
    expect(unlocksAt(5).map((u) => u.what)).toContain('sala de vídeo');
    expect(unlocksAt(4).map((u) => u.what)).toContain('modo todos juntos');
    const p = progressInfo(150, 300, 120, 2);
    expect(p).toMatchObject({ level: 2, coins: 180, levelXp: 100, nextXp: xpForLevel(3) });
  });
});
