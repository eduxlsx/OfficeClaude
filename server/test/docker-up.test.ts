// Funções puras de scripts/docker-up.ts (importar o módulo não sobe nada).
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join, posix } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { DetectedAccount } from '../accounts/detect';
import {
  accountsPayload,
  CODEX_MOUNTED_FILES,
  CODEX_MOUNTED_SUBDIRS,
  codexAccountsPayload,
  codexDisabled,
  composeUpArgs,
  envFileKeys,
  envFileValue,
  hostTimeZone,
  isPrivateGroup,
  keyNeedsGroup,
  parseArgs,
  planCodexMounts,
  planMounts,
  renderOverride,
  sanitizeCachedUsage,
  yamlString,
} from '../../scripts/docker-up';
import { tempDir } from './fixtures';

const ROOT = join(import.meta.dirname, '..', '..');

const acc = (id: string, extra: Partial<DetectedAccount> = {}): DetectedAccount => ({
  id,
  configDir: `/Users/fulano/${id}`,
  short: id === '.claude' ? 'C' : 'D',
  name: id === '.claude' ? 'Conta C' : 'Conta D',
  color: '#000000',
  ...extra,
});

/** Os caminhos do host aqui são escritos com `/`; no Windows, o join do planMounts os devolve com `\`. */
const slash = (p: string) => p.replaceAll('\\', '/');

