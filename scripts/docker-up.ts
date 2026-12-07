// Sobe (ou derruba) o OfficeClaude no Docker local. Roda no HOST, com tsx:
//
//   npm run docker:up                 # detecta as contas, gera o override, constrói e sobe
//   npm run docker:up -- --no-build   # sobe sem reconstruir a imagem
//   npm run docker:down               # derruba o container
//
// O que ele faz ao subir:
// 1. Descobre os config dirs do Claude Code no host (mesma regra do servidor: ~/.claude*,
//    CLAUDE_CONFIG_DIR ou OFFICECLAUDE_CLAUDE_DIRS; no WSL, também os do Claude Code do Windows, só para observar)
//    e lê os metadados das contas com detectAccounts.
// 2. Gera o docker-compose.override.yml montando SOMENTE <conta>/projects e <conta>/sessions,
//    somente leitura, em /claude/<conta>/... — nunca a pasta inteira da conta, onde ficam
//    credenciais e configurações — e a pasta do uso capturado pelo statusline
//    (~/.officeclaude/usage, criada se faltar) em /usage, também somente leitura. Passa
//    OFFICECLAUDE_CLAUDE_DIRS, OFFICECLAUDE_ACCOUNTS, OFFICECLAUDE_USAGE_DIR e o fuso do host (TZ) ao container.
//    Contas do Codex (~/.codex*, CODEX_HOME ou OFFICECLAUDE_CODEX_DIRS; OFFICECLAUDE_CODEX=0 no ambiente ou só no .env
//    desliga): SOMENTE sessions/, archived_sessions/, thread-writer-locks/ e o arquivo session_index.jsonl de cada
//    uma (os que existirem; a pasta sem sessions/ fica de fora), somente leitura, em /codex/<conta>/... — nunca
//    auth.json, config.toml, shell_snapshots/, history.jsonl, logs nem os SQLite. Vão em OFFICECLAUDE_CODEX_DIRS
//    e, com `provider: 'codex'` e a pasta do HOST (onde o `codex queue` roda), em OFFICECLAUDE_ACCOUNTS. Com alguma conta
//    do Codex montada, também a chave local do hook do Codex (~/.officeclaude/codex-hook.key, criada se faltar; só o
//    arquivo, somente leitura) em /keys/codex-hook.key, com o caminho em OFFICECLAUDE_CODEX_HOOK_KEY: no container, os
//    eventos do hook chegam pelo gateway e só valem com a prova dessa chave.
// 3. Roda `docker compose up -d --build`, espera o /api/health e mostra a URL. A porta de rede do OfficeClaude (4849,
//    só leitura) é publicada; a descoberta UDP (4850) NÃO atravessa o NAT do Docker Desktop: no Docker, os colegas
//    entram pela lista OFFICECLAUDE_PEERS (de lá para cá e daqui para lá). Para a descoberta automática, rode com npm start.
// 4. Atualiza o mod do OfficeClaude nas contas onde ele JÁ está instalado com outra versão (depois de
//    atualizar o OfficeClaude): relê o marketplace desta pasta e roda `claude plugin update` com o
//    CLAUDE_CONFIG_DIR de cada conta. Nunca instala sozinho; se o `claude` faltar ou falhar, é só um aviso. Numa
//    conta com o mod e sem o plugin de mensagens (que veio depois), só dá a dica de rodar o npm run mod:install.
//
// Uso de 5h/semanal ao vivo: o mod do OfficeClaude (npm run mod:install; Claude Code 2.1.287+) ou, em
// versões anteriores, o tap de statusline (npm run usage:install). Os dois gravam os números na pasta
// montada em /usage. Sem eles, vale o cache do /usage lido das contas ao subir.
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, posix, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import type { AccountInfo, SourceInfo } from '../shared/types';
import { codexDirsRefused, detectAccounts, discoverClaudeDirs, discoverObservedClaudeDirs, type DetectedAccount } from '../server/accounts/detect';
import { HOOK_KEY_FILE, loadHookKey } from '../server/codex/key';
import { detectCodexAccounts, discoverCodexDirs } from '../server/sources/codex/accounts';
import { CONTAINER_HOOK_KEY, CONTAINER_REMOTE_TLS_DIR, CONTAINER_UID, CONTAINER_USAGE_DIR, hostTimeZone, isPrivateGroup, keyNeedsGroup, planCodexMounts, planMounts, realDir, realFile, renderOverride } from './docker-up-mounts';
import { makeClaudeRunner, MIN_CLAUDE_VERSION, readPackageVersion, run as runModInstall, updateInstalledMods, type ModUpdateResult } from './mod-install';
import { tr } from '../shared/i18n';
import { readEnvValue } from '../server/remote/envfile';
import { ensureServerCert, remoteTargets, remoteTlsBase, tlsPaths } from '../server/remote/tls';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const HOME = process.env.HOME || homedir();
const STATE_DIR = join(HOME, '.officeclaude');
const OVERRIDE_FILE = join(ROOT, 'docker-compose.override.yml');
/** O .env desta pasta, que o Compose lê sozinho. */
const ENV_FILE = join(ROOT, '.env');
/** Uso capturado no host pelo mod do OfficeClaude ou pelo tap de statusline (scripts/statusline-tap.mjs). */
const USAGE_DIR = process.env.OFFICECLAUDE_USAGE_DIR?.trim() ? resolve(process.env.OFFICECLAUDE_USAGE_DIR.trim()) : join(STATE_DIR, 'usage');
const DEFAULT_PORT = 4848;
const HEALTH_TIMEOUT_MS = 120_000;

