// O escritório de um par da rede como escritório desenhável: salas por andar, agentes com ids `peer:`, contas
// fictícias, par offline, atualização sem "pular" personagens e o teste de canários invertido (só sai o que veio do
// par, traduzido).
import { afterEach, describe, expect, it } from 'vitest';
import { hash32 } from '../hash';
import { setLocale, tr } from '../i18n';
import type { NetAgent, NetFloor } from '../network/types';
import type { OfficeSnapshot } from '../types';
import { floorLabel } from './floor-labels';
import { applyPeerUpdate, isPeerId, officeFromPeer, PEER_TOOL_ACCOUNTS, peerId } from './office-from-peer';
import { samplePeerSummary } from './visit-sample';

const T0 = 1_790_000_000_000;
const OPTS = { version: '0.1.0' };

afterEach(() => setLocale('pt-BR'));

const byName = (snap: OfficeSnapshot, name: string) => snap.agents.find((a) => a.name === name)!;
const floors = () => samplePeerSummary().floors;

function newAgent(id: string, status: NetAgent['status'], extra: Partial<NetAgent> = {}): NetAgent {
  return { id, kind: 'main', provider: 'claude', status, look: 'f', name: 'Camila', parts: { skin: '#f6cfb0' }, ...extra };
}

describe('officeFromPeer', () => {
  it('uma sala por andar, na ordem recebida, com o rótulo traduzido e sem caminho', () => {
    const s = officeFromPeer(floors(), T0, OPTS);
    expect(s.rooms).toEqual([
      { id: 'f_0a1b2c3d4e', name: 'Projeto Ipê', path: '', slot: 0, seed: hash32('f_0a1b2c3d4e'), createdAt: T0 },
      { id: 'f_1b2c3d4e5f', name: 'Projeto Jade', path: '', slot: 1, seed: hash32('f_1b2c3d4e5f'), createdAt: T0 },
      { id: 'f_2c3d4e5f60', name: 'Projeto Aurora', path: '', slot: 2, seed: hash32('f_2c3d4e5f60'), createdAt: T0 },
    ]);
    expect(s.rev).toBe(1);
    expect(s.serverTime).toBe(T0);
  });

  it('um agente por agente do par: id `peer:`, sem atividade nem tarefas, estatísticas zeradas e tempos = agora', () => {
    const f = floors();
    const s = officeFromPeer(f, T0, OPTS);
    expect(s.agents).toHaveLength(6);
    expect(byName(s, 'Marina')).toEqual({
      id: 'peer:a_1f2e3d4c',
      kind: 'main',
      provider: 'claude',
      roomId: 'f_0a1b2c3d4e',
      name: 'Marina',
      look: 'f',
      role: 'Agente principal',
      sessionId: 'peer:a_1f2e3d4c',
      account: 'peer:claude',
      status: 'working',
      recent: [],
      tasks: [],
      startedAt: T0,
      lastEventAt: T0,
      statusSince: T0,
      stats: { toolCalls: 0, tokensIn: 0, tokensOut: 0, subagents: 0 },
      seed: hash32('a_1f2e3d4c'),
      parts: f[0].agents[0].parts,
    });
    expect(byName(s, 'Rafael')).toMatchObject({ kind: 'sub', role: 'Subagente', parentId: 'peer:a_1f2e3d4c' });
    const orphan = byName(s, 'Thiago');
    expect(orphan).toMatchObject({ kind: 'sub', provider: 'codex', account: 'peer:codex' });
    expect(orphan.parentId).toBeUndefined();
    for (const a of s.agents) {
      expect(isPeerId(a.id)).toBe(true);
      expect(a.activity).toBeUndefined();
      expect(a.title).toBeUndefined();
    }
  });

  it('contas fictícias, uma por ferramenta presente (Claude Code sempre); meta mínimo, sem terminal nem mensagens', () => {
    const s = officeFromPeer(floors(), T0, OPTS);
    expect(s.accounts).toEqual([
      { id: 'peer:claude', provider: 'claude', short: 'C', name: 'Claude Code', color: PEER_TOOL_ACCOUNTS.claude.color, configDir: '', sessions: 2, usageStatus: 'disabled' },
      { id: 'peer:codex', provider: 'codex', short: 'X', name: 'Codex', color: PEER_TOOL_ACCOUNTS.codex.color, configDir: '', sessions: 2, usageStatus: 'disabled' },
    ]);
    expect(s.meta).toEqual({ demo: false, sources: [], startedAt: T0, version: '0.1.0', terminal: false, messages: false });
    expect(officeFromPeer([], T0, OPTS).accounts.map((a) => a.id)).toEqual(['peer:claude']);
  });

  it('rótulos e papéis no idioma atual; id de andar desconhecido vira "Projeto"', () => {
    setLocale('en');
    const f = floors();
    f[2].label = 'novo-nome';
    const s = officeFromPeer(f, T0, OPTS);
    expect(s.rooms.map((r) => r.name)).toEqual(['Project Ipê', 'Project Jade', 'Project']);
    expect(byName(s, 'Marina').role).toBe('Main agent');
  });

  it('par offline (hidden): as salas ficam, sem ninguém', () => {
    const s = officeFromPeer(floors(), T0, { ...OPTS, hidden: true });
    expect(s.rooms).toHaveLength(3);
    expect(s.agents).toEqual([]);
    expect(s.accounts.every((a) => a.sessions === 0)).toBe(true);
  });

  it('defensivo: lixo, pai fora do resumo, ids repetidos, status/ferramenta/look novos, nome e peças inválidos', () => {
    const f = floors();
    f[0].agents.push(
      newAgent('a_99999999', 'working', { kind: 'sub', parentId: 'a_00000000' }),
      newAgent('a_1f2e3d4c', 'idle', { name: 'Ana' }),
      { ...newAgent('a_88888888', 'working'), status: 'dancing', provider: 'gemini', look: 'x', kind: 'boss', name: '‮evil' } as unknown as NetAgent,
      newAgent('a_77777777', 'idle', { parts: { skin: 'vermelho', hair: '#ABCDEF', hairStyle: 'moicano', topStyle: 'polo', novo: 'x' } as never }),
      null as unknown as NetAgent,
      { id: 42 } as unknown as NetAgent,
    );
    f.push({ ...f[1], agents: [] }, null as unknown as NetFloor, { id: '' } as NetFloor);
    const s = officeFromPeer(f, T0, OPTS);
    expect(s.rooms).toHaveLength(3);
    expect(s.agents.filter((a) => a.id === 'peer:a_1f2e3d4c')).toHaveLength(1);
    expect(s.agents.find((a) => a.id === 'peer:a_99999999')!.parentId).toBeUndefined();
    expect(s.agents.find((a) => a.id === 'peer:a_88888888')).toMatchObject({ status: 'idle', provider: 'claude', look: 'm', kind: 'main', name: 'Agente' });
    expect(s.agents.find((a) => a.id === 'peer:a_77777777')!.parts).toEqual({ hair: '#abcdef', topStyle: 'polo' });
    expect(officeFromPeer('não é lista', T0, OPTS).rooms).toEqual([]);
  });

  it('limites da rede: no máximo 64 andares e 64 agentes por andar', () => {
    const f: NetFloor[] = Array.from({ length: 70 }, (_, i) => ({
      id: `f_${String(i).padStart(10, '0')}`,
      label: 'ipe',
      agents: i === 0 ? Array.from({ length: 80 }, (_, j) => newAgent(`a_${String(j).padStart(8, '0')}`, 'idle')) : [],
    }));
    const s = officeFromPeer(f, T0, OPTS);
    expect(s.rooms).toHaveLength(64);
    expect(s.agents).toHaveLength(64);
  });

  it('peerId/isPeerId', () => {
    expect(peerId('a_1')).toBe('peer:a_1');
    expect(isPeerId('peer:a_1')).toBe(true);
    expect(isPeerId('.claude:123')).toBe(false);
  });
});

