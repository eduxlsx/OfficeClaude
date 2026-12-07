// Traços de personalidade de um personagem a partir da semente: a MESMA conta de client/src/world/social/persona.ts
// (que continua daqui para sociabilidade, habilidade e bordão). Fica em shared para o servidor saber os traços
// (humor no servidor, resumo da rede) sem depender da página.
import { mulberry32 } from '../hash';
import { TRAIT_IDS, traitsClash, type TraitId } from './traits';

/** Mistura de 32 bits (sementes próximas viram sequências bem diferentes). */
export function mix(seed: number): number {
  let h = (seed ^ 0x5bd1e995) >>> 0;
  h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d);
  h = Math.imul(h ^ (h >>> 12), 0x297a2d39);
  return (h ^ (h >>> 15)) >>> 0;
}

/** 2 ou 3 traços sem conflito, e o gerador já avançado (para quem continua sorteando o resto da personalidade). */
export function traitsWithRng(seed: number): { traits: TraitId[]; rng: () => number } {
  const rng = mulberry32(mix(seed));
  const n = rng() < 0.55 ? 2 : 3;
  const traits: TraitId[] = [];
  for (let guard = 0; traits.length < n && guard < 40; guard++) {
    const t = TRAIT_IDS[Math.floor(rng() * TRAIT_IDS.length) % TRAIT_IDS.length];
    if (traits.includes(t) || traits.some((o) => traitsClash(o, t))) continue;
    traits.push(t);
  }
  return { traits, rng };
}

export function traitsFor(seed: number): TraitId[] {
  return traitsWithRng(seed).traits;
}
