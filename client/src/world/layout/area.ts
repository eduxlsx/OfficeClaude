// Layout de uma área do escritório montável (shared/office.ts): a "casca" fixa da sala (piso, paredes, porta,
// interruptor, quadro e placa) mais os móveis postos pela pessoa, ou os padrões do tipo. Uma área ocupa 1 ou 2
// colunas do prédio (sala dupla). Os móveis de cada item ganham ids derivados do item, estáveis entre edições.
import { FURNITURE, type Dir, type FurnitureKind, type RoomTheme, type WallStyle } from '../../art/api';
import { areaItems, areaWidth, catalogItem, type AreaType, type OfficeArea, type PlacedItem } from '../../../../shared/office';
import { DOOR_W, DOOR_X, TILE } from '../constants';
import { AreaBuilder } from './builder';
import { slotRect, slotSide } from './geometry';
import type { AreaLayout } from './types';

/** Cores de piso/tapete por tipo (a parede e as mesas seguem o tema sorteado da sala). */
const TYPE_TINT: Readonly<Record<AreaType, { carpet: string; carpet2: string }>> = {
  code: { carpet: '#4f78b8', carpet2: '#7d9fd6' },
  video: { carpet: '#6b4fa3', carpet2: '#9a7fd0' },
  design: { carpet: '#d0668f', carpet2: '#f0a2bf' },
  writing: { carpet: '#a9744a', carpet2: '#d2a37a' },
  general: { carpet: '#4f9a6b', carpet2: '#86c79d' },
  manager: { carpet: '#7a2f3a', carpet2: '#b0505e' },
  meeting: { carpet: '#2f3f6e', carpet2: '#4f6bb0' },
};

export function typeTheme(base: RoomTheme, type: AreaType): RoomTheme {
  return { ...base, ...TYPE_TINT[type] };
}

/** Móvel do catálogo -> móvel do mundo (os itens compostos, como a mesa de trabalho, são tratados à parte). */
const SKU_KIND: Readonly<Record<string, FurnitureKind>> = {
  meeting_table: 'meeting_table',
  cafe_table: 'cafe_table',
  coffee_table: 'coffee_table',
  pingpong_table: 'pingpong_table',
  bookshelf: 'bookshelf',
  binder_shelf: 'binder_shelf',
  filing_cabinet: 'filing_cabinet',
  printer: 'printer',
  trash_bin: 'trash_bin',
  floor_lamp: 'floor_lamp',
  water_cooler: 'water_cooler',
  vending_machine: 'vending_machine',
  arcade: 'arcade',
  glass_partition: 'glass_partition',
  plant_small: 'plant_small',
  plant_tall: 'plant_tall',
  poster: 'poster',
  clock: 'clock',
  window: 'window',
  painting: 'painting',
  shelf_wall: 'shelf_wall',
  tv: 'tv',
  camera_tripod: 'camera_tripod',
  ring_light: 'ring_light',
  mic_stand: 'mic_stand',
  green_screen: 'green_screen',
  easel: 'easel',
  swatch_rack: 'swatch_rack',
  mood_board: 'mood_board',
  bookshelf_tall: 'bookshelf_tall',
  typewriter_table: 'typewriter_table',
  notes_wall: 'notes_wall',
  server_rack: 'server_rack',
  aquarium: 'aquarium',
  conference_table: 'conference_table',
  trophy_case: 'trophy_case',
  globe: 'globe',
  minibar: 'minibar',
  art_frame: 'art_frame',
};

/** Móvel do mundo de um sku simples (para a pré-visualização do modo Mobiliar), ou undefined se for composto. */
export function skuFurniture(sku: string): FurnitureKind | undefined {
  return SKU_KIND[sku];
}

export interface AreaInput {
  /** Id da sala no mundo (o mesmo do RoomInfo derivado). */
  id: string;
  slot: number;
  seed: number;
  area: OfficeArea;
}

