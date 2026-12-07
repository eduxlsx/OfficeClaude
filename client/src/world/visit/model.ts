// O que a visita ao escritório de um colega da rede mostra, sem DOM (testável): a faixa do topo, o painel lateral
// (salas e agentes, só leitura) e o cartão de um agente. Tudo sai do resumo que o par publica (NetOfficeSummary,
// guardado pelo servidor local): nomes fictícios de sala, nome gerado, papel, ferramenta e status de cada agente.
// Nada de tempo ("há quanto tempo" não existe na visita) e nada de pasta, conversa ou prompt: não vêm na rede.
import { tr } from '../../../../shared/i18n';
import type { NetAgent, NetFloor, NetPeer } from '../../../../shared/network/types';
import { floorLabel } from '../../../../shared/world/floor-labels';
import { PEER_TOOL_ACCOUNTS, peerId } from '../../../../shared/world/office-from-peer';
import { relativeTime } from '../../ui/format';
import { isNetAct, isWorkType, netActLabel, workTypeLabel } from '../../../../shared/network/live';
import { MOOD_EMOJI, moodLevel } from '../../../../shared/economy';
import { TRAITS, TRAIT_IDS, type Trait, type TraitId } from '../../../../shared/world/traits';
import type { VisitLight } from '../sim/sim';

/** As luzes: acesas com o par online; apagadas (salas vazias) com ele offline. */
export function visitLightOf(peer: Pick<NetPeer, 'online'>): VisitLight {
  return peer.online ? 'live' : 'away';
}

/** "1 agente", "6 agentes". */
export function agentsLabel(n: number): string {
  return n === 1 ? tr('1 agente') : tr('{0} agentes', [n]);
}

/** "1 andar", "3 andares". */
export function floorsLabel(n: number): string {
  return n === 1 ? tr('1 andar') : tr('{0} andares', [n]);
}

/** Os andares do resumo guardado (lista vazia sem resumo). */
export function peerFloors(peer: Pick<NetPeer, 'summary'>): NetFloor[] {
  const f = peer.summary?.floors;
  return Array.isArray(f) ? f : [];
}

export interface VisitBanner {
  /** "Escritório de Helena". */
  title: string;
  /** Nome do escritório. */
  office: string;
  /** "3 andares · 6 agentes" ou "3 andares · offline, visto há 2 h". */
  details: string[];
  offline: boolean;
}

/** A faixa do topo: de quem é, o escritório, quantos andares e agentes, e se está offline. */
export function visitBanner(peer: NetPeer, now: number): VisitBanner {
  const floors = peerFloors(peer);
  const details = [floorsLabel(floors.length)];
  if (peer.online) details.push(agentsLabel(floors.reduce((n, f) => n + (Array.isArray(f.agents) ? f.agents.length : 0), 0)));
  else {
    const seen = peer.lastSeenAt ? Date.parse(peer.lastSeenAt) : NaN;
    details.push(Number.isFinite(seen) ? tr('offline, visto {0}', [relativeTime(seen, now)]) : tr('offline'));
  }
  return {
    title: tr('Escritório de {0}', [peer.name || peer.summary?.name || peer.address]),
    office: peer.office || peer.summary?.office || '',
    details,
    offline: !peer.online,
  };
}

export type VisitStatus = 'working' | 'waiting' | 'idle';

export interface VisitAgentRow {
  /** Id do agente no escritório da visita (`peer:` + id opaco): o mesmo do personagem desenhado. */
  id: string;
  name: string;
  role: string;
  tool: string;
  status: VisitStatus;
  /** O que está fazendo agora (o verbo do ao vivo) ou o status. */
  statusText: string;
  /** Personalidade (traços reais do colega). */
  traits: Trait[];
  /** Humor: emoji e número, ou ''. */
  mood: string;
}

export interface VisitRoomRow {
  id: string;
  name: string;
  agents: VisitAgentRow[];
}

export interface VisitPanel {
  rooms: VisitRoomRow[];
  /** Por que as salas estão vazias (offline), ou null. */
  empty: string | null;
}

const STATUS: readonly VisitStatus[] = ['working', 'waiting', 'idle'];

/** "trabalhando", "esperando a pessoa", "à toa". */
export function statusText(s: VisitStatus): string {
  switch (s) {
    case 'working':
      return tr('trabalhando');
    case 'waiting':
      return tr('esperando a pessoa');
    default:
      return tr('à toa');
  }
}

/** Uma linha do painel (nome, papel, ferramenta e status: nada mais vem na rede). */
export function agentRow(a: NetAgent): VisitAgentRow {
  const status: VisitStatus = STATUS.includes(a.status) ? a.status : 'idle';
  const tool = PEER_TOOL_ACCOUNTS[a.provider] ?? PEER_TOOL_ACCOUNTS.claude;
  const base = a.kind === 'sub' ? tr('Subagente') : tr('Agente principal');
  const traits = Array.isArray(a.traits) ? a.traits.filter((t): t is TraitId => (TRAIT_IDS as readonly string[]).includes(t)).map((t) => TRAITS[t]) : [];
  const mood = typeof a.mood === 'number' && Number.isFinite(a.mood) ? `${MOOD_EMOJI[moodLevel(a.mood)]} ${Math.round(a.mood)}` : '';
  return {
    id: peerId(a.id),
    name: typeof a.name === 'string' && a.name ? a.name : tr('Agente'),
    role: isWorkType(a.role) ? `${base} · ${workTypeLabel(a.role)}` : base,
    tool: tool.name,
    status,
    statusText: isNetAct(a.act) && status === 'working' ? netActLabel(a.act) : statusText(status),
    traits,
    mood,
  };
}

/** O painel lateral: cada sala (o nome fictício traduzido) com os agentes dela; offline, as salas ficam vazias. */
export function visitPanel(peer: NetPeer): VisitPanel {
  const rooms = peerFloors(peer).map((f) => ({
    id: f.id,
    name: floorLabel(typeof f.label === 'string' ? f.label : ''),
    agents: !peer.online || !Array.isArray(f.agents) ? [] : f.agents.filter((a) => a && typeof a.id === 'string').map(agentRow),
  }));
  return {
    rooms,
    empty: peer.online ? null : tr('Este colega está offline: o escritório aparece como no último resumo guardado, com as luzes apagadas e sem ninguém.'),
  };
}

/** O agente do painel pelo id do escritório da visita (`peer:...`), para o cartão. */
export function findAgent(peer: NetPeer, id: string): (VisitAgentRow & { room: string }) | null {
  if (!peer.online) return null;
  for (const f of peerFloors(peer)) {
    for (const a of Array.isArray(f.agents) ? f.agents : []) {
      if (a && peerId(a.id) === id) return { ...agentRow(a), room: floorLabel(f.label) };
    }
  }
  return null;
}
