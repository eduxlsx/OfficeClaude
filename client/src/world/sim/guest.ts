// Um colega da rede visitando este escritório (meta.guests, shared/network/social.ts): desenhado como o visitante da
// cena Visita, com o crachá, a mesma aparência que ele usa lá (sorteada pelo id da identidade dele) e o nome do resumo
// que ele publica. Fica fora de `Sim.chars`: não vem dos agentes, não entra na vida social e não reserva lugar.
import type { AgentInfo } from '../../../../shared/types';
import type { GuestInfo } from '../../../../shared/network/social';
import { GUEST_ID_PREFIX } from '../../../../shared/network/social';
import { hash32 } from '../../../../shared/hash';
import { tr } from '../../../../shared/i18n';
import { flattenAppearance } from '../../../../shared/world/appearance-flat';
import { RECEPTION_ID } from '../layout/core';

/** O que o visitante comenta enquanto conhece as salas. */
export const GUEST_LINES = [
  tr('Que escritório bacana!'),
  tr('Adorei essa sala'),
  tr('Vocês trabalham muito, hein!'),
  tr('Só conhecendo…'),
  tr('Que mesa caprichada!'),
  tr('Bom trabalho, pessoal!'),
] as const;

/**
 * O visitante como agente do `Sim`, só para desenhar. A aparência é a mesma que a página do colega usa para ele na
 * visita (semente = hash do id da identidade, look pela paridade), então ele se reconhece nos dois lados.
 */
export function guestInfo(g: GuestInfo, now: number): AgentInfo {
  const peer = g.id.startsWith(GUEST_ID_PREFIX) ? g.id.slice(GUEST_ID_PREFIX.length) : g.id;
  const seed = hash32(peer || 'officeclaude');
  const look: 'f' | 'm' = seed % 2 ? 'f' : 'm';
  return {
    id: g.id,
    kind: 'main',
    provider: 'claude',
    roomId: RECEPTION_ID,
    name: g.name || tr('Visitante'),
    look,
    parts: flattenAppearance(seed, undefined, look),
    role: g.office ? tr('Visitante · {0}', [g.office]) : tr('Visitante'),
    sessionId: g.id,
    account: '',
    status: 'idle',
    recent: [],
    tasks: [],
    startedAt: g.since,
    lastEventAt: now,
    statusSince: g.since,
    stats: { toolCalls: 0, tokensIn: 0, tokensOut: 0, subagents: 0 },
    seed,
  };
}