export function layoutArea(input: AreaInput, theme: RoomTheme): AreaLayout {
  const span = input.area.span === 2 ? 2 : 1;
  const W = areaWidth(span);
  const base = slotRect(input.slot);
  const rect = { ...base, w: W };
  const side = slotSide(input.slot);
  const north = side === 'north';
  const b = new AreaBuilder(input.id, 'room', rect);
  const area = b.area;
  area.side = side;
  const wall: WallStyle = theme.wall;
  const door = { lx: DOOR_X, w: DOOR_W };

  // ---- piso, tapete e paredes
  b.floor('marble', 0, 0, W, 12, input.seed);
  area.floorTint = theme.carpet;
  b.rug(1.5, 3.25, 5.5, 4.5, theme.carpet, input.seed);
  if (span === 2) b.rug(10.5, 3.25, 12, 4.5, theme.carpet2, input.seed + 5);
  if (north) {
    b.face(0.5, W - 1, wall);
    b.south(0.5, W - 1, 11, wall, [door]);
  } else {
    b.face(0.5, W - 1, wall, [door]);
    b.south(0.5, W - 1, 11, { ...wall, exterior: true });
    b.wall('door_frame', DOOR_X + DOOR_W / 2, undefined, { order: 0.05 });
  }
  b.cap(0, 0, 0.5, 12, wall);
  b.cap(W - 0.5, 0, 0.5, 12, wall);

  // ---- caminhabilidade
  b.walk(1, 2, W - 2, 9);
  area.door = north ? { x: rect.x + DOOR_X, y: rect.y + 11, w: DOOR_W, h: 1 } : { x: rect.x + DOOR_X, y: rect.y, w: DOOR_W, h: 2 };
  b.walk(area.door.x - rect.x, area.door.y - rect.y, area.door.w, area.door.h);

  // ---- casca: placa, quadro, interruptor (as mesmas posições das salas de projeto)
  area.signId = b.wall('sign', north ? 8 : 10.5, undefined, { order: 0.95 });
  if (north) {
    b.wall('whiteboard', 4.5, undefined, { order: 0.6 });
    b.wall('light_switch', DOOR_X - 0.5, 'on', { ly: 12, on: 'south', order: 0.8 });
    b.spot('switch', DOOR_X - 1, 10, 'down', { dy: -1 });
  } else {
    b.wall('whiteboard', 2.5, undefined, { order: 0.6 });
    b.wall('light_switch', DOOR_X - 0.5, 'on', { order: 0.8 });
    b.spot('switch', DOOR_X - 1, 2, 'up', { dy: -3 });
  }
  b.spot('whiteboard', north ? 4 : 2, 2, 'up', { dx: 8, dy: 2 });
  // sino de comemoração (o turno longo concluído toca e a sala faz festa)
  b.wall('bell', north ? 2.5 : 4.5, undefined, { order: 0.62 });

  // ---- móveis
  const items = areaItems(input.area);
  const taken = new Set<string>();
  let rank = 0;
  let order = 0;
  for (const item of items) {
    const c = catalogItem(item.sku);
    if (!c) continue;
    if (c.mount === 'floor') for (let y = item.y; y < item.y + c.h; y++) for (let x = item.x; x < item.x + c.w; x++) taken.add(`${x},${y}`);
    b.keyed(item.id, () => placeItem(b, item, theme, rank, 0.3 + (order++ % 50) * 0.005));
    if (c.desk) rank++;
  }

  // ---- pontos em pé (subagentes sem lugar sentado), só onde não há móvel
  const stands: Array<[number, number, Dir]> = [
    [9, 3, 'left'],
    [1, 7, 'right'],
    [13, 9, 'up'],
    [W - 3, 7, 'left'],
    [10, 9, 'up'],
  ];
  let nStands = 0;
  for (const [x, y, d] of stands) {
    if (nStands >= 3 || taken.has(`${x},${y}`)) continue;
    b.spot('stand', x, y, d, y === 9 ? { dy: -2 } : {});
    nStands++;
  }

  // sino: em pé no mesmo ponto do quadro, deslocado para o lado dele (por último, para não mudar os ids dos outros)
  b.spot('bell', north ? 4 : 2, 2, 'up', { dx: north ? -8 : 24, dy: 2 });

  // ---- sombreamento quando a luz está apagada (salas ao norte: a mureta sul fica clara)
  const p = { x: rect.x * TILE, y: rect.y * TILE, w: rect.w * TILE, h: rect.h * TILE };
  area.shade = north ? { x: p.x, y: p.y, w: p.w, h: p.h - TILE } : { x: p.x, y: p.y, w: p.w, h: p.h };
  return b.build();
}

function placeItem(b: AreaBuilder, item: PlacedItem, theme: RoomTheme, rank: number, order: number): void {
  const { x, y } = item;
  switch (item.sku) {
    case 'workstation':
    case 'workstation_color':
    case 'exec_desk': {
      const deskV = item.sku === 'workstation' || item.sku === 'exec_desk' ? item.v ?? theme.deskVariant : theme.deskVariant;
      const chairV = item.sku === 'workstation_color' ? item.v ?? theme.chairVariant : theme.chairVariant;
      if ((item.d ?? 'down') === 'down') {
        // de frente para a câmera: cadeira em cima, mesa (vista por trás) embaixo
        const desk = b.furn('desk_back', x, y + 1, deskV, { order });
        b.seat('desk', 'office_chair_front', x, y, 'down', chairV, { dx: TILE / 2, deskId: desk, rank, side: 'N', order: order + 0.2 });
      } else {
        const desk = b.furn('desk', x, y, deskV, { order });
        b.seat('desk', 'office_chair', x, y + 1, 'up', chairV, { dx: TILE / 2, deskId: desk, rank, side: 'S', order: order + 0.2 });
      }
      return;
    }
    case 'stool':
      b.seat('stool', 'stool', x, y, 'down', undefined, { order: order + 0.2 });
      return;
    case 'armchair':
    case 'leather_armchair': {
      const d = item.d ?? (item.sku === 'leather_armchair' ? 'up' : 'down');
      b.seat('nook', 'armchair', x, y, d, d, { order: order + 0.2 });
      return;
    }
    case 'beanbag':
      b.seat('nook', 'beanbag', x, y, 'up', item.v, { order: order + 0.2 });
      return;
    case 'sofa': {
      const d = item.d === 'up' ? 'up' : 'down';
      const sofa = b.furn('sofa', x, y, d, { order });
      for (let i = 0; i < 3; i++) b.seat('nook', 'sofa', x + i, y, d, d, { noFurniture: true, furnitureId: sofa });
      return;
    }
    case 'bench': {
      const bench = b.furn('bench', x, y, undefined, { order });
      for (let i = 0; i < 2; i++) b.seat('nook', 'bench', x + i, y, 'down', undefined, { noFurniture: true, furnitureId: bench });
      return;
    }
    default: {
      const kind = SKU_KIND[item.sku];
      if (!kind) return;
      const def = FURNITURE[kind];
      if (def.mount === 'wall') b.wall(kind, x + def.footprint.w / 2, item.v, { order: 0.45 });
      else b.furn(kind, x, y, item.v, { order });
    }
  }
}
