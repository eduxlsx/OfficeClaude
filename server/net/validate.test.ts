// Validação estrita do que chega de outra máquina (validate.ts).
import { describe, expect, it } from 'vitest';
import { NET_LIMITS, type NetOfficeSummary } from '../../shared/network/types';
import { parseNetAnnounce, parseNetSummary } from './validate';

const ID = '0123456789abcdef';
const announce = { app: 'officeclaude', v: 1, id: ID, name: 'Ana', office: 'Time Azul', port: 4849 };

const agent = (id: string, extra: Record<string, unknown> = {}) => ({ id, kind: 'main', provider: 'claude', status: 'working', look: 'f', name: 'Ana', parts: { skin: '#ffe2cc', hairStyle: 'long' }, ...extra });

function summary(extra: Partial<Record<keyof NetOfficeSummary, unknown>> = {}): Record<string, unknown> {
  return {
    app: 'officeclaude',
    v: 1,
    id: ID,
    name: 'Ana',
    office: 'Time Azul',
    version: '0.1.0',
    generatedAt: '2026-12-05T12:00:00.000Z',
    size: { rooms: 2, floors: 1 },
    agents: { total: 2, working: 1, waiting: 1, idle: 0 },
    tokens: { day: 10, week: 100 },
    accounts: [{ id: 'c1', provider: 'claude', status: 'ok', short: 'C', fiveHour: 50, sevenDay: 20 }],
    floors: [{ id: 'f_0123456789', label: 'ipe', agents: [agent('a_00000001'), agent('a_00000002', { kind: 'sub', parentId: 'a_00000001', status: 'waiting' })] }],
    ...extra,
  };
}

describe('parseNetAnnounce', () => {
  it('aceita o anúncio válido (e o bye) e copia só os campos conhecidos', () => {
    expect(parseNetAnnounce(JSON.stringify({ ...announce, extra: 'x' }))).toEqual(announce);
    expect(parseNetAnnounce(Buffer.from(JSON.stringify({ ...announce, bye: true })))).toEqual({ ...announce, bye: true });
  });

  it('recusa: JSON inválido, grande demais, outro app/versão, id/porta/nomes fora do formato', () => {
    expect(parseNetAnnounce('{')).toBeNull();
    expect(parseNetAnnounce('')).toBeNull();
    expect(parseNetAnnounce(JSON.stringify({ ...announce, pad: 'x'.repeat(NET_LIMITS.announceBytes) }))).toBeNull();
    for (const bad of [
      { app: 'habblaud' },
      { v: 2 },
      { id: 'ABCDEF0123456789' },
      { id: '123' },
      { port: 0 },
      { port: 70000 },
      { port: '4849' },
      { name: '' },
      { name: 'x'.repeat(41) },
      { office: 'a‮b' },
      { bye: false },
    ]) {
      expect(parseNetAnnounce(JSON.stringify({ ...announce, ...bad })), JSON.stringify(bad)).toBeNull();
    }
  });
});

describe('parseNetSummary', () => {
  it('aceita o resumo válido e descarta campos extras', () => {
    const s = parseNetSummary({ ...summary(), path: '/segredo', floors: [{ ...(summary().floors as object[])[0], name: 'sala' }] });
    expect(s).not.toBeNull();
    expect(JSON.stringify(s)).not.toContain('segredo');
    expect(JSON.stringify(s)).not.toContain('sala');
    expect(s!.floors[0].agents[1].parentId).toBe('a_00000001');
  });

  it('id esperado diferente = recusado', () => {
    expect(parseNetSummary(summary(), 'ffffffffffffffff')).toBeNull();
    expect(parseNetSummary(summary(), ID)).not.toBeNull();
  });

  it('ferramenta desconhecida de um par mais novo vira claude', () => {
    const s = parseNetSummary(summary({ floors: [{ id: 'f_0123456789', label: 'ipe', agents: [agent('a_00000001', { provider: 'novidade' })] }], agents: { total: 1, working: 1, waiting: 0, idle: 0 } }));
    expect(s?.floors[0].agents[0].provider).toBe('claude');
  });

  it('recusa formatos e limites errados', () => {
    const cases: Array<Partial<Record<keyof NetOfficeSummary, unknown>>> = [
      { app: 'x' },
      { v: 2 },
      { name: '' },
      { version: 'x y' },
      { generatedAt: 'ontem' },
      { size: { rooms: -1, floors: 0 } },
      { agents: { total: 3, working: 1, waiting: 1, idle: 0 } },
      { agents: { total: 1, working: 1, waiting: 0, idle: 0 } },
      { tokens: { day: 1.5, week: 1 } },
      { accounts: [{ id: 'x1', provider: 'claude', status: 'ok' }] },
      { accounts: [{ id: 'c1', provider: 'claude', status: 'ok', fiveHour: 120 }] },
      { accounts: Array.from({ length: NET_LIMITS.accounts + 1 }, (_, i) => ({ id: `c${i + 1}`, provider: 'claude', status: 'ok' })) },
      { floors: [{ id: 'sala', label: 'ipe', agents: [] }] },
      { floors: [{ id: 'f_0123456789', label: 'Minha Pasta', agents: [] }] },
      { floors: [{ id: 'f_0123456789', label: 'ipe', agents: [agent('a_00000001', { parts: { skin: 'red' } })] }] },
      { floors: [{ id: 'f_0123456789', label: 'ipe', agents: [agent('a_00000001', { status: 'done' })] }] },
      { floors: [{ id: 'f_0123456789', label: 'ipe', agents: [agent('a_00000001'), agent('a_00000001')] }] },
      { floors: Array.from({ length: NET_LIMITS.floors + 1 }, (_, i) => ({ id: `f_${i.toString(16).padStart(10, '0')}`, label: 'ipe', agents: [] })) },
    ];
    for (const c of cases) expect(parseNetSummary(summary(c)), JSON.stringify(c).slice(0, 80)).toBeNull();
    expect(parseNetSummary(null)).toBeNull();
    expect(parseNetSummary([])).toBeNull();
  });
});
