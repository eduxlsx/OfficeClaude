// Validação do modo Mobiliar que só a página faz: além de caber (shared/office.ts, placementProblem), todo lugar
// da área (mesas, poltronas, interruptor, quadro) precisa ser alcançável a pé a partir do elevador. A área pode
// ficar ao norte ou ao sul do corredor quando o prédio se reorganiza, então confere os dois lados.
import type { RoomTheme } from '../../art/api';
import { deskCount, type OfficeArea } from '../../../../shared/office';
import { layoutArea } from './area';
import { assembleBuilding, coreAreas } from './building';
import { RECEPTION_ID } from './core';
import { columnsFor } from './geometry';

const PLAIN: RoomTheme = {
  carpet: '#777777',
  carpet2: '#888888',
  wall: { base: '#dddddd', trim: '#999999', pattern: 'plain' },
  accent: '#3f7fd8',
  deskVariant: 'wood',
  chairVariant: 'black',
};

export interface AreaCheck {
  /** Ids dos móveis cujo lugar não dá para alcançar (vazio = ok). */
  blocked: string[];
  desks: number;
}

/** Móvel dono de um lugar (o id do lugar é `<sala>#<item>.<...>` quando vem de um item; ver builder.keyed). */
function itemOf(spotId: string): string | undefined {
  const m = /#([a-z][a-z0-9]*)\./.exec(spotId);
  return m?.[1];
}

export function checkArea(area: OfficeArea): AreaCheck {
  const blocked = new Set<string>();
  const elevator = coreAreas()
    .find((a) => a.id === RECEPTION_ID)!
    .spots.find((s) => s.kind === 'elevator')!;
  for (const slot of [0, 1]) {
    const layout = layoutArea({ id: 'check', slot, seed: 1, area }, PLAIN);
    const slots = area.span === 2 ? [slot, slot + 2] : [slot];
    const b = assembleBuilding(columnsFor(slots), [layout]);
    const reach = b.grid.reachableFrom(elevator.tx, elevator.ty);
    for (const s of layout.spots) {
      if (reach[s.ty * b.grid.w + s.tx] === 1) continue;
      blocked.add(itemOf(s.id) ?? s.kind);
    }
  }
  return { blocked: [...blocked], desks: deskCount(area.items ?? []) };
}