describe('docker-up', () => {
  it('argumentos', () => {
    expect(parseArgs([])).toEqual({ down: false, build: true, help: false, mod: true });
    expect(parseArgs(['--no-build'])).toEqual({ down: false, build: false, help: false, mod: true });
    expect(parseArgs(['--no-mod'])).toMatchObject({ mod: false });
    expect(parseArgs(['--down'])).toMatchObject({ down: true });
    expect(() => parseArgs(['--xyz'])).toThrow(/opção desconhecida/);
  });

  it('monta só projects/ e sessions/ que existem', () => {
    const dirs = ['/Users/fulano/.claude', '/Users/fulano/.claude-conta2'];
    const exists = new Set(['/Users/fulano/.claude/projects', '/Users/fulano/.claude/sessions', '/Users/fulano/.claude-conta2/sessions']);
    const mounts = planMounts(dirs, [acc('.claude'), acc('.claude-conta2')], (p) => (exists.has(slash(p)) ? `/real${slash(p)}` : undefined));
    expect(mounts.map((m) => m.binds)).toEqual([
      [
        { source: '/real/Users/fulano/.claude/projects', target: '/claude/.claude/projects' },
        { source: '/real/Users/fulano/.claude/sessions', target: '/claude/.claude/sessions' },
      ],
      [{ source: '/real/Users/fulano/.claude-conta2/sessions', target: '/claude/.claude-conta2/sessions' }],
    ]);
  });

  it('cache de uso: só data e percentuais/reinícios das janelas exibidas', () => {
    expect(sanitizeCachedUsage(null)).toBeUndefined();
    expect(
      sanitizeCachedUsage({
        fetchedAtMs: 5,
        accountUuid: 'nao',
        utilization: { five_hour: { utilization: 10, resets_at: null }, seven_day: { utilization: 20, resets_at: 'x' }, extra_usage: { monthly_limit: 99 } },
      }),
    ).toEqual({ fetchedAtMs: 5, utilization: { five_hour: { utilization: 10 }, seven_day: { utilization: 20, resets_at: 'x' } } });
  });

  it('override: somente leitura, sem criar pastas no host, `$` escapado e a pasta do statusline em /usage', () => {
    const mounts = planMounts(['/Users/fu$lano/.claude'], [acc('.claude', { email: 'a@b.c', cachedUsage: { fetchedAtMs: 1, utilization: {} } })], slash);
    const yml = renderOverride(mounts, new Date('2026-10-06T00:00:00Z'), '/Users/fulano/.officeclaude/usage');
    expect(yml).toContain('source: "/Users/fu$$lano/.claude/projects"');
    expect(yml).toContain('OFFICECLAUDE_USAGE_DIR: "/usage"');
    expect(yml).toContain('source: "/Users/fulano/.officeclaude/usage"\n        target: "/usage"\n        read_only: true');
    const binds = yml.split('- type: bind').length - 1;
    expect(binds).toBe(3);
    expect(yml.match(/read_only: true/g)).toHaveLength(3);
    expect(yml.match(/create_host_path: false/g)).toHaveLength(3);
    // Payload das contas: sem cache vazio, sem campos que não existem.
    expect(accountsPayload(mounts)).toEqual([{ id: '.claude', configDir: '/Users/fulano/.claude', mountDir: '/claude/.claude', short: 'C', name: 'Conta C', color: '#000000', email: 'a@b.c' }]);
    // Sem a pasta do statusline: nada de /usage.
    expect(renderOverride(mounts)).not.toContain('/usage');
    expect(yamlString('a"b$c')).toBe('"a\\"b$$c"');
  });

  it('Codex: monta SÓ sessions/, archived_sessions/ e thread-writer-locks/ (somente leitura) e passa as contas com a pasta do host', () => {
    expect([...CODEX_MOUNTED_SUBDIRS]).toEqual(['sessions', 'archived_sessions', 'thread-writer-locks']);
    const host = '/Users/fulano/.codex';
    // Existem no host também auth.json, config.toml, history.jsonl, shell_snapshots/, logs e SQLite: nada disso entra.
    const exists = new Set([`${host}/sessions`, `${host}/thread-writer-locks`, `${host}/auth.json`, `${host}/config.toml`, `${host}/shell_snapshots`, `${host}/history.jsonl`]);
    const codexAcc: DetectedAccount = { id: '.codex', provider: 'codex', configDir: host, short: 'CX', name: 'Codex', color: '#5cc97b', plan: 'Plus' };
    const codex = planCodexMounts([host, '/Users/fulano/.codex-vazia'], [codexAcc, { ...codexAcc, id: '.codex-vazia' }], (p) => (exists.has(slash(p)) ? `/real${slash(p)}` : undefined));
    expect(codex.map((m) => m.binds)).toEqual([
      [
        { source: `/real${host}/sessions`, target: '/codex/.codex/sessions' },
        { source: `/real${host}/thread-writer-locks`, target: '/codex/.codex/thread-writer-locks' },
      ],
    ]);
    expect(codexAccountsPayload(codex)).toEqual([
      { id: '.codex', provider: 'codex', configDir: host, mountDir: '/codex/.codex', short: 'CX', name: 'Codex', color: '#5cc97b', plan: 'Plus' },
    ]);
    const claude = planMounts(['/Users/fulano/.claude'], [acc('.claude')], slash);
    const yml = renderOverride(claude, new Date(0), undefined, undefined, codex);
    expect(yml).toContain('OFFICECLAUDE_CODEX_DIRS: "/codex/.codex"');
    expect(yml).toContain(`source: "/real${host}/thread-writer-locks"\n        target: "/codex/.codex/thread-writer-locks"\n        read_only: true`);
    expect(yml.match(/read_only: true/g)).toHaveLength(4);
    for (const secret of ['auth.json', 'config.toml', 'history.jsonl', 'shell_snapshots', 'sqlite', 'logs_']) expect(yml).not.toContain(secret);
    const accounts = JSON.parse(JSON.parse(/OFFICECLAUDE_ACCOUNTS: (".*")/.exec(yml)![1]) as string) as Array<Record<string, unknown>>;
    expect(accounts.map((a) => [a.id, a.provider, a.configDir])).toEqual([
      ['.claude', undefined, '/Users/fulano/.claude'],
      ['.codex', 'codex', host],
    ]);
    // Sem Codex: nada de OFFICECLAUDE_CODEX_DIRS.
    expect(renderOverride(claude)).not.toContain('OFFICECLAUDE_CODEX_DIRS');
    expect(codexDisabled({ OFFICECLAUDE_CODEX: '0' })).toBe(true);
    expect(codexDisabled({ OFFICECLAUDE_CODEX: 'off' })).toBe(true);
    expect(codexDisabled({ OFFICECLAUDE_CODEX: '1' })).toBe(false);
    expect(codexDisabled({})).toBe(false);
  });

  it('fuso do host vai para o container como TZ', () => {
    const mounts = planMounts(['/Users/fulano/.claude'], [acc('.claude')], slash);
    expect(renderOverride(mounts, new Date(0), undefined, 'America/Sao_Paulo')).toContain('TZ: "America/Sao_Paulo"');
    expect(renderOverride(mounts)).not.toContain('TZ:');
    expect(hostTimeZone({ TZ: 'America/Sao_Paulo' })).toBe('America/Sao_Paulo');
    expect(hostTimeZone({ TZ: ':Europe/Lisbon' })).toBe('Europe/Lisbon');
    expect(hostTimeZone({ TZ: 'x"; rm -rf' })).toBeUndefined();
    expect(hostTimeZone({})).toMatch(/^[A-Za-z]/);
  });
});

