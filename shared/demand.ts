// Demandas do Gestor: de que setor é um pedido (pelas palavras, arquivos e ferramentas citados) e o e-mail formal que
// o Gestor manda. Puro e local: nenhum modelo de linguagem, nenhum serviço externo. O e-mail é montado na hora de
// mostrar, para seguir o idioma escolhido na página.
import { tr } from './i18n';
import type { MailSector } from './manager';
import { DESIGN_CMD, fromPaths, VIDEO_CMD, WRITING_CMD } from './worktype';

/** Palavras de cada setor (PT/EN/ES/FR), sem acento e em minúsculas; casam no começo de uma palavra. */
const WORDS: Readonly<Record<Exclude<MailSector, 'general'>, readonly string[]>> = {
  video: [
    'video', 'videos', 'filme', 'film', 'clipe', 'clip', 'edicao de video', 'editar o video', 'montagem', 'render', 'legenda', 'subtit',
    'trilha', 'audio', 'podcast', 'youtube', 'reels', 'tiktok', 'shorts', 'animacao', 'animation', 'motion', 'vinheta', 'cortes',
    'timeline', 'gravacao', 'gravar', 'camera', 'locucao', 'narracao', 'voiceover', 'stream',
  ],
  design: [
    'design', 'logo', 'logotipo', 'marca visual', 'identidade visual', 'layout', 'mockup', 'wireframe', 'prototipo', 'prototype',
    'figma', 'canva', 'banner', 'arte', 'artwork', 'ilustra', 'illustra', 'icone', 'icon', 'paleta', 'palette', 'cores', 'colors',
    'tipografia', 'typography', 'fonte', 'font', 'imagem', 'image', 'foto', 'photo', 'thumbnail', 'miniatura', 'poster', 'flyer',
    'sprite', 'pixel art', 'ui ', 'ux', 'interface', 'tela', 'screen', 'slide', 'apresentacao visual', 'infografico',
  ],
  writing: [
    'texto', 'text', 'artigo', 'article', 'post', 'blog', 'roteiro', 'script de video', 'redacao', 'redigir', 'redija', 'escrever',
    'escreva', 'write', 'writing', 'copy', 'legenda para', 'caption', 'newsletter', 'e-mail', 'email', 'carta', 'letter', 'resumo',
    'summary', 'resenha', 'review de livro', 'documentacao', 'documentation', 'readme', 'manual', 'guia', 'guide', 'relatorio',
    'report', 'proposta', 'proposal', 'contrato', 'contract', 'traduz', 'translat', 'revis', 'proofread', 'ortografia', 'ebook', 'livro',
  ],
  code: [
    'codigo', 'code', 'bug', 'erro', 'error', 'fix', 'corrig', 'refator', 'refactor', 'funcao', 'function', 'classe', 'class',
    'api', 'endpoint', 'teste', 'test', 'deploy', 'build', 'compila', 'compile', 'banco de dados', 'database', 'sql', 'query',
    'script', 'typescript', 'javascript', 'python', 'react', 'node', 'servidor', 'server', 'backend', 'frontend', 'commit', 'branch',
    'pull request', 'merge', 'git', 'docker', 'lint', 'typecheck', 'performance', 'otimiz', 'optimi', 'implement', 'feature',
    'pagina', 'page', 'componente', 'component', 'rota', 'route', 'app', 'aplicativo', 'sistema',
  ],
};

function normalize(text: string): string {
  return ` ${text
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\s+/g, ' ')} `;
}

/** Ordem de desempate: o mais específico ganha (vídeo, design e redação antes de código). */
const ORDER = ['video', 'design', 'writing', 'code'] as const;

/** Setor de um pedido em texto livre; sem sinal nenhum, 'general'. */
export function classifyDemand(text: string): MailSector {
  const raw = text ?? '';
  if (!raw.trim()) return 'general';
  const score: Record<(typeof ORDER)[number], number> = { video: 0, design: 0, writing: 0, code: 0 };
  // arquivos citados pesam mais que palavras soltas
  const byPath = fromPaths(raw);
  if (byPath) score[byPath] += 3;
  if (VIDEO_CMD.test(raw)) score.video += 3;
  if (DESIGN_CMD.test(raw)) score.design += 2;
  if (WRITING_CMD.test(raw)) score.writing += 2;
  const t = normalize(raw);
  for (const kind of ORDER) {
    for (const w of WORDS[kind]) {
      // começo de palavra: " video", "(video", "/video"...
      let i = t.indexOf(w);
      while (i >= 0) {
        if (i === 0 || /[^a-z0-9]/.test(t[i - 1])) {
          score[kind] += 1;
          break;
        }
        i = t.indexOf(w, i + 1);
      }
    }
  }
  let best: MailSector = 'general';
  let n = 0;
  for (const kind of ORDER) {
    if (score[kind] > n) {
      best = kind;
      n = score[kind];
    }
  }
  return best;
}

