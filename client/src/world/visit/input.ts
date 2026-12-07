// Teclado da visita: setas/WASD andam com o visitante (Shift corre). Puro (sem DOM), testado em visit.test.ts.
import type { VisitorIntent } from '../sim/visitor';

const MOVE_KEYS: Readonly<Record<string, [number, number]>> = {
  ArrowUp: [0, -1],
  ArrowDown: [0, 1],
  ArrowLeft: [-1, 0],
  ArrowRight: [1, 0],
  w: [0, -1],
  s: [0, 1],
  a: [-1, 0],
  d: [1, 0],
};

/** Teclas pressionadas → para onde o visitante anda. */
export function intentFrom(keys: ReadonlySet<string>, shift: boolean): VisitorIntent {
  let dx = 0;
  let dy = 0;
  for (const k of keys) {
    const v = MOVE_KEYS[k];
    if (!v) continue;
    dx += v[0];
    dy += v[1];
  }
  return { dx: Math.sign(dx), dy: Math.sign(dy), run: shift };
}

/** Normaliza a tecla de andar (WASD em maiúscula com Shift, layouts que só mandam o `code`); null se não for de andar. */
export function moveKeyOf(e: { key: string; code?: string }): string | null {
  if (MOVE_KEYS[e.key]) return e.key;
  const low = e.key.length === 1 ? e.key.toLowerCase() : e.key;
  if (MOVE_KEYS[low]) return low;
  if (e.code === 'KeyW') return 'w';
  if (e.code === 'KeyA') return 'a';
  if (e.code === 'KeyS') return 's';
  if (e.code === 'KeyD') return 'd';
  return null;
}
