// Resumo de exemplo de um par da rede (`NetOfficeSummary`, do jeito que GET /api/net/office responde): só para os
// testes e o modo de demonstração da página (?mock=1). Nunca é publicado: o resumo de verdade sai só de
// server/net/summary.ts, do escritório real. 3 andares e 6 agentes do Claude Code e do Codex: trabalhando, esperando
// e à toa, com um subagente com o pai no resumo e um sem (o pai já saiu).
import { hash32 } from '../hash';
import { NET_APP, NET_PROTOCOL_VERSION, type NetAgent, type NetOfficeSummary } from '../network/types';
import { flattenAppearance } from './appearance-flat';

function agent(id: string, name: string, look: 'f' | 'm', kind: NetAgent['kind'], provider: NetAgent['provider'], status: NetAgent['status'], parentId?: string): NetAgent {
  return { id, kind, ...(parentId ? { parentId } : {}), provider, status, look, name, parts: flattenAppearance(hash32(id), undefined, look) };
}

/** Exemplo de resumo de um par (id fixo por `seed`, para a demonstração ter mais de um par). */
export function samplePeerSummary(opts: { id?: string; name?: string; office?: string; generatedAt?: string } = {}): NetOfficeSummary {
  const floors: NetOfficeSummary['floors'] = [
    {
      id: 'f_0a1b2c3d4e',
      label: 'ipe',
      agents: [agent('a_1f2e3d4c', 'Marina', 'f', 'main', 'claude', 'working'), agent('a_2a3b4c5d', 'Rafael', 'm', 'sub', 'claude', 'working', 'a_1f2e3d4c')],
    },
    {
      id: 'f_1b2c3d4e5f',
      label: 'jade',
      agents: [agent('a_3c4d5e6f', 'Beatriz', 'f', 'main', 'codex', 'waiting'), agent('a_4d5e6f70', 'Thiago', 'm', 'sub', 'codex', 'idle')],
    },
    {
      id: 'f_2c3d4e5f60',
      label: 'aurora',
      agents: [agent('a_5e6f7081', 'Larissa', 'f', 'main', 'claude', 'idle'), agent('a_6f708192', 'Gustavo', 'm', 'main', 'codex', 'idle')],
    },
  ];
  return {
    app: NET_APP,
    v: NET_PROTOCOL_VERSION,
    id: opts.id ?? '0123456789abcdef',
    name: opts.name ?? 'Helena',
    office: opts.office ?? 'Estúdio Norte',
    version: '0.1.0',
    generatedAt: opts.generatedAt ?? '2026-12-01T12:00:00.000Z',
    size: { rooms: 4, floors: floors.length },
    agents: { total: 6, working: 2, waiting: 1, idle: 3 },
    tokens: { day: 182_400, week: 1_204_500 },
    accounts: [
      { id: 'c1', provider: 'claude', short: 'C', plan: 'Max', fiveHour: 42, fiveHourResetsAt: '2026-12-01T14:00:00.000Z', sevenDay: 63, sevenDayResetsAt: '2026-12-04T09:00:00.000Z', status: 'ok' },
      { id: 'c2', provider: 'codex', short: 'X', status: 'none' },
    ],
    floors,
    level: 7,
  };
}
