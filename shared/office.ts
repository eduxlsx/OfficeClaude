// Escritório montável: modo (salas por tipo, por projeto ou todos juntos), áreas e os móveis que a pessoa pôs.
// Código puro, usado pelo servidor (valida e grava <dataDir>/office.json) e pela página (desenha e edita).
// Nada daqui vai para a rede do OfficeClaude.
import type { WorkType } from './worktype';
import { parseCharacterName } from './appearance';

export type { WorkType } from './worktype';

/**
 * Tipo de uma área: os quatro tipos de trabalho, a sala geral (fica com quem não tem sala do seu tipo) e a sala do
 * Gestor (fixa, uma só, sem agentes; ver OfficeLayout.manager). AREA_TYPES lista só os tipos que a pessoa escolhe.
 */
export type AreaType = WorkType | 'general' | 'manager' | 'meeting';
export const AREA_TYPES: readonly AreaType[] = ['code', 'video', 'design', 'writing', 'general'];
/** Id fixo da sala do Gestor. */
export const MANAGER_AREA_ID = 'amanager';
/** A sala de reuniões chique (fixa, uma só): os agentes vão lá discutir ideias e apresentar o que fizeram. */
export const MEETING_AREA_ID = 'ameeting';

/**
 * - typed: cada agente vai para a sala do tipo do que está fazendo (fixações por projeto valem antes);
 * - project: uma sala por projeto (o escritório de sempre);
 * - open: todos juntos numa sala grande só.
 */
export type OfficeMode = 'typed' | 'project' | 'open';
export const OFFICE_MODES: readonly OfficeMode[] = ['typed', 'project', 'open'];

export type ItemDir = 'up' | 'down' | 'left' | 'right';

/** Um móvel posto numa área. x/y em tiles locais da área (piso: canto superior esquerdo; parede: x da borda esquerda). */
export interface PlacedItem {
  /** Estável entre edições ("u" + aleatório): os agentes mantêm o lugar quando outro móvel muda. */
  id: string;
  sku: string;
  x: number;
  y: number;
  /** Variante (cor, madeira, planta...). */
  v?: string;
  /** Direção, para o que gira (mesa de trabalho, poltrona, sofá). */
  d?: ItemDir;
}

export interface OfficeArea {
  /** "a" + aleatório; estável. */
  id: string;
  type: AreaType;
  /** Nome escolhido; vazio = nome do tipo. */
  name?: string;
  /** Colunas do prédio que a área ocupa (2 = sala dupla). */
  span: 1 | 2;
  /** Móveis postos; ausente = os móveis padrão do tipo. */
  items?: PlacedItem[];
}

export interface OfficeLayout {
  v: 1;
  mode: OfficeMode;
  areas: OfficeArea[];
  /** roomId (projeto) -> id da área onde os agentes desse projeto sempre trabalham. */
  pins: Record<string, string>;
  /** Móveis comprados e ainda guardados (sku -> quantidade). Colocar tira daqui; guardar devolve. */
  inventory: Record<string, number>;
  /** A sala fixa do Gestor (type 'manager', id MANAGER_AREA_ID): não sai, não muda de tipo, não conta nos lotes. */
  manager: OfficeArea;
  /** A sala de reuniões chique (type 'meeting', id MEETING_AREA_ID): fixa como a do Gestor, sem agentes fixos. */
  meeting: OfficeArea;
  /**
   * Moradores: personagens que vivem no escritório só para a vida social (sem sessão, sem trabalho). Desenhados só pela
   * página deste computador: não são agentes, não rendem moedas, não pagam contas e não entram no resumo da rede.
   */
  residents?: OfficeResident[];
}

export interface OfficeResident {
  /** "r_" + 8 hex. */
  id: string;
  name: string;
  look: 'f' | 'm';
  /** Semente da aparência e da personalidade. */
  seed: number;
  /** Epoch ms de quando chegou. */
  since: number;
}

export const RESIDENT_ID_RE = /^r_[0-9a-f]{8}$/;
/** Moradores ao mesmo tempo. */
export const MAX_RESIDENTS = 8;

