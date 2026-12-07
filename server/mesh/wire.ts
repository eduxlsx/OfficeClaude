// Mensagens da rede online, já decifradas (JSON). Tudo que chega de outro membro é conferido por tipo e limite e
// copiado campo a campo; qualquer coisa fora do formato é descartada.
//
//   hello  {t, card, auth, members}  primeira mensagem de cada lado: o cartão de quem fala, a assinatura ed25519 da
//                                    transcrição do handshake (prova que a chave do cartão é dele) e os cartões que
//                                    ele conhece.
//   cards  {t, members}               fofoca periódica dos cartões.
//   env    {t, env, ttl}              envelope assinado (resumo ou bye) de um membro, repassado com TTL.
//   dm     {t, dm, ttl}               mensagem direta assinada de um membro para outro (visita, empréstimo), entregue
//                                    ao destino pelo vizinho direto ou repassada com TTL como os envelopes.
//   bye    {t}                        quem fala vai fechar esta conexão.
//
// Cartão (MemberCard): id do escritório, chave pública ed25519, endpoints "ip:porta" onde ele aceita conexões, se
// ele se declara alcançável de fora, e `at` (ms) da assinatura. Assinado pelo próprio membro.
// Envelope (SignedEnvelope): id, seq (ms da assinatura, sempre crescente), tipo e o resumo como texto JSON, assinado
// pelo dono. O resumo dentro passa pelo MESMO parseNetSummary da rede local (server/net/validate.ts).
import { isIdentityId } from '../../shared/network/identity';
import { MESH_DIRECT_KINDS, MESH_LIMITS, type MeshDirectKind } from '../../shared/network/mesh';
import type { NetOfficeSummary } from '../../shared/network/types';
import { parseNetSummary } from '../net/validate';
import { PUB_RE, SIG_RE, signText, verifyText, type SigningKey } from './crypto';
import { formatEndpoint, parseEndpoint } from './invite';

export interface MemberCard {
  id: string;
  pub: string;
  endpoints: string[];
  reachable: boolean;
  at: number;
  sig: string;
}

export interface SignedEnvelope {
  id: string;
  pub: string;
  seq: number;
  kind: 'summary' | 'bye';
  /** JSON do NetOfficeSummary (só em kind 'summary'). */
  payload?: string;
  sig: string;
}

/** Mensagem direta: de quem (`id`, chave `pub`), para quem (`to`), seq (ms), tipo e o corpo como texto JSON. */
export interface SignedDirect {
  id: string;
  pub: string;
  to: string;
  seq: number;
  kind: MeshDirectKind;
  body: string;
  sig: string;
}

export type MeshMessage =
  | { t: 'hello'; card: MemberCard; auth: string; members: MemberCard[] }
  | { t: 'cards'; members: MemberCard[] }
  | { t: 'env'; env: SignedEnvelope; ttl: number }
  | { t: 'dm'; dm: SignedDirect; ttl: number }
  | { t: 'bye' };

/** Envelope mais velho que isto (ou mais de FUTURE_MS no futuro) é recusado: segura replay de resumo antigo. */
export const ENVELOPE_MAX_AGE_MS = 10 * 60_000;
export const ENVELOPE_FUTURE_MS = 10 * 60_000;
/** Cartão assinado há mais que isto é tratado como velho (endpoints podem ter mudado), mas ainda vale. */
export const CARD_MAX_AGE_MS = 30 * 24 * 60 * 60_000;

type Rec = Record<string, unknown>;
const rec = (v: unknown): Rec | undefined => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Rec) : undefined);
const isMs = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v > 0;

export const cardText = (c: Omit<MemberCard, 'sig'>) => `oc-mesh-card|${c.id}|${c.pub}|${c.endpoints.join(',')}|${c.reachable ? 1 : 0}|${c.at}`;
export const envelopeText = (e: Omit<SignedEnvelope, 'sig'>) => `oc-mesh-env|${e.id}|${e.pub}|${e.seq}|${e.kind}|${e.payload ?? ''}`;
export const directText = (d: Omit<SignedDirect, 'sig'>) => `oc-mesh-dm|${d.id}|${d.pub}|${d.to}|${d.seq}|${d.kind}|${d.body}`;
export const handshakeText = (transcript: Buffer) => `oc-mesh-hs|${transcript.toString('hex')}`;

