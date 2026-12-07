// Resumo de rede (summary.ts): lista exata de chaves (whitelist) e canário (nada do que é privado sai).
import { describe, expect, it } from 'vitest';
import { NET_LIMITS } from '../../shared/network/types';
import type { AccountInfo, AgentInfo, OfficeSnapshot, RoomInfo } from '../../shared/types';
import { FLOOR_NAME_IDS } from '../../shared/world/floor-names';
import { NetIds } from './ids';
import { netStatus, projectNetSummary, summaryBytes } from './summary';
import { parseNetSummary } from './validate';

const T0 = Date.UTC(2026, 11, 5, 12, 0, 0);
const CANARY = 'CANARIO';

function room(id: string, extra: Partial<RoomInfo> = {}): RoomInfo {
  return { id, name: `${CANARY}-sala-${id}`, path: `/home/${CANARY}/projetos${id}`, slot: 0, seed: 3, createdAt: T0, ...extra } as RoomInfo;
}

function agent(id: string, extra: Partial<AgentInfo> = {}): AgentInfo {
  return {
    id,
    kind: 'main',
    roomId: '/p/loja',
    name: 'Nome Editado',
    look: 'f',
    role: 'Agente principal',
    title: `${CANARY} título da sessão`,
    sessionId: `${CANARY}-sessao-${id}`,
    account: `.claude-${CANARY}`,
    status: 'working',
    activity: { kind: 'tool', tool: 'Bash', label: `${CANARY} rm -rf /segredo`, at: T0 } as unknown as AgentInfo['activity'],
    recent: [],
    tasks: [{ id: 't1', subject: `${CANARY} tarefa`, status: 'completed' } as unknown as AgentInfo['tasks'][number]],
    model: `${CANARY}-model`,
    gitBranch: `${CANARY}-branch`,
    startedAt: T0,
    lastEventAt: T0,
    statusSince: T0,
    stats: { toolCalls: 0, tokensIn: 0, tokensOut: 0, subagents: 0 },
    seed: 987654,
    custom: true,
    ...extra,
  };
}

function account(id: string, extra: Partial<AccountInfo> = {}): AccountInfo {
  return {
    id,
    short: 'C',
    name: `Conta ${CANARY}`,
    email: `${CANARY}@empresa.com`,
    organization: `${CANARY} Org`,
    plan: 'Max',
    color: '#123456',
    configDir: `/home/${CANARY}/${id}`,
    sessions: 1,
    usage: { fiveHour: { utilization: 42.345, resetsAt: T0 + 3_600_000 }, sevenDay: { utilization: 130 }, source: 'statusline', fetchedAt: T0 },
    usageStatus: 'ok',
    ...extra,
  };
}

const identity = { id: '0123456789abcdef', name: 'Ana', office: 'Time Azul' };

function project(snapshot: Pick<OfficeSnapshot, 'rooms' | 'agents' | 'accounts'>, ids = new NetIds()) {
  return projectNetSummary({ snapshot, identity, version: '0.1.0', tokens: { day: 1234, week: 98765 } }, ids, T0);
}

function keysDeep(v: unknown, prefix = '', out = new Set<string>()): Set<string> {
  if (Array.isArray(v)) for (const x of v) keysDeep(x, `${prefix}[]`, out);
  else if (v && typeof v === 'object') {
    for (const [k, x] of Object.entries(v)) {
      const p = prefix ? `${prefix}.${k}` : k;
      out.add(p);
      keysDeep(x, p, out);
    }
  }
  return out;
}

const ALLOWED = new Set([
  'app', 'v', 'id', 'name', 'office', 'version', 'generatedAt',
  'size', 'size.rooms', 'size.floors',
  'agents', 'agents.total', 'agents.working', 'agents.waiting', 'agents.idle',
  'tokens', 'tokens.day', 'tokens.week',
  'accounts', 'accounts[].id', 'accounts[].provider', 'accounts[].short', 'accounts[].plan', 'accounts[].fiveHour',
  'accounts[].fiveHourResetsAt', 'accounts[].sevenDay', 'accounts[].sevenDayResetsAt', 'accounts[].status',
  'floors', 'floors[].id', 'floors[].label', 'floors[].agents', 'floors[].agents[].id', 'floors[].agents[].kind',
  'floors[].agents[].parentId', 'floors[].agents[].provider', 'floors[].agents[].status', 'floors[].agents[].look',
  'floors[].agents[].name', 'floors[].agents[].parts', 'floors[].agents[].act', 'floors[].agents[].role',
  'floors[].agents[].traits', 'floors[].agents[].mood', 'level',
]);