function parseResidents(raw: unknown): OfficeResident[] {
  if (!Array.isArray(raw)) return [];
  const out: OfficeResident[] = [];
  for (const x of raw.slice(0, MAX_RESIDENTS)) {
    if (!x || typeof x !== 'object') continue;
    const r = x as Record<string, unknown>;
    const name = parseCharacterName(r.name);
    if (typeof r.id !== 'string' || !RESIDENT_ID_RE.test(r.id) || !name || out.some((o) => o.id === r.id)) continue;
    if (r.look !== 'f' && r.look !== 'm') continue;
    if (!Number.isInteger(r.seed) || (r.seed as number) < 0 || (r.seed as number) > 0xffffffff) continue;
    const since = Number.isFinite(r.since) && (r.since as number) > 0 ? (r.since as number) : 0;
    out.push({ id: r.id, name, look: r.look, seed: r.seed as number, since });
  }
  return out;
}

// ------------------------------------------------------------------------------------------------ catálogo

export type CatalogCategory = 'desks' | 'seats' | 'tables' | 'decor' | 'plants' | 'wall' | 'video' | 'design' | 'writing' | 'code' | 'manager' | 'meeting';

export interface CatalogItem {
  sku: string;
  /** Nome em português (a página traduz com tr()). */
  name: string;
  category: CatalogCategory;
  mount: 'floor' | 'wall';
  /** Piso: largura x altura em tiles (com a cadeira, na mesa de trabalho). Parede: só a largura. */
  w: number;
  h: number;
  price: number;
  /** Nível do escritório que libera a compra. */
  level: number;
  variants?: readonly string[];
  /** Gira entre estas direções (a primeira é a padrão). */
  dirs?: readonly ItemDir[];
  /** Quantas pessoas senta (as mesas de trabalho contam para "ao menos uma mesa"). */
  seats?: number;
  desk?: boolean;
}

const PLANT_SMALL = ['fern', 'succulent', 'flower'] as const;
const PLANT_TALL = ['palm', 'ficus', 'monstera', 'bonsai'] as const;
const WOOD = ['wood', 'white', 'dark'] as const;
const CHAIR = ['black', 'blue', 'red', 'green', 'gray'] as const;
const BEAN = ['red', 'blue', 'yellow', 'green'] as const;
const POSTER = ['code', 'coffee', 'rocket', 'cat', 'bug', 'ship_it'] as const;

