import { describe, expect, it } from 'vitest';
import type { RoomTheme } from '../../art/api';
import { AREA_TYPES, defaultItems, deskCount, type OfficeArea } from '../../../../shared/office';
import { layoutArea } from './area';
import { assembleBuilding, coreAreas } from './building';
import { RECEPTION_ID } from './core';
import { columnsFor } from './geometry';

const theme: RoomTheme = {
  carpet: '#4f6d8f',
  carpet2: '#486685',
  wall: { base: '#e6e2da', trim: '#9a8f80', pattern: 'plain' },
  accent: '#3f7fd8',
  deskVariant: 'wood',
  chairVariant: 'black',
};

function check(area: OfficeArea, slot: number) {
  const layout = layoutArea({ id: `area:${area.id}`, slot, seed: 42, area }, theme);
  const slots = area.span === 2 ? [slot, slot + 2] : [slot];
  const b = assembleBuilding(columnsFor(slots), [layout]);
  const elevator = coreAreas().find((a) => a.id === RECEPTION_ID)!.spots.find((s) => s.kind === 'elevator')!;
  const reach = b.grid.reachableFrom(elevator.tx, elevator.ty);
  const unreachable = layout.spots.filter((s) => reach[s.ty * b.grid.w + s.tx] !== 1).map((s) => s.id);
  return { layout, unreachable };
}

describe('layoutArea', () => {
  for (const type of AREA_TYPES)
    for (const span of [1, 2] as const)
      for (const slot of [0, 1])
        it(`${type}, span ${span}, ${slot ? 'sul' : 'norte'}: lugares alcançáveis, uma mesa por posto, ids únicos`, () => {
          const area: OfficeArea = { id: 'a1', type, span };
          const { layout, unreachable } = check(area, slot);
          expect(unreachable).toEqual([]);
          const desks = layout.spots.filter((s) => s.kind === 'desk');
          expect(desks).toHaveLength(deskCount(defaultItems(type, span)));
          for (const d of desks) expect(layout.furniture.some((f) => f.id === d.deskId)).toBe(true);
          const ids = [...layout.spots.map((s) => s.id), ...layout.furniture.map((f) => f.id), ...layout.wallItems.map((w) => w.id)];
          expect(new Set(ids).size).toBe(ids.length);
          expect(layout.spots.filter((s) => s.kind === 'switch')).toHaveLength(1);
          expect(layout.rect.w).toBe(16 * span);
        });

  it('ids dos lugares são estáveis quando outro móvel muda', () => {
    const items = defaultItems('code', 1);
    const a = layoutArea({ id: 'r', slot: 0, seed: 1, area: { id: 'a1', type: 'code', span: 1, items } }, theme);
    const moved = items.filter((i) => i.sku !== 'meeting_table' && !i.id.startsWith('dst'));
    const b = layoutArea({ id: 'r', slot: 0, seed: 1, area: { id: 'a1', type: 'code', span: 1, items: moved } }, theme);
    const deskIds = (l: typeof a) => l.spots.filter((s) => s.kind === 'desk').map((s) => s.id);
    expect(deskIds(b)).toEqual(deskIds(a));
  });
});
