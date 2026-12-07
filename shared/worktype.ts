// De que tipo é o trabalho de um agente agora (código, vídeo, design ou redação), pela ferramenta e pelos arquivos e
// comandos da atividade. Puro: a página usa para levar o agente à sala do tipo (modo "salas por tipo").
import type { Activity } from './types';

export type WorkType = 'code' | 'video' | 'design' | 'writing';
export const WORK_TYPES: readonly WorkType[] = ['code', 'video', 'design', 'writing'];

const EXT: Readonly<Record<string, WorkType>> = {};
function exts(type: WorkType, list: string): void {
  for (const e of list.split(' ')) (EXT as Record<string, WorkType>)[e] = type;
}
exts('video', 'mp4 mov mkv webm avi m4v mxf prproj aep drp fcpxml srt vtt ass wav mp3 aac flac m4a');
exts('design', 'fig sketch xd psd ai svg png jpg jpeg gif webp avif ico tif tiff afdesign afphoto kra procreate blend');
exts('writing', 'md mdx markdown txt rst adoc docx doc odt rtf pages tex bib epub');
exts(
  'code',
  'ts tsx js jsx mjs cjs py rb go rs java kt kts swift c h cc cpp hpp cs php scala sh bash zsh ps1 sql vue svelte css scss less html json yaml yml toml lock gradle dart lua r ex exs erl clj zig nim',
);

export const VIDEO_CMD = /\b(ffmpeg|ffprobe|remotion|melt|handbrake(?:cli)?|yt-dlp|obs|davinci|kdenlive|shotcut|whisper(?:-cli)?)\b/i;
export const DESIGN_CMD = /\b(imagemagick|magick|convert|inkscape|gimp|figma|sharp|svgo|optipng|pngquant|cwebp|vips|krita)\b/i;
export const WRITING_CMD = /\b(pandoc|vale|aspell|hunspell|mdbook|hugo|jekyll|latex|pdflatex|xelatex|typst|asciidoctor)\b/i;

const DESIGN_TOOL = /figma|canva|design|image|generate-image|remove-background|separate-image|pixel|sprite/i;
const VIDEO_TOOL = /video|motion|youtube|transcri|meeting_transcript|audio/i;
const WRITING_TOOL = /docs|docx|notion|confluence|editorial|copy|writ|redac|blog|newsletter|draft-content|content-creation|email-sequence/i;

/** Extensão de um caminho (sem ponto, minúscula), ou ''. */
function extOf(path: string): string {
  const base = path.split(/[\\/]/).pop() ?? '';
  const i = base.lastIndexOf('.');
  return i > 0 ? base.slice(i + 1).toLowerCase() : '';
}

/** Tipos citados pelos caminhos de um texto (detalhe ou texto curto da atividade). */
export function fromPaths(text: string): WorkType | undefined {
  const counts = new Map<WorkType, number>();
  for (const m of text.matchAll(/[\w./\\:@~-]+\.([A-Za-z0-9]{1,10})\b/g)) {
    const t = EXT[m[1].toLowerCase()];
    if (t) counts.set(t, (counts.get(t) ?? 0) + 1);
  }
  let best: WorkType | undefined;
  let n = 0;
  // empate: o tipo mais específico ganha (vídeo/design/redação antes de código)
  for (const t of ['video', 'design', 'writing', 'code'] as const) {
    const c = counts.get(t) ?? 0;
    if (c > n) {
      best = t;
      n = c;
    }
  }
  return best;
}

/**
 * Tipo de trabalho de uma atividade, ou undefined quando ela não diz nada (pensar, responder, esperar, perguntar...).
 * Só os campos que o escritório já recebe: kind, tool, text e detail.
 */
export function workTypeOf(a: Pick<Activity, 'kind' | 'tool' | 'text' | 'detail'>): WorkType | undefined {
  const tool = a.tool ?? '';
  const detail = a.detail ?? '';
  const text = a.text ?? '';
  switch (a.kind) {
    case 'think':
    case 'respond':
    case 'wait':
    case 'ask':
    case 'done':
    case 'compact':
    case 'prompt':
    case 'communicate':
    case 'error':
      return undefined;
    default:
      break;
  }
  if (a.kind === 'mcp' || a.kind === 'skill' || tool.startsWith('mcp__')) {
    if (DESIGN_TOOL.test(tool) || DESIGN_TOOL.test(detail)) return 'design';
    if (VIDEO_TOOL.test(tool)) return 'video';
    if (WRITING_TOOL.test(tool) || WRITING_TOOL.test(detail)) return 'writing';
  }
  if (a.kind === 'run' || a.kind === 'test' || a.kind === 'git' || tool === 'Bash' || tool === 'PowerShell') {
    if (VIDEO_CMD.test(detail)) return 'video';
    if (DESIGN_CMD.test(detail)) return 'design';
    if (WRITING_CMD.test(detail)) return 'writing';
    if (a.kind === 'test' || a.kind === 'git') return 'code';
  }
  const byPath = fromPaths(detail) ?? fromPaths(text);
  if (byPath) return byPath;
  if (a.kind === 'run') return 'code';
  if (a.kind === 'edit' || a.kind === 'write' || a.kind === 'read' || a.kind === 'search') {
    const e = extOf(detail || text);
    if (e && EXT[e]) return EXT[e];
  }
  return undefined;
}

/** Sinais seguidos de um tipo novo para trocar de sala (ou o tempo abaixo). */
export const SWITCH_SIGNALS = 2;
export const SWITCH_AFTER_MS = 90_000;

/**
 * Tipo "firme" de um agente, com histerese: troca só depois de SWITCH_SIGNALS sinais seguidos do tipo novo, ou
 * quando o tipo novo segue aparecendo há SWITCH_AFTER_MS. Assim o agente não fica indo e voltando entre salas.
 */
export class WorkTypeTracker {
  current: WorkType | undefined;
  private candidate: WorkType | undefined;
  private count = 0;
  private since = 0;
  private lastId = '';

  constructor(initial?: WorkType) {
    this.current = initial;
  }

  /** Registra a atividade (repetir o mesmo id não conta de novo) e devolve o tipo firme. */
  observe(a: Pick<Activity, 'id' | 'kind' | 'tool' | 'text' | 'detail'> | undefined, now: number): WorkType | undefined {
    if (!a || a.id === this.lastId) return this.current;
    this.lastId = a.id;
    const t = workTypeOf(a);
    if (!t) return this.current;
    if (this.current === undefined) {
      this.current = t;
      this.candidate = undefined;
      this.count = 0;
      return t;
    }
    if (t === this.current) {
      this.candidate = undefined;
      this.count = 0;
      return t;
    }
    if (t !== this.candidate) {
      this.candidate = t;
      this.count = 1;
      this.since = now;
    } else this.count++;
    if (this.count >= SWITCH_SIGNALS || now - this.since >= SWITCH_AFTER_MS) {
      this.current = t;
      this.candidate = undefined;
      this.count = 0;
    }
    return this.current;
  }
}