export const CATALOG: readonly CatalogItem[] = [
  // mesas de trabalho (mesa + cadeira, 2x2): 'down' = de frente para a câmera, 'up' = de costas
  { sku: 'workstation', name: 'Mesa de trabalho', category: 'desks', mount: 'floor', w: 2, h: 2, price: 100, level: 1, variants: WOOD, dirs: ['down', 'up'], seats: 1, desk: true },
  { sku: 'workstation_color', name: 'Mesa com cadeira colorida', category: 'desks', mount: 'floor', w: 2, h: 2, price: 150, level: 3, variants: CHAIR, dirs: ['down', 'up'], seats: 1, desk: true },
  // assentos
  { sku: 'stool', name: 'Banqueta', category: 'seats', mount: 'floor', w: 1, h: 1, price: 25, level: 1, seats: 1 },
  { sku: 'armchair', name: 'Poltrona', category: 'seats', mount: 'floor', w: 1, h: 1, price: 75, level: 2, dirs: ['down', 'up', 'left', 'right'], seats: 1 },
  { sku: 'beanbag', name: 'Puff', category: 'seats', mount: 'floor', w: 1, h: 1, price: 50, level: 2, variants: BEAN, seats: 1 },
  { sku: 'sofa', name: 'Sofá', category: 'seats', mount: 'floor', w: 3, h: 1, price: 200, level: 4, dirs: ['down', 'up'], seats: 3 },
  { sku: 'bench', name: 'Banco', category: 'seats', mount: 'floor', w: 2, h: 1, price: 60, level: 3, seats: 2 },
  // mesas de apoio
  { sku: 'meeting_table', name: 'Mesa de reunião', category: 'tables', mount: 'floor', w: 3, h: 2, price: 175, level: 2 },
  { sku: 'cafe_table', name: 'Mesinha redonda', category: 'tables', mount: 'floor', w: 1, h: 1, price: 40, level: 1 },
  { sku: 'coffee_table', name: 'Mesa de centro', category: 'tables', mount: 'floor', w: 2, h: 1, price: 60, level: 2 },
  { sku: 'pingpong_table', name: 'Mesa de ping-pong', category: 'tables', mount: 'floor', w: 3, h: 2, price: 375, level: 8 },
  // decoração
  { sku: 'bookshelf', name: 'Estante', category: 'decor', mount: 'floor', w: 2, h: 1, price: 75, level: 1 },
  { sku: 'binder_shelf', name: 'Estante de pastas', category: 'decor', mount: 'floor', w: 1, h: 1, price: 40, level: 1 },
  { sku: 'filing_cabinet', name: 'Arquivo', category: 'decor', mount: 'floor', w: 1, h: 1, price: 40, level: 1 },
  { sku: 'printer', name: 'Impressora', category: 'decor', mount: 'floor', w: 1, h: 1, price: 60, level: 1 },
  { sku: 'trash_bin', name: 'Lixeira', category: 'decor', mount: 'floor', w: 1, h: 1, price: 10, level: 1 },
  { sku: 'floor_lamp', name: 'Luminária de chão', category: 'decor', mount: 'floor', w: 1, h: 1, price: 50, level: 1 },
  { sku: 'water_cooler', name: 'Bebedouro', category: 'decor', mount: 'floor', w: 1, h: 1, price: 75, level: 2 },
  { sku: 'vending_machine', name: 'Máquina de lanches', category: 'decor', mount: 'floor', w: 1, h: 1, price: 225, level: 6 },
  { sku: 'arcade', name: 'Fliperama', category: 'decor', mount: 'floor', w: 1, h: 1, price: 300, level: 7 },
  { sku: 'glass_partition', name: 'Divisória de vidro', category: 'decor', mount: 'floor', w: 1, h: 1, price: 25, level: 3, variants: ['h', 'v', 'end'] },
  // plantas
  { sku: 'plant_small', name: 'Vaso pequeno', category: 'plants', mount: 'floor', w: 1, h: 1, price: 20, level: 1, variants: PLANT_SMALL },
  { sku: 'plant_tall', name: 'Planta alta', category: 'plants', mount: 'floor', w: 1, h: 1, price: 40, level: 1, variants: PLANT_TALL },
  // parede
  { sku: 'poster', name: 'Pôster', category: 'wall', mount: 'wall', w: 1, h: 0, price: 25, level: 1, variants: POSTER },
  { sku: 'clock', name: 'Relógio', category: 'wall', mount: 'wall', w: 1, h: 0, price: 25, level: 1 },
  { sku: 'window', name: 'Janela', category: 'wall', mount: 'wall', w: 2, h: 0, price: 75, level: 2 },
  { sku: 'painting', name: 'Quadro', category: 'wall', mount: 'wall', w: 2, h: 0, price: 90, level: 3 },
  { sku: 'shelf_wall', name: 'Prateleira de parede', category: 'wall', mount: 'wall', w: 2, h: 0, price: 50, level: 2 },
  { sku: 'tv', name: 'TV de parede', category: 'wall', mount: 'wall', w: 2, h: 0, price: 150, level: 5 },
  // sala de vídeo
  { sku: 'camera_tripod', name: 'Câmera no tripé', category: 'video', mount: 'floor', w: 1, h: 1, price: 110, level: 5 },
  { sku: 'ring_light', name: 'Ring light', category: 'video', mount: 'floor', w: 1, h: 1, price: 90, level: 5 },
  { sku: 'mic_stand', name: 'Microfone', category: 'video', mount: 'floor', w: 1, h: 1, price: 60, level: 5 },
  { sku: 'green_screen', name: 'Fundo verde', category: 'video', mount: 'wall', w: 3, h: 0, price: 125, level: 5 },
  // sala de design
  { sku: 'easel', name: 'Cavalete', category: 'design', mount: 'floor', w: 1, h: 1, price: 75, level: 3 },
  { sku: 'swatch_rack', name: 'Mostruário de cores', category: 'design', mount: 'floor', w: 1, h: 1, price: 60, level: 3 },
  { sku: 'mood_board', name: 'Mural de referências', category: 'design', mount: 'wall', w: 2, h: 0, price: 75, level: 3 },
  // sala de redação
  { sku: 'bookshelf_tall', name: 'Estante alta', category: 'writing', mount: 'floor', w: 1, h: 1, price: 60, level: 2 },
  { sku: 'typewriter_table', name: 'Máquina de escrever', category: 'writing', mount: 'floor', w: 1, h: 1, price: 75, level: 2 },
  { sku: 'notes_wall', name: 'Quadro de notas', category: 'writing', mount: 'wall', w: 2, h: 0, price: 50, level: 2 },
  // sala de código
  { sku: 'server_rack', name: 'Rack de servidores', category: 'code', mount: 'floor', w: 1, h: 1, price: 125, level: 1 },
  // sala do Gestor
  { sku: 'exec_desk', name: 'Mesa executiva', category: 'manager', mount: 'floor', w: 2, h: 2, price: 300, level: 2, variants: WOOD, dirs: ['down', 'up'], seats: 1, desk: true },
  { sku: 'leather_armchair', name: 'Poltrona de couro', category: 'manager', mount: 'floor', w: 1, h: 1, price: 150, level: 2, dirs: ['up', 'down', 'left', 'right'], seats: 1 },
  { sku: 'aquarium', name: 'Aquário', category: 'manager', mount: 'floor', w: 2, h: 1, price: 375, level: 4 },
  { sku: 'trophy_case', name: 'Estante de troféus', category: 'manager', mount: 'floor', w: 1, h: 1, price: 225, level: 3 },
  { sku: 'globe', name: 'Globo', category: 'manager', mount: 'floor', w: 1, h: 1, price: 110, level: 2 },
  { sku: 'minibar', name: 'Frigobar', category: 'manager', mount: 'floor', w: 1, h: 1, price: 175, level: 3 },
  { sku: 'art_frame', name: 'Quadro de arte', category: 'manager', mount: 'wall', w: 2, h: 0, price: 200, level: 5 },
  { sku: 'conference_table', name: 'Mesa de reunião comprida', category: 'meeting', mount: 'floor', w: 5, h: 2, price: 550, level: 3 },
];

