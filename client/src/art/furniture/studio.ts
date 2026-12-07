// Móveis das salas por tipo: vídeo (câmera no tripé, ring light, microfone, fundo verde), design (cavalete,
// mostruário de cores, mural de referências), redação (estante alta, máquina de escrever, quadro de notas) e código
// (rack de servidores). Coordenadas de desenho = footprint (0,0 no canto superior esquerdo; base em y = h*TILE).
import { ramp } from '../core/color';
import { floorSheet, rectAt, wallSheet, type BufFurniture } from '../core/sprite';
import { ACCENTS, M, book, contact, frontFace, pick, rngOf, topFace } from './kit';

// ------------------------------------------------------------------ vídeo

export function cameraTripod(): BufFurniture {
  const s = floorSheet(1, 1, 18);
  const b = s.buf;
  const leg = '#3a3f4b';
  // pernas do tripé
  b.line(8, -2, 2, 14, leg);
  b.line(8, -2, 14, 14, leg);
  b.line(8, -2, 8, 14, '#535a68');
  b.hline(5, 11, 6, '#535a68');
  // cabeça e corpo da câmera
  b.rect(4, -10, 9, 7, '#2b2f3b');
  b.hline(4, 12, -10, '#454b5a');
  b.rect(12, -8, 3, 3, '#1c2028');
  b.set(13, -7, '#4aa3f0');
  b.rect(6, -12, 4, 2, '#454b5a');
  b.set(5, -8, '#e05a5a');
  b.outline();
  contact(b, 1, 13, 14, 3, 0.2);
  return { base: s };
}

export function ringLight(): BufFurniture {
  const s = floorSheet(1, 1, 24);
  const b = s.buf;
  b.ellipse(8, 14, 4, 1.5, '#3a3f4b');
  b.vline(8, -10, 13, '#4a505c');
  b.vline(7, -10, 13, '#6b7282');
  // anel de luz
  for (let a = 0; a < 32; a++) {
    const t = (a / 32) * Math.PI * 2;
    const x = Math.round(8 + Math.cos(t) * 6);
    const y = Math.round(-16 + Math.sin(t) * 6);
    b.set(x, y, '#fff6d8');
    b.set(Math.round(8 + Math.cos(t) * 5), Math.round(-16 + Math.sin(t) * 5), '#f3e6c8');
  }
  b.rect(7, -17, 3, 3, '#2b2f3b');
  b.outline();
  contact(b, 3, 13, 10, 3, 0.22);
  s.rects = { glow: rectAt(s, 2, -22, 12, 12) };
  return { base: s };
}

export function micStand(): BufFurniture {
  const s = floorSheet(1, 1, 16);
  const b = s.buf;
  b.ellipse(8, 14, 3, 1, '#3a3f4b');
  b.vline(8, -4, 13, '#565d6b');
  b.line(8, -4, 12, -8, '#565d6b');
  // microfone com tela antipop
  b.rect(11, -12, 3, 5, '#2b2f3b');
  b.hline(11, 13, -12, '#6b7282');
  b.ellipse(8, -10, 2, 3, 'rgba(60,64,80,0.55)');
  b.outline();
  contact(b, 4, 13, 8, 3, 0.2);
  return { base: s };
}

export function greenScreen(): BufFurniture {
  const s = wallSheet(3);
  const b = s.buf;
  const x = 1;
  const y = -30;
  const w = 46;
  // barra e tecido verde caindo até o chão
  b.rect(x, y, w, 2, '#4a505c');
  const g = ramp('#3fae5c', 0.06);
  b.rect(x + 1, y + 2, w - 2, 28, g.base);
  for (let i = 4; i < w - 2; i += 7) b.vline(x + i, y + 2, y + 29, g.dk);
  for (let i = 6; i < w - 2; i += 7) b.vline(x + i, y + 2, y + 29, g.lt);
  b.hline(x + 1, x + w - 2, y + 29, g.dd);
  b.outline();
  return { base: s };
}

// ------------------------------------------------------------------ design

export function easel(seed = 0): BufFurniture {
  const s = floorSheet(1, 1, 22);
  const b = s.buf;
  const wood = M.oakDark;
  b.line(3, 14, 7, -14, wood.base);
  b.line(13, 14, 9, -14, wood.base);
  b.line(8, -10, 8, 14, wood.dk);
  b.hline(3, 13, 4, wood.dk);
  // tela com pinceladas coloridas
  b.rect(2, -14, 12, 12, '#fbf8f1');
  const r = rngOf(seed, 9);
  for (let i = 0; i < 5; i++) {
    const c = pick(r, ACCENTS);
    const yy = -12 + Math.floor(r() * 8);
    const xx = 3 + Math.floor(r() * 6);
    b.hline(xx, Math.min(12, xx + 2 + Math.floor(r() * 4)), yy, c);
  }
  b.outline();
  contact(b, 2, 13, 12, 3, 0.2);
  return { base: s };
}