export function signCard(key: SigningKey, c: Omit<MemberCard, 'sig' | 'pub'>): MemberCard {
  const body = { ...c, pub: key.pub };
  return { ...body, sig: signText(key, cardText(body)) };
}

export function signEnvelope(key: SigningKey, e: Omit<SignedEnvelope, 'sig' | 'pub'>): SignedEnvelope {
  const body = { ...e, pub: key.pub };
  return { ...body, sig: signText(key, envelopeText(body)) };
}

export function signDirect(key: SigningKey, d: Omit<SignedDirect, 'sig' | 'pub'>): SignedDirect {
  const body = { ...d, pub: key.pub };
  return { ...body, sig: signText(key, directText(body)) };
}

/** Mensagem direta no formato (a assinatura é conferida em checkDirect). */
export function parseDirect(raw: unknown): SignedDirect | null {
  const r = rec(raw);
  if (!r || !isIdentityId(r.id) || !isIdentityId(r.to) || typeof r.pub !== 'string' || !PUB_RE.test(r.pub) || typeof r.sig !== 'string' || !SIG_RE.test(r.sig) || !isMs(r.seq)) return null;
  if (!(MESH_DIRECT_KINDS as readonly unknown[]).includes(r.kind) || typeof r.body !== 'string' || r.body.length > MESH_LIMITS.directBytes) return null;
  return { id: r.id, pub: r.pub, to: r.to, seq: r.seq, kind: r.kind as MeshDirectKind, body: r.body, sig: r.sig };
}

export type DirectCheck = { ok: true; body: unknown } | { ok: false; reason: 'self' | 'pin' | 'sig' | 'stale' | 'future' | 'seen' | 'invalid' };

/**
 * Confere uma mensagem direta: não é desta máquina; a chave é a fixada para o id (só de membro já conhecido: quem nunca
 * se apresentou não manda mensagem direta); a assinatura confere; dentro da janela de tempo e ainda não vista (anti-
 * replay); o corpo é JSON.
 */
export function checkDirect(d: SignedDirect, ctx: { selfId: string; pinned: (id: string) => string | undefined; seen: (key: string) => boolean; now: number }): DirectCheck {
  if (d.id === ctx.selfId) return { ok: false, reason: 'self' };
  const pin = ctx.pinned(d.id);
  if (pin === undefined || pin !== d.pub) return { ok: false, reason: 'pin' };
  if (!verifyText(d.pub, directText(d), d.sig)) return { ok: false, reason: 'sig' };
  if (d.seq < ctx.now - ENVELOPE_MAX_AGE_MS) return { ok: false, reason: 'stale' };
  if (d.seq > ctx.now + ENVELOPE_FUTURE_MS) return { ok: false, reason: 'future' };
  if (ctx.seen(`${d.id}:${d.seq}`)) return { ok: false, reason: 'seen' };
  try {
    return { ok: true, body: JSON.parse(d.body) };
  } catch {
    return { ok: false, reason: 'invalid' };
  }
}

/** Cartão no formato e com assinatura válida; null caso contrário. */
export function parseCard(raw: unknown): MemberCard | null {
  const r = rec(raw);
  if (!r || !isIdentityId(r.id) || typeof r.pub !== 'string' || !PUB_RE.test(r.pub) || typeof r.sig !== 'string' || !SIG_RE.test(r.sig)) return null;
  if (typeof r.reachable !== 'boolean' || !isMs(r.at) || !Array.isArray(r.endpoints) || r.endpoints.length > MESH_LIMITS.endpoints) return null;
  const endpoints: string[] = [];
  for (const e of r.endpoints) {
    const ep = parseEndpoint(e);
    // O texto assinado é o original: um endpoint que não está na forma normalizada derruba o cartão.
    if (!ep || formatEndpoint(ep) !== e) return null;
    endpoints.push(e);
  }
  const card: MemberCard = { id: r.id, pub: r.pub, endpoints, reachable: r.reachable, at: r.at, sig: r.sig };
  return verifyText(card.pub, cardText(card), card.sig) ? card : null;
}

