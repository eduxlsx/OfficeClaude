import { describe, expect, it } from 'vitest';
import { AREA_TYPES, defaultItems, placementProblem, type PlacedItem } from '../../../../shared/office';
import { checkArea } from './validate';

describe('checkArea', () => {
  it('os móveis padrão de todo tipo deixam todos os lugares alcançáveis', () => {
    for (const type of AREA_TYPES)
      for (const span of [1, 2] as const) expect(checkArea({ id: 'a1', type, span, items: defaultItems(type, span) }).blocked).toEqual([]);
  });

  it('acusa a mesa fechada por plantas', () => {
    const items: PlacedItem[] = [
      { id: 'udesk', sku: 'workstation', x: 1, y: 8, d: 'up' },
      { id: 'up1', sku: 'plant_small', x: 1, y: 10 },
      { id: 'up2', sku: 'plant_small', x: 2, y: 10 },
      { id: 'up3', sku: 'plant_small', x: 3, y: 9 },
      { id: 'up4', sku: 'plant_small', x: 3, y: 8 },
      { id: 'uok', sku: 'workstation', x: 10, y: 4 },
    ];
    for (const i of items) expect(placementProblem(i, items, 1)).toBeNull();
    const r = checkArea({ id: 'a1', type: 'code', span: 1, items });
    expect(r.blocked).toContain('udesk');
    expect(r.blocked).not.toContain('uok');
    expect(r.desks).toBe(2);
  });

  it('a sala do Gestor padrão cabe e tem todos os lugares alcançáveis', () => {
    const items = defaultItems('manager', 1);
    for (const i of items) expect(placementProblem(i, items, 1)).toBeNull();
    const r = checkArea({ id: 'amanager', type: 'manager', span: 1, items });
    expect(r.blocked).toEqual([]);
    expect(r.desks).toBe(1);
  });
});
