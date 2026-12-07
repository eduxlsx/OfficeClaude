// Configuração do servidor a partir das variáveis de ambiente (documentadas em server/README.md).
import { existsSync, readFileSync } from 'node:fs';
import { isIP } from 'node:net';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { discoverObservedClaudeDirs } from './accounts/detect';
import { parseAllowedHosts } from './http/guard';
import { parseRemoteConfig, type RemoteConfig } from './http/remote';
import { parseMeshConfig, type MeshConfig } from './mesh/config';
import { parseGithubRepo } from './updates/checker';
import { tr } from '../shared/i18n';
import { NET_DEFAULTS, NET_LIMITS } from '../shared/network/types';

export interface ServerConfig {
  port: number;
  host: string;
  /** `--dev`: Vite em middleware mode (HMR) no mesmo servidor. */
  dev: boolean;
  /** Liga o simulador de demonstração ao iniciar. */
  demo: boolean;
  /** Rodando dentro de um container (PIDs do registro são do host: não dá para checá-los). */
  inDocker: boolean;
  home: string;
  /** Config dirs do Claude Code observados (um por conta). */
  claudeDirs: string[];
  /** Onde o OfficeClaude guarda o próprio estado (nomes persistidos). */
  dataDir: string;
  /**
   * Pasta com o uso capturado pelo statusline do Claude Code (scripts/statusline-tap.mjs):
   * OFFICECLAUDE_USAGE_DIR ou ~/.officeclaude/usage. No Docker, o docker-up monta essa pasta em /usage.
   */
  usageDir: string;
  /** Nomes extras aceitos no cabeçalho Host/Origin (OFFICECLAUDE_ALLOWED_HOSTS); localhost e IPs sempre valem. */
  allowedHosts: Set<string>;
  /**
   * Terminal (GET /api/agents/:id/terminal) ligado: só com bind local, isto é, com o OfficeClaude acessível apenas
   * pelo próprio computador (ver terminalOffReason). É a trava de tudo o que mostra ou age sobre as sessões.
   */
  terminal: boolean;
  /**
   * Mensagens pelo escritório (POST /api/messages e a caixa de entrada do plugin officeclaude-mensagens) ligadas: a
   * trava do terminal e OFFICECLAUDE_MENSAGENS sem desligar (ver messagesOffReason).
   */
  messages: boolean;
  /** Grava a linha do tempo do escritório para o timelapse (<dataDir>/timeline); OFFICECLAUDE_TIMELINE=0 desliga. */
  timeline: boolean;
  /** Nomeia cada sala com o título da sessão do agente principal, em vez do nome da pasta; OFFICECLAUDE_ROOM_TITLES=1 liga. */
  roomTitles: boolean;
  /** Raiz do projeto (onde fica o package.json); serve dist/client a partir daqui. */
  rootDir: string;
  version: string;
  /** Repositório no GitHub ("dono/nome", do campo `repository` do package.json) onde saem as versões novas. */
  repo?: string;
  /** Consulta o GitHub atrás de versão nova (server/updates/checker.ts); OFFICECLAUDE_UPDATE_CHECK=0 desliga. */
  updateCheck: boolean;
  /** Observa as sessões do Codex (sources/codex/); OFFICECLAUDE_CODEX=0 desliga. */
  codex: boolean;
  /** Observa as sessões da CLI do Grok Build (sources/grok/); OFFICECLAUDE_GROK=0 desliga. */
  grok: boolean;
  /** Servidor do OpenCode observado (sources/opencode/); ausente = desligada (sem OFFICECLAUDE_OPENCODE_URL). */
  opencode?: OpenCodeConfig;
  /** Por que a fonte do OpenCode ficou desligada com a configuração errada (vai para o log ao iniciar). */
  opencodeWarning?: string;
  /** Aceita agentes externos (POST /api/external/events, sources/external/); OFFICECLAUDE_EXTERNAL=0 desliga. */
  external: boolean;
  /** Minutos sem eventos até um agente externo sair sozinho (OFFICECLAUDE_EXTERNAL_TTL; padrão 30). */
  externalTtlMin?: number;
  /**
   * Canal paralelo de aprovação do Codex (sources/codex/appserver/service.ts: junta-se ao daemon do app-server que o
   * TUI já subiu): o Codex ligado, fora do Docker, a trava do terminal e OFFICECLAUDE_CODEX_APPSERVER sem desligar (ver
   * codexAppServerOffReason).
   */
  codexAppServer: boolean;
  /** Segunda porta, com login, para o celular na rede local (http/remote.ts); ausente = desligada. */
  remote?: RemoteConfig;
  /** Por que o acesso remoto ficou desligado quando as variáveis estão incompletas. */
  remoteWarning?: string;
  /** Rede local do OfficeClaude (server/net/): porta de rede só leitura, descoberta UDP e pares manuais. */
  network: NetworkConfig;
  /** Rede online própria (server/mesh/): porta TCP da malha (OFFICECLAUDE_MESH_PORT, 0 desliga) e o pedido ao roteador. */
  mesh: MeshConfig;
}