describe('applyPeerUpdate', () => {
  const T1 = T0 + 60_000;

  it('quem mudou de status ganha statusSince novo; quem não mudou guarda o de antes', () => {
    const base = officeFromPeer(floors(), T0, OPTS);
    const f = floors();
    f[1].agents[0].status = 'working';
    const s = applyPeerUpdate(base, f, T1);
    expect(s.rev).toBe(base.rev + 1);
    expect(byName(s, 'Beatriz')).toMatchObject({ status: 'working', statusSince: T1, startedAt: T0 });
    expect(byName(s, 'Marina')).toMatchObject({ statusSince: T0, startedAt: T0 });
    expect(s.meta).toBe(base.meta);
  });

  it('andar que some leva os agentes; andar novo entra depois dos outros; os que ficam guardam vaga e createdAt', () => {
    const base = officeFromPeer(floors(), T0, OPTS);
    const f = floors().filter((x) => x.label !== 'jade');
    f.unshift({ id: 'f_3d4e5f6071', label: 'orion', agents: [newAgent('a_0badf00d', 'working')] });
    const s = applyPeerUpdate(base, f, T1);
    expect(s.rooms.map((r) => [r.id, r.slot, r.createdAt])).toEqual([
      ['f_3d4e5f6071', 3, T1],
      ['f_0a1b2c3d4e', 0, T0],
      ['f_2c3d4e5f60', 2, T0],
    ]);
    expect(s.agents.map((a) => a.name).sort()).toEqual(['Camila', 'Gustavo', 'Larissa', 'Marina', 'Rafael']);
  });

  it('nada mudou: o mesmo objeto; ficou offline: as salas ficam e todo mundo some', () => {
    const base = officeFromPeer(floors(), T0, OPTS);
    expect(applyPeerUpdate(base, floors(), T1)).toBe(base);
    const off = applyPeerUpdate(base, floors(), T1, true);
    expect(off.rooms).toEqual(base.rooms);
    expect(off.agents).toEqual([]);
    expect(applyPeerUpdate(off, floors(), T1).agents).toHaveLength(6);
  });
});