const BY_SKU = new Map(CATALOG.map((c) => [c.sku, c]));

export function catalogItem(sku: string): CatalogItem | undefined {
  return BY_SKU.get(sku);
}

// ------------------------------------------------------------------------------------------------ geometria

/** Tiles de uma coluna do prédio (largura de uma área de span 1) e altura de uma área. */
export const AREA_COL_W = 16;
export const AREA_H = 12;
/** Primeira coluna local da porta (2 tiles) e da passagem até ela. */
export const AREA_DOOR_X = 7;

export function areaWidth(span: number): number {
  return AREA_COL_W * (span === 2 ? 2 : 1);
}

/** Piso onde dá para pôr móveis (local): colunas 1..w-2, linhas 2..10. */
export function floorBounds(span: number): { x0: number; y0: number; x1: number; y1: number } {
  return { x0: 1, y0: 2, x1: areaWidth(span) - 2, y1: 10 };
}

export type AreaSide = 'north' | 'south';

/**
 * Tiles do piso reservados pela "casca" da sala (porta, interruptor, quadro): móveis não entram neles.
 * Valem os dois lados, porque uma área pode mudar de lado quando o prédio se reorganiza.
 */
export function reservedTiles(): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  // passagem da porta (norte: em baixo; sul: em cima) e o interruptor ao lado
  for (const y of [2, 10]) for (let x = AREA_DOOR_X - 1; x <= AREA_DOOR_X + 2; x++) out.push([x, y]);
  // em frente ao quadro (norte: x 4; sul: x 2)
  out.push([2, 2], [3, 2], [4, 2], [5, 2]);
  return out;
}

/** Trechos da parede norte ocupados pela casca (quadro, placa, batente), em tiles locais [x0, x1). */
export function reservedWall(): Array<[number, number]> {
  return [
    [1, 6], // quadro (norte em 4.5, sul em 2.5)
    [6.5, 12], // placa (norte em 8, sul em 10.5) e batente da porta das salas ao sul
  ];
}

function footprint(item: PlacedItem, c: CatalogItem): { w: number; h: number } {
  // sofá e mesa de trabalho não mudam de tamanho ao girar; poltrona é 1x1
  return { w: c.w, h: c.h };
}

/** Tiles de piso ocupados por um item (vazio para itens de parede). */
export function itemTiles(item: PlacedItem): Array<[number, number]> {
  const c = catalogItem(item.sku);
  if (!c || c.mount !== 'floor') return [];
  const { w, h } = footprint(item, c);
  const out: Array<[number, number]> = [];
  for (let y = item.y; y < item.y + h; y++) for (let x = item.x; x < item.x + w; x++) out.push([x, y]);
  return out;
}