describe('docker-up: subida e .env', () => {
  it('compose up: com e sem reconstruir a imagem (sem nenhuma migração de nome antigo)', () => {
    expect(composeUpArgs(true)).toEqual(['up', '-d', '--build']);
    expect(composeUpArgs(false)).toEqual(['up', '-d']);
  });

  it('.env: só os nomes das variáveis, nunca os valores', () => {
    const text = ['# OFFICECLAUDE_COMENTADA=1', 'OFFICECLAUDE_BIND=0.0.0.0', '  export OFFICECLAUDE_PORT = 4949', 'OFFICECLAUDE_DEMO=1', '', 'SEM_IGUAL', '1INVALIDA=x', 'SEGREDO=X=y' + String.fromCharCode(13)].join(String.fromCharCode(10));
    const keys = envFileKeys(text);
    expect(keys).toEqual(['OFFICECLAUDE_BIND', 'OFFICECLAUDE_PORT', 'OFFICECLAUDE_DEMO', 'SEGREDO']);
    expect(keys.join(' ')).not.toContain('0.0.0.0');
    expect(envFileKeys('')).toEqual([]);
  });
});

describe('docker-up: Codex — índice das sessões, conta sem sessions/ e OFFICECLAUDE_CODEX no .env', () => {
  const codex = (id: string): DetectedAccount => ({ id, provider: 'codex', configDir: `/Users/fulano/${id}`, short: 'CX', name: 'Codex', color: '#5cc97b' });

  it('monta também o session_index.jsonl (pedido como arquivo), depois das pastas e somente leitura', () => {
    expect([...CODEX_MOUNTED_FILES]).toEqual(['session_index.jsonl']);
    const host = '/Users/fulano/.codex';
    const exists = new Set(['sessions', 'archived_sessions', 'thread-writer-locks', 'session_index.jsonl', 'config.toml', 'history.jsonl'].map((n) => `${host}/${n}`));
    const asked: string[] = [];
    const resolve = (p: string, kind: 'dir' | 'file') => {
      asked.push(`${posix.basename(slash(p))}:${kind}`);
      return exists.has(slash(p)) ? `/real${slash(p)}` : undefined;
    };
    const mounts = planCodexMounts([host], [codex('.codex')], resolve);
    expect(asked).toEqual(['sessions:dir', 'archived_sessions:dir', 'thread-writer-locks:dir', 'session_index.jsonl:file']);
    expect(mounts.map((m) => m.binds)).toEqual([
      [
        { source: `/real${host}/sessions`, target: '/codex/.codex/sessions' },
        { source: `/real${host}/archived_sessions`, target: '/codex/.codex/archived_sessions' },
        { source: `/real${host}/thread-writer-locks`, target: '/codex/.codex/thread-writer-locks' },
        { source: `/real${host}/session_index.jsonl`, target: '/codex/.codex/session_index.jsonl' },
      ],
    ]);
    const yml = renderOverride([], new Date(0), undefined, undefined, mounts);
    expect(yml).toContain(`source: "/real${host}/session_index.jsonl"\n        target: "/codex/.codex/session_index.jsonl"\n        read_only: true`);
    expect(yml.match(/read_only: true/g)).toHaveLength(4);
    expect(yml.match(/create_host_path: false/g)).toHaveLength(4);
    // Nunca a pasta inteira da conta nem o que mais existe nela.
    expect(yml).not.toContain('target: "/codex/.codex"\n');
    for (const other of ['config.toml', 'history.jsonl']) expect(yml).not.toContain(other);
  });

  it('pasta do Codex sem sessions/ fica de fora, mesmo com locks, arquivados e índice', () => {
    const a = '/Users/fulano/.codex';
    const b = '/Users/fulano/.codex-sem-sessions';
    const exists = new Set([`${a}/sessions`, `${b}/thread-writer-locks`, `${b}/archived_sessions`, `${b}/session_index.jsonl`]);
    const mounts = planCodexMounts([a, b], [codex('.codex'), codex('.codex-sem-sessions')], (p) => (exists.has(slash(p)) ? slash(p) : undefined));
    expect(mounts.map((m) => m.account.id)).toEqual(['.codex']);
    expect(codexAccountsPayload(mounts).map((p) => p.id)).toEqual(['.codex']);
    const yml = renderOverride([], new Date(0), undefined, undefined, mounts);
    expect(yml).toContain('OFFICECLAUDE_CODEX_DIRS: "/codex/.codex"\n');
    expect(yml).not.toContain('.codex-sem-sessions');
  });

  it('no disco: o índice entra só se for arquivo comum, e as pastas só se forem pastas', () => {
    const tmp = tempDir();
    try {
      const h = join(tmp.dir, '.codex');
      mkdirSync(join(h, 'sessions', '2026', '01', '15'), { recursive: true });
      mkdirSync(join(h, 'thread-writer-locks'));
      writeFileSync(join(h, 'session_index.jsonl'), '');
      writeFileSync(join(h, 'config.toml'), '');
      // archived_sessions como arquivo (não pasta): não entra.
      writeFileSync(join(h, 'archived_sessions'), '');
      const [m] = planCodexMounts([h], [codex('.codex')]);
      expect(m.binds).toEqual([
        { source: realpathSync(join(h, 'sessions')), target: '/codex/.codex/sessions' },
        { source: realpathSync(join(h, 'thread-writer-locks')), target: '/codex/.codex/thread-writer-locks' },
        { source: realpathSync(join(h, 'session_index.jsonl')), target: '/codex/.codex/session_index.jsonl' },
      ]);
      // session_index.jsonl que é pasta também não entra.
      const h2 = join(tmp.dir, '.codex-2');
      mkdirSync(join(h2, 'sessions'), { recursive: true });
      mkdirSync(join(h2, 'session_index.jsonl'));
      expect(planCodexMounts([h2], [codex('.codex-2')]).map((x) => x.binds.map((b) => b.target))).toEqual([['/codex/.codex-2/sessions']]);
      // Sem sessions/ no disco: a conta fica de fora.
      const h3 = join(tmp.dir, '.codex-3');
      mkdirSync(join(h3, 'thread-writer-locks'), { recursive: true });
      writeFileSync(join(h3, 'session_index.jsonl'), '');
      expect(planCodexMounts([h3], [codex('.codex-3')])).toEqual([]);
    } finally {
      tmp.cleanup();
    }
  });

  it('.env: o valor de uma variável como o Compose lê (export, aspas, comentário, CRLF, BOM; a última vale)', () => {
    expect(envFileValue('OFFICECLAUDE_CODEX=0', 'OFFICECLAUDE_CODEX')).toBe('0');
    expect(envFileValue('\uFEFFOFFICECLAUDE_CODEX=0\r\nOFFICECLAUDE_DEMO=1\r\n', 'OFFICECLAUDE_CODEX')).toBe('0');
    expect(envFileValue('  export OFFICECLAUDE_CODEX = off  ', 'OFFICECLAUDE_CODEX')).toBe('off');
    expect(envFileValue('OFFICECLAUDE_CODEX="0"', 'OFFICECLAUDE_CODEX')).toBe('0');
    expect(envFileValue("OFFICECLAUDE_CODEX='0' # sem Codex", 'OFFICECLAUDE_CODEX')).toBe('0');
    expect(envFileValue('OFFICECLAUDE_CODEX="a # b"', 'OFFICECLAUDE_CODEX')).toBe('a # b');
    expect(envFileValue('OFFICECLAUDE_CODEX=0 # sem Codex', 'OFFICECLAUDE_CODEX')).toBe('0');
    // Sem um espaço logo antes do #, não é comentário (regra do Compose; tabulação não conta).
    expect(envFileValue('OFFICECLAUDE_CODEX=0#x', 'OFFICECLAUDE_CODEX')).toBe('0#x');
    expect(envFileValue('OFFICECLAUDE_CODEX=1 \t# x', 'OFFICECLAUDE_CODEX')).toBe('1 \t# x');
    // O Compose também aceita `NOME: valor`.
    expect(envFileValue('OFFICECLAUDE_CODEX: 0', 'OFFICECLAUDE_CODEX')).toBe('0');
    expect(envFileValue('OFFICECLAUDE_CODEX:off', 'OFFICECLAUDE_CODEX')).toBe('off');
    expect(envFileValue('OFFICECLAUDE_CODEX=', 'OFFICECLAUDE_CODEX')).toBe('');
    expect(envFileValue('OFFICECLAUDE_CODEX=0\nOFFICECLAUDE_CODEX=1', 'OFFICECLAUDE_CODEX')).toBe('1');
    expect(envFileValue('# OFFICECLAUDE_CODEX=0', 'OFFICECLAUDE_CODEX')).toBeUndefined();
    expect(envFileValue('OFFICECLAUDE_CODEX_DIRS=/x\nX_OFFICECLAUDE_CODEX=0', 'OFFICECLAUDE_CODEX')).toBeUndefined();
    expect(envFileValue('', 'OFFICECLAUDE_CODEX')).toBeUndefined();
  });

  it('OFFICECLAUDE_CODEX=0 só no .env também desliga o Codex; o ambiente vence o .env, como no Compose', () => {
    expect(codexDisabled({}, 'OFFICECLAUDE_CODEX=0\n')).toBe(true);
    expect(codexDisabled({}, '\uFEFFOFFICECLAUDE_DEMO=1\r\nOFFICECLAUDE_CODEX=off # sem Codex\r\n')).toBe(true);
    expect(codexDisabled({}, 'OFFICECLAUDE_CODEX: 0')).toBe(true);
    expect(codexDisabled({}, 'OFFICECLAUDE_CODEX=1 \t# x')).toBe(true);
    expect(codexDisabled({}, 'OFFICECLAUDE_CODEX=1')).toBe(false);
    expect(codexDisabled({}, 'OFFICECLAUDE_CODEX=')).toBe(false);
    expect(codexDisabled({}, '# OFFICECLAUDE_CODEX=0')).toBe(false);
    expect(codexDisabled({}, '')).toBe(false);
    expect(codexDisabled({}, undefined)).toBe(false);
    // O docker-up repassa o process.env ao Compose, e o Compose dá preferência ao ambiente sobre o .env.
    expect(codexDisabled({ OFFICECLAUDE_CODEX: '1' }, 'OFFICECLAUDE_CODEX=0')).toBe(false);
    expect(codexDisabled({ OFFICECLAUDE_CODEX: '0' }, 'OFFICECLAUDE_CODEX=1')).toBe(true);
    // Definida e vazia no ambiente também vence o .env (no Compose, o container recebe "").
    expect(codexDisabled({ OFFICECLAUDE_CODEX: '' }, 'OFFICECLAUDE_CODEX=0')).toBe(false);
  });

  it('docker-compose.yml repassa OFFICECLAUDE_CODEX (do ambiente ou do .env) ao servidor no container', () => {
    const yml = readFileSync(join(ROOT, 'docker-compose.yml'), 'utf8');
    expect(yml).toMatch(/^ {6}OFFICECLAUDE_CODEX: \$\{OFFICECLAUDE_CODEX:-\}\r?$/m);
  });
});