const USAGE = tr('Uso: npm run docker:up [-- opções]\n\nOpções:\n  --no-build   sobe sem reconstruir a imagem\n  --no-mod     não instala o mod do OfficeClaude nas contas do Claude Code que ainda não o têm\n  --down       derruba o container (o mesmo que npm run docker:down)\n  -h, --help   mostra esta ajuda\n\nVariáveis: OFFICECLAUDE_PORT (porta no host, padrão {0}), OFFICECLAUDE_CLAUDE_DIRS\n(config dirs separados por vírgula, se as contas não estiverem em ~/.claude*), OFFICECLAUDE_CODEX_DIRS\n(pastas do Codex, se não estiverem em ~/.codex* nem em CODEX_HOME) e OFFICECLAUDE_CODEX=0 (sem o Codex; vale também só no .env).', [DEFAULT_PORT]);

// ---------------------------------------------------------------------------------------------
// Saída no terminal
// ---------------------------------------------------------------------------------------------

const say = (msg: string) => console.log(`[docker-up] ${msg}`);
const warn = (msg: string) => console.warn(tr('[docker-up] Atenção: {0}', [msg]));

class FatalError extends Error {}

function fail(msg: string): never {
  throw new FatalError(msg);
}

function plural(n: number, one: string, many: string): string {
  return `${n} ${n === 1 ? one : many}`;
}

const USAGE_STATUS: Record<AccountInfo['usageStatus'], string> = {
  ok: tr('uso atualizado'),
  stale: tr('uso desatualizado'),
  disabled: tr('sem dados de uso'),
};

// ---------------------------------------------------------------------------------------------
// Argumentos
// ---------------------------------------------------------------------------------------------

export interface Options {
  down: boolean;
  build: boolean;
  help: boolean;
  /** Instala o mod do OfficeClaude nas contas do Claude Code que ainda não o têm (false com --no-mod). */
  mod: boolean;
}

export function parseArgs(argv: string[]): Options {
  const opts: Options = { down: false, build: true, help: false, mod: true };
  for (const arg of argv) {
    if (arg === '--down') opts.down = true;
    else if (arg === '--no-build') opts.build = false;
    else if (arg === '--no-mod') opts.mod = false;
    else if (arg === '-h' || arg === '--help') opts.help = true;
    else fail(tr('opção desconhecida: {0}\n\n{1}', [arg, USAGE]));
  }
  return opts;
}