export interface NetworkConfig {
  /** OFFICECLAUDE_NETWORK diferente de 0: porta de rede, descoberta UDP e consulta aos pares. */
  enabled: boolean;
  /** Porta TCP da rede, bind 0.0.0.0 (OFFICECLAUDE_NETWORK_PORT, padrão 4849). */
  port: number;
  /** Porta UDP da descoberta (OFFICECLAUDE_DISCOVERY_PORT, padrão 4850); 0 = só a descoberta desligada. */
  discoveryPort: number;
  /** Pares manuais (OFFICECLAUDE_PEERS=host:porta,host:porta; porta omitida = a de rede padrão). */
  peers: NetPeerAddress[];
  /**
   * Nomes extras aceitos no Host da porta de rede (OFFICECLAUDE_NETWORK_ALLOWED_HOSTS, vírgula), em minúsculas e sem
   * porta. IPs literais e o nome desta máquina (com e sem .local) sempre valem.
   */
  allowedHosts: string[];
  /** Requisições por minuto por IP às rotas públicas da porta de rede (OFFICECLAUDE_NETWORK_RATE_LIMIT, padrão 600, mínimo 10). */
  rateLimit: number;
  /** Entradas recusadas de OFFICECLAUDE_PEERS e portas inválidas (vão para o log ao iniciar). */
  warnings: string[];
}

export interface NetPeerAddress {
  host: string;
  port: number;
}

export interface OpenCodeConfig {
  /** Origem do servidor (OFFICECLAUDE_OPENCODE_URL, sem barra no fim), ex.: http://127.0.0.1:4096. */
  url: string;
  /** Senha do basic auth (usuário `opencode`): do arquivo de OFFICECLAUDE_OPENCODE_PASSWORD_FILE ou de OFFICECLAUDE_OPENCODE_PASSWORD. */
  password?: string;
}

/**
 * A fonte do OpenCode só liga com OFFICECLAUDE_OPENCODE_URL (origem http(s), sem usuário, caminho nem parâmetros). A senha
 * vem do arquivo OFFICECLAUDE_OPENCODE_PASSWORD_FILE (preferido) ou da variável OFFICECLAUDE_OPENCODE_PASSWORD. Arquivo ilegível
 * desliga a fonte (nunca tenta sem a senha que o servidor pediu).
 */
export function parseOpenCodeConfig(env: NodeJS.ProcessEnv): { config?: OpenCodeConfig; warning?: string } {
  const raw = env.OFFICECLAUDE_OPENCODE_URL?.trim();
  if (!raw) return {};
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return { warning: tr('OFFICECLAUDE_OPENCODE_URL recusada: não é uma URL. OpenCode desligado.') };
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return { warning: tr('OFFICECLAUDE_OPENCODE_URL recusada: use http:// ou https://. OpenCode desligado.') };
  if (url.username || url.password || url.search || url.hash || (url.pathname !== '/' && url.pathname !== '')) {
    return { warning: tr('OFFICECLAUDE_OPENCODE_URL recusada: só a origem (http://127.0.0.1:4096), sem usuário, caminho nem parâmetros. OpenCode desligado.') };
  }
  const file = env.OFFICECLAUDE_OPENCODE_PASSWORD_FILE?.trim();
  let password: string | undefined;
  if (file) {
    try {
      const path = file === '~' || file.startsWith('~/') ? join(env.HOME || homedir(), file.slice(1)) : resolve(file);
      password = readFileSync(path, 'utf8').trim() || undefined;
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code ?? tr('erro de leitura');
      return { warning: tr('OFFICECLAUDE_OPENCODE_PASSWORD_FILE não pôde ser lido ({0}). OpenCode desligado.', [code]) };
    }
  } else {
    password = env.OFFICECLAUDE_OPENCODE_PASSWORD?.trim() || undefined;
  }
  return { config: { url: url.origin, ...(password ? { password } : {}) } };
}

