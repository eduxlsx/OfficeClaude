import { describe, expect, it } from 'vitest';
import type { OfficeLayout } from '../../../shared/office';
import type { Activity, AgentInfo, OfficeSnapshot } from '../../../shared/types';
import { OfficeMapper } from './office-map';

const T0 = 1_800_000_000_000;

function act(id: string, kind: Activity['kind'], detail: string): Activity {
  return { id, kind, icon: '', text: '', detail, at: T0 };
}

function agent(id: string, roomId: string, activity?: Activity, extra: Partial<AgentInfo> = {}): AgentInfo {
  return {
    id,
    kind: 'main',
    roomId,
    name: id,
    look: 'f',
    role: 'Agente principal',
    sessionId: `s-${id}`,
    account: '.claude',
    status: 'working',
    activity,
    recent: [],
    tasks: [],
    startedAt: T0,
    lastEventAt: T0,
    statusSince: T0,
    stats: { toolCalls: 0, tokensIn: 0, tokensOut: 0, subagents: 0 },
    seed: 1,
    ...extra,
  };
}

function snap(office: OfficeLayout | undefined, agents: AgentInfo[]): OfficeSnapshot {
  return {
    rev: 1,
    serverTime: T0,
    rooms: [{ id: '/p/site', name: 'site', path: '/p/site', slot: 0, seed: 1, createdAt: T0 }],
    agents,
    accounts: [],
    meta: { demo: true, sources: [], startedAt: T0, version: 't', office },
  };
}

const office = (mode: OfficeLayout['mode'], pins: Record<string, string> = {}): OfficeLayout => ({
  v: 1,
  mode,
  areas: [
    { id: 'acode', type: 'code', span: 1 },
    { id: 'adesign', type: 'design', span: 1 },
  ],
  pins,
  inventory: {},
  manager: { id: 'amanager', type: 'manager', span: 1 },
  meeting: { id: 'ameeting', type: 'meeting', span: 1 },
});

describe('OfficeMapper', () => {
  it('sem escritório devolve o snapshot como veio; por projeto, só soma a sala do Gestor', () => {
    const m = new OfficeMapper();
    const s = snap(undefined, [agent('a', '/p/site')]);
    expect(m.map(s, T0)).toBe(s);
    const p = snap(office('project'), [agent('a', '/p/site')]);
    const out = m.map(p, T0);
    expect(out.rooms.map((r) => r.id)).toEqual(['area:amanager', 'area:ameeting', ...p.rooms.map((r) => r.id)]);
    expect(out.rooms[0].slot).toBe(-1);
    expect(out.agents).toBe(p.agents);
  });

  it('por tipo: cada agente vai para a área do que está fazendo, com histerese', () => {
    const m = new OfficeMapper();
    const png = act('1', 'edit', 'logo.png');
    const ts = act('2', 'edit', 'app.ts');
    const out = m.map(snap(office('typed'), [agent('d', '/p/site', png), agent('c', '/p/site', ts)]), T0);
    expect(out.rooms.map((r) => r.id)).toEqual(['area:amanager', 'area:ameeting', 'area:acode', 'area:adesign']);
    expect(out.rooms[3].area?.type).toBe('design');
    // ninguém vai para a sala do Gestor
    expect(out.agents.some((a) => a.roomId === 'area:amanager' || a.roomId === 'area:ameeting')).toBe(false);
    expect(Object.fromEntries(out.agents.map((a) => [a.id, a.roomId]))).toEqual({ d: 'area:adesign', c: 'area:acode' });
    // um só sinal de código não tira o designer da sala de design
    const again = m.map(snap(office('typed'), [agent('d', '/p/site', act('3', 'edit', 'x.ts'))]), T0 + 1000);
    expect(again.agents[0].roomId).toBe('area:adesign');
    expect(m.areaOfProject('/p/site')).toBe('area:adesign');
  });

  it('projeto fixado vai sempre para a área dele; todos juntos é uma sala dupla só', () => {
    const m = new OfficeMapper();
    const pinned = m.map(snap(office('typed', { '/p/site': 'adesign' }), [agent('c', '/p/site', act('1', 'edit', 'a.ts'))]), T0);
    expect(pinned.agents[0].roomId).toBe('area:adesign');
    const open = m.map(snap(office('open'), [agent('c', '/p/site', act('2', 'edit', 'a.png'))]), T0);
    expect(open.rooms).toHaveLength(3);
    expect(open.rooms[2].area?.span).toBe(2);
    expect(open.agents[0].roomId).toBe(open.rooms[2].id);
  });

  it('subagente sem tipo ainda fica na área do pai', () => {
    const m = new OfficeMapper();
    const out = m.map(
      snap(office('typed'), [agent('p', '/p/site', act('1', 'edit', 'a.png')), agent('s', '/p/site', undefined, { kind: 'sub', parentId: 'p' })]),
      T0,
    );
    expect(out.agents.find((a) => a.id === 's')?.roomId).toBe('area:adesign');
  });
});