/** Todas as strings (valores, não chaves) de um valor JSON. */
function strings(v: unknown, out: string[] = []): string[] {
  if (typeof v === 'string') out.push(v);
  else if (Array.isArray(v)) for (const x of v) strings(x, out);
  else if (v && typeof v === 'object') for (const x of Object.values(v)) strings(x, out);
  return out;
}

describe('canários invertidos: o escritório da visita só tem o que veio do par', () => {
  function allowed(f: NetFloor[]): Set<string> {
    const from = strings(f);
    return new Set([
      ...from,
      ...from.map(peerId),
      ...f.map((x) => floorLabel(x.label)),
      tr('Agente principal'),
      tr('Subagente'),
      ...Object.values(PEER_TOOL_ACCOUNTS).flatMap((t) => [t.name, t.short, t.color]),
      ...Object.keys(PEER_TOOL_ACCOUNTS).map(peerId),
      'disabled',
      '',
      OPTS.version,
    ]);
  }

  it('nenhuma string fora da lista, mesmo com campos a mais vindos do par (caminho, e-mail, título...)', () => {
    const clean = floors();
    const ok = allowed(clean);
    const dirty = structuredClone(clean) as unknown as Array<Record<string, unknown> & { agents: Array<Record<string, unknown> & { parts: Record<string, unknown> }> }>;
    dirty[0].path = '/Users/canario/projeto-secreto';
    dirty[0].name = 'projeto-secreto-canario';
    Object.assign(dirty[0].agents[0], {
      email: 'canario@empresa.example',
      cwd: '/Users/canario',
      title: 'Título canário da sessão',
      activity: { text: 'Editando canario.ts' },
      tasks: [{ id: '1', title: 'Tarefa canário', status: 'completed' }],
      statusSince: 123,
    });
    dirty[0].agents[0].parts.canario = '#canario';
    for (const mode of [undefined, 'update'] as const) {
      const s = mode ? applyPeerUpdate(officeFromPeer(clean, T0, OPTS), dirty, T0 + 1) : officeFromPeer(dirty, T0, OPTS);
      const out = strings(s);
      expect(out.length).toBeGreaterThan(50);
      for (const str of out) expect(ok.has(str), `string inesperada: ${JSON.stringify(str)}`).toBe(true);
      expect(JSON.stringify(s)).not.toMatch(/canario|Users|@|Tarefa/);
      expect(byName(s, 'Marina').statusSince).not.toBe(123);
    }
  });
});
