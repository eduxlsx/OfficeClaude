// O Gestor: o boneco da própria pessoa no escritório (sala fixa, rotina, e-mails de demanda). Tipos e validação puros,
// usados pelo servidor (grava <dataDir>/manager.json e <dataDir>/mail.json) e pela página. O nome do Gestor é o nome
// da pessoa e o nome do escritório é o da identidade (shared/network/types.ts): nada é duplicado aqui.
// Nada daqui vai para a rede do OfficeClaude; o texto dos e-mails nem vai no snapshot (só pela rota local).
import { parseAppearanceParts, type AppearanceParts } from './appearance';
import type { AreaType } from './office';

/** Id do personagem do Gestor no mundo (nunca colide com um agente: os ids de agente têm outro formato). */
export const MANAGER_ID = '@gestor';

export interface ManagerProfile {
  /** A pessoa já criou o Gestor (o primeiro uso pergunta uma vez). */
  configured: boolean;
  seed: number;
  look: 'f' | 'm';
  parts?: AppearanceParts;
}

/** prompt: pedido real a um agente; demand: Nova demanda do painel; done: o agente avisa o Gestor que concluiu. */
export type MailSource = 'prompt' | 'demand' | 'done';
export type MailState = 'pending' | 'delivered' | 'read' | 'archived';
export const MAIL_STATES: readonly MailState[] = ['pending', 'delivered', 'read', 'archived'];
/** Setores: os tipos de sala (sem a sala do Gestor). */
export type MailSector = Exclude<AreaType, 'manager' | 'meeting'>;
export const MAIL_SECTORS: readonly MailSector[] = ['code', 'video', 'design', 'writing', 'general'];

/** Um e-mail do Gestor (local: <dataDir>/mail.json). */
export interface Mail {
  id: string;
  at: number;
  source: MailSource;
  sector: MailSector;
  /** Agente que recebeu; ausente = pendente no setor. */
  to?: string;
  /** Nome do agente quando recebeu (o agente pode sumir depois). */
  toName?: string;
  /** O pedido (o de prompt já vem mascarado e cortado do servidor). */
  text: string;
  state: MailState;
  /** done: id do e-mail da demanda que foi concluída. */
  ref?: string;
  /** Na demanda: quando o agente avisou que concluiu. */
  doneAt?: number;
  /** done: tarefas concluídas no turno e minutos que levou. */
  tasks?: number;
  minutes?: number;
}

/** O que vai no snapshot: só ids, setor, destinatário e estado (nada de texto). */
export interface MailBrief {
  id: string;
  at: number;
  source: MailSource;
  sector: MailSector;
  to?: string;
  state: MailState;
  /** done: a demanda concluída (a página manda o envelope de volta ao Gestor e o agente vai apresentar). */
  ref?: string;
  minutes?: number;
}

export interface ManagerMeta extends ManagerProfile {
  mail: {
    /** Sobe a cada e-mail novo ou entrega (a página compara para animar o envelope). */
    seq: number;
    /** Os mais recentes (até MANAGER_LIMITS.recent), do mais novo para o mais velho. */
    recent: MailBrief[];
    /** Não lidos e pendentes, para o selo do botão. */
    unread: number;
    pending: number;
  };
}

export const MANAGER_LIMITS = {
  mails: 300,
  recent: 20,
  text: 2000,
} as const;

function cleanSeed(v: unknown): number | undefined {
  return Number.isInteger(v) && (v as number) >= 0 && (v as number) <= 0xffffffff ? (v as number) : undefined;
}

export function defaultProfile(rand: () => number = Math.random): ManagerProfile {
  return { configured: false, seed: Math.floor(rand() * 0xffffffff), look: rand() < 0.5 ? 'f' : 'm' };
}

/** Lê o perfil gravado (o que não confere volta ao padrão; nunca lança). */
export function parseProfile(raw: unknown, rand: () => number = Math.random): ManagerProfile {
  const base = defaultProfile(rand);
  if (!raw || typeof raw !== 'object') return base;
  const r = raw as Record<string, unknown>;
  const out: ManagerProfile = {
    configured: r.configured === true,
    seed: cleanSeed(r.seed) ?? base.seed,
    look: r.look === 'f' || r.look === 'm' ? r.look : base.look,
  };
  const parts = r.parts === undefined ? null : parseAppearanceParts(r.parts);
  if (parts && Object.keys(parts).length) out.parts = parts;
  return out;
}

/** Tira controles e espaços repetidos de um texto de demanda (mantém as quebras de linha). */
export function cleanMailText(v: unknown): string {
  if (typeof v !== 'string') return '';
  return v
    .replace(/\r\n?/g, '\n')
    .replace(/[\u0000-\u0009\u000b-\u001f\u007f\u2028\u2029\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, '')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
    .slice(0, MANAGER_LIMITS.text);
}

export function parseMail(raw: unknown): Mail | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.id !== 'string' || !/^m[a-z0-9]{4,24}$/.test(r.id)) return null;
  if (!Number.isFinite(r.at) || (r.at as number) <= 0) return null;
  if (r.source !== 'prompt' && r.source !== 'demand' && r.source !== 'done') return null;
  if (!MAIL_SECTORS.includes(r.sector as MailSector)) return null;
  if (!MAIL_STATES.includes(r.state as MailState)) return null;
  const text = cleanMailText(r.text);
  if (!text) return null;
  const mail: Mail = { id: r.id, at: Math.floor(r.at as number), source: r.source, sector: r.sector as MailSector, text, state: r.state as MailState };
  if (typeof r.to === 'string' && r.to && r.to.length <= 200) mail.to = r.to;
  if (typeof r.toName === 'string' && r.toName) mail.toName = r.toName.replace(/[\u0000-\u001f\u007f]/g, '').slice(0, 40);
  if (!mail.to && mail.state !== 'pending' && mail.state !== 'archived') mail.state = 'pending';
  const int = (v: unknown, max: number) => (Number.isSafeInteger(v) && (v as number) >= 0 && (v as number) <= max ? (v as number) : undefined);
  if (typeof r.ref === 'string' && /^m[a-z0-9]{4,24}$/.test(r.ref)) mail.ref = r.ref;
  const doneAt = int(r.doneAt, Number.MAX_SAFE_INTEGER);
  if (doneAt) mail.doneAt = doneAt;
  const tasks = int(r.tasks, 10_000);
  if (tasks !== undefined) mail.tasks = tasks;
  const minutes = int(r.minutes, 100_000);
  if (minutes !== undefined) mail.minutes = minutes;
  return mail;
}

export function briefOf(m: Mail): MailBrief {
  const b: MailBrief = { id: m.id, at: m.at, source: m.source, sector: m.sector, state: m.state };
  if (m.to) b.to = m.to;
  if (m.ref) b.ref = m.ref;
  if (m.minutes !== undefined) b.minutes = m.minutes;
  return b;
}
