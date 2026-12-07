// Sala de reuniões chique e o sino de comemoração: mesa de reunião comprida de madeira laqueada (com notebooks, copos
// e um arranjo no meio) e o sino de parede que as salas tocam para comemorar. Coordenadas de desenho = footprint
// (0,0 no canto superior esquerdo; base em y = h*TILE).
import { ramp } from '../core/color';
import { floorSheet, wallSheet, type BufFurniture } from '../core/sprite';
import { M, contact, frontFace, rngOf, topFace } from './kit';

/** 5x2: tampo escuro brilhante, saia de madeira, notebooks e copos nos lugares. */
export function conferenceTable(seed = 0): BufFurniture {
  const s = floorSheet(5, 2, 6);
  const b = s.buf;
  const wood = M.walnut;
  const W = 5 * 16;
  topFace(b, 1, 2, W - 2, 22, wood);
  // brilho do laqueado
  b.hline(4, W - 5, 4, wood.hi);
  b.hline(10, 30, 9, 'rgba(255,255,255,0.18)');
  b.hline(46, 70, 15, 'rgba(255,255,255,0.12)');
  frontFace(b, 1, 24, W - 2, 6, wood);
  b.vline(6, 24, 29, wood.dk);
  b.vline(W - 7, 24, 29, wood.dk);
  // pés
  b.rect(6, 30, 3, 2, wood.dk);
  b.rect(W - 9, 30, 3, 2, wood.dk);
  // passadeira dourada no meio
  const gold = ramp('#c9a24a', 0.08);
  b.rect(18, 11, W - 36, 4, gold.base);
  b.hline(18, W - 19, 11, gold.lt);
  // arranjo de flores no centro
  b.rect(W / 2 - 2, 8, 4, 4, '#f3ead8');
  b.set(W / 2 - 2, 6, '#e05a5a');
  b.set(W / 2 + 1, 6, '#f2c14e');
  b.set(W / 2, 5, '#e05a5a');
  b.set(W / 2 - 1, 7, M.leaf.base);
  b.set(W / 2 + 2, 7, M.leaf.base);
  const r = rngOf(seed, 31);
  // notebooks e copos em cada lugar (fila de cima e de baixo)
  for (let i = 0; i < 4; i++) {
    const x = 6 + i * 18;
    if (r() < 0.7) {
      b.rect(x, 4, 7, 4, '#2b2f3b');
      b.rect(x + 1, 5, 5, 2, '#6fb7ff');
    }
    b.rect(x + 9, 5, 2, 3, 'rgba(200,230,255,0.75)');
    if (r() < 0.7) {
      b.rect(x + 2, 18, 7, 4, '#c3cad4');
      b.hline(x + 3, x + 7, 19, '#8b98b3');
    }
    b.rect(x + 11, 18, 2, 3, 'rgba(200,230,255,0.75)');
  }
  b.outline();
  contact(b, 0, 28, W, 4, 0.24);
  return { base: s };
}

/** Parede, 1 tile: sino de metal dourado num suporte, com a cordinha para tocar. */
export function bell(): BufFurniture {
  const s = wallSheet(1);
  const b = s.buf;
  const brass = ramp('#d9a93a', 0.09);
  const wood = M.walnut;
  // suporte de madeira na parede
  b.rect(3, -28, 10, 3, wood.base);
  b.hline(3, 12, -28, wood.hi);
  b.vline(8, -25, -23, '#4a4f5c');
  // sino
  b.rect(5, -23, 6, 2, brass.lt);
  b.rect(4, -21, 8, 4, brass.base);
  b.rect(3, -17, 10, 2, brass.dk);
  b.set(5, -22, '#fff3c4');
  b.set(8, -15, '#4a4f5c');
  // corda
  b.vline(10, -15, -9, '#e8dcc0');
  b.set(10, -8, '#c94a3a');
  b.outline();
  return { base: s };
}