export function hostPort(env: NodeJS.ProcessEnv): number {
  const raw = env.OFFICECLAUDE_PORT?.trim();
  if (!raw) return DEFAULT_PORT;
  const port = Number(raw);
  if (!Number.isInteger(port) || port <= 0 || port >= 65536) fail(tr('OFFICECLAUDE_PORT inválida: "{0}" (use um número de 1 a 65535).', [raw]));
  return port;
}

// ---------------------------------------------------------------------------------------------
// Plano de montagens e override do Compose (funções puras, sem efeitos colaterais)
// ---------------------------------------------------------------------------------------------

// Moram em docker-up-mounts.ts; reexportados aqui para quem importa do script (os testes).
export { accountsPayload, CODEX_MOUNTED_FILES, CODEX_MOUNTED_SUBDIRS, codexAccountsPayload, hostTimeZone, isPrivateGroup, keyNeedsGroup, planCodexMounts, planMounts, renderOverride, sanitizeCachedUsage, yamlString } from './docker-up-mounts';
export type { AccountMount, AccountPayload, BindMount } from './docker-up-mounts';

/**
 * OFFICECLAUDE_CODEX desligado (0, false, off, no): o do ambiente de quem roda o docker:up ou, se ali não estiver definido,
 * o do .env desta pasta (`envFile`, o texto dele). É a precedência do Compose, que repassa esse mesmo valor ao servidor
 * no container: um OFFICECLAUDE_CODEX=0 só no .env desliga o servidor lá dentro e também as montagens do Codex.
 */
export function codexDisabled(env: NodeJS.ProcessEnv, envFile?: string): boolean {
  const v = (env.OFFICECLAUDE_CODEX ?? envFileValue(envFile ?? '', 'OFFICECLAUDE_CODEX'))?.trim();
  return !!v && !/^(1|true|yes|sim|on)$/i.test(v);
}

/**
 * Dica do fim do docker:up sobre o mod: só aparece quando nenhuma conta tem o mod instalado (quem já instalou
 * recebe a atualização automática, ou um aviso). Sem o CLI do Claude Code, não dá para saber: fica quieto.
 */
export function modHint(mod: Pick<ModUpdateResult, 'installed' | 'unavailable'>): string[] {
  if (mod.installed || mod.unavailable) return [];
  return [
    tr('  Uso de 5h/semanal ao vivo, responder e mandar mensagens pelo escritório: npm run mod:install (uma vez; Claude Code {0}+).', [MIN_CLAUDE_VERSION]),
    tr('  Em versões anteriores do Claude Code: npm run usage:install e npm run hooks:install. Sem eles, vale o cache do /usage.'),
  ];
}

// ---------------------------------------------------------------------------------------------
// Plano da subida e leitura do .env (funções puras)
// ---------------------------------------------------------------------------------------------

/** Argumentos do `docker compose` para subir o OfficeClaude (com ou sem reconstruir a imagem). */
export function composeUpArgs(build: boolean): string[] {
  return build ? ['up', '-d', '--build'] : ['up', '-d'];
}

/** Nomes das variáveis de um .env (linhas `NOME=valor`, com ou sem `export`). Os valores ficam de fora. */
export function envFileKeys(text: string): string[] {
  const keys: string[] = [];
  for (const line of text.split(/\r?\n/)) {
    const m = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=/.exec(line);
    if (m) keys.push(m[1]);
  }
  return keys;
}

/**
 * Valor de `key` num .env, lido como o Compose lê: `NOME=valor` ou `NOME: valor`, com ou sem `export`; aspas simples ou
 * duplas em volta saem e, num valor sem aspas, um espaço seguido de `#` começa um comentário. A última linha da
 * variável vale; undefined se ela não está lá.
 */