/** OFFICECLAUDE_EXTERNAL_TTL: minutos (inteiro de 1 a 1440); inválido ou ausente = o padrão da fonte. */
export function externalTtlOf(v: string | undefined): number | undefined {
  const n = Number.parseInt(v?.trim() ?? '', 10);
  return Number.isInteger(n) && n >= 1 && n <= 1440 ? n : undefined;
}

export function isTruthy(v: string | undefined): boolean {
  return !!v && /^(1|true|yes|sim|on)$/i.test(v.trim());
}

/** Sobe a partir de `from` até achar o package.json do projeto. */
export function findRoot(from: string): string {
  let dir = from;
  for (let i = 0; i < 6; i++) {
    const pkg = join(dir, 'package.json');
    if (existsSync(pkg)) {
      try {
        const name = (JSON.parse(readFileSync(pkg, 'utf8')) as { name?: unknown }).name;
        if (name === 'officeclaude') return dir;
      } catch {
        // package.json ilegível: continua subindo
      }
    }
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return resolve(from, '..');
}

/** Versão e repositório do package.json. */
function readPackage(rootDir: string): { version: string; repo?: string } {
  try {
    const pkg = JSON.parse(readFileSync(join(rootDir, 'package.json'), 'utf8')) as { version?: unknown; repository?: unknown };
    return { version: typeof pkg.version === 'string' ? pkg.version : '0.0.0', repo: parseGithubRepo(pkg.repository) };
  } catch {
    return { version: '0.0.0' };
  }
}

export function detectDocker(env: NodeJS.ProcessEnv = process.env): boolean {
  if (env.OFFICECLAUDE_IN_DOCKER !== undefined) return isTruthy(env.OFFICECLAUDE_IN_DOCKER);
  return existsSync('/.dockerenv');
}

/**
 * Endereço de escuta que só o próprio computador alcança: 127.0.0.0/8, `::1` (com ou sem colchetes)
 * ou `localhost`. `0.0.0.0`, `::`, IPs de rede e nomes quaisquer não contam.
 */
export function isLoopbackBind(value: string | undefined): boolean {
  let v = value?.trim().toLowerCase() ?? '';
  if (v.startsWith('[') && v.endsWith(']')) v = v.slice(1, -1);
  if (v === 'localhost') return true;
  const family = isIP(v);
  if (family === 4) return v.startsWith('127.');
  if (family !== 6) return false;
  try {
    // Forma canônica (0:0:0:0:0:0:0:1 -> [::1]).
    return new URL(`http://[${v}]/`).hostname === '[::1]';
  } catch {
    return false;
  }
}

/**
 * Por que o terminal fica desligado (undefined = ligado). Os transcripts têm a conversa inteira, então ele
 * só liga quando o OfficeClaude não fica exposto além do próprio computador:
 * - Node: o OFFICECLAUDE_HOST precisa ser loopback;
 * - Docker: o processo sempre escuta em 0.0.0.0 dentro do container e quem decide a exposição é a porta
 *   publicada no host, OFFICECLAUDE_BIND (o docker-compose.yml repassa o mesmo valor ao container). Ausente
 *   ou vazia = desligado: sem ela não dá para saber se a porta está exposta.
 * OFFICECLAUDE_TERMINAL com qualquer valor que não seja "ligado" (0, false, off...) desliga; não existe forma
 * de ligar com a porta exposta.
 */
export function terminalOffReason(env: NodeJS.ProcessEnv, host: string, inDocker: boolean): string | undefined {
  const flag = env.OFFICECLAUDE_TERMINAL?.trim();
  if (flag && !isTruthy(flag)) return `OFFICECLAUDE_TERMINAL=${flag}`;
  if (inDocker) {
    const bind = env.OFFICECLAUDE_BIND?.trim();
    if (!bind) return tr('OFFICECLAUDE_BIND não chegou ao container, então a porta pode estar exposta na rede');
    return isLoopbackBind(bind) ? undefined : tr('a porta está exposta na rede: OFFICECLAUDE_BIND={0}', [bind]);
  }
  return isLoopbackBind(host) ? undefined : tr('a porta está exposta na rede: OFFICECLAUDE_HOST={0}', [host]);
}

/**
 * Por que as mensagens pelo escritório ficam desligadas (undefined = ligadas). Elas entram na sessão como se você
 * as tivesse digitado, então seguem a trava do terminal; OFFICECLAUDE_MENSAGENS com qualquer valor que não seja
 * "ligado" (0, false, off, no...) desliga só elas.
 */
export function messagesOffReason(env: NodeJS.ProcessEnv, host: string, inDocker: boolean): string | undefined {
  const flag = env.OFFICECLAUDE_MENSAGENS?.trim();
  if (flag && !isTruthy(flag)) return `OFFICECLAUDE_MENSAGENS=${flag}`;
  const terminal = terminalOffReason(env, host, inDocker);
  return terminal ? tr('mesma trava do terminal: {0}', [terminal]) : undefined;
}

/**
 * Por que o canal paralelo de aprovação do Codex fica desligado (undefined = ligado). Ele responde pedidos do codex no
 * terminal, então segue a trava do terminal; no Docker o daemon (socket AF_UNIX do host) não é alcançável; OFFICECLAUDE_CODEX
 * ou OFFICECLAUDE_CODEX_APPSERVER com qualquer valor que não seja "ligado" (0, false, off...) desliga.
 */
export function codexAppServerOffReason(env: NodeJS.ProcessEnv, host: string, inDocker: boolean): string | undefined {
  const codex = env.OFFICECLAUDE_CODEX?.trim();
  if (codex && !isTruthy(codex)) return `OFFICECLAUDE_CODEX=${codex}`;
  const flag = env.OFFICECLAUDE_CODEX_APPSERVER?.trim();
  if (flag && !isTruthy(flag)) return `OFFICECLAUDE_CODEX_APPSERVER=${flag}`;
  if (inDocker) return tr('no Docker o daemon do Codex (no host) não é alcançável');
  const terminal = terminalOffReason(env, host, inDocker);
  return terminal ? tr('mesma trava do terminal: {0}', [terminal]) : undefined;
}

const HOSTNAME = /^(?=.{1,253}$)[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)*$/;

/** Uma entrada de OFFICECLAUDE_PEERS ("host", "host:porta", "[::1]:porta") ou undefined se inválida. */
export function parsePeerAddress(raw: string, defaultPort: number = NET_DEFAULTS.networkPort): NetPeerAddress | undefined {
  const v = raw.trim();
  if (!v) return undefined;
  let host: string;
  let portRaw: string | undefined;
  const bracket = /^\[([^\]]+)\](?::(\d+))?$/.exec(v);
  if (bracket) {
    host = bracket[1];
    portRaw = bracket[2];
    if (isIP(host) !== 6) return undefined;
  } else {
    const parts = v.split(':');
    if (parts.length > 2) {
      // IPv6 sem colchetes: só sem porta.
      if (isIP(v) !== 6) return undefined;
      host = v;
    } else {
      host = parts[0];
      portRaw = parts[1];
      if (!isIP(host) && !HOSTNAME.test(host)) return undefined;
    }
  }
  const port = portRaw === undefined ? defaultPort : Number(portRaw);
  if (!Number.isInteger(port) || port <= 0 || port >= 65536) return undefined;
  return { host: host.toLowerCase(), port };
}

