// O "ao vivo" do escritório de um colega: o que cada personagem está FAZENDO, sem dizer em quê. Do lado de quem
// publica, a atividade real (ferramenta, arquivo, comando) vira só um verbo genérico (digitando, gravando vídeo,
// desenhando...) e o tipo de trabalho (código, vídeo, design, redação); nada do texto, do caminho nem do comando sai.
// Do lado da visita, o verbo volta a ser uma atividade sem texto, para o personagem animar do jeito certo. Puro.
import { tr } from '../i18n';
import type { Activity, ActivityKind, AgentStatus } from '../types';
import { WORK_TYPES, workTypeOf, type WorkType } from '../worktype';

/** O que o personagem está fazendo agora, sem o conteúdo. */
export const NET_ACTS = ['typing', 'recording', 'drawing', 'writing', 'reading', 'testing', 'thinking', 'browsing', 'talking', 'waiting', 'resting'] as const;
export type NetAct = (typeof NET_ACTS)[number];

export const isNetAct = (v: unknown): v is NetAct => typeof v === 'string' && (NET_ACTS as readonly string[]).includes(v);
export const isWorkType = (v: unknown): v is WorkType => typeof v === 'string' && (WORK_TYPES as readonly string[]).includes(v);

/** Verbo da atividade atual (só o tipo dela e o tipo de trabalho entram na conta). */
export function netActOf(status: AgentStatus, activity: Pick<Activity, 'kind' | 'tool' | 'text' | 'detail'> | undefined): NetAct {
  if (status === 'waiting') return 'waiting';
  if (status !== 'working' || !activity) return 'resting';
  const work = workTypeOf(activity);
  switch (activity.kind) {
    case 'think':
    case 'plan':
    case 'compact':
    case 'prompt':
      return 'thinking';
    case 'read':
    case 'search':
      return 'reading';
    case 'test':
      return 'testing';
    case 'web':
    case 'browser':
      return 'browsing';
    case 'communicate':
    case 'delegate':
    case 'ask':
    case 'respond':
      return 'talking';
    case 'wait':
      return 'waiting';
    case 'done':
      return 'resting';
    default:
      break;
  }
  if (work === 'video') return 'recording';
  if (work === 'design') return 'drawing';
  if (work === 'writing') return 'writing';
  return 'typing';
}

/** De volta a uma atividade (sem texto nem detalhe) para o personagem da visita animar. */
const ACT_KIND: Readonly<Record<NetAct, ActivityKind>> = {
  typing: 'edit',
  recording: 'run',
  drawing: 'mcp',
  writing: 'write',
  reading: 'read',
  testing: 'test',
  thinking: 'think',
  browsing: 'web',
  talking: 'respond',
  waiting: 'wait',
  resting: 'done',
};
const ACT_ICON: Readonly<Record<NetAct, string>> = {
  typing: '⌨️',
  recording: '🎬',
  drawing: '🎨',
  writing: '✍️',
  reading: '📖',
  testing: '🧪',
  thinking: '💭',
  browsing: '🌐',
  talking: '💬',
  waiting: '⏳',
  resting: '☕',
};

/** Nome do verbo, para a página (traduzido). */
export function netActLabel(act: NetAct): string {
  switch (act) {
    case 'typing':
      return tr('Digitando');
    case 'recording':
      return tr('Gravando vídeo');
    case 'drawing':
      return tr('Desenhando');
    case 'writing':
      return tr('Escrevendo');
    case 'reading':
      return tr('Lendo');
    case 'testing':
      return tr('Testando');
    case 'thinking':
      return tr('Pensando');
    case 'browsing':
      return tr('Pesquisando na web');
    case 'talking':
      return tr('Conversando');
    case 'waiting':
      return tr('Esperando');
    case 'resting':
      return tr('De pausa');
  }
}

/** Nome do tipo de trabalho, para a página (traduzido). */
export function workTypeLabel(w: WorkType): string {
  switch (w) {
    case 'code':
      return tr('Código');
    case 'video':
      return tr('Vídeo');
    case 'design':
      return tr('Design');
    case 'writing':
      return tr('Redação');
  }
}

/** A atividade sem conteúdo que a visita mostra: o ícone e o verbo; `at` = quando chegou. */
export function activityOfAct(act: NetAct, work: WorkType | undefined, at: number, id: string): Activity {
  // o tipo de trabalho volta como "ferramenta" genérica, para quem leva o agente à sala do tipo (workTypeOf)
  const detail = act === 'recording' || work === 'video' ? 'ffmpeg' : act === 'drawing' || work === 'design' ? 'arte.png' : act === 'writing' || work === 'writing' ? 'texto.md' : undefined;
  return { id, kind: ACT_KIND[act], icon: ACT_ICON[act], text: netActLabel(act), ...(detail ? { detail } : {}), at };
}
