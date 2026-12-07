// Visita a um colega da rede (sem DOM): a faixa, o painel, o cartão, a atualização a cada poll e o teclado.
import { afterEach, describe, expect, it } from 'vitest';
import { setLocale } from '../../../../shared/i18n';
import type { NetPeer } from '../../../../shared/network/types';
import type { OfficeSnapshot } from '../../../../shared/types';
import { samplePeerSummary } from '../../../../shared/world/visit-sample';
import { PeerVisitController } from './controller';
import { intentFrom, moveKeyOf } from './input';
import { agentRow, agentsLabel, findAgent, floorsLabel, statusText, visitBanner, visitLightOf, visitPanel } from './model';

const NOW = Date.parse('2026-12-01T12:00:00.000Z');
afterEach(() => setLocale('pt-BR'));

function peer(extra: Partial<NetPeer> = {}): NetPeer {
  const s = samplePeerSummary();
  return { id: s.id, name: s.name, office: s.office, address: '192.168.0.21:4849', sources: ['lan'], online: true, lastSeenAt: s.generatedAt, summary: s, ...extra };
}

describe('model', () => {
  it('faixa: de quem é, escritório, andares e agentes; offline com "visto há"', () => {
    expect(visitBanner(peer(), NOW)).toEqual({ title: 'Escritório de Helena', office: 'Estúdio Norte', details: ['3 andares', '6 agentes'], offline: false });
    const off = visitBanner(peer({ online: false, lastSeenAt: new Date(NOW - 2 * 3_600_000).toISOString() }), NOW);
    expect(off.details).toEqual(['3 andares', 'offline, visto há 2 h']);
    expect(off.offline).toBe(true);
    expect(visitBanner(peer({ online: false, lastSeenAt: undefined }), NOW).details[1]).toBe('offline');
    expect([agentsLabel(1), floorsLabel(1)]).toEqual(['1 agente', '1 andar']);
  });

  it('painel: salas com nome fictício e agentes; offline, salas vazias com o aviso', () => {
    const p = visitPanel(peer());
    expect(p.rooms.map((r) => [r.name, r.agents.length])).toEqual([
      ['Projeto Ipê', 2],
      ['Projeto Jade', 2],
      ['Projeto Aurora', 2],
    ]);
    expect(p.empty).toBeNull();
    expect(p.rooms[0].agents[0]).toEqual({ id: 'peer:a_1f2e3d4c', name: 'Marina', role: 'Agente principal', tool: 'Claude Code', status: 'working', statusText: 'trabalhando', traits: [], mood: '' });
    const off = visitPanel(peer({ online: false }));
    expect(off.rooms.every((r) => r.agents.length === 0)).toBe(true);
    expect(off.empty).toMatch(/offline/);
    expect(visitPanel(peer({ summary: undefined })).rooms).toEqual([]);
  });

  it('cartão pelo id `peer:`; status e ferramenta desconhecidos viram o padrão', () => {
    expect(findAgent(peer(), 'peer:a_3c4d5e6f')).toMatchObject({ name: 'Beatriz', tool: 'Codex', status: 'waiting', room: 'Projeto Jade' });
    expect(findAgent(peer(), 'peer:nada')).toBeNull();
    expect(findAgent(peer({ online: false }), 'peer:a_3c4d5e6f')).toBeNull();
    expect(agentRow({ id: 'a_1', kind: 'sub', provider: 'gemini' as never, status: 'dancing' as never, look: 'f', name: '', parts: {} })).toMatchObject({ role: 'Subagente', tool: 'Claude Code', status: 'idle', name: 'Agente' });
    expect(statusText('waiting')).toBe('esperando a pessoa');
    expect([visitLightOf({ online: true }), visitLightOf({ online: false })]).toEqual(['live', 'away']);
  });
});

describe('PeerVisitController', () => {
  it('publica o escritório do par e aplica cada poll sem reiniciar quem não mudou', () => {
    const pushed: OfficeSnapshot[] = [];
    let changed = 0;
    let now = NOW;
    const c = new PeerVisitController(peer(), { push: (s) => pushed.push(s), now: () => now, changed: () => changed++ });
    expect(pushed).toHaveLength(1);
    expect(pushed[0].agents).toHaveLength(6);
    expect(c.light).toBe('live');
    // o mesmo resumo: nada novo publicado
    now += 5_000;
    c.update(peer());
    expect(pushed).toHaveLength(1);
    expect(changed).toBe(1);
    // Beatriz começou a trabalhar
    const next = peer();
    next.summary!.floors[1].agents[0].status = 'working';
    c.update(next);
    expect(pushed).toHaveLength(2);
    const bea = pushed[1].agents.find((a) => a.name === 'Beatriz')!;
    expect(bea).toMatchObject({ status: 'working', statusSince: now, startedAt: NOW });
    // offline: salas ficam, sem ninguém, luzes apagadas
    c.update(peer({ online: false }));
    expect(c.light).toBe('away');
    expect(pushed.at(-1)!.agents).toEqual([]);
    expect(pushed.at(-1)!.rooms).toHaveLength(3);
  });

  it('par que sumiu da lista: marca e fica com o último; outro id é ignorado', () => {
    const pushed: OfficeSnapshot[] = [];
    const c = new PeerVisitController(peer(), { push: (s) => pushed.push(s), now: () => NOW });
    c.update(undefined);
    expect(c.gone).toBe(true);
    c.update(peer({ id: 'ffffffffffffffff', online: false }));
    expect(c.peer.online).toBe(true);
    c.update(peer());
    expect(c.gone).toBe(false);
    expect(pushed).toHaveLength(1);
  });

  it('par offline desde a entrada: entra com as salas vazias', () => {
    const pushed: OfficeSnapshot[] = [];
    new PeerVisitController(peer({ online: false }), { push: (s) => pushed.push(s), now: () => NOW });
    expect(pushed[0].agents).toEqual([]);
    expect(pushed[0].meta.version).toBe('0.1.0');
  });
});

describe('teclado', () => {
  it('setas e WASD (qualquer layout) viram a intenção; Shift corre', () => {
    expect(intentFrom(new Set(['ArrowUp', 'd']), true)).toEqual({ dx: 1, dy: -1, run: true });
    expect(intentFrom(new Set(['a', 'd']), false)).toEqual({ dx: 0, dy: 0, run: false });
    expect(moveKeyOf({ key: 'W' })).toBe('w');
    expect(moveKeyOf({ key: 'ц', code: 'KeyW' })).toBe('w');
    expect(moveKeyOf({ key: 'ArrowLeft' })).toBe('ArrowLeft');
    expect(moveKeyOf({ key: 'e' })).toBeNull();
  });
});

describe('ao vivo na visita', () => {
  it('a linha do agente mostra o que ele faz agora, a função, a personalidade e o humor (sem o conteúdo)', async () => {
    const { agentRow } = await import('./model');
    const row = agentRow({ id: 'a_1f2e3d4c', kind: 'main', provider: 'claude', status: 'working', look: 'f', name: 'Marina', parts: {}, act: 'recording', role: 'video', traits: ['cafeina', 'nao-existe' as never], mood: 33 });
    expect(row.statusText).toBe('Gravando vídeo');
    expect(row.role).toBe('Agente principal · Vídeo');
    expect(row.traits.map((t) => t.id)).toEqual(['cafeina']);
    expect(row.mood).toBe('😫 33');
  });
});