/** Envelope no formato (sem conferir a assinatura: isso é checkEnvelope, que sabe das chaves fixadas). */
export function parseEnvelope(raw: unknown): SignedEnvelope | null {
  const r = rec(raw);
  if (!r || !isIdentityId(r.id) || typeof r.pub !== 'string' || !PUB_RE.test(r.pub) || typeof r.sig !== 'string' || !SIG_RE.test(r.sig) || !isMs(r.seq)) return null;
  if (r.kind === 'bye') return r.payload === undefined ? { id: r.id, pub: r.pub, seq: r.seq, kind: 'bye', sig: r.sig } : null;
  if (r.kind !== 'summary' || typeof r.payload !== 'string' || r.payload.length > MESH_LIMITS.frameBytes) return null;
  return { id: r.id, pub: r.pub, seq: r.seq, kind: 'summary', payload: r.payload, sig: r.sig };
}

export function parseMessage(raw: unknown): MeshMessage | null {
  const r = rec(raw);
  if (!r) return null;
  const cards = (v: unknown): MemberCard[] | null => {
    if (!Array.isArray(v) || v.length > MESH_LIMITS.members) return null;
    // Cartão inválido de terceiro é só pulado (não derruba a lista inteira).
    return v.map(parseCard).filter((c): c is MemberCard => !!c);
  };
  switch (r.t) {
    case 'hello': {
      const card = parseCard(r.card);
      const members = cards(r.members);
      if (!card || !members || typeof r.auth !== 'string' || !SIG_RE.test(r.auth)) return null;
      return { t: 'hello', card, auth: r.auth, members };
    }
    case 'cards': {
      const members = cards(r.members);
      return members ? { t: 'cards', members } : null;
    }
    case 'env': {
      const env = parseEnvelope(r.env);
      const ttl = r.ttl;
      if (!env || typeof ttl !== 'number' || !Number.isInteger(ttl) || ttl < 1 || ttl > MESH_LIMITS.ttl) return null;
      return { t: 'env', env, ttl };
    }
    case 'dm': {
      const dm = parseDirect(r.dm);
      const ttl = r.ttl;
      if (!dm || typeof ttl !== 'number' || !Number.isInteger(ttl) || ttl < 1 || ttl > MESH_LIMITS.ttl) return null;
      return { t: 'dm', dm, ttl };
    }
    case 'bye':
      return { t: 'bye' };
    default:
      return null;
  }
}

export type EnvelopeCheck =
  | { ok: true; summary?: NetOfficeSummary }
  | { ok: false; reason: 'self' | 'pin' | 'sig' | 'stale' | 'future' | 'old_seq' | 'invalid' };

/**
 * Confere um envelope recebido:
 * - não é desta máquina;
 * - a chave é a fixada para o id (a primeira vista; outra chave = forjado);
 * - a assinatura confere;
 * - seq maior que o último aceito do mesmo id e dentro da janela de tempo (anti-replay);
 * - o resumo passa no parseNetSummary com o mesmo id.
 */
export function checkEnvelope(env: SignedEnvelope, ctx: { selfId: string; pinned: (id: string) => string | undefined; lastSeq: (id: string) => number; now: number }): EnvelopeCheck {
  if (env.id === ctx.selfId) return { ok: false, reason: 'self' };
  const pin = ctx.pinned(env.id);
  if (pin !== undefined && pin !== env.pub) return { ok: false, reason: 'pin' };
  if (!verifyText(env.pub, envelopeText(env), env.sig)) return { ok: false, reason: 'sig' };
  if (env.seq < ctx.now - ENVELOPE_MAX_AGE_MS) return { ok: false, reason: 'stale' };
  if (env.seq > ctx.now + ENVELOPE_FUTURE_MS) return { ok: false, reason: 'future' };
  if (env.seq <= ctx.lastSeq(env.id)) return { ok: false, reason: 'old_seq' };
  if (env.kind === 'bye') return { ok: true };
  let json: unknown;
  try {
    json = JSON.parse(env.payload ?? '');
  } catch {
    return { ok: false, reason: 'invalid' };
  }
  const summary = parseNetSummary(json, env.id);
  return summary ? { ok: true, summary } : { ok: false, reason: 'invalid' };
}