const full = (): Pick<OfficeSnapshot, 'rooms' | 'agents' | 'accounts'> => ({
  rooms: [room('/p/loja'), room('/p/api'), room('/p/vazia'), room('demo:sala')],
  agents: [
    agent('.claude:111', { status: 'working' }),
    agent('sess:sub1', { kind: 'sub', parentId: '.claude:111', status: 'waiting', look: 'm' }),
    agent('.claude:222', { roomId: '/p/api', status: 'shell', provider: 'codex', parts: { hair: '#112233' } }),
    agent('.claude:333', { roomId: '/p/api', status: 'idle' }),
    agent('.claude:444', { roomId: '/p/api', status: 'done' }),
    agent('.claude:555', { roomId: '/p/api', status: 'offline' }),
    agent('demo:x', { roomId: 'demo:sala' }),
    agent('.claude:666', { roomId: 'demo:sala' }),
    agent('.claude:777', { roomId: '/p/fora-da-lista' }),
  ],
  accounts: [account('.claude'), account('.codex', { provider: 'codex', usageStatus: 'stale', usage: undefined }), account('demo:conta')],
});

describe('projectNetSummary', () => {
  it('só as chaves permitidas (whitelist campo a campo)', () => {
    const s = project(full());
    for (const k of keysDeep(s)) if (!k.startsWith('floors[].agents[].parts.')) expect(ALLOWED, `chave inesperada: ${k}`).toContain(k);
    // As peças da aparência: só as 13 chaves de PART_KEYS.
    for (const f of s.floors) for (const a of f.agents) for (const k of Object.keys(a.parts)) expect(['skin', 'hair', 'hairStyle', 'eyes', 'top', 'topAccent', 'topStyle', 'bottom', 'bottomStyle', 'shoes', 'accessory', 'accessoryColor', 'facialHair']).toContain(k);
  });

  it('canário: caminho, nome de sala, e-mail, organização, título, tarefa, conteúdo da atividade, conta e sessão nunca saem', () => {
    const json = JSON.stringify(project(full()));
    expect(json).not.toContain(CANARY);
    expect(json).not.toContain('/p/');
    expect(json).not.toContain('.claude');
    expect(json).not.toContain('sess:');
    expect(json).not.toContain('987654');
  });

  it('contagens reais: demo, done/offline e salas fora da lista ficam de fora; shell conta como ocioso', () => {
    const s = project(full());
    expect(s.agents).toEqual({ total: 4, working: 1, waiting: 1, idle: 2 });
    expect(s.size).toEqual({ rooms: 3, floors: 2 });
    expect(s.tokens).toEqual({ day: 1234, week: 98765 });
    expect(s.floors.flatMap((f) => f.agents)).toHaveLength(4);
    expect(s.floors.flatMap((f) => f.agents).map((a) => a.status).sort()).toEqual(['idle', 'idle', 'waiting', 'working']);
    expect(netStatus('shell')).toBe('idle');
    expect(netStatus('done')).toBeUndefined();
  });

  it('identidade, ids opacos, rótulos fictícios, subagente com o pai opaco e ferramenta', () => {
    const s = project(full());
    expect(s).toMatchObject({ app: 'officeclaude', v: 1, id: identity.id, name: 'Ana', office: 'Time Azul', version: '0.1.0', generatedAt: new Date(T0).toISOString() });
    for (const f of s.floors) {
      expect(f.id).toMatch(/^f_[0-9a-f]{10}$/);
      expect(FLOOR_NAME_IDS).toContain(f.label);
      for (const a of f.agents) expect(a.id).toMatch(/^a_[0-9a-f]{8}$/);
    }
    expect(new Set(s.floors.map((f) => f.label)).size).toBe(s.floors.length);
    const all = s.floors.flatMap((f) => f.agents);
    const sub = all.find((a) => a.kind === 'sub')!;
    const main = all.find((a) => a.status === 'working')!;
    expect(sub.parentId).toBe(main.id);
    expect(all.find((a) => a.provider === 'codex')?.parts.hair).toBe('#112233');
    // Nome atual (editado ou não, decisão do usuário), sem repetir no resumo: o repetido cai para o pool.
    expect(new Set(all.map((a) => a.name)).size).toBe(all.length);
    expect(all.filter((a) => a.name === 'Nome Editado')).toHaveLength(1);
  });

  it('ao vivo: só o verbo, o tipo de trabalho, os traços e o humor; nunca o conteúdo da atividade', () => {
    const live = agent('claude:live', {
      activity: { id: 'x', kind: 'run', icon: '', text: `${CANARY} Rodando ffmpeg`, detail: `ffmpeg -i /home/${CANARY}/v.mp4 out.mp4`, tool: 'Bash', at: T0 },
      mood: 41.6,
    });
    const s = project({ ...full(), agents: [live] });
    const a = s.floors[0].agents[0];
    expect(a.act).toBe('recording');
    expect(a.role).toBe('video');
    expect(a.mood).toBe(42);
    expect(a.traits!.length).toBeGreaterThanOrEqual(2);
    expect(JSON.stringify(s)).not.toContain(CANARY);
    expect(JSON.stringify(s)).not.toContain('ffmpeg');
  });

  it('ids estáveis entre resumos enquanto o agente existe; quem sumiu volta com id novo', () => {
    const ids = new NetIds();
    const a = project(full(), ids);
    ids.sweep();
    const b = project(full(), ids);
    ids.sweep();
    expect(b.floors).toEqual(a.floors);
    const c = project({ ...full(), agents: [] }, ids);
    ids.sweep();
    expect(c.floors).toEqual([]);
    const d = project(full(), ids);
    expect(d.floors.map((f) => f.id)).not.toEqual(a.floors.map((f) => f.id));
  });

  it('contas: rótulo opaco, uso em % (0..100, uma casa), reset em ISO; demo fora', () => {
    const s = project(full());
    expect(s.accounts).toEqual([
      { id: 'c1', provider: 'claude', status: 'ok', short: 'C', plan: 'Max', fiveHour: 42.3, fiveHourResetsAt: new Date(T0 + 3_600_000).toISOString(), sevenDay: 100 },
      { id: 'c2', provider: 'codex', status: 'stale', short: 'C', plan: 'Max' },
    ]);
    // Codex só com os medidores `windows`.
    const codex = account('.codex2', {
      provider: 'codex',
      usage: { source: 'codex', fetchedAt: T0, windows: [{ windowMinutes: 300, usedPercent: 10, resetsAt: T0 }, { windowMinutes: 10_080, usedPercent: 55 }] },
    });
    expect(project({ rooms: [], agents: [], accounts: [codex] }).accounts[0]).toMatchObject({ fiveHour: 10, sevenDay: 55, fiveHourResetsAt: new Date(T0).toISOString() });
  });

  it('limites: andares, agentes por andar, total e bytes; o resultado passa na validação de quem recebe', () => {
    const rooms = Array.from({ length: 80 }, (_, i) => room(`/p/r${i}`));
    const agents = rooms.flatMap((r, i) => Array.from({ length: i === 0 ? 100 : 3 }, (_, j) => agent(`a${i}-${j}`, { roomId: r.id, status: 'idle' })));
    const s = project({ rooms, agents, accounts: Array.from({ length: 30 }, (_, i) => account(`.c${i}`)) });
    expect(s.floors.length).toBeLessThanOrEqual(NET_LIMITS.floors);
    expect(s.floors.every((f) => f.agents.length <= NET_LIMITS.agentsPerFloor)).toBe(true);
    expect(s.floors.reduce((n, f) => n + f.agents.length, 0)).toBeLessThanOrEqual(NET_LIMITS.agentsTotal);
    expect(s.accounts).toHaveLength(NET_LIMITS.accounts);
    expect(summaryBytes(s)).toBeLessThanOrEqual(NET_LIMITS.summaryBytes);
    // As contagens continuam as reais.
    expect(s.agents.total).toBe(agents.length);
    expect(s.size).toEqual({ rooms: 80, floors: 80 });
    expect(parseNetSummary(JSON.parse(JSON.stringify(s)))).toEqual(s);
    const f = project(full());
    expect(parseNetSummary(JSON.parse(JSON.stringify(f)))).toEqual(f);
  });
});