export type PlacementProblem = 'unknown' | 'outside' | 'reserved' | 'overlap' | 'wall_overlap';

/** Problema de pôr `item` entre `others` (ou null se cabe). Não confere caminhos: isso é com a página (grade). */
export function placementProblem(item: PlacedItem, others: readonly PlacedItem[], span: number): PlacementProblem | null {
  const c = catalogItem(item.sku);
  if (!c) return 'unknown';
  if (c.mount === 'wall') {
    const x0 = item.x;
    const x1 = item.x + c.w;
    if (x0 < 1 || x1 > areaWidth(span) - 1) return 'outside';
    for (const [a, b] of reservedWall()) if (x0 < b && x1 > a) return 'reserved';
    for (const o of others) {
      if (o.id === item.id) continue;
      const oc = catalogItem(o.sku);
      if (!oc || oc.mount !== 'wall') continue;
      if (x0 < o.x + oc.w && x1 > o.x) return 'wall_overlap';
    }
    return null;
  }
  const b = floorBounds(span);
  const tiles = itemTiles(item);
  for (const [x, y] of tiles) if (x < b.x0 || y < b.y0 || x > b.x1 || y > b.y1) return 'outside';
  const reserved = new Set(reservedTiles().map(([x, y]) => `${x},${y}`));
  for (const [x, y] of tiles) if (reserved.has(`${x},${y}`)) return 'reserved';
  const taken = new Set<string>();
  for (const o of others) if (o.id !== item.id) for (const [x, y] of itemTiles(o)) taken.add(`${x},${y}`);
  for (const [x, y] of tiles) if (taken.has(`${x},${y}`)) return 'overlap';
  return null;
}

// ------------------------------------------------------------------------------------------------ padrões

const AREA_NAMES: Readonly<Record<AreaType, string>> = {
  code: 'Sala de código',
  video: 'Sala de vídeo',
  design: 'Sala de design',
  writing: 'Sala de redação',
  general: 'Sala geral',
  manager: 'Sala do Gestor',
  meeting: 'Sala de reuniões',
};

/** Nome padrão da área (em português; a página traduz). */
export function areaTypeName(type: AreaType): string {
  return AREA_NAMES[type];
}

/** Mesas da ilha: 3 de frente (linhas 3–4) e 3 de costas (linhas 5–6), começando na coluna x. */
function island(x: number, prefix: string, variant: string): PlacedItem[] {
  const out: PlacedItem[] = [];
  for (let i = 0; i < 3; i++) {
    out.push({ id: `${prefix}n${i}`, sku: 'workstation', x: x + i * 2, y: 3, v: variant, d: 'down' });
    out.push({ id: `${prefix}s${i}`, sku: 'workstation', x: x + i * 2, y: 5, v: variant, d: 'up' });
  }
  return out;
}