export function swatchRack(): BufFurniture {
  const s = floorSheet(1, 1, 18);
  const b = s.buf;
  const body = M.white;
  topFace(b, 2, -6, 12, 3, body);
  frontFace(b, 2, -3, 12, 17, body);
  // amostras de cor penduradas
  const colors = ['#e05a5a', '#ec8a3c', '#f2c14e', '#4cae6a', '#36b0b0', '#3f7fd8', '#8d66cf', '#e47aa8'];
  for (let i = 0; i < 8; i++) {
    const cx = 3 + (i % 4) * 3;
    const cy = i < 4 ? -1 : 6;
    b.rect(cx, cy, 2, 5, colors[i]);
  }
  b.outline();
  contact(b, 1, 13, 14, 3, 0.22);
  return { base: s };
}

export function moodBoard(seed = 0): BufFurniture {
  const s = wallSheet(2);
  const b = s.buf;
  const cork = ramp('#c99a5e', 0.06);
  b.rect(1, -26, 30, 18, cork.base);
  b.hline(1, 30, -26, cork.lt);
  b.hline(1, 30, -9, cork.dk);
  const r = rngOf(seed, 4);
  // fotos e recortes presos com alfinetes
  for (let i = 0; i < 6; i++) {
    const x = 3 + (i % 3) * 9 + Math.floor(r() * 2);
    const y = -24 + Math.floor(i / 3) * 8 + Math.floor(r() * 2);
    b.rect(x, y, 6, 5, i % 2 ? '#fbf8f1' : pick(r, ACCENTS));
    b.set(x + 3, y, '#e05a5a');
  }
  b.outline();
  return { base: s };
}

// ------------------------------------------------------------------ redação

export function bookshelfTall(seed = 0): BufFurniture {
  const s = floorSheet(1, 1, 26);
  const b = s.buf;
  const wood = M.walnut;
  frontFace(b, 1, -22, 14, 36, wood);
  b.hline(1, 14, -22, wood.hi);
  const r = rngOf(seed, 7);
  for (let shelf = 0; shelf < 4; shelf++) {
    const y = -20 + shelf * 9;
    b.hline(2, 13, y + 7, wood.dk);
    let x = 2;
    while (x < 13) {
      const w = 1 + Math.floor(r() * 2);
      const h = 5 + Math.floor(r() * 2);
      book(b, x, y + 7 - h, w, h, pick(r, ACCENTS));
      x += w;
    }
  }
  b.outline();
  contact(b, 0, 13, 16, 3, 0.22);
  return { base: s };
}

export function typewriterTable(): BufFurniture {
  const s = floorSheet(1, 1, 14);
  const b = s.buf;
  const wood = M.oak;
  topFace(b, 0, -2, 16, 4, wood);
  frontFace(b, 0, 2, 16, 3, M.oakDark);
  b.rect(1, 5, 2, 9, M.oakDark.dk);
  b.rect(13, 5, 2, 9, M.oakDark.dk);
  // máquina de escrever com folha
  b.rect(3, -7, 10, 5, '#2b2f3b');
  b.hline(3, 12, -7, '#454b5a');
  b.rect(5, -12, 6, 5, '#fbf8f1');
  b.hline(6, 9, -10, '#9aa3b2');
  b.hline(6, 10, -9, '#9aa3b2');
  for (let x = 4; x < 12; x += 2) b.set(x, -4, '#c3cad4');
  b.outline();
  contact(b, -1, 13, 18, 3, 0.2);
  return { base: s };
}

export function notesWall(seed = 0): BufFurniture {
  const s = wallSheet(2);
  const b = s.buf;
  b.rect(2, -26, 28, 18, '#2f3a33');
  b.hline(2, 29, -26, '#46524a');
  const r = rngOf(seed, 11);
  const notes = ['#f2c14e', '#fbf8f1', '#e47aa8', '#36b0b0'];
  for (let i = 0; i < 6; i++) {
    const x = 4 + (i % 3) * 8;
    const y = -24 + Math.floor(i / 3) * 8;
    const c = pick(r, notes);
    b.rect(x, y, 6, 6, c);
    b.hline(x + 1, x + 4, y + 2, 'rgba(40,40,60,0.45)');
    b.hline(x + 1, x + 3, y + 4, 'rgba(40,40,60,0.45)');
  }
  b.outline();
  return { base: s };
}

// ------------------------------------------------------------------ código

export function serverRack(seed = 0): BufFurniture {
  const s = floorSheet(1, 1, 24);
  const b = s.buf;
  const body = M.graphite;
  topFace(b, 1, -20, 14, 3, body);
  frontFace(b, 1, -17, 14, 31, body);
  const r = rngOf(seed, 5);
  for (let u = 0; u < 7; u++) {
    const y = -15 + u * 4;
    b.rect(3, y, 10, 3, '#2b2f3b');
    b.hline(3, 12, y, '#3d4352');
    b.set(4, y + 1, r() < 0.7 ? '#4cae6a' : '#f2c14e');
    b.set(6, y + 1, r() < 0.5 ? '#4aa3f0' : '#2b2f3b');
  }
  b.outline();
  contact(b, 0, 13, 16, 3, 0.24);
  return { base: s };
}
