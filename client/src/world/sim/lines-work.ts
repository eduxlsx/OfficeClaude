// Falas do dia a dia de trabalho: comemoração com o sino, festa, reunião, apresentação, o Gestor motivando, frases de
// efeito na frustração e na vitória (o erro que finalmente passou), cumprimentos, papo de trabalho e as reclamações de
// quem está de mau humor. Tudo passa por tr() (traduzido em shared/locales/), escolhido com o rng do personagem.
import { tr } from '../../../../shared/i18n';
import type { HeldItem, Pose } from '../../art/api';

/** Discussão na sala de reuniões: no máximo uma por principal a cada... */
export const MEETING_EVERY_MS = 15 * 60_000;
export const MEETING_MS = 14_000;
export const PRESENT_MS = 11_000;
/** Erros seguidos que contam como "estava dando errado" (o próximo acerto vira vitória). */
export const STRUGGLE_ERRORS = 2;
/** Mau humor: uma reclamação a cada... (sorteado entre os dois). */
export const COMPLAIN_MS: readonly [number, number] = [45_000, 110_000];
/** Papo de trabalho ou cumprimento entre dois colegas perto: no máximo um por pessoa a cada... */
export const CHAT_MS: readonly [number, number] = [70_000, 180_000];

export function pickLine(lines: readonly string[], rng: () => number): string {
  return lines[Math.floor(rng() * lines.length) % lines.length];
}

export const CELEBRATE_LINES = [
  tr('Entregamos! Bora comemorar!'),
  tr('Projetão concluído!'),
  tr('Toca o sino, que acabou!'),
  tr('Missão cumprida, pessoal!'),
  tr('Saiu! Valeu, equipe!'),
] as const;

export const PARTY_LINES = [
  tr('Um brinde ao projeto!'),
  tr('Esse salgado tá ótimo!'),
  tr('Refri gelado, perfeito!'),
  tr('Suco de laranja, por favor!'),
  tr('Mereceu, hein!'),
] as const;

export const PARTY_FOOD: ReadonlyArray<{ emoji: string; pose: Pose; held: HeldItem }> = [
  { emoji: '🥤', pose: 'drink', held: 'water' },
  { emoji: '🧃', pose: 'drink', held: 'water' },
  { emoji: '🥟', pose: 'laugh', held: 'none' },
  { emoji: '🍕', pose: 'laugh', held: 'none' },
];

export const MEETING_LINES = [
  tr('Bora alinhar as ideias'),
  tr('E se a gente fizer assim?'),
  tr('Cada um pega uma parte'),
  tr('Tive uma ideia!'),
  tr('Vamos dividir o trabalho'),
] as const;

export const PRESENT_LINES = [
  tr('Deixa eu mostrar o que fiz'),
  tr('Resultado da demanda'),
  tr('Ficou assim, olha só'),
  tr('Antes e depois'),
] as const;

export const MOTIVATE_LINES = [
  tr('Bora, equipe! Falta pouco!'),
  tr('Vocês estão mandando muito bem!'),
  tr('Força aí, tô junto!'),
  tr('Esse vai ficar ótimo!'),
  tr('Respira, que já já sai!'),
] as const;

export const FRUSTRATION_LINES = [
  tr('Ah, não! De novo?!'),
  tr('Por que não funciona?!'),
  tr('Esse bug tá de sacanagem…'),
  tr('Respira… tenta de novo.'),
  tr('Quem escreveu isso?! Ah, fui eu.'),
  tr('Mais um erro, que beleza.'),
] as const;

export const VICTORY_LINES = [
  tr('FUNCIONOU!'),
  tr('Achei o bug!'),
  tr('Finalmente passou!'),
  tr('Toma essa, bug!'),
  tr('Eu sabia que dava!'),
  tr('Resolvido!'),
] as const;

export const GREETING_LINES = [
  tr('Bom dia, pessoal!'),
  tr('E aí, tudo certo?'),
  tr('Opa, cheguei!'),
  tr('Fala, equipe!'),
  tr('Oi, gente!'),
] as const;

export const WORK_TALK = [
  tr('Viu o deploy de hoje?'),
  tr('Esse teste quebrou de novo…'),
  tr('Bora revisar o PR depois?'),
  tr('O cliente amou a última versão'),
  tr('Tô quase terminando aqui'),
  tr('Você entende essa parte do código?'),
  tr('Café depois dessa tarefa?'),
  tr('Achei um atalho ótimo hoje'),
] as const;

export const COMPLAINT_LINES = [
  tr('Ninguém merece…'),
  tr('Tô exausto(a)…'),
  tr('Cadê o café dessa empresa?'),
  tr('Muita coisa ao mesmo tempo!'),
  tr('Preciso de uma pausa.'),
  tr('Assim não dá…'),
  tr('De novo isso?!'),
] as const;