/** Itens do lado direito de uma sala de span 1 (colunas 10–14), por tipo. */
function typeCorner(type: AreaType, ox: number): PlacedItem[] {
  const at = (id: string, sku: string, x: number, y: number, extra: Partial<PlacedItem> = {}): PlacedItem => ({ id: `d${id}`, sku, x: ox + x, y, ...extra });
  switch (type) {
    case 'video':
      return [
        at('cam', 'camera_tripod', 10, 4),
        at('ring', 'ring_light', 13, 4),
        at('mic', 'mic_stand', 11, 6),
        at('st1', 'stool', 12, 6),
        at('st2', 'stool', 11, 8),
        at('lamp', 'floor_lamp', 14, 8),
        at('plant', 'plant_tall', 14, 2, { v: 'monstera' }),
        at('green', 'green_screen', 12, 0),
      ];
    case 'design':
      return [
        at('easel1', 'easel', 10, 4),
        at('easel2', 'easel', 12, 4),
        at('sw', 'swatch_rack', 14, 4),
        at('tab', 'cafe_table', 11, 7),
        at('st1', 'stool', 10, 7),
        at('st2', 'stool', 12, 7),
        at('plant', 'plant_tall', 14, 2, { v: 'ficus' }),
        at('mood', 'mood_board', 12, 0),
      ];
    case 'writing':
      return [
        at('bs1', 'bookshelf_tall', 13, 2),
        at('bs2', 'bookshelf_tall', 14, 2),
        at('tw', 'typewriter_table', 10, 4),
        at('arm1', 'armchair', 11, 6, { d: 'right' }),
        at('arm2', 'armchair', 13, 6, { d: 'left' }),
        at('lamp', 'floor_lamp', 14, 8),
        at('plant', 'plant_small', 10, 8, { v: 'fern' }),
        at('notes', 'notes_wall', 12, 0),
      ];
    case 'code':
      return [
        at('rack1', 'server_rack', 13, 2),
        at('rack2', 'server_rack', 14, 2),
        at('mt', 'meeting_table', 10, 5),
        at('st1', 'stool', 10, 4),
        at('st2', 'stool', 12, 4),
        at('st3', 'stool', 10, 7),
        at('st4', 'stool', 12, 7),
        at('plant', 'plant_tall', 14, 8, { v: 'palm' }),
        at('poster', 'poster', 13, 0, { v: 'code' }),
      ];
    default:
      return [
        at('mt', 'meeting_table', 10, 5),
        at('st1', 'stool', 10, 4),
        at('st2', 'stool', 12, 4),
        at('st3', 'stool', 10, 7),
        at('st4', 'stool', 12, 7),
        at('shelf', 'bookshelf', 13, 2),
        at('plant', 'plant_tall', 14, 8, { v: 'ficus' }),
        at('clock', 'clock', 13, 0),
      ];
  }
}

/** Sala do Gestor: mesa executiva de frente para a porta, duas poltronas de visita, estante, arquivo e plantas. */
function managerItems(): PlacedItem[] {
  return [
    { id: 'gdesk', sku: 'exec_desk', x: 3, y: 4, v: 'dark', d: 'down' },
    { id: 'gvis1', sku: 'leather_armchair', x: 3, y: 7, d: 'up' },
    { id: 'gvis2', sku: 'leather_armchair', x: 4, y: 7, d: 'up' },
    { id: 'gshelf', sku: 'bookshelf', x: 10, y: 2 },
    { id: 'gfile', sku: 'filing_cabinet', x: 12, y: 2 },
    { id: 'gplant1', sku: 'plant_tall', x: 14, y: 2, v: 'monstera' },
    { id: 'gplant2', sku: 'plant_small', x: 1, y: 8, v: 'flower' },
    { id: 'gtable', sku: 'coffee_table', x: 11, y: 6 },
    { id: 'gsofa1', sku: 'armchair', x: 10, y: 6, d: 'right' },
    { id: 'gsofa2', sku: 'armchair', x: 13, y: 6, d: 'left' },
    { id: 'glamp', sku: 'floor_lamp', x: 14, y: 8 },
    { id: 'gclock', sku: 'clock', x: 14, y: 0 },
    { id: 'gpaint', sku: 'painting', x: 12, y: 0 },
  ];
}

/** Sala de reuniões chique: mesa comprida com poltronas de couro dos dois lados, TV, quadro de arte e plantas. */
function meetingItems(): PlacedItem[] {
  const seats: PlacedItem[] = [];
  for (let i = 0; i < 5; i++) {
    seats.push({ id: `mtop${i}`, sku: 'leather_armchair', x: 4 + i, y: 4, d: 'down' });
    seats.push({ id: `mbot${i}`, sku: 'leather_armchair', x: 4 + i, y: 7, d: 'up' });
  }
  return [
    { id: 'mtable', sku: 'conference_table', x: 4, y: 5 },
    ...seats,
    { id: 'mtv', sku: 'tv', x: 10, y: 0 },
    { id: 'mart', sku: 'art_frame', x: 12, y: 0 },
    { id: 'mplant1', sku: 'plant_tall', x: 1, y: 3, v: 'monstera' },
    { id: 'mplant2', sku: 'plant_tall', x: 14, y: 2, v: 'palm' },
    { id: 'mbar', sku: 'minibar', x: 13, y: 2 },
    { id: 'mtable2', sku: 'coffee_table', x: 11, y: 7 },
    { id: 'marm1', sku: 'armchair', x: 10, y: 7, d: 'right' },
    { id: 'marm2', sku: 'armchair', x: 13, y: 7, d: 'left' },
    { id: 'mlamp', sku: 'floor_lamp', x: 14, y: 8 },
    { id: 'mplant3', sku: 'plant_small', x: 1, y: 8, v: 'flower' },
  ];
}

