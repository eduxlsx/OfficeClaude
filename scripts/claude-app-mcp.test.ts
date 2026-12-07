// Servidor MCP do app do Claude (scripts/claude-app-mcp.mjs): o protocolo, o mapeamento para eventos externos e a
// edição do claude_desktop_config.json, sem rede (o POST é falso) e sem tocar no app de verdade.
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
// @ts-expect-error script .mjs sem tipos
import { configCandidates, folderName, handle, serverEntry, toEvent, TOOL_DEF, withServer } from './claude-app-mcp.mjs';

const HOME = '/home/ana';

describe('claude-app-mcp', () => {
  it('responde ao initialize com as instruções e lista a ferramenta', async () => {
    const init = await handle({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } }, { post: async () => 'ok' });
    expect(init.result.protocolVersion).toBe('2025-06-18');
    expect(init.result.capabilities.tools).toEqual({});
    expect(init.result.instructions).toContain('officeclaude_status');
    expect(await handle({ jsonrpc: '2.0', method: 'notifications/initialized' })).toBeUndefined();
    const list = await handle({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
    expect(list.result.tools).toEqual([TOOL_DEF]);
    const bad = await handle({ jsonrpc: '2.0', id: 3, method: 'nada' });
    expect(bad.error.code).toBe(-32601);
  });

  it('transforma cada estado num evento externo da mesma sessão', () => {
    const base = { conversation: 'Relatório de vendas', project: 'Financeiro' };
    const start = toEvent({ ...base, state: 'start', doing: 'Montar o relatório' }, HOME).body;
    expect(start).toMatchObject({ tool: 'claude-app', event: 'prompt', text: 'Montar o relatório', title: 'Relatório de vendas', cwd: join(HOME, 'Claude', 'Financeiro') });
    const work = toEvent({ ...base, state: 'working', kind: 'search', doing: 'Pesquisando' }, HOME).body;
    expect(work).toMatchObject({ event: 'activity', kind: 'search', session: start.session });
    expect(toEvent({ ...base, state: 'working', kind: 'hack' }, HOME).body.kind).toBe('other');
    expect(toEvent({ ...base, state: 'waiting' }, HOME).body.event).toBe('waiting');
    expect(toEvent({ ...base, state: 'done' }, HOME).body.event).toBe('idle');
    expect(toEvent({ ...base, state: 'end' }, HOME).body.event).toBe('end');
    expect(toEvent({ state: 'voar' }, HOME).error).toBeTruthy();
    // conversa diferente, sessão diferente; sem projeto, a sala "Conversas"
    const other = toEvent({ state: 'start', conversation: 'Outra' }, HOME).body;
    expect(other.session).not.toBe(start.session);
    expect(other.cwd).toBe(join(HOME, 'Claude', 'Conversas'));
  });

  it('a sala é um nome de pasta seguro', () => {
    expect(folderName('Ação/../..|x')).toBe('Acao .. .. x');
    expect(folderName('...')).toBe('Conversas');
    expect(folderName(undefined)).toBe('Conversas');
  });

  it('tools/call manda o evento e nunca quebra a conversa', async () => {
    const sent: unknown[] = [];
    const call = (args: unknown, post = async (b: unknown) => (sent.push(b), 'ok')) =>
      handle({ jsonrpc: '2.0', id: 9, method: 'tools/call', params: { name: 'officeclaude_status', arguments: args } }, { post, home: HOME, port: 4848 });
    const ok = await call({ state: 'start', doing: 'Oi', conversation: 'C' });
    expect(ok.result.content[0].text).toBe('ok');
    expect(sent).toHaveLength(1);
    const invalid = await call({ state: 'x' });
    expect(invalid.result.isError).toBe(true);
    expect(sent).toHaveLength(1);
  });

  it('registra e tira o servidor sem mexer no resto do config', () => {
    const entry = serverEntry('/repo/scripts/claude-app-mcp.mjs', '/usr/bin/node', 4848);
    expect(entry).toEqual({ command: '/usr/bin/node', args: ['/repo/scripts/claude-app-mcp.mjs'] });
    expect(serverEntry('/s.mjs', '/n', 5000).env).toEqual({ OFFICECLAUDE_PORT: '5000' });
    const cfg = { preferences: { a: 1 }, mcpServers: { outro: { command: 'x' } } };
    const on = withServer(cfg, entry);
    expect(on.mcpServers).toEqual({ outro: { command: 'x' }, officeclaude: entry });
    expect(on.preferences).toEqual({ a: 1 });
    expect(withServer(on, undefined)).toEqual(cfg);
    expect(withServer({ preferences: {} }, undefined)).toEqual({ preferences: {} });
  });

  it('acha o config do app da loja e o clássico no Windows', () => {
    const list = (dir: string) => (dir.endsWith('Claude-Data') ? ['claude_abc', 'outra'] : []);
    const c = configCandidates({ LOCALAPPDATA: '/L', APPDATA: '/R' }, '/U', 'win32', list);
    expect(c).toEqual([join('/L', 'Claude-Data', 'claude_abc', 'claude_desktop_config.json'), join('/R', 'Claude', 'claude_desktop_config.json')]);
  });
});