const SECTOR_NAMES: Readonly<Record<MailSector, string>> = {
  code: 'Código',
  video: 'Vídeo',
  design: 'Design',
  writing: 'Redação',
  general: 'Geral',
};

/** Nome do setor (traduzido). */
export function sectorName(sector: MailSector): string {
  return tr(SECTOR_NAMES[sector]);
}

/** Primeira linha do pedido, encurtada para o assunto. */
export function demandSummary(text: string, max = 60): string {
  const line = (text ?? '').split('\n').map((l) => l.trim()).find(Boolean) ?? '';
  return line.length > max ? `${line.slice(0, max - 1).trimEnd()}…` : line;
}

export interface EmailInput {
  sector: MailSector;
  text: string;
  at: number;
  /** Nome do personagem que recebe (vazio = a equipe do setor). */
  toName?: string;
  managerName: string;
  officeName: string;
  /** Idioma das datas (o da página). */
  locale?: string;
  /** done: o agente (toName) avisa o Gestor que concluiu a demanda. */
  source?: 'prompt' | 'demand' | 'done';
  tasks?: number;
  minutes?: number;
}

export interface Email {
  subject: string;
  /** Linhas do corpo (a página mostra com textContent; nada de HTML). */
  body: string[];
  from: string;
  to: string;
  date: string;
}

/** O e-mail formal do Gestor (modelo local). */
export function formatEmail(e: EmailInput): Email {
  const sector = sectorName(e.sector);
  const manager = e.managerName.trim() || tr('Gestor');
  const office = e.officeName.trim();
  let date: string;
  try {
    date = new Date(e.at).toLocaleString(e.locale || undefined, { dateStyle: 'short', timeStyle: 'short' });
  } catch {
    date = new Date(e.at).toISOString();
  }
  if (e.source === 'done') return doneEmail(e, sector, manager, office, date);
  const to = e.toName?.trim() ? tr('{0} (setor de {1})', [e.toName.trim(), sector]) : tr('Equipe do setor de {0}', [sector]);
  const greeting = e.toName?.trim() ? tr('Olá, {0},', [e.toName.trim()]) : tr('Olá, equipe de {0},', [sector]);
  const body = [
    greeting,
    '',
    tr('Segue uma nova demanda para o setor de {0}:', [sector]),
    '',
    ...e.text.split('\n'),
    '',
    tr('Prioridade: normal. Qualquer dúvida, é só me procurar.'),
    '',
    tr('Atenciosamente,'),
    manager,
    office ? tr('Gestor · {0}', [office]) : tr('Gestor'),
  ];
  return {
    subject: tr('[{0}] Demanda: {1}', [sector, demandSummary(e.text)]),
    body,
    from: office ? tr('{0} · Gestor de {1}', [manager, office]) : e.managerName.trim() ? tr('{0} · Gestor', [manager]) : manager,
    to,
    date,
  };
}

/** A resposta do agente: "concluí a demanda" (modelo local; sem nada do que ele escreveu, só o pedido e os números). */
function doneEmail(e: EmailInput, sector: string, manager: string, office: string, date: string): Email {
  const agent = e.toName?.trim() || tr('Equipe do setor de {0}', [sector]);
  const facts: string[] = [];
  if (e.tasks) facts.push(tr('Tarefas concluídas: {0}', [String(e.tasks)]));
  if (e.minutes !== undefined) facts.push(tr('Tempo de trabalho: {0} min', [String(Math.max(1, e.minutes))]));
  const body = [
    tr('Olá, {0},', [manager]),
    '',
    tr('A demanda abaixo foi concluída:'),
    '',
    ...e.text.split('\n').map((l) => `> ${l}`),
    '',
    ...(facts.length ? [...facts, ''] : []),
    tr('Fico à disposição para apresentar o resultado.'),
    '',
    tr('Atenciosamente,'),
    agent,
    tr('Setor de {0}', [sector]),
  ];
  return {
    subject: tr('[{0}] Concluída: {1}', [sector, demandSummary(e.text)]),
    body,
    from: tr('{0} (setor de {1})', [agent, sector]),
    to: office ? tr('{0} · Gestor de {1}', [manager, office]) : tr('{0} · Gestor', [manager]),
    date,
  };
}