/** Áreas fixas (Gestor e reuniões): não precisam de mesa de trabalho. */
export function isFixedArea(type: AreaType): boolean {
  return type === 'manager' || type === 'meeting';
}

/** Móveis padrão de uma área (determinísticos; a pessoa pode mudar tudo no modo Mobiliar). */
export function defaultItems(type: AreaType, span: number): PlacedItem[] {
  if (type === 'manager') return managerItems();
  if (type === 'meeting') return meetingItems();
  const wood = type === 'design' ? 'white' : type === 'writing' ? 'dark' : 'wood';
  const items: PlacedItem[] = [
    ...island(1, 'w', wood),
    { id: 'dtrash', sku: 'trash_bin', x: 1, y: 8 },
    { id: 'dplant0', sku: 'plant_small', x: 2, y: 8, v: 'succulent' },
  ];
  if (span === 2) {
    // sala dupla: mais duas ilhas e o canto do tipo na segunda coluna
    items.push(...island(10, 'x', wood), ...island(17, 'y', wood));
    items.push(...typeCorner(type, 13).filter((i) => i.x <= 29));
    items.push({ id: 'dlamp2', sku: 'floor_lamp', x: 10, y: 8 }, { id: 'dplant2', sku: 'plant_tall', x: 16, y: 8, v: 'bonsai' });
  } else {
    items.push(...typeCorner(type, 0));
  }
  return items;
}

/** Móveis efetivos da área: os postos pela pessoa ou os padrões do tipo. */
export function areaItems(area: OfficeArea): PlacedItem[] {
  return area.items ?? defaultItems(area.type, area.span);
}

/**
 * Móveis da área que contam como comprados: o que passa do kit padrão do tipo (que vem de graça com a sala).
 * Tirar um móvel do kit não rende nada; tirar um comprado devolve ao inventário.
 */
export function ownedItems(type: AreaType, span: number, items: readonly PlacedItem[]): Map<string, number> {
  const free = new Map<string, number>();
  for (const i of defaultItems(type, span)) free.set(i.sku, (free.get(i.sku) ?? 0) + 1);
  const used = new Map<string, number>();
  for (const i of items) used.set(i.sku, (used.get(i.sku) ?? 0) + 1);
  const out = new Map<string, number>();
  for (const [sku, n] of used) if (n > (free.get(sku) ?? 0)) out.set(sku, n - (free.get(sku) ?? 0));
  return out;
}

/** Quantos lugares para trabalhar (mesas) a área tem. */
export function deskCount(items: readonly PlacedItem[]): number {
  let n = 0;
  for (const i of items) if (catalogItem(i.sku)?.desk) n++;
  return n;
}

export function defaultOffice(): OfficeLayout {
  return {
    v: 1,
    mode: 'typed',
    areas: [{ id: 'acode', type: 'code', span: 1 }],
    pins: {},
    inventory: {},
    manager: { id: MANAGER_AREA_ID, type: 'manager', span: 1 },
    meeting: { id: MEETING_AREA_ID, type: 'meeting', span: 1 },
  };
}

// ------------------------------------------------------------------------------------------------ validação

export const OFFICE_LIMITS = {
  areas: 12,
  items: 120,
  name: 40,
  pins: 200,
  idLen: 24,
  inventoryEach: 99,
} as const;

const ID_RE = /^[a-z][a-z0-9]{1,23}$/;
const DIRS: readonly ItemDir[] = ['up', 'down', 'left', 'right'];

function isId(v: unknown): v is string {
  return typeof v === 'string' && ID_RE.test(v);
}

function cleanName(v: unknown): string | undefined {
  if (typeof v !== 'string') return undefined;
  const s = v.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, OFFICE_LIMITS.name);
  return s || undefined;
}

/** Valida um item; null se algo não confere. */
export function parseItem(raw: unknown): PlacedItem | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  if (!isId(r.id) || typeof r.sku !== 'string') return null;
  const c = catalogItem(r.sku);
  if (!c) return null;
  if (!Number.isInteger(r.x) || !Number.isInteger(r.y)) return null;
  const item: PlacedItem = { id: r.id, sku: c.sku, x: r.x as number, y: r.y as number };
  if (typeof r.v === 'string' && c.variants?.includes(r.v)) item.v = r.v;
  if (typeof r.d === 'string' && (c.dirs ?? []).includes(r.d as ItemDir) && DIRS.includes(r.d as ItemDir)) item.d = r.d as ItemDir;
  return item;
}

