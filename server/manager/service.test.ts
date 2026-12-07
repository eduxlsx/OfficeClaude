import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { Activity, AgentInfo } from '../../shared/types';
import { ManagerError, ManagerService, type DeliverResult } from './service';

const T0 = Date.UTC(2026, 11, 6, 12);

function prompt(id: string, detail: string, at = T0): Activity {
  return { id, at, kind: 'prompt', icon: '📨', text: `Nova tarefa: “${detail.slice(0, 20)}”`, detail };
}

const AGENTS: Record<string, Pick<AgentInfo, 'id' | 'name' | 'kind' | 'status'>> = {
  ana: { id: 'ana', name: 'Ana', kind: 'main', status: 'working' },
  sub: { id: 'sub', name: 'Bia', kind: 'sub', status: 'working' },
  off: { id: 'off', name: 'Caio', kind: 'main', status: 'offline' },
};

function svc(opts: { dataDir?: string | null; deliver?: (id: string, text: string) => DeliverResult; now?: () => number } = {}) {
  let changes = 0;
  const s = new ManagerService({
    dataDir: opts.dataDir ?? null,
    onChange: () => changes++,
    agent: (id) => AGENTS[id],
    deliver: opts.deliver,
    now: opts.now ?? (() => T0),
    rand: () => 0.25,
  });
  s.load();
  return { s, changes: () => changes };
}

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe('ManagerService', () => {
  it('perfil: começa sem configurar; a op profile configura e valida a aparência', () => {
    const { s } = svc();
    expect(s.getProfile().configured).toBe(false);
    s.apply({ op: 'profile', look: 'f', parts: { hairStyle: 'bun', skin: '#c08a5e' } });
    expect(s.getProfile()).toMatchObject({ configured: true, look: 'f', parts: { hairStyle: 'bun', skin: '#c08a5e' } });
    expect(() => s.apply({ op: 'profile', parts: { hairStyle: 'cabelo-inventado' } })).toThrow(ManagerError);
    expect(() => s.apply({ op: 'profile', look: 'x' })).toThrow(ManagerError);
  });

  it('pedido real vira e-mail para o agente, com setor pelo texto; subagente não recebe', () => {
    const { s, changes } = svc();
    const m = s.onPrompt({ id: 'ana', name: 'Ana', kind: 'main' }, prompt('p1', 'Edite o vídeo intro.mp4 e coloque legenda'));
    expect(m).toMatchObject({ source: 'prompt', sector: 'video', to: 'ana', toName: 'Ana', state: 'delivered' });
    expect(s.onPrompt({ id: 'sub', name: 'Bia', kind: 'sub' }, prompt('p2', 'qualquer coisa'))).toBeNull();
    expect(changes()).toBe(1);
    const meta = s.meta();
    expect(meta.mail.recent).toHaveLength(1);
    expect(meta.mail.unread).toBe(1);
    // o snapshot nunca leva o texto
    expect(JSON.stringify(meta)).not.toContain('legenda');
  });

  it('nova demanda sem agente fica pendente no setor; o primeiro que reclamar recebe (idempotente)', () => {
    const { s } = svc();
    const { mail } = s.apply({ op: 'send', text: 'Criar um logo novo para a marca', sector: '' });
    expect(mail).toMatchObject({ source: 'demand', sector: 'design', state: 'pending' });
    expect(mail?.to).toBeUndefined();
    expect(s.meta().mail.pending).toBe(1);
    s.apply({ op: 'claim', id: mail!.id, agentId: 'ana' });
    const again = s.apply({ op: 'claim', id: mail!.id, agentId: 'outro' });
    expect(again.mail).toMatchObject({ to: 'ana', toName: 'Ana', state: 'delivered' });
    expect(() => s.apply({ op: 'claim', id: 'mnaoexiste1', agentId: 'ana' })).toThrow(ManagerError);
  });

  it('demanda mandada de verdade ao agente não vira um segundo e-mail quando o prompt volta do transcript', () => {
    const sent: string[] = [];
    const { s } = svc({ deliver: (id, text) => (sent.push(`${id}:${text}`), { ok: true }) });
    const r = s.apply({ op: 'send', text: 'Corrigir o bug do login', sector: 'code', agentId: 'ana', deliver: true });
    expect(r.delivered).toEqual({ ok: true });
    expect(sent).toEqual(['ana:Corrigir o bug do login']);
    expect(s.onPrompt({ id: 'ana', name: 'Ana', kind: 'main' }, prompt('p1', 'Corrigir o bug do login'))).toBeNull();
    // o próximo pedido igual já é outro e-mail
    expect(s.onPrompt({ id: 'ana', name: 'Ana', kind: 'main' }, prompt('p2', 'Corrigir o bug do login'))).not.toBeNull();
    expect(s.list()).toHaveLength(2);
  });

  it('recusa demanda vazia, setor inválido e agente offline ou subagente', () => {
    const { s } = svc();
    expect(() => s.apply({ op: 'send', text: '   ' })).toThrow(ManagerError);
    expect(() => s.apply({ op: 'send', text: 'oi', sector: 'manager' })).toThrow(ManagerError);
    expect(() => s.apply({ op: 'send', text: 'oi', agentId: 'off' })).toThrow(ManagerError);
    expect(() => s.apply({ op: 'send', text: 'oi', agentId: 'sub' })).toThrow(ManagerError);
  });

  it('ler, arquivar e desarquivar; texto cortado no limite', () => {
    const { s } = svc();
    const m = s.onPrompt({ id: 'ana', name: 'Ana', kind: 'main' }, prompt('p1', 'x'.repeat(5000)))!;
    expect(m.text.length).toBe(2000);
    s.apply({ op: 'read', id: m.id });
    expect(s.list()[0].state).toBe('read');
    s.apply({ op: 'archive', id: m.id });
    expect(s.list()[0].state).toBe('archived');
    s.apply({ op: 'unarchive', id: m.id });
    expect(s.list()[0].state).toBe('read');
  });

  it('grava manager.json e mail.json (0600) e relê', () => {
    const dir = mkdtempSync(join(tmpdir(), 'oc-manager-'));
    dirs.push(dir);
    const { s } = svc({ dataDir: dir });
    const seed = s.getProfile().seed;
    s.onPrompt({ id: 'ana', name: 'Ana', kind: 'main' }, prompt('p1', 'Escrever o artigo do blog'));
    const raw = JSON.parse(readFileSync(join(dir, 'mail.json'), 'utf8'));
    expect(raw.mails).toHaveLength(1);
    if (process.platform !== 'win32') expect(statSync(join(dir, 'mail.json')).mode & 0o777).toBe(0o600);
    const { s: again } = svc({ dataDir: dir });
    expect(again.getProfile().seed).toBe(seed);
    expect(again.list()[0]).toMatchObject({ sector: 'writing', to: 'ana' });
  });
});