export function envFileValue(text: string, key: string): string | undefined {
  let value: string | undefined;
  for (const line of text.split(/\r?\n/)) {
    const m = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*[=:]\s*(.*?)\s*$/.exec(line);
    if (!m || m[1] !== key) continue;
    const quoted = /^(["'])(.*?)\1/.exec(m[2]);
    value = quoted ? quoted[2] : m[2].split(' #')[0].trimEnd();
  }
  return value;
}

// ---------------------------------------------------------------------------------------------
// Estado no host (~/.officeclaude)
// ---------------------------------------------------------------------------------------------

/** O .env desta pasta ('' sem ele). */
function readEnvFile(): string {
  try {
    return readFileSync(ENV_FILE, 'utf8');
  } catch {
    return '';
  }
}

/** Cria a pasta do uso do statusline se faltar e devolve o caminho real (ou undefined, se falhar). */
function ensureUsageDir(): string | undefined {
  try {
    mkdirSync(USAGE_DIR, { recursive: true, mode: 0o700 });
    return realDir(USAGE_DIR);
  } catch (err) {
    warn(tr('não consegui criar {0} ({1}); o uso do statusline não vai aparecer no container.', [tildify(USAGE_DIR), (err as Error).message]));
    return undefined;
  }
}

/**
 * Chave local do hook do Codex no host (server/codex/key.ts: 32 bytes, criada se faltar), que o hook lê em ~/.officeclaude,
 * com modo 0600, ou 0640 com `groupRead` (keyNeedsGroup). Devolve o caminho real do arquivo, ou undefined com um aviso.
 */
function ensureHookKey(groupRead: boolean): string | undefined {
  const file = join(STATE_DIR, HOOK_KEY_FILE);
  const real = loadHookKey(STATE_DIR, { create: true, mode: groupRead ? 0o640 : 0o600 }) ? realFile(file) : undefined;
  if (!real) warn(tr('não consegui ler nem criar {0} (precisa ter 32 bytes; apague para recriar); no container, os eventos do hook do Codex vão ser recusados.', [tildify(file)]));
  return real;
}

/**
 * O grupo da chave do hook (o dela, se já existe; senão o grupo primário, que ela vai ter) é só deste usuário? Sem
 * isso, a chave não fica 0640 (outros usuários do grupo a leriam).
 */
function keyGroupIsPrivate(): boolean {
  const uid = process.getuid?.();
  let gid = process.getgid?.();
  try {
    gid = statSync(join(STATE_DIR, HOOK_KEY_FILE)).gid;
  } catch {
    // Ainda não existe: nasce com o grupo primário.
  }
  if (uid === undefined || gid === undefined) return false;
  const read = (f: string) => {
    try {
      return readFileSync(f, 'utf8');
    } catch {
      return '';
    }
  };
  return isPrivateGroup(gid, uid, read('/etc/group'), read('/etc/passwd'));
}

function tildify(p: string): string {
  return p === HOME || p.startsWith(`${HOME}/`) ? `~${p.slice(HOME.length)}` : p;
}

// ---------------------------------------------------------------------------------------------
// Docker
// ---------------------------------------------------------------------------------------------

/** Confere o Docker e o Compose; devolve se é o Docker Desktop (no Linux também pode ser o Docker Engine). */
function checkDocker(): { desktop: boolean } {
  const info = spawnSync('docker', ['info', '--format', '{{.OperatingSystem}}'], { encoding: 'utf8' });
  if (info.error) fail(tr('o comando "docker" não foi encontrado. Instale o Docker Desktop: https://www.docker.com/products/docker-desktop/'));
  if (info.status !== 0) fail(tr('o Docker não está respondendo. Abra o Docker Desktop, espere ele terminar de iniciar e tente de novo.'));
  const compose = spawnSync('docker', ['compose', 'version'], { encoding: 'utf8' });
  if (compose.status !== 0) fail(tr('o Docker Compose v2 ("docker compose") não está disponível. Atualize o Docker Desktop.'));
  return { desktop: /docker desktop/i.test(info.stdout ?? '') };
}

function compose(args: string[], port: number): void {
  // OFFICECLAUDE_PORT explícito: vale sobre um eventual .env na pasta do projeto.
  const res = spawnSync('docker', ['compose', ...args], { cwd: ROOT, stdio: 'inherit', env: { ...process.env, OFFICECLAUDE_PORT: String(port) } });
  if (res.error) fail(tr('não consegui rodar "docker compose {0}": {1}', [args.join(' '), res.error.message]));
  if (res.status !== 0) fail(tr('"docker compose {0}" falhou (código {1}).', [args.join(' '), res.status ?? res.signal]));
}

interface Health {
  ok: boolean;
  version?: string;
  demo?: boolean;
  docker?: boolean;
  sources?: SourceInfo[];
  accounts?: Array<{ id: string; usageStatus: AccountInfo['usageStatus'] }>;
}

async function fetchHealth(baseUrl: string, timeoutMs: number): Promise<Health | undefined> {
  try {
    const res = await fetch(`${baseUrl}/api/health`, { signal: AbortSignal.timeout(timeoutMs) });
    if (!res.ok) return undefined;
    const body = (await res.json()) as Health;
    return body?.ok ? body : undefined;
  } catch {
    return undefined;
  }
}

const sleep = (ms: number) => new Promise<void>((ok) => setTimeout(ok, ms));

async function waitHealthy(baseUrl: string): Promise<Health | undefined> {
  const deadline = Date.now() + HEALTH_TIMEOUT_MS;
  while (Date.now() < deadline) {
    const health = await fetchHealth(baseUrl, 3_000);
    if (health) return health;
    await sleep(1_000);
  }
  return undefined;
}

// ---------------------------------------------------------------------------------------------
// Comandos
// ---------------------------------------------------------------------------------------------

function down(port: number): void {
  checkDocker();
  say(tr('Derrubando o container…'));
  compose(['down'], port);
  say(tr('Pronto. Os nomes dos personagens continuam guardados no volume officeclaude-data.'));
}

async function up(opts: Options, port: number): Promise<void> {
  const docker = checkDocker();
  const baseUrl = `http://127.0.0.1:${port}`;
  const publicUrl = `http://localhost:${port}`;

  // Porta ocupada por um OfficeClaude fora do Docker (npm run dev / npm start)?
  const existing = await fetchHealth(baseUrl, 1_500);
  if (existing && !existing.docker) {
    fail(
      tr('já existe um OfficeClaude rodando fora do Docker em {0} (npm run dev ou npm start?).\n', [publicUrl]) +
        tr(`Pare-o antes, ou use outra porta: OFFICECLAUDE_PORT=4949 npm run docker:up`),
    );
  }

  // As do Claude Code do Windows (WSL) vêm no fim da lista: são montadas e observadas, mas o mod só é atualizado
  // nas contas deste lado (ownDirs).
  const ownDirs = discoverClaudeDirs(process.env, HOME);
  const dirs = discoverObservedClaudeDirs(process.env, HOME);
  const accounts = detectAccounts(dirs, { home: HOME, env: process.env });
  const mounts = planMounts(dirs, accounts);
  if (!mounts.length) {
    warn(
      tr('nenhuma pasta do Claude Code (com projects/ ou sessions/) foi encontrada em ~/.claude*.\n') +
        tr('  O escritório vai abrir vazio (dá para ligar o modo demonstração na interface).\n') +
        tr('  Se as contas estiverem em outro lugar: OFFICECLAUDE_CLAUDE_DIRS=/caminho/conta1,/caminho/conta2 npm run docker:up'),
    );
  }
  for (const m of mounts) {
    const subdirs = m.binds.map((b) => posix.basename(b.target)).join(' e ');
    say(tr('Conta {0} ({1}): monta {2} de {3}, somente leitura.', [m.account.short, m.account.id, subdirs, tildify(m.hostDir)]));
  }
  for (const dir of dirs) {
    if (!mounts.some((m) => m.hostDir === dir)) warn(tr('{0} não tem projects/ nem sessions/; conta ignorada.', [tildify(dir)]));
  }
  // Pasta do Codex (CODEX_HOME) listada ou achada como se fosse do Claude Code: não é montada como conta do Claude.
  // Ela entra (só as conversas e os locks) como conta do Codex, logo abaixo.
  const claudeRefused = codexDirsRefused(process.env, HOME);
  // OFFICECLAUDE_CODEX=0 no ambiente ou só no .env: nada do Codex é montado (o Compose repassa o mesmo valor ao servidor).
  const codexDirs = codexDisabled(process.env, readEnvFile()) ? [] : discoverCodexDirs(process.env, HOME);
  for (const dir of claudeRefused) if (!codexDirs.includes(dir)) warn(tr('{0} é uma pasta do Codex, não do Claude Code; conta ignorada.', [tildify(dir)]));
  const codexAccounts = detectCodexAccounts(codexDirs, {
    home: HOME,
    env: process.env,
    taken: { shorts: accounts.map((a) => a.short), colors: accounts.map((a) => a.color) },
  });
  const codexMounts = planCodexMounts(codexDirs, codexAccounts);
  for (const m of codexMounts) {
    const subdirs = m.binds.map((b) => posix.basename(b.target)).join(', ');
    say(tr('Codex {0} ({1}): monta {2} de {3}, somente leitura.', [m.account.short, m.account.id, subdirs, tildify(m.hostDir)]));
    if (!m.binds.some((b) => b.target.endsWith('/thread-writer-locks'))) {
      warn(tr('{0} ainda não tem thread-writer-locks/: no container, sessão aberta = conversa modificada nos últimos 30 min (rode o docker:up de novo depois de usar o Codex).', [tildify(m.hostDir)]));
    }
  }
  for (const dir of codexDirs) {
    if (!codexMounts.some((m) => m.hostDir === dir)) warn(tr('{0} não tem sessions/; conta do Codex ignorada.', [tildify(dir)]));
  }

  const usageDir = ensureUsageDir();
  if (usageDir) say(tr('Uso ao vivo (mod ou tap de statusline): monta {0} em {1}, somente leitura.', [tildify(USAGE_DIR), CONTAINER_USAGE_DIR]));
  // Só com alguma conta do Codex montada (OFFICECLAUDE_CODEX=0 não monta nada do Codex).
  const needsGroup = codexMounts.length > 0 && keyNeedsGroup(process.platform, process.getuid?.(), docker.desktop);
  const groupRead = needsGroup && keyGroupIsPrivate();
  if (needsGroup && !groupRead) {
    warn(tr('o grupo da chave do hook do Codex não é só seu: a chave fica 0600 e o usuário do container (uid {0}) não a lê, então os eventos do hook vão ser recusados. Rode o docker:up com um usuário de uid {0} ou com um grupo primário só seu.', [CONTAINER_UID]));
  }
  const hookKey = codexMounts.length ? ensureHookKey(groupRead) : undefined;
  if (hookKey) say(tr('Chave do hook do Codex: monta {0} em {1}, somente leitura.', [tildify(join(STATE_DIR, HOOK_KEY_FILE)), CONTAINER_HOOK_KEY]));
  const hookKeyGid = hookKey && groupRead ? statSync(hookKey).gid : undefined;
  if (hookKeyGid !== undefined) say(tr('Chave do hook do Codex com modo 0640: o usuário do container (uid {0}) é outro e a lê pelo grupo {1}.', [CONTAINER_UID, hookKeyGid]));
  const remoteTlsDir = prepareRemoteTls();
  const remotePorts = remoteTlsDir || remoteInsecure() ? remotePortsToPublish() : [];
  const tmp = `${OVERRIDE_FILE}.tmp`;
  writeFileSync(tmp, renderOverride(mounts, new Date(), usageDir, hostTimeZone(), codexMounts, remoteTlsDir, remotePorts, hookKey, hookKeyGid), { mode: 0o600 });
  chmodSync(tmp, 0o600);
  renameSync(tmp, OVERRIDE_FILE);
  say(tr('docker-compose.override.yml gerado.'));

  say(opts.build ? tr('Construindo a imagem e subindo o container…') : tr('Subindo o container (sem reconstruir a imagem)…'));
  compose(composeUpArgs(opts.build), port);

  say(tr('Aguardando o OfficeClaude responder em {0}…', [publicUrl]));
  const health = await waitHealthy(baseUrl);
  if (!health) fail(tr('o OfficeClaude não respondeu em {0} s. Veja o que aconteceu com: npm run docker:logs', [HEALTH_TIMEOUT_MS / 1000]));

  console.log('');
  say(tr('OfficeClaude{0} no ar: {1}', [health.version ? ` ${health.version}` : '', publicUrl]));
  for (const acc of accounts) {
    const src = health.sources?.find((s) => s.label === acc.id);
    if (!src) continue;
    const usage = health.accounts?.find((a) => a.id === acc.id)?.usageStatus;
    const state = src.ok ? plural(src.sessions, tr('sessão aberta'), tr('sessões abertas')) : tr('erro ao ler ({0})', [src.error ?? tr('desconhecido')]);
    say(`  ${acc.name} (${acc.id}): ${state}${usage ? ` · ${USAGE_STATUS[usage]}` : ''}`);
  }
  for (const m of codexMounts) {
    const src = health.sources?.find((s) => s.label === m.account.id && s.provider === 'codex');
    if (!src) continue;
    const usage = health.accounts?.find((a) => a.id === m.account.id)?.usageStatus;
    const state = src.ok ? plural(src.sessions, tr('sessão aberta'), tr('sessões abertas')) : tr('erro ao ler ({0})', [src.error ?? tr('desconhecido')]);
    say(tr('  Codex {0} ({1}): {2}{3}', [m.account.short, m.account.id, state, usage ? ` · ${USAGE_STATUS[usage]}` : '']));
  }
  // O mod só é instalado/atualizado nas contas deste lado; as do Windows vistas pelo WSL são só observadas.
  const mod = updateMods(ownDirs, accounts);
  if (opts.mod && mod.missing.length) await installMods(mod.missing);
  else for (const line of modHint(mod)) say(line);
  say(tr('  Rede do OfficeClaude: porta {0} publicada (só leitura). No Docker a descoberta automática (UDP) não funciona: use OFFICECLAUDE_PEERS no .env.', [4849]));
  say(tr('  Logs: npm run docker:logs · Parar: npm run docker:down'));
}

/**
 * Acesso remoto ligado no .env (npm run remote:setup): confere o certificado do servidor e o refaz quando o IP do Wi-Fi
 * mudou ou ele está perto de vencer (a CA continua a mesma, então o celular segue confiando). Devolve a pasta a montar.
 */
function prepareRemoteTls(): string | undefined {
  let env = '';
  try {
    env = readFileSync(ENV_FILE, 'utf8');
  } catch {
    return undefined;
  }
  if (!readEnvValue(env, 'OFFICECLAUDE_REMOTE_USER')) return undefined;
  const paths = tlsPaths(remoteTlsBase(HOME));
  if (!statOk(paths.caCert)) {
    warn(tr('acesso remoto configurado, mas sem a CA local: rode npm run remote:setup.'));
    return undefined;
  }
  try {
    const targets = remoteTargets({ name: readEnvValue(env, 'OFFICECLAUDE_REMOTE_NAME'), domain: readEnvValue(env, 'OFFICECLAUDE_REMOTE_DOMAIN') });
    const r = ensureServerCert(paths, targets);
    if (r.issued) say(tr('Acesso remoto: certificado do servidor renovado ({0}).', [r.reason]));
    say(tr('Acesso remoto: monta {0} em {1}, somente leitura.', [tildify(paths.serverDir), CONTAINER_REMOTE_TLS_DIR]));
    return paths.serverDir;
  } catch (err) {
    warn(tr('acesso remoto: não consegui conferir o certificado ({0}).', [(err as Error).message]));
    return statOk(paths.serverCert) ? paths.serverDir : undefined;
  }
}

/**
 * Portas do acesso pelo celular, só com ele configurado (OFFICECLAUDE_REMOTE_USER no .env): a remota (OFFICECLAUDE_REMOTE_PORT,
 * padrão 4851) e, se houver, OFFICECLAUDE_REMOTE_HTTP_PORT (o setup grava 80 quando a remota é a 443), que cai na mesma
 * porta do container e responde HTTP com 308 para https:// — quem digita só "meuclaude.local" cai no HTTPS. Sem o
 * setup, nada é publicado além da 4848.
 */
export function remotePortsFrom(env: string): string[] {
  if (!readEnvValue(env, 'OFFICECLAUDE_REMOTE_USER')) return [];
  const bind = readEnvValue(env, 'OFFICECLAUDE_REMOTE_BIND') || '127.0.0.1';
  const valid = (n: number) => Number.isInteger(n) && n > 0 && n < 65536;
  const raw = readEnvValue(env, 'OFFICECLAUDE_REMOTE_PORT');
  const port = raw ? Number(raw) : 4851;
  const out = valid(port) ? [`${bind}:${port}:4851`] : [];
  const http = Number(readEnvValue(env, 'OFFICECLAUDE_REMOTE_HTTP_PORT'));
  if (valid(http) && http !== port) out.push(`${bind}:${http}:4851`);
  return out;
}

function remoteInsecure(): boolean {
  try {
    const env = readFileSync(ENV_FILE, 'utf8');
    return !!readEnvValue(env, 'OFFICECLAUDE_REMOTE_USER') && /^(1|true|yes|sim|on)$/i.test(readEnvValue(env, 'OFFICECLAUDE_REMOTE_INSECURE_HTTP') ?? '');
  } catch {
    return false;
  }
}

function remotePortsToPublish(): string[] {
  try {
    const ports = remotePortsFrom(readFileSync(ENV_FILE, 'utf8'));
    for (const p of ports) say(tr('Acesso remoto: publica {0} (porta {1} do container).', [p.split(':').slice(0, 2).join(':'), 4851]));
    return ports;
  } catch {
    return [];
  }
}

function statOk(path: string): boolean {
  try {
    statSync(path);
    return true;
  } catch {
    return false;
  }
}

/** Atualiza o mod de quem já instalou (ver mod-install.ts). Nada aqui derruba o docker:up. */
/** Instala o mod (os três plugins) nas contas que ainda não o têm, pelo mesmo caminho do npm run mod:install. */
async function installMods(dirs: string[]): Promise<void> {
  say(tr('  Instalando o mod do OfficeClaude no Claude Code: uso de 5h/semanal ao vivo, responder e mandar mensagens pelo escritório (para pular: --no-mod).'));
  try {
    const opts = { command: 'install' as const, dryRun: false, permissions: true, messages: true, accounts: dirs };
    const ctx = { env: process.env, home: HOME, now: new Date(), root: ROOT, version: readPackageVersion(ROOT), claude: makeClaudeRunner(), out: (l: string) => say(`    ${l}`) };
    if ((await runModInstall(opts, ctx)) !== 0) warn(tr('o mod não ficou instalado em todas as contas; veja acima ou rode npm run mod:install.'));
  } catch (err) {
    warn(tr('não consegui instalar o mod do OfficeClaude ({0}); rode npm run mod:install.', [(err as Error).message]));
  }
}

function updateMods(dirs: string[], accounts: DetectedAccount[]): Pick<ModUpdateResult, 'installed' | 'unavailable' | 'missing'> {
  try {
    const labels = dirs.map((dir, i) => ({ dir, label: tr('Conta {0}', [accounts[i]?.short ?? tildify(dir)]) }));
    const mod = updateInstalledMods(labels, { env: process.env, home: HOME, root: ROOT, version: readPackageVersion(ROOT), claude: makeClaudeRunner() });
    for (const l of mod.lines) {
      if (l.level === 'warn') warn(l.text);
      else say(`  ${l.text}`);
    }
    return mod;
  } catch (err) {
    warn(tr('não consegui conferir o mod do OfficeClaude ({0}).', [(err as Error).message]));
    return { installed: false, unavailable: true, missing: [] };
  }
}

async function main(): Promise<void> {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    console.log(USAGE);
    return;
  }
  const port = hostPort(process.env);
  if (opts.down) down(port);
  else await up(opts, port);
}

// Executa só quando chamado direto (importar o módulo, ex. em testes, não sobe nada).
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch((err: unknown) => {
    if (err instanceof FatalError) console.error(tr('[docker-up] Erro: {0}', [err.message]));
    else console.error(tr('[docker-up] Erro inesperado:'), err);
    process.exitCode = 1;
  });
}