/** Valida a lista de itens de uma área: cada item cabe e nenhum se sobrepõe. null = lista inválida. */
export function parseItems(raw: unknown, span: number, needDesk = true): PlacedItem[] | null {
  if (!Array.isArray(raw) || raw.length > OFFICE_LIMITS.items) return null;
  const out: PlacedItem[] = [];
  const ids = new Set<string>();
  for (const r of raw) {
    const item = parseItem(r);
    if (!item || ids.has(item.id)) return null;
    if (placementProblem(item, out, span)) return null;
    ids.add(item.id);
    out.push(item);
  }
  if (needDesk && deskCount(out) < 1) return null;
  return out;
}

export function parseArea(raw: unknown): OfficeArea | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  if (!isId(r.id) || !AREA_TYPES.includes(r.type as AreaType)) return null;
  const span: 1 | 2 = r.span === 2 ? 2 : 1;
  const area: OfficeArea = { id: r.id, type: r.type as AreaType, span };
  const name = cleanName(r.name);
  if (name) area.name = name;
  if (r.items !== undefined) {
    const items = parseItems(r.items, span);
    if (!items) return null;
    area.items = items;
  }
  return area;
}

/** Uma sala fixa gravada (Gestor ou reuniões: nome e móveis); o que não confere volta ao padrão. */
function parseFixedArea(raw: unknown, type: 'manager' | 'meeting'): OfficeArea {
  const area: OfficeArea = { id: type === 'manager' ? MANAGER_AREA_ID : MEETING_AREA_ID, type, span: 1 };
  if (!raw || typeof raw !== 'object') return area;
  const r = raw as Record<string, unknown>;
  const name = cleanName(r.name);
  if (name) area.name = name;
  if (r.items !== undefined) {
    const items = parseItems(r.items, 1, type === 'manager');
    if (items) area.items = items;
  }
  return area;
}

/** Lê o escritório gravado; o que não confere volta ao padrão (nunca lança). */
export function parseOffice(raw: unknown): OfficeLayout {
  const base = defaultOffice();
  if (!raw || typeof raw !== 'object') return base;
  const r = raw as Record<string, unknown>;
  const mode = OFFICE_MODES.includes(r.mode as OfficeMode) ? (r.mode as OfficeMode) : base.mode;
  const areas: OfficeArea[] = [];
  const ids = new Set<string>();
  for (const a of Array.isArray(r.areas) ? r.areas.slice(0, OFFICE_LIMITS.areas) : []) {
    const area = parseArea(a);
    if (area && !ids.has(area.id)) {
      ids.add(area.id);
      areas.push(area);
    }
  }
  const pins: Record<string, string> = {};
  if (r.pins && typeof r.pins === 'object') {
    for (const [room, area] of Object.entries(r.pins as Record<string, unknown>).slice(0, OFFICE_LIMITS.pins)) {
      if (typeof area === 'string' && ids.has(area) && room.length > 0 && room.length < 1024) pins[room] = area;
    }
  }
  const inventory: Record<string, number> = {};
  if (r.inventory && typeof r.inventory === 'object') {
    for (const [sku, n] of Object.entries(r.inventory as Record<string, unknown>)) {
      if (catalogItem(sku) && Number.isInteger(n) && (n as number) > 0) inventory[sku] = Math.min(n as number, OFFICE_LIMITS.inventoryEach);
    }
  }
  const residents = parseResidents(r.residents);
  return {
    v: 1,
    mode,
    areas: areas.length ? areas : base.areas,
    pins,
    inventory,
    manager: parseFixedArea(r.manager, 'manager'),
    meeting: parseFixedArea(r.meeting, 'meeting'),
    ...(residents.length ? { residents } : {}),
  };
}

/** Id novo (prefixo + 10 caracteres base36). */
export function newId(prefix: 'a' | 'u', rand: () => number = Math.random): string {
  let s = '';
  for (let i = 0; i < 10; i++) s += Math.floor(rand() * 36).toString(36);
  return prefix + s;
}
