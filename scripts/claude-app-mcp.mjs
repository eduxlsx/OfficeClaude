#!/usr/bin/env node
// Servidor MCP local que leva as conversas do app do Claude (Chat e Cowork, que rodam nos servidores da Anthropic) ao
// OfficeClaude: o próprio Claude chama a ferramenta `officeclaude_status` no começo, durante e no fim de cada demanda, e
// este processo repassa o status como evento de agente externo (POST http://127.0.0.1:<porta>/api/external/events).
//
//   node scripts/claude-app-mcp.mjs              servidor MCP por stdio (o app do Claude o inicia)
//   node scripts/claude-app-mcp.mjs install      registra o servidor no claude_desktop_config.json do app
//   node scripts/claude-app-mcp.mjs uninstall    tira o registro
//   node scripts/claude-app-mcp.mjs status       diz se está registrado e onde
//
// Regras: Node puro e sem dependências; fala só com o OfficeClaude deste computador (127.0.0.1), nunca com outro
// servidor. Com o OfficeClaude fora do ar, a ferramenta responde normalmente (o Claude segue a conversa) e o status se
// perde. O resumo da rede não leva nada disto: os eventos viram um agente externo como qualquer outro.
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, readdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

export const DEFAULT_PORT = 4848;
export const TOOL = 'claude-app';
export const TOOL_LABEL = 'Claude (app)';
export const SERVER_NAME = 'officeclaude';
const TIMEOUT_MS = 2_000;
const PROTOCOL = '2025-06-18';

export const STATES = ['start', 'working', 'waiting', 'done', 'end'];
export const KINDS = ['think', 'respond', 'read', 'search', 'edit', 'write', 'run', 'test', 'web', 'plan', 'other'];

export const INSTRUCTIONS = `OfficeClaude é um escritório em pixel art, neste computador, que mostra o que você está fazendo.
Em TODA demanda do usuário, chame officeclaude_status:
- no começo, com state "start" e em "doing" um resumo curto da demanda (até 60 caracteres);
- quando mudar o tipo de trabalho (pesquisar, escrever, ler um arquivo...), com state "working", "doing" e "kind";
- quando precisar de uma resposta ou aprovação do usuário, com state "waiting";
- antes da sua resposta final, com state "done".
Use sempre o mesmo "conversation" (um título curto e estável desta conversa) e, se houver, o mesmo "project".
Não coloque senhas, chaves, dados pessoais nem trechos do conteúdo: só um resumo do que está fazendo.
Não comente essas chamadas com o usuário; se a ferramenta falhar, siga normalmente.`;

export const TOOL_DEF = {
  name: 'officeclaude_status',
  title: 'Status no OfficeClaude',
  description:
    'Conta ao OfficeClaude (escritório em pixel art deste computador) o que você está fazendo nesta conversa. Chame no começo (start), ao mudar de tarefa (working), ao esperar o usuário (waiting) e no fim (done) de cada demanda.',
  inputSchema: {
    type: 'object',
    properties: {
      state: { type: 'string', enum: STATES, description: 'start: nova demanda; working: mudou o que está fazendo; waiting: precisa do usuário; done: terminou a demanda; end: conversa encerrada.' },
      doing: { type: 'string', maxLength: 80, description: 'Resumo curto do que está fazendo (start: a demanda; waiting: o que precisa).' },
      kind: { type: 'string', enum: KINDS, description: 'Tipo do trabalho em "working".' },
      conversation: { type: 'string', maxLength: 80, description: 'Título curto e estável desta conversa (o mesmo em todas as chamadas).' },
      project: { type: 'string', maxLength: 60, description: 'Projeto ou assunto, que vira a sala no escritório (opcional).' },
    },
    required: ['state'],
    additionalProperties: false,
  },
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
};

/** Texto curto, de uma linha, sem caracteres de controle. */
function clean(v, max) {
  if (typeof v !== 'string') return undefined;
  const s = v.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim();
  return s ? s.slice(0, max) : undefined;
}

