import { describe, expect, it } from 'vitest';
import { MANAGER_ID } from '../../../../shared/manager';
import type { AgentInfo, OfficeSnapshot, RoomInfo } from '../../../../shared/types';
import { pendingClaims } from '../office-map';
import { managerBreakMs, managerInfo, MANAGER_BREAK_MS, pickManagerActivity } from './manager';

describe('rotina do Gestor', () => {
  it('só sorteia o que está disponível; sem agentes não há supervisão nem reunião', () => {
    let seed = 1;
    const rng = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    const seen = new Set<string>();
    for (let i = 0; i < 300; i++) seen.add(pickManagerActivity(rng, { coffee: true, snack: true, stroll: true }) ?? 'none');
    expect([...seen].sort()).toEqual(['coffee', 'snack', 'stroll']);
    expect(pickManagerActivity(rng, {})).toBeNull();
    expect(pickManagerActivity(() => 0.99, { supervise: true })).toBe('supervise');
  });

  it('intervalo entre saídas e o boneco com o nome da pessoa', () => {
    expect(managerBreakMs(() => 0)).toBe(MANAGER_BREAK_MS[0]);
    expect(managerBreakMs(() => 1)).toBe(MANAGER_BREAK_MS[1]);
    const info = managerInfo({ configured: true, seed: 42, look: 'f' }, '  ', 'area:amanager', 1);
    expect(info).toMatchObject({ id: MANAGER_ID, name: 'Gestor', seed: 42, look: 'f', roomId: 'area:amanager' });
  });
});

describe('pendingClaims', () => {
  const room = (id: string, type?: 'design' | 'code' | 'general' | 'manager'): RoomInfo => ({
    id,
    name: id,
    path: '',
    slot: 0,
    seed: 1,
    createdAt: 0,
    ...(type ? { area: { id: id.replace('area:', ''), type, span: 1 as const } } : {}),
  });
  const agent = (id: string, roomId: string, extra: Partial<AgentInfo> = {}): AgentInfo =>
    ({ id, roomId, kind: 'main', status: 'working', name: id, seed: 1, look: 'f', recent: [], tasks: [], ...extra }) as AgentInfo;
  const snap = (rooms: RoomInfo[], agents: AgentInfo[], pendingSector: 'design' | 'general'): OfficeSnapshot =>
    ({
      rooms,
      agents,
      meta: {
        manager: {
          configured: true,
          seed: 1,
          look: 'f',
          mail: { seq: 3, unread: 0, pending: 1, recent: [{ id: 'm1', at: 1, source: 'demand', sector: pendingSector, state: 'pending' }] },
        },
      },
    }) as unknown as OfficeSnapshot;

  it('entrega ao primeiro agente principal presente numa sala do setor', () => {
    const s = snap([room('area:amanager', 'manager'), room('area:acode', 'code'), room('area:adesign', 'design')], [agent('c', 'area:acode'), agent('sub', 'area:adesign', { kind: 'sub' }), agent('d', 'area:adesign')], 'design');
    expect(pendingClaims(s, () => undefined)).toEqual([{ mailId: 'm1', agentId: 'd' }]);
  });

  it('sem sala do setor espera; no modo por projeto vale o tipo do trabalho; geral sem sala geral vai a qualquer um', () => {
    expect(pendingClaims(snap([room('area:acode', 'code')], [agent('c', 'area:acode')], 'design'), () => undefined)).toEqual([]);
    expect(pendingClaims(snap([room('/p')], [agent('c', '/p')], 'design'), (id) => (id === 'c' ? 'design' : undefined))).toEqual([{ mailId: 'm1', agentId: 'c' }]);
    expect(pendingClaims(snap([room('area:acode', 'code')], [agent('c', 'area:acode', { status: 'offline' }), agent('x', 'area:acode')], 'general'), () => undefined)).toEqual([{ mailId: 'm1', agentId: 'x' }]);
  });
});