/** Porta de 1 a 65535 (ou 0, se `allowZero`), com o padrão quando a variável está vazia. */
function portOf(raw: string | undefined, def: number, name: string, warnings: string[], allowZero = false): number {
  const v = raw?.trim();
  if (!v) return def;
  const n = Number(v);
  if (Number.isInteger(n) && (n > 0 || (allowZero && n === 0)) && n < 65536) return n;
  warnings.push(tr('{0} inválida ("{1}"); usando {2}', [name, v, def]));
  return def;
}

/** A rede local a partir do ambiente (OFFICECLAUDE_NETWORK, _NETWORK_PORT, _DISCOVERY_PORT, _PEERS, _NETWORK_ALLOWED_HOSTS, _NETWORK_RATE_LIMIT). */
export function parseNetworkConfig(env: NodeJS.ProcessEnv): NetworkConfig {
  const flag = env.OFFICECLAUDE_NETWORK?.trim();
  const warnings: string[] = [];
  const port = portOf(env.OFFICECLAUDE_NETWORK_PORT, NET_DEFAULTS.networkPort, 'OFFICECLAUDE_NETWORK_PORT', warnings);
  const discoveryPort = portOf(env.OFFICECLAUDE_DISCOVERY_PORT, NET_DEFAULTS.discoveryPort, 'OFFICECLAUDE_DISCOVERY_PORT', warnings, true);
  const peers: NetPeerAddress[] = [];
  const seen = new Set<string>();
  for (const item of (env.OFFICECLAUDE_PEERS ?? '').split(',')) {
    if (!item.trim()) continue;
    const a = parsePeerAddress(item);
    if (!a) {
      warnings.push(tr('OFFICECLAUDE_PEERS: "{0}" ignorado (use host:porta)', [item.trim()]));
      continue;
    }
    const key = `${a.host}:${a.port}`;
    if (seen.has(key) || peers.length >= NET_LIMITS.peers) continue;
    seen.add(key);
    peers.push(a);
  }
  const allowedHosts: string[] = [];
  for (const item of (env.OFFICECLAUDE_NETWORK_ALLOWED_HOSTS ?? '').split(',')) {
    const h = item.trim().toLowerCase().replace(/\.$/, '');
    if (!h) continue;
    if (!HOSTNAME.test(h)) {
      warnings.push(tr('OFFICECLAUDE_NETWORK_ALLOWED_HOSTS: "{0}" ignorado (use só o nome, sem porta)', [item.trim()]));
      continue;
    }
    if (!allowedHosts.includes(h) && allowedHosts.length < 64) allowedHosts.push(h);
  }
  let rateLimit: number = NET_DEFAULTS.rateLimitPerMinute;
  const rl = env.OFFICECLAUDE_NETWORK_RATE_LIMIT?.trim();
  if (rl) {
    const n = Number(rl);
    if (Number.isInteger(n) && n >= 10) rateLimit = n;
    else warnings.push(tr('{0} inválida ("{1}"); usando {2}', ['OFFICECLAUDE_NETWORK_RATE_LIMIT', rl, NET_DEFAULTS.rateLimitPerMinute]));
  }
  return { enabled: !flag || isTruthy(flag), port, discoveryPort, peers, allowedHosts, rateLimit, warnings };
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env, argv: string[] = process.argv): ServerConfig {
  const home = env.HOME || homedir();
  const inDocker = detectDocker(env);
  const port = Number.parseInt(env.OFFICECLAUDE_PORT ?? '', 10);
  const rootDir = findRoot(dirname(fileURLToPath(import.meta.url)));
  const host = env.OFFICECLAUDE_HOST?.trim() || '127.0.0.1';
  const pkg = readPackage(rootDir);
  const remote = parseRemoteConfig(env, inDocker);
  const opencode = parseOpenCodeConfig(env);
  return {
    port: Number.isFinite(port) && port > 0 && port < 65536 ? port : 4848,
    host,
    dev: argv.includes('--dev'),
    demo: isTruthy(env.OFFICECLAUDE_DEMO) || argv.includes('--demo'),
    inDocker,
    home,
    claudeDirs: discoverObservedClaudeDirs(env, home),
    dataDir: resolve(env.OFFICECLAUDE_DATA_DIR?.trim() || (inDocker ? '/data' : join(home, '.officeclaude'))),
    usageDir: resolve(env.OFFICECLAUDE_USAGE_DIR?.trim() || join(home, '.officeclaude', 'usage')),
    allowedHosts: parseAllowedHosts(env.OFFICECLAUDE_ALLOWED_HOSTS),
    terminal: terminalOffReason(env, host, inDocker) === undefined,
    messages: messagesOffReason(env, host, inDocker) === undefined,
    timeline: !env.OFFICECLAUDE_TIMELINE?.trim() || isTruthy(env.OFFICECLAUDE_TIMELINE),
    roomTitles: isTruthy(env.OFFICECLAUDE_ROOM_TITLES),
    rootDir,
    version: pkg.version,
    repo: pkg.repo,
    updateCheck: !env.OFFICECLAUDE_UPDATE_CHECK?.trim() || isTruthy(env.OFFICECLAUDE_UPDATE_CHECK),
    codex: !env.OFFICECLAUDE_CODEX?.trim() || isTruthy(env.OFFICECLAUDE_CODEX),
    grok: !env.OFFICECLAUDE_GROK?.trim() || isTruthy(env.OFFICECLAUDE_GROK),
    opencode: opencode.config,
    opencodeWarning: opencode.warning,
    external: !env.OFFICECLAUDE_EXTERNAL?.trim() || isTruthy(env.OFFICECLAUDE_EXTERNAL),
    externalTtlMin: externalTtlOf(env.OFFICECLAUDE_EXTERNAL_TTL),
    codexAppServer: codexAppServerOffReason(env, host, inDocker) === undefined,
    remote: remote.config,
    remoteWarning: remote.warning,
    network: parseNetworkConfig(env),
    mesh: parseMeshConfig(env),
  };
}