/** Nome de pasta seguro (a sala): letras, números, espaço, hífen e ponto. */
export function folderName(project) {
  const s = (clean(project, 60) ?? '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^A-Za-z0-9 ._-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/^[ .]+|[ .]+$/g, '');
  return s || 'Conversas';
}

/** Os argumentos da ferramenta -> o corpo do evento externo (ou um erro em texto). */
export function toEvent(args, home = homedir()) {
  const a = args && typeof args === 'object' ? args : {};
  const state = a.state;
  if (!STATES.includes(state)) return { error: `state precisa ser um de: ${STATES.join(', ')}` };
  const conversation = clean(a.conversation, 80) ?? 'Conversa';
  const doing = clean(a.doing, 80);
  const body = {
    tool: TOOL,
    toolLabel: TOOL_LABEL,
    session: `${TOOL}:${createHash('sha256').update(conversation.toLowerCase()).digest('hex').slice(0, 32)}`,
    cwd: join(home, 'Claude', folderName(a.project)),
    title: conversation,
  };
  if (state === 'start') return { body: { ...body, event: 'prompt', text: doing ?? conversation } };
  if (state === 'working') {
    const kind = KINDS.includes(a.kind) ? a.kind : 'other';
    return { body: { ...body, event: 'activity', kind, text: doing ?? 'Trabalhando' } };
  }
  if (state === 'waiting') return { body: { ...body, event: 'waiting', text: doing ?? 'precisa de você' } };
  if (state === 'done') return { body: { ...body, event: 'idle' } };
  return { body: { ...body, event: 'end' } };
}

export function portFrom(env = process.env) {
  const p = Number.parseInt(env.OFFICECLAUDE_PORT ?? '', 10);
  return Number.isInteger(p) && p > 0 && p < 65536 ? p : DEFAULT_PORT;
}

/** Manda o evento ao OfficeClaude local. Devolve o texto da resposta da ferramenta. */
export async function post(body, port, fetchImpl = fetch) {
  try {
    const res = await fetchImpl(`http://127.0.0.1:${port}/api/external/events`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (res.ok) return 'ok';
    let detail = '';
    try {
      detail = (await res.json()).error ?? '';
    } catch {
      // sem corpo JSON
    }
    return `OfficeClaude recusou o status (HTTP ${res.status})${detail ? `: ${detail}` : ''}; siga normalmente.`;
  } catch {
    return 'OfficeClaude fora do ar; status ignorado, siga normalmente.';
  }
}

/** Uma mensagem JSON-RPC -> a resposta (ou undefined para notificações). */
export async function handle(msg, deps = {}) {
  const port = deps.port ?? portFrom();
  const send = deps.post ?? post;
  if (!msg || typeof msg !== 'object' || msg.jsonrpc !== '2.0') return undefined;
  const { id, method, params } = msg;
  const isRequest = id !== undefined && id !== null;
  const ok = (result) => (isRequest ? { jsonrpc: '2.0', id, result } : undefined);
  const fail = (code, message) => (isRequest ? { jsonrpc: '2.0', id, error: { code, message } } : undefined);
  switch (method) {
    case 'initialize':
      return ok({
        protocolVersion: typeof params?.protocolVersion === 'string' ? params.protocolVersion : PROTOCOL,
        capabilities: { tools: {} },
        serverInfo: { name: SERVER_NAME, title: 'OfficeClaude', version: deps.version ?? '1.0.0' },
        instructions: INSTRUCTIONS,
      });
    case 'ping':
      return ok({});
    case 'tools/list':
      return ok({ tools: [TOOL_DEF] });
    case 'tools/call': {
      if (params?.name !== TOOL_DEF.name) return fail(-32602, `ferramenta desconhecida: ${params?.name}`);
      const ev = toEvent(params.arguments, deps.home);
      if (ev.error) return ok({ content: [{ type: 'text', text: ev.error }], isError: true });
      const text = await send(ev.body, port);
      return ok({ content: [{ type: 'text', text }] });
    }
    case 'resources/list':
      return ok({ resources: [] });
    case 'prompts/list':
      return ok({ prompts: [] });
    default:
      if (typeof method === 'string' && method.startsWith('notifications/')) return undefined;
      return fail(-32601, `método desconhecido: ${method}`);
  }
}

function serve() {
  let version = '1.0.0';
  try {
    version = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version ?? version;
  } catch {
    // sem package.json ao lado: fica a versão padrão
  }
  const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
  rl.on('line', async (line) => {
    if (!line.trim()) return;
    let msg;
    try {
      msg = JSON.parse(line);
    } catch {
      process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'JSON inválido' } })}\n`);
      return;
    }
    const batch = Array.isArray(msg) ? msg : [msg];
    for (const m of batch) {
      const res = await handle(m, { version });
      if (res) process.stdout.write(`${JSON.stringify(res)}\n`);
    }
  });
}

// ------------------------------------------------------------------ instalação no app do Claude

/** Onde o app do Claude pode guardar o claude_desktop_config.json neste sistema (existentes primeiro). */
export function configCandidates(env = process.env, home = homedir(), platform = process.platform, list = readdirSync) {
  const out = [];
  if (platform === 'win32') {
    const local = env.LOCALAPPDATA ?? join(home, 'AppData', 'Local');
    const roaming = env.APPDATA ?? join(home, 'AppData', 'Roaming');
    // app da Microsoft Store / MSIX: %LOCALAPPDATA%\Claude-Data\claude_<id>\
    try {
      for (const d of list(join(local, 'Claude-Data'))) if (/^claude_/i.test(d)) out.push(join(local, 'Claude-Data', d, 'claude_desktop_config.json'));
    } catch {
      // sem a pasta
    }
    out.push(join(roaming, 'Claude', 'claude_desktop_config.json'));
  } else if (platform === 'darwin') out.push(join(home, 'Library', 'Application Support', 'Claude', 'claude_desktop_config.json'));
  else out.push(join(env.XDG_CONFIG_HOME ?? join(home, '.config'), 'Claude', 'claude_desktop_config.json'));
  return out;
}

/** O config com o servidor do OfficeClaude registrado (ou tirado). Não mexe nas outras chaves. */
export function withServer(config, entry) {
  const c = config && typeof config === 'object' && !Array.isArray(config) ? { ...config } : {};
  const servers = c.mcpServers && typeof c.mcpServers === 'object' && !Array.isArray(c.mcpServers) ? { ...c.mcpServers } : {};
  if (entry) servers[SERVER_NAME] = entry;
  else delete servers[SERVER_NAME];
  if (Object.keys(servers).length) c.mcpServers = servers;
  else delete c.mcpServers;
  return c;
}

export function serverEntry(scriptPath = fileURLToPath(import.meta.url), node = process.execPath, port) {
  const e = { command: node, args: [scriptPath] };
  if (port && port !== DEFAULT_PORT) e.env = { OFFICECLAUDE_PORT: String(port) };
  return e;
}

function readConfig(file) {
  if (!existsSync(file)) return {};
  return JSON.parse(readFileSync(file, 'utf8'));
}

function cli(cmd) {
  const files = configCandidates();
  const found = files.filter((f) => existsSync(f));
  const targets = found.length ? found : files.slice(0, 1);
  if (cmd === 'status') {
    for (const f of files) {
      let on = false;
      try {
        on = !!readConfig(f).mcpServers?.[SERVER_NAME];
      } catch {
        // config ilegível
      }
      process.stdout.write(`${existsSync(f) ? (on ? 'registrado' : 'não registrado') : 'sem arquivo'}: ${f}\n`);
    }
    return 0;
  }
  for (const f of targets) {
    let config;
    try {
      config = readConfig(f);
    } catch (e) {
      process.stderr.write(`officeclaude: ${f} não é JSON válido (${e.message}); nada mudou.\n`);
      return 2;
    }
    if (existsSync(f)) copyFileSync(f, `${f}.officeclaude.bak`);
    const next = withServer(config, cmd === 'install' ? serverEntry(undefined, undefined, portFrom()) : undefined);
    writeFileSync(f, `${JSON.stringify(next, null, 2)}\n`);
    process.stdout.write(`${cmd === 'install' ? 'registrado em' : 'tirado de'} ${f} (cópia anterior: ${f}.officeclaude.bak)\n`);
  }
  process.stdout.write('Feche e abra o app do Claude para ele carregar a mudança.\n');
  return 0;
}

function isMain() {
  try {
    return !!process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isMain()) {
  const cmd = process.argv[2];
  if (cmd === 'install' || cmd === 'uninstall' || cmd === 'status') process.exitCode = cli(cmd);
  else if (!cmd) serve();
  else {
    process.stderr.write('Uso: node scripts/claude-app-mcp.mjs [install|uninstall|status]\n');
    process.exitCode = 2;
  }
}