describe('docker-up: chave local do hook do Codex', () => {
  const codex = planCodexMounts(['/Users/fulano/.codex'], [{ id: '.codex', provider: 'codex', configDir: '/Users/fulano/.codex', short: 'CX', name: 'Codex', color: '#5cc97b' }], (p, kind) =>
    kind === 'dir' && slash(p).endsWith('/sessions') ? slash(p) : undefined,
  );

  it('monta SÓ o arquivo da chave, somente leitura e sem criar nada no host, em /keys/codex-hook.key, e passa o caminho em OFFICECLAUDE_CODEX_HOOK_KEY', () => {
    const yml = renderOverride([], new Date(0), undefined, undefined, codex, undefined, [], '/Users/fu$lano/.officeclaude/codex-hook.key');
    expect(yml).toContain('OFFICECLAUDE_CODEX_HOOK_KEY: "/keys/codex-hook.key"');
    expect(yml).toContain(
      '      - type: bind\n        source: "/Users/fu$$lano/.officeclaude/codex-hook.key"\n        target: "/keys/codex-hook.key"\n        read_only: true\n        bind:\n          create_host_path: false',
    );
    expect(yml.match(/read_only: true/g)).toHaveLength(2);
    expect(yml.match(/create_host_path: false/g)).toHaveLength(2);
    // Nunca a pasta ~/.officeclaude inteira (lá ficam nomes, uso e linha do tempo).
    expect(yml).not.toContain('source: "/Users/fu$$lano/.officeclaude"');
  });

  it('sem a chave (Codex desligado, sem contas do Codex ou falha ao criar): nada de chave no override', () => {
    for (const yml of [renderOverride([], new Date(0), undefined, undefined, codex), renderOverride([], new Date(0))]) {
      expect(yml).not.toContain('OFFICECLAUDE_CODEX_HOOK_KEY');
      expect(yml).not.toContain('codex-hook.key');
      expect(yml).not.toContain('group_add');
    }
  });

  it('com o grupo da chave: group_add com esse gid (o usuário do container lê a chave 0640); sem ele, nada', () => {
    const yml = renderOverride([], new Date(0), undefined, undefined, codex, undefined, [], '/home/fulano/.officeclaude/codex-hook.key', 1001);
    expect(yml).toContain('    group_add:\n      - "1001"\n    volumes:');
    expect(renderOverride([], new Date(0), undefined, undefined, codex, undefined, [], '/home/fulano/.officeclaude/codex-hook.key')).not.toContain('group_add');
    // O grupo só existe junto da chave.
    expect(renderOverride([], new Date(0), undefined, undefined, codex, undefined, [], undefined, 1001)).not.toContain('group_add');
  });

  it('isPrivateGroup: o grupo só serve à chave se for só do usuário (nenhum outro membro nem outro usuário com ele como primário)', () => {
    const passwd = 'root:x:0:0::/root:/bin/sh\nfulano:x:1001:1001::/home/fulano:/bin/bash\nciclano:x:1002:100::/home/ciclano:/bin/bash\n';
    const group = 'root:x:0:\nusers:x:100:fulano\nfulano:x:1001:\nequipe:x:1003:fulano,beltrano\nproprio:x:1004:fulano\n';
    expect(isPrivateGroup(1001, 1001, group, passwd)).toBe(true);
    // O próprio usuário listado como membro não conta.
    expect(isPrivateGroup(1004, 1001, group, passwd)).toBe(true);
    // users: outro usuário (ciclano) tem como primário; equipe: outro membro.
    expect(isPrivateGroup(100, 1001, group, passwd)).toBe(false);
    expect(isPrivateGroup(1003, 1001, group, passwd)).toBe(false);
    // Grupo ou usuário fora dos arquivos (LDAP, arquivos ilegíveis): na dúvida, não.
    expect(isPrivateGroup(2000, 1001, group, passwd)).toBe(false);
    expect(isPrivateGroup(1001, 1001, '', '')).toBe(false);
    expect(isPrivateGroup(1001, 1001, 'fulano:x:1001:\r\n', 'fulano:x:1001:1001::/home/fulano:/bin/bash\r\n')).toBe(true);
  });

  it('keyNeedsGroup: só no Docker Engine em Linux com o uid do host diferente do usuário do container (1000)', () => {
    expect(keyNeedsGroup('linux', 1001, false)).toBe(true);
    expect(keyNeedsGroup('linux', 0, false)).toBe(true);
    expect(keyNeedsGroup('linux', 1000, false)).toBe(false);
    // Docker Desktop: o compartilhamento de arquivos cuida do dono.
    expect(keyNeedsGroup('linux', 1001, true)).toBe(false);
    expect(keyNeedsGroup('darwin', 501, false)).toBe(false);
    expect(keyNeedsGroup('win32', undefined, false)).toBe(false);
    expect(keyNeedsGroup('linux', undefined, false)).toBe(false);
  });
});
