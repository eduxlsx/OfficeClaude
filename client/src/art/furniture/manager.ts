// Móveis da sala do Gestor: aquário, estante de troféus, globo, frigobar e quadro de arte (a mesa executiva e as
// poltronas reaproveitam a mesa escura e a poltrona). Coordenadas de desenho = footprint (0,0 no canto superior
// esquerdo; base em y = h*TILE).
import { ramp } from '../core/color';
import { floorSheet, wallSheet, type BufFurniture } from '../core/sprite';
import { ACCENTS, M, contact, frontFace, pick, rngOf, topFace } from './kit';

export function aquarium(seed = 0): BufFurniture {
  const s = floorSheet(2, 1, 18);
  const b = s.buf;
  // móvel de madeira escura embaixo
  topFace(b, 1, -2, 30, 3, M.walnut);
  frontFace(b, 1, 1, 30, 13, M.walnut);
  b.vline(16, 2, 12, M.walnut.dk);
  // tanque de vidro com água, areia e plantas
  const water = ramp('#3d8fd0', 0.07);
  b.rect(2, -17, 28, 15, water.base);
  b.rect(2, -17, 28, 2, water.lt);
  b.rect(2, -5, 28, 3, '#e3c98f');
  b.vline(7, -11, -5, M.leaf.base);
  b.vline(8, -9, -5, M.leafDark.base);
  b.vline(25, -12, -5, M.leaf.base);
  b.vline(24, -9, -5, M.leafDark.base);
  const r = rngOf(seed, 21);
  // peixinhos e bolhas
  for (let i = 0; i < 3; i++) {
    const x = 10 + Math.floor(r() * 12);
    const y = -14 + Math.floor(r() * 7);
    const c = pick(r, ['#f28c38', '#f2c14e', '#e05a5a'] as const);
    b.hline(x, x + 2, y, c);
    b.set(x + 3, y - 1, c);
    b.set(x + 3, y + 1, c);
  }
  for (let i = 0; i < 4; i++) b.set(20 + (i % 2), -15 + i * 2, 'rgba(255,255,255,0.7)');
  // tampa
  b.rect(1, -18, 30, 1, '#2b2f3b');
  b.outline();
  contact(b, 0, 13, 32, 3, 0.22);
  return { base: s };
}

export function trophyCase(seed = 0): BufFurniture {
  const s = floorSheet(1, 1, 26);
  const b = s.buf;
  const wood = M.walnut;
  frontFace(b, 1, -22, 14, 36, wood);
  b.hline(1, 14, -22, wood.hi);
  // vidro e prateleiras com troféus dourados e medalhas
  b.rect(2, -20, 12, 30, 'rgba(180,215,240,0.35)');
  const gold = ramp('#e2b23c', 0.08);
  const r = rngOf(seed, 13);
  for (let shelf = 0; shelf < 3; shelf++) {
    const y = -12 + shelf * 9;
    b.hline(2, 13, y + 1, wood.dk);
    const n = 1 + Math.floor(r() * 2);
    for (let i = 0; i < n; i++) {
      const x = 4 + i * 5;
      b.rect(x, y - 5, 3, 3, gold.base);
      b.set(x + 1, y - 2, gold.dk);
      b.hline(x, x + 2, y, gold.dk);
      b.set(x, y - 5, gold.lt);
    }
    if (n === 1) b.rect(10, y - 4, 2, 4, pick(r, ACCENTS));
  }
  b.outline();
  contact(b, 0, 13, 16, 3, 0.22);
  return { base: s };
}

export function globe(): BufFurniture {
  const s = floorSheet(1, 1, 16);
  const b = s.buf;
  const wood = M.oakDark;
  // pé de madeira
  b.ellipse(8, 14, 4, 1.5, wood.dk);
  b.vline(8, 1, 13, wood.base);
  // arco e globo
  const sea = ramp('#3f7fd8', 0.07);
  b.ellipse(8, -5, 6, 6, sea.base);
  b.ellipse(7, -7, 3, 2, sea.lt);
  b.rect(5, -8, 3, 3, M.leaf.base);
  b.rect(9, -4, 3, 2, M.leaf.base);
  b.rect(6, -2, 2, 1, M.leafDark.base);
  for (let a = 0; a < 20; a++) {
    const t = Math.PI * (0.15 + (a / 20) * 0.7);
    b.set(Math.round(8 - Math.cos(t) * 8), Math.round(-5 + Math.sin(t - Math.PI / 2) * 8), '#c9a24a');
  }
  b.outline();
  contact(b, 3, 13, 10, 3, 0.2);
  return { base: s };
}

export function minibar(): BufFurniture {
  const s = floorSheet(1, 1, 8);
  const b = s.buf;
  const body = M.graphite;
  topFace(b, 1, -4, 14, 3, body);
  frontFace(b, 1, -1, 14, 15, body);
  b.vline(12, 1, 11, '#c3cad4');
  b.hline(3, 10, 6, '#3d4352');
  // garrafas em cima
  b.rect(3, -9, 2, 6, '#3fae5c');
  b.rect(3, -11, 1, 2, '#3fae5c');
  b.rect(7, -8, 2, 5, '#a8442c');
  b.rect(11, -7, 2, 4, '#e2b23c');
  b.outline();
  contact(b, 0, 13, 16, 3, 0.22);
  return { base: s };
}

export function artFrame(seed = 0): BufFurniture {
  const s = wallSheet(2);
  const b = s.buf;
  const frame = ramp('#c9a24a', 0.08);
  b.rect(2, -28, 28, 20, frame.base);
  b.hline(2, 29, -28, frame.lt);
  b.hline(2, 29, -9, frame.dk);
  // pintura abstrata
  b.rect(4, -26, 24, 16, '#f3ead8');
  const r = rngOf(seed, 17);
  for (let i = 0; i < 4; i++) {
    const c = pick(r, ACCENTS);
    const x = 5 + Math.floor(r() * 16);
    const y = -25 + Math.floor(r() * 10);
    b.rect(x, y, 3 + Math.floor(r() * 5), 3 + Math.floor(r() * 4), c);
  }
  b.outline();
  return { base: s };
}
