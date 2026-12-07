// Servidor do OfficeClaude: observa as sessões abertas do Claude Code (todas as contas),
// mantém o modelo do escritório e transmite via SSE. Sem dependências de runtime.
//   npm run dev    -> tsx server/index.ts --dev (Vite em middleware mode, HMR no mesmo servidor)
//   npm run demo   -> idem, com --demo (simulador ligado, como OFFICECLAUDE_DEMO=1)
//   npm start      -> node dist/server/index.js (serve dist/client)
import { DismissedStore } from './model/dismissed';
import http from 'node:http';
import { basename, dirname, join } from 'node:path';
import { codexDirsRefused, isDefaultDir } from './accounts/detect';
import { AccountsService } from './accounts/service';
import { codexAppServerOffReason, isTruthy, loadConfig, messagesOffReason, terminalOffReason } from './config';
import { createApiHandler, readJson, sendJson } from './http/app';
import { createOfficeRoutes, OfficeService } from './office/service';
import { createManagerRoutes, ManagerService } from './manager/service';
import { MoodService } from './economy/mood';
import { LoanService } from './economy/loans';
import { BONUS, CELEBRATE_MS, MOOD_EVENTS, PARTY_COST } from '../shared/economy';
import { createRequestGuard, isLoopbackHost } from './http/guard';
import { createRemoteGate, isRemoteRequest, loadSecret, RemoteSessions, startRemoteListener, type RemoteListener } from './http/remote';
import { Hub } from './http/sse';
import { createBrandHandler } from './http/brand';
import { createStaticHandler } from './http/static';
import { TerminalStreams } from './http/terminal';
import { createTimelineHandler } from './http/timeline';
import { TIMELINE_DIR, TimelineRecorder } from './history/timeline';
import { DayStatsService } from './history/daystats';
import { errMsg, log } from './log';
import { NameStore } from './model/names';
import { Office } from './model/office';
import { RoomAliases } from './model/room-aliases';
import { createPtyRoutes } from './http/pty';
import { claudeBinFrom, isExecutableFile, loadPty, PtyManager, type ScreenFactory, type SpawnPty } from './pty/manager';
import { loadHeadlessScreen } from './pty/screen';
import { openMainAgent, SessionHistory } from './sources/history';
import { HistorySet, SourceSet } from './sources/source';
import { createPermissionRoutes } from './permissions/http';
import { NEEDS_YOU, noticePush } from './push/notices';
import { createPushRoutes } from './push/routes';
import { createPushService } from './push/service';
import { PermissionRegistry } from './permissions/registry';
import { codexAccountOf } from './codex/http';
import { HOOK_KEY_FILE, loadHookKey } from './codex/key';
import { createCodexQueueRunner, findCodexBin } from './messages/codex';
import { createMessageRoutes } from './messages/http';
import { MessageRegistry } from './messages/registry';
import { CodexAppServerService } from './sources/codex/appserver/service';
import type { CodexLive } from './sources/codex/live';
import { ClaudeWatcher } from './sources/watcher';
import { discoverCodexDirs } from './sources/codex/accounts';
import { CodexHistory } from './sources/codex/history';
import { CodexSource } from './sources/codex/source';
import { discoverGrokDirs } from './sources/grok/accounts';
import { GrokSource } from './sources/grok/source';
import { OpenCodeSource } from './sources/opencode/source';
import { ExternalSource } from './sources/external/source';
import { createBuildReader } from './build';
import { UpdateChecker } from './updates/checker';
import { tr } from '../shared/i18n';
import type { PermissionRequestInfo, PlainExplanation } from '../shared/types';
import { createCliRunner, createOpener, SpawnService } from './spawn/spawn';
import { runnableClaudeBin } from './claude-bin';
import { createClaudeRefiner } from './permissions/explain-claude';
import { AttachmentStore, attachmentsRoot, pruneAttachments, writeAttachments } from './spawn/attachments';
import { recentFolders } from './spawn/folders';
import { isDemoId } from '../shared/timeline';
import { DictationService } from './dictation/dictation';
import { createWhisperTranscriber, findWhisper } from './dictation/whisper';
import { DeliveryIndex } from './deliveries/deliveries';
import { FileFetcher } from './deliveries/fetcher';
import type { AgentInfo } from '../shared/types';
import { NetworkService } from './net/service';
import { NetTokens } from './net/tokens';
import { createProjectSizes } from './projects/sizes';
import { groupProjects } from '../shared/projects';

const config = loadConfig();
const startedAt = Date.now();

const names = new NameStore(join(config.dataDir, 'names.json'));
names.load();
// Nomes de sala escolhidos pelo usuário (botão direito > Renomear).
const roomAliases = new RoomAliases(join(config.dataDir, 'rooms.json'));
roomAliases.load();

// Office, contas e fontes de agentes se referenciam (avisos de mudança / fontes): ligação tardia.
const late: { office?: Office; agents?: SourceSet; permissions?: PermissionRegistry; messages?: MessageRegistry; codexAppServer?: CodexAppServerService; ptys?: PtyManager; ptyOff?: string } = {};
// Versão nova: consulta a release mais recente no GitHub a cada 6 h (OFFICECLAUDE_UPDATE_CHECK=0 desliga).
const updates = new UpdateChecker({
  current: config.version,
  repo: config.repo,
  enabled: config.updateCheck,
  file: join(config.dataDir, 'updates.json'),
  onChange: () => late.office?.markDirty(),
});
updates.load();
// Rede local do OfficeClaude (server/net/): identidade (nome + escritório, <dataDir>/identity.json), resumo só leitura
// na porta de rede (OFFICECLAUDE_NETWORK_PORT, 0.0.0.0), descoberta UDP e os pares com cache (<dataDir>/peers.json).
// O snapshot e os tokens são ligados mais abaixo (ligação tardia), quando o hub e o "Meu dia" existem.
const netLate: { snapshot?: () => ReturnType<Hub['current']>; tokens?: () => { day: number; week: number } } = {};
const network = new NetworkService({
  config: config.network,
  dataDir: config.dataDir,
  version: config.version,
  snapshot: () => netLate.snapshot?.() ?? { rooms: [], agents: [], accounts: [] },
  tokens: () => netLate.tokens?.() ?? { day: 0, week: 0 },
  onChange: () => late.office?.markDirty(),
  onGuest: (g) => late.office?.announce('guest', g.id, tr('{0} está visitando o seu escritório', [g.name || tr('Um colega')])),
  // Rede online própria (server/mesh/, porta TCP 4852): ponto a ponto entre os membros, sem servidor de terceiros.
  mesh: config.mesh,
});
network.load();
const accounts = new AccountsService({
  dirs: config.claudeDirs,
  home: config.home,
  env: process.env,
  usageDir: config.usageDir,
  onChange: () => late.office?.markDirty(),
});
// Escritório montável e progressão (server/office/service.ts), criado depois das estatísticas do dia.
const officeLate: { svc?: OfficeService } = {};
const managerLate: { svc?: ManagerService } = {};
const loansLate: { svc?: LoanService } = {};
const moodLate: { svc?: MoodService } = {};
const office = new Office({
  names,
  dismissed: new DismissedStore(join(config.dataDir, 'dismissed.json')),
  roomAlias: (path) => roomAliases.get(path),
  roomTitles: config.roomTitles,
  version: config.version,
  // No modo dev o Vite serve o cliente direto do código-fonte: não há build para comparar.
  build: config.dev ? undefined : createBuildReader(config.rootDir),
  startedAt,
  accounts: (sessions) => accounts.list(sessions),
  sources: () => late.agents?.sources() ?? [],
  accountName: (id) => accounts.find(id)?.detected.name,
  terminal: config.terminal,
  permissions: () => late.permissions?.snapshot() ?? new Map(),
  messages: config.messages ? () => late.messages?.reachable() ?? new Set() : undefined,
  ptys: () => (late.ptys ? { status: late.ptys.status(), list: late.ptys.list() } : { status: { enabled: false, reason: late.ptyOff ?? tr('desligado') }, list: [] }),
  updates: () => updates.status(),
  identity: () => network.identityMeta(),
  network: () => network.networkMeta(),
  layout: () => (officeLate.svc ? { office: officeLate.svc.office(), progress: officeLate.svc.info() } : undefined),
  manager: () => managerLate.svc?.meta(),
  social: () => ({ guests: network.guests(), loansPending: loansLate.svc?.pending() ?? 0 }),
  onPrompt: (agent, activity) => managerLate.svc?.onPrompt(agent, activity),
  moodOf: (id) => moodLate.svc?.moodOf(id),
  onTurnDone: (agent) => onTurnDone(agent),
});
// Fontes de agentes, uma por ferramenta (sources/source.ts): a do Claude Code e, depois dela, a do Codex (quando há
// pastas do Codex; OFFICECLAUDE_CODEX=0 desliga), com o histórico dela no HistorySet abaixo e as contas registradas por
// ela mesma (accounts.setProviderAccounts). `codex` também recebe os eventos dos hooks do Codex (CodexLive).
const claude = new ClaudeWatcher({ accounts, office, inDocker: config.inDocker });
const agents = new SourceSet([claude]);
const codexDirs = config.codex ? discoverCodexDirs(process.env, config.home) : [];
// O turno de cada thread vai ao canal paralelo (criado mais abaixo, só com ele ligado), que solta a thread de um TUI
// fechado: lido na hora de cada aviso, pela ligação tardia.
const codex = codexDirs.length
  ? new CodexSource({ accounts, office, dirs: codexDirs, env: process.env, home: config.home, onTurn: (a, t, open) => late.codexAppServer?.setTurnOpen(a, t, open) })
  : undefined;
if (codex) agents.add(codex);
// Fonte do Grok Build (CLI `grok`, sources/grok/): pastas ~/.grok* / GROK_HOME; OFFICECLAUDE_GROK=0 desliga. Sem pasta, não entra.
const grokDirs = config.grok ? discoverGrokDirs(process.env, config.home) : [];
const grok = grokDirs.length ? new GrokSource({ accounts, office, dirs: grokDirs, env: process.env, home: config.home }) : undefined;
if (grok) agents.add(grok);
// Fonte do OpenCode (sources/opencode/): desligada por padrão; liga com OFFICECLAUDE_OPENCODE_URL (ver config.ts).
const opencode = config.opencode ? new OpenCodeSource({ accounts, office, config: config.opencode }) : undefined;
if (opencode) agents.add(opencode);
// Eventos dos hooks do Codex (POST /api/codex/events, mod/officeclaude-codex/hook.mjs): vão para a fonte do Codex ao vivo
// (CodexLive); sem ela (nenhuma pasta do Codex ou OFFICECLAUDE_CODEX=0) a rota responde {ok: false}.
const codexLive: CodexLive | undefined = codex;
// Agentes externos (ferramentas sem suporte próprio): entram por POST /api/external/events;
// OFFICECLAUDE_EXTERNAL=0 desliga (a rota responde 404).
const external = config.external ? new ExternalSource({ accounts, office, ttlMin: config.externalTtlMin }) : undefined;
if (external) agents.add(external);
// Chave local do hook do Codex (codex/key.ts), só com o Codex no escritório: a prova das chamadas do hook que não vêm
// pelo loopback (no Docker, todas). Fora do Docker, ~/.officeclaude/codex-hook.key (a pasta do codex-hook.json que o hook lê),
// criada se faltar; no Docker, só lida do arquivo que o docker:up monta
// (OFFICECLAUDE_CODEX_HOOK_KEY, terminado em codex-hook.key).
function loadCodexHookKey(): Buffer | undefined {
  if (!config.inDocker) return loadHookKey(join(config.home, '.officeclaude'), { create: true });
  const file = process.env.OFFICECLAUDE_CODEX_HOOK_KEY?.trim();
  return file && basename(file) === HOOK_KEY_FILE ? loadHookKey(dirname(file)) : undefined;
}
const codexHookKey = codex ? loadCodexHookKey() : undefined;
if (codex && !codexHookKey) {
  log.warn(
    config.inDocker
      ? tr('Codex: sem a chave do hook (OFFICECLAUDE_CODEX_HOOK_KEY); os eventos do hook do Codex vão ser recusados no container. Rode o npm run docker:up de novo.')
      : tr('Codex: não consegui ler nem criar {0} (precisa ter 32 bytes; apague para recriar); as chamadas do hook do Codex só valem pelo loopback.', [join(config.home, '.officeclaude', HOOK_KEY_FILE)]),
  );
}
late.office = office;
late.agents = agents;
// Página que pode responder pelo escritório: Host local na porta local; na remota, só com permissions liberado.
const hub = new Hub(office, {
  canAnswer: (req) => (isRemoteRequest(req) ? !!config.remote?.allow.has('permissions') : isLoopbackHost(req.headers.host)),
});
// "Meu dia": amostra o escritório a cada segundo e persiste em <dataDir>/stats/ (ver history/daystats.ts).
const stats = new DayStatsService({ dir: join(config.dataDir, 'stats'), snapshot: () => hub.current() });
stats.load();
// Moedas e níveis só de trabalho real (as estatísticas acima); o nível (número real) vai no resumo da rede.
const officeSvc = new OfficeService({
  dataDir: config.dataDir,
  stats,
  onChange: () => office.markDirty(),
  people: () => {
    let mains = 0;
    let subs = 0;
    for (const a of office.list()) {
      if (a.status === 'offline' || a.status === 'done') continue;
      if (a.kind === 'main') mains++;
      else subs++;
    }
    return { mains, subs };
  },
  moodFactor: () => moodLate.svc?.factor() ?? 1,
});
officeSvc.load();
officeLate.svc = officeSvc;
network.setLevelSource(() => officeSvc.level());
// O Gestor (o boneco da pessoa) e os e-mails de demanda: só local, nada vai para a rede (server/manager/service.ts).
const managerSvc = new ManagerService({
  dataDir: config.dataDir,
  onChange: () => office.markDirty(),
  agent: (id) => office.get(id) ?? office.demoAgent(id),
  deliver: (agentId, text) => {
    const m = late.messages;
    if (!m) return { ok: false, reason: tr('mensagens desligadas') };
    try {
      const r = m.send({ agentId, text });
      if ('message' in r) return { ok: true };
      return { ok: false, reason: r.error === 'unavailable' ? r.reason : r.error === 'too-many' ? tr('mensagens demais esperando') : tr('agente não encontrado') };
    } catch (err) {
      return { ok: false, reason: errMsg(err) };
    }
  },
});
managerSvc.load();
managerLate.svc = managerSvc;
// Humor dos personagens (server/economy/mood.ts): mexe nas moedas e aparece na página e no resumo da rede (0..100).
const moodSvc = new MoodService({
  dataDir: config.dataDir,
  agents: () => office.list(),
  broke: () => officeSvc.balance() < 0,
  comfort: () => officeSvc.comfort(),
  onChange: () => office.markDirty(),
});
moodSvc.load();
moodLate.svc = moodSvc;
// Empréstimos de moedas entre colegas da rede online (server/economy/loans.ts): mensagens diretas assinadas.
const loansSvc = new LoanService({
  dataDir: config.dataDir,
  send: (to, msg) => network.sendDirect(to, 'loan', msg),
  enabled: () => network.meshJoined(),
  peers: () => network.meshPeers(),
  nameOf: (id) => network.peers.nameOf(id)?.name || undefined,
  balance: () => officeSvc.balance(),
  post: (kind, delta, ref) => officeSvc.post(kind, delta, { ref }),
  notify: (key, text) => office.announce('loan', key, text),
  onChange: () => office.markDirty(),
});
loansSvc.load();
loansLate.svc = loansSvc;
network.onDirect('loan', (from, body) => loansSvc.onMessage(from, body));
network.setLoansRoute(() => ({
  get: () => loansSvc.response(),
  post: (body) => loansSvc.apply(body),
}));
/** Fim de turno ao vivo: humor, e-mail de conclusão da demanda (com bônus) e comemoração de projeto longo. */
function onTurnDone(agent: AgentInfo): void {
  // pelas ligações tardias: o Office pode avisar antes de tudo estar de pé
  const mood = moodLate.svc;
  const offc = officeLate.svc;
  const dur = agent.activity?.kind === 'done' ? agent.activity.durationMs : undefined;
  mood?.turnDone(agent);
  const mail = managerLate.svc?.onTurnDone(agent, dur);
  if (mail) {
    offc?.post('bonus', BONUS.demandDone, { ref: 'demand' });
    mood?.bump(agent.id, MOOD_EVENTS.demandDone);
  }
  if (dur !== undefined && dur >= CELEBRATE_MS) {
    offc?.post('bonus', BONUS.celebrate, { ref: 'celebrate' });
    offc?.post('bills', -PARTY_COST, { ref: 'party', parts: { snack: PARTY_COST } });
    mood?.cheer(agent.roomId, MOOD_EVENTS.celebrate);
  }
}
// Tokens do resumo de rede: só agentes reais, hoje e últimos 7 dias (net/tokens.ts).
const netTokens = new NetTokens({ stats });
netLate.snapshot = () => hub.current();
netLate.tokens = () => netTokens.read();
// Terminal: só existe com bind local (ver terminalOffReason em config.ts).
// Cada agente com o parser da ferramenta dele (o do Claude Code por padrão).
const terminals = config.terminal
  ? new TerminalStreams({ office, transcriptPathOf: (id) => agents.transcriptPathOf(id), parserFor: (id) => agents.parserFor(id) })
  : undefined;
// Histórico do terminal (sessões recentes, abertas ou encerradas, de todas as ferramentas): mesma trava.
const history = config.terminal
  ? new HistorySet([new SessionHistory({ accounts: () => accounts.entries(), openAgentOf: (acc, sid) => openMainAgent(office.list(), acc, sid) })])
  : undefined;
if (history && codex) history.add(new CodexHistory({ accounts: () => accounts.entriesOf('codex'), openAgentOf: (acc, sid) => openMainAgent(office.list(), acc, sid) }));
// Último estado do agente de cada sessão: entregas de quem já saiu do escritório (sem agentId) mantêm nome e avatar.
// shortcut: só em memória, some ao reiniciar o servidor; persistir se isso incomodar.
const seenAgents = new Map<string, AgentInfo>();
office.onChange(() => {
  for (const a of office.list()) if (a.kind === 'main') seenAgents.set(`${a.account}:${a.sessionId}`, a);
});
// Entregas: o fim de cada pedido, lido dos transcripts do histórico (mesma trava do terminal). Os arquivos entregues
// são lidos aqui (Node, ou pasta de conta montada no Docker) ou pelo auxiliar do host.
const deliveries = history
  ? new DeliveryIndex({
      sessions: () => history.list(),
      resolve: (account, sessionId) => {
        const r = history.resolve(account, sessionId);
        return 'path' in r ? r : undefined;
      },
      isBusy: (id) => {
        const st = office.list().find((a) => a.id === id)?.status;
        return st === 'working' || st === 'waiting' || st === 'shell';
      },
      agentName: (id) => office.list().find((a) => a.id === id)?.name,
      lastSeen: (account, sessionId) => {
        const a = seenAgents.get(`${account}:${sessionId}`);
        return a && { name: a.name, appearance: { seed: a.seed, look: a.look, kind: a.kind, ...(a.parts ? { parts: a.parts } : {}) } };
      },
    })
  : undefined;
const deliveryFiles = deliveries
  ? new FileFetcher({
      direct: !config.inDocker,
      mapHostPath: (p) => {
        for (const e of accounts.entries()) {
          const host = e.detected.configDir.replace(/\/+$/, '');
          if (host && p.startsWith(`${host}/`)) return `${e.dir.replace(/\/+$/, '')}${p.slice(host.length)}`;
        }
        return undefined;
      },
    })
  : undefined;
// Linha do tempo do timelapse: grava cada snapshot novo (com throttle) em <dataDir>/timeline.
const timelineDir = join(config.dataDir, TIMELINE_DIR);
const timeline = config.timeline ? new TimelineRecorder({ dir: timelineDir }) : undefined;
if (timeline) hub.onSnapshot((snap) => timeline.ingest(snap));
// Explicação em linguagem de leigo dos pedidos (shared/explain.ts) refinada pelo Claude Code local: opt-in com
// OFFICECLAUDE_EXPLICAR=claude (usa o plano de quem roda o OfficeClaude; sem o `claude`, fica só a explicação automática).
const explicar = process.env.OFFICECLAUDE_EXPLICAR?.trim().toLowerCase();
let explainRefiner: ((info: PermissionRequestInfo, plain: PlainExplanation) => Promise<string | undefined>) | undefined;
if (explicar === 'claude') {
  const bin = runnableClaudeBin();
  if (bin) {
    explainRefiner = createClaudeRefiner({ claudeBin: bin });
    log.info(tr('Explicação dos pedidos refinada pelo Claude Code local (OFFICECLAUDE_EXPLICAR=claude): usa o seu plano, uma chamada curta por pedido.'));
  } else log.warn(tr('OFFICECLAUDE_EXPLICAR=claude, mas o executável "claude" não foi encontrado: fica só a explicação automática.'));
} else if (explicar && explicar !== '0' && explicar !== 'off' && explicar !== 'false' && explicar !== 'no') {
  log.warn(tr('OFFICECLAUDE_EXPLICAR={0} não é reconhecido (só "claude"): fica só a explicação automática.', [explicar]));
}

// Responder pelo escritório (hook PermissionRequest): age sobre as sessões, então segue a mesma trava.
const permissions = config.terminal
  ? new PermissionRegistry({
      office,
      viewers: () => hub.localSize,
      answerLater: () => !!config.remote?.allow.has('permissions'),
      // Só o Claude Code: a busca da resposta dada no terminal lê o formato do transcript dele.
      transcriptPathOf: (id) => claude.transcriptPathOf(id),
      // Pedidos do hook do Codex: a conta pela pasta CODEX_HOME que ele manda.
      codexAccount: (account, codexHome) => codexAccountOf(accounts.entriesOf('codex'), account, codexHome),
      demoDecide: (id, d) => office.decideDemoPermission(id, d),
      demoDetail: (id) => office.demoPermission(id),
      home: () => config.home,
      refine: explainRefiner,
    })
  : undefined;
late.permissions = permissions;
// Aprovação do codex no terminal pelo escritório (canal paralelo, sources/codex/appserver/service.ts): junta-se ao daemon
// do app-server que o TUI já subiu em cada conta Codex (nunca o inicia). Mesma trava do terminal, fora do Docker e
// OFFICECLAUDE_CODEX_APPSERVER=0 desliga (config.codexAppServer). O binário é procurado aqui, à parte do das mensagens (que só
// é procurado com elas ligadas).
const codexAppServerBin = codex && config.codexAppServer ? findCodexBin(process.env) : undefined;
const codexAppServer =
  permissions && codex && config.codexAppServer
    ? new CodexAppServerService({
        accounts: () => accounts.entriesOf('codex').map((e) => ({ id: e.id, home: e.detected.configDir })),
        registry: permissions,
        codexBin: codexAppServerBin,
        version: config.version,
      })
    : undefined;
late.codexAppServer = codexAppServer;
permissions?.setParallelSink(codexAppServer);
// Mensagens pelo escritório (plugin officeclaude-mensagens): entram na sessão como se você as tivesse digitado, então
// seguem a mesma trava (e OFFICECLAUDE_MENSAGENS=0 desliga só elas). Ao Codex vão por `codex queue` (messages/codex.ts):
// fora do Docker o próprio servidor roda o comando (OFFICECLAUDE_CODEX_BIN ou `codex` do PATH); no Docker, o auxiliar do
// host (npm run codex:bridge).
const codexBin = config.messages && !config.inDocker ? findCodexBin(process.env) : undefined;
// Terminal interativo e Novo agente: os dois rodam o Claude Code neste computador, então pedem a mesma liberação,
// OFFICECLAUDE_PTY=1 (aceita os mesmos valores do OFFICECLAUDE_TERMINAL).
const ptyFlag = process.env.OFFICECLAUDE_PTY?.trim();
const ptyOptIn = isTruthy(ptyFlag);
// Novo agente pelo escritório (sessão do Claude Code em segundo plano, ou a tela do app do Claude preenchida): a
// liberação acima mais a trava das mensagens. No Docker, quem roda é o auxiliar do host (npm run codex:bridge).
const spawnOn = config.messages && ptyOptIn;
const attachments = spawnOn ? new AttachmentStore() : undefined;
const spawnBin = config.inDocker ? undefined : runnableClaudeBin(process.env);
const spawn = spawnOn
  ? new SpawnService(config.inDocker ? { attachments } : { opener: createOpener(), cli: spawnBin ? createCliRunner(spawnBin) : undefined, attachments })
  : undefined;
// Ditado: no Docker quem transcreve é o auxiliar do host; no Node, o servidor, se achar o Whisper local.
const whisper = config.messages && !config.inDocker ? findWhisper() : undefined;
const dictation = config.messages
  ? new DictationService(whisper && !('missing' in whisper) ? { transcriber: createWhisperTranscriber(whisper) } : {})
  : undefined;
// Anexos das mensagens (imagens e arquivos colados ou arrastados na caixa): gravados no computador da sessão, em
// ~/.officeclaude/attachments/, e a mensagem leva os caminhos. No Node o servidor grava; no Docker, o auxiliar do host.
const messageFiles = config.messages && (!config.inDocker || deliveryFiles) ? new AttachmentStore() : undefined;
const messages = config.messages
  ? new MessageRegistry({
      office,
      attachments: messageFiles
        ? {
            store: messageFiles,
            write: config.inDocker
              ? (id, files) => deliveryFiles!.write(id, files)
              : async (id, files) => {
                  const root = attachmentsRoot();
                  pruneAttachments(root);
                  return writeAttachments(root, id, files);
                },
          }
        : undefined,
      demoAgent: (id) => office.demoAgent(id),
      demoDeliver: (id, text) => office.deliverDemoMessage(id, text),
      codex: {
        run: codexBin ? createCodexQueueRunner(codexBin) : undefined,
        homeOf: (account) => accounts.entriesOf('codex').find((e) => e.id === account)?.detected.configDir,
      },
    })
  : undefined;
late.messages = messages;

// Terminal interativo (abrir/assumir sessões e encerrar agentes): opt-in com OFFICECLAUDE_PTY=1, só com bind local, fora
// do Docker, com node-pty e o executável do claude no PATH.
const claudeBinSetting = process.env.OFFICECLAUDE_CLAUDE_BIN?.trim();
const claudeBin = claudeBinFrom();
let spawnPty: SpawnPty | null = null;
let ptyScreen: ScreenFactory | undefined;
let ptyOff: string | undefined;
if (!ptyOptIn) ptyOff = ptyFlag ? tr('desligado por OFFICECLAUDE_PTY={0}', [ptyFlag]) : tr('desligado (ligue com OFFICECLAUDE_PTY=1)');
else if (config.inDocker) ptyOff = tr('indisponível no Docker (rode com npm start)');
else if (!config.terminal) ptyOff = tr('mesma trava do terminal ({0})', [terminalOffReason(process.env, config.host, config.inDocker)]);
else if (!claudeBin) ptyOff = claudeBinSetting ? tr('OFFICECLAUDE_CLAUDE_BIN não encontrado no PATH ({0})', [claudeBinSetting]) : tr('executável "claude" não encontrado no PATH (defina OFFICECLAUDE_CLAUDE_BIN)');
else if (!isExecutableFile(claudeBin)) ptyOff = tr('o executável do Claude Code não roda: {0} (confira o OFFICECLAUDE_CLAUDE_BIN)', [claudeBin]);
else {
  const loaded = await loadPty();
  spawnPty = loaded.spawn;
  ptyOff = loaded.reason;
  if (spawnPty) {
    const screen = await loadHeadlessScreen();
    ptyScreen = screen.create ?? undefined;
    if (screen.reason) log.warn(tr('Terminal interativo sem a tela completa ({0}): ao reconectar, modos como a colagem entre colchetes podem se perder.', [screen.reason]));
  }
}
const ptys = spawnPty
  ? new PtyManager({
      spawn: spawnPty,
      claudeBin: claudeBin ?? 'claude',
      accounts: () => accounts.entries().map((a) => ({ id: a.id, dir: a.dir, isDefault: isDefaultDir(a.dir, config.home) })),
      agent: (id) => {
        const a = office.get(id);
        return a && { id: a.id, kind: a.kind, account: a.account, sessionId: a.sessionId, cwd: office.roomPath(a.roomId) };
      },
      onChange: () => office.markDirty(),
      createScreen: ptyScreen,
    })
  : undefined;
late.ptys = ptys;
late.ptyOff = ptyOff;

if (config.demo) office.setDemo(true);
// As fontes síncronas (a do Claude Code) terminam o boot aqui, antes de o hub começar a transmitir.
void agents.start();
accounts.start();
hub.start();
if (timeline) {
  timeline.start();
  timeline.ingest(hub.current());
}
permissions?.start();
codexAppServer?.start();
messages?.start();
stats.start();
officeSvc.start();
moodSvc.start();
loansSvc.start();
updates.start();
network.start();
const ticker = setInterval(() => {
  try {
    office.tick();
  } catch (err) {
    log.warnOnce(`tick:${errMsg(err)}`, tr('Falha no relógio do escritório: {0}', [errMsg(err)]));
  }
}, 250);

const projectSizes = createProjectSizes();
// Notificações push (server/push/): a identidade VAPID vem de OFFICECLAUDE_PUSH_VAPID_PRIVATE ou de
// <dataDir>/push-vapid.json, gerado na primeira vez a 600. OFFICECLAUDE_PUSH=0 devolve undefined: nenhuma rota
// /api/push/* existe e a página não mostra a seção.
const push = createPushService({ dataDir: config.dataDir, env: process.env, log: (msg) => log.info(msg) });
if (push) {
  // Único tipo do OfficeClaude: alguém precisa de você. Extensões registram os seus com push.registerType.
  push.registerType({ id: NEEDS_YOU, label: tr('Alguém precisa de você'), enabled: true, ttlS: 600, urgency: 'high' });
  // Os avisos só saem do escritório pelo commit() que o Hub drena, então é no Hub que se escuta (http/sse.ts). O
  // texto do aviso NÃO atravessa: push/notices.ts monta a notificação a partir do nome do agente e de mais nada.
  hub.onNotice((n) => {
    const text = noticePush(n, (id) => office.get(id)?.name);
    // `.catch()` obrigatório: em Node 22 uma promessa rejeitada sem tratamento mata o processo, e um aviso de nível
    // `alert` chega a cada agente que pede resposta.
    if (text) push.notify(NEEDS_YOU, text).catch((err) => log.warn(tr('Falha ao enviar notificação: {0}', [errMsg(err)])));
  });
}

const api = createApiHandler({
  renameRoom: (id, name) => {
    const path = office.roomPath(id);
    if (!path) return undefined;
    roomAliases.set(path, name);
    office.refreshRoomNames();
    return office.roomName(id);
  },
  office,
  hub,
  accounts,
  sources: () => agents.sources(),
  version: config.version,
  inDocker: config.inDocker,
  terminal: config.terminal,
  terminals,
  sessions: history,
  timeline: createTimelineHandler({ dir: timelineDir, recording: !!timeline }),
  permissions: permissions ? createPermissionRoutes(permissions) : undefined,
  messages: messages ? createMessageRoutes(messages, deliveryFiles ? (root) => deliveryFiles.list(root) : undefined, messageFiles) : undefined,
  pty: ptys ? createPtyRoutes(ptys) : undefined,
  spawn,
  attachments,
  dictation,
  deliveries,
  files: deliveryFiles,
  spawnFolders: async () => {
    const snap = hub.current();
    const last = new Map<string, number>();
    for (const a of snap.agents) last.set(a.roomId, Math.max(last.get(a.roomId) ?? 0, a.lastEventAt ?? 0));
    const rooms = snap.rooms.filter((r) => !isDemoId(r.id)).map((r) => ({ path: r.path, lastAt: last.get(r.id) ?? 0 }));
    return recentFolders(history ? await history.list().catch(() => []) : [], rooms);
  },
  codexLive,
  projects: () => {
    const snap = hub.current();
    return projectSizes(groupProjects({ rooms: snap.rooms.filter((r) => !isDemoId(r.id)), agents: [] }).map((g) => g.root));
  },
  externalLive: external,
  codexHookKey,
  stats,
  updates,
  remote: config.remote ? { is: isRemoteRequest, allows: (f) => config.remote!.allow.has(f) } : undefined,
  push: push ? createPushRoutes(push) : undefined,
  net: network.routes(),
  officeLayout: createOfficeRoutes(officeSvc, { readJson, sendJson }, () => office.dismissIdle()),
  manager: createManagerRoutes(managerSvc, { readJson, sendJson }),
});

const server = http.createServer();
let closeVite: (() => Promise<void>) | undefined;

function parseUrl(req: http.IncomingMessage): URL {
  try {
    return new URL(req.url ?? '/', 'http://localhost');
  } catch {
    return new URL('/', 'http://localhost');
  }
}

/** Quem atende o que não é /api: o Vite (dev) ou os arquivos de dist/client (produção). */
let fallback: (req: http.IncomingMessage, res: http.ServerResponse, url: URL) => void;
if (config.dev) {
  // Import dinâmico: o bundle de produção nunca carrega o Vite.
  const { createServer } = await import('vite');
  const vite = await createServer({
    configFile: join(config.rootDir, 'vite.config.ts'),
    server: { middlewareMode: true, ws: { server } },
    appType: 'spa',
  });
  closeVite = () => vite.close();
  fallback = (req, res) => vite.middlewares(req, res);
} else {
  const serveStatic = createStaticHandler(join(config.rootDir, 'dist', 'client'));
  fallback = (req, res, url) => serveStatic(req, res, url.pathname);
}

// Marca customizada (<pasta de dados>/brand/) vem antes do cliente padrão, no dev, na produção e na porta remota.
const brand = createBrandHandler(config.dataDir);

// Host/Origin/Content-Type: barra DNS rebinding e CSRF antes de qualquer rota (inclusive o Vite).
const guard = createRequestGuard({ allowedHosts: config.allowedHosts, looseLoopbackOrigin: config.dev });

server.on('request', (req, res) => {
  const url = parseUrl(req);
  try {
    if (guard(req, res)) return;
    if (!api(req, res, url) && !brand(req, res, url.pathname)) fallback(req, res, url);
  } catch (err) {
    log.warn(tr('Erro ao responder {0} {1}: {2}', [req.method, url.pathname, errMsg(err)]));
    if (!res.headersSent) sendJson(res, 500, { error: tr('erro interno') });
    else res.destroy();
  }
});

server.on('error', (err: NodeJS.ErrnoException) => {
  if (err.code === 'EADDRINUSE') log.error(tr('A porta {0} já está em uso (defina OFFICECLAUDE_PORT para usar outra).', [config.port]));
  else log.error(tr('Erro no servidor HTTP: {0}', [errMsg(err)]));
  process.exit(1);
});

/**
 * Porta remota (celular na rede local): o mesmo app, mas toda requisição passa pelo login (http/remote.ts) antes da
 * API. A porta principal segue só local; quem separa as duas é a porta em que a conexão chegou.
 */
let remoteListener: RemoteListener | undefined;
if (config.remote) {
  const remote = config.remote;
  const gate = createRemoteGate({
    config: remote,
    sessions: new RemoteSessions(loadSecret(join(config.dataDir, 'remote-secret')), remote, Date.now, join(config.dataDir, 'remote-revoked.json')),
    secure: !!remote.tls,
    trustProxy: remote.trustProxy,
    caFile: remote.tls?.caFile,
  });
  remoteListener = startRemoteListener(
    remote,
    (req, res) => {
      const url = parseUrl(req);
      try {
        if (guard(req, res)) return;
        if (gate(req, res, url)) return;
        if (!api(req, res, url) && !brand(req, res, url.pathname)) fallback(req, res, url);
      } catch (err) {
        log.warn(tr('Erro ao responder (remoto) {0} {1}: {2}', [req.method, url.pathname, errMsg(err)]));
        if (!res.headersSent) sendJson(res, 500, { error: tr('erro interno') });
        else res.destroy();
      }
    },
    log,
    config.allowedHosts,
  );
  remoteListener.server.once('listening', () => {
    const allow = [...remote.allow].join(', ') || tr('só ver');
    const where = config.inDocker ? tr('publicada pelo OFFICECLAUDE_REMOTE_BIND') : remote.host;
    const scheme = remote.tls ? 'HTTPS' : tr('HTTP SEM criptografia (OFFICECLAUDE_REMOTE_INSECURE_HTTP)');
    log.info(tr('   Acesso remoto: ligado na porta {0} ({1}), {2}, com login; libera: {3}.', [remote.port, where, scheme, allow]));
    if (remote.trustProxy.size) log.info(tr('   Acesso remoto: confia em {0} como proxy (X-Forwarded-For e X-Forwarded-Proto).', [[...remote.trustProxy].join(', ')]));
    for (const bad of remote.trustProxyInvalid) log.warn(tr('   Acesso remoto: OFFICECLAUDE_REMOTE_TRUST_PROXY ignorou "{0}" (não é um endereço IP).', [bad]));
    if (remote.allow.has('spawn') && !spawn) log.warn(tr('   Acesso remoto: "spawn" liberado, mas o Novo agente está desligado (ligue com OFFICECLAUDE_PTY=1).'));
  });
} else if (config.remoteWarning) {
  log.warn(`   ${config.remoteWarning}.`);
}

server.listen(config.port, config.host, () => {
  const host = config.host === '0.0.0.0' || config.host === '::' ? 'localhost' : config.host;
  log.info(tr('🏢 OfficeClaude {0}{1}{2} em http://{3}:{4}', [config.version, config.dev ? ' (dev)' : '', config.inDocker ? ' (docker)' : '', host, config.port]));
  const list = accounts.entries();
  if (!list.length) log.warn(tr('Nenhuma pasta do Claude Code encontrada (defina OFFICECLAUDE_CLAUDE_DIRS).'));
  for (const dir of codexDirsRefused(process.env, config.home)) {
    log.warn(tr('{0} é uma pasta do Codex, não do Claude Code: fica fora das contas do Claude Code.', [dir]));
  }
  for (const a of list) {
    const src = agents.sources().find((s) => s.label === a.id);
    const usage = accounts.usageView(a.id).status;
    log.info(tr('   Conta {0} ({1}): {2} sessão(ões) aberta(s) · uso: {3} · {4}', [a.detected.short, a.id, src?.sessions ?? 0, usage, a.dir]));
  }
  if (codex) {
    const codexAccounts = codex.accountEntries();
    const open = codex.sources().reduce((n, s) => n + s.sessions, 0);
    log.info(tr('   Codex: {0} conta(s), {1} sessão(ões) aberta(s).', [codexAccounts.length, open]));
    for (const a of codexAccounts) {
      log.info(tr('   Conta {0} do Codex ({1}): uso: {2} · {3}', [a.detected.short, a.id, accounts.usageView(a.id).status, a.detected.configDir]));
    }
    // Sem o binário, o próprio serviço já avisou no start().
    if (!codexAppServer) log.info(tr('   Aprovação do codex no terminal pelo escritório: desligada ({0}).', [codexAppServerOffReason(process.env, config.host, config.inDocker)]));
    else if (codexAppServerBin) log.info(tr('   Aprovação do codex no terminal pelo escritório: pelo daemon do app-server, quando o codex o deixar no ar ({0}).', [codexAppServerBin]));
  } else {
    log.info(tr('   Codex: {0}.', [config.codex ? tr('nenhuma pasta do Codex encontrada (defina OFFICECLAUDE_CODEX_DIRS)') : tr('desligado (OFFICECLAUDE_CODEX=0)')]));
  }
  if (grok) {
    const open = grok.sources().reduce((n, s) => n + s.sessions, 0);
    log.info(tr('   Grok Build: {0} conta(s), {1} sessão(ões) aberta(s).', [grokDirs.length, open]));
  } else {
    log.info(tr('   Grok Build: {0}.', [config.grok ? tr('nenhuma pasta do Grok Build encontrada (defina OFFICECLAUDE_GROK_DIRS)') : tr('desligado (OFFICECLAUDE_GROK=0)')]));
  }
  const oc = config.opencode;
  if (oc) log.info(tr('   OpenCode: ligado em {0} ({1}).', [oc.url, oc.password ? tr('com senha') : tr('sem senha')]));
  else if (config.opencodeWarning) log.warn(`   ${config.opencodeWarning}`);
  log.info(tr('   Agentes externos: {0}.', [external ? tr('aceitos em POST /api/external/events (scripts/agent-event.mjs)') : tr('desligados (OFFICECLAUDE_EXTERNAL=0)')]));
  if (office.isDemo()) log.info(tr('   Modo demonstração ligado (agentes simulados misturados aos reais).'));
  if (config.terminal) log.info(tr('   Terminal: ligado (acesso só local).'));
  else log.info(tr('   Terminal: desligado ({0}).', [terminalOffReason(process.env, config.host, config.inDocker)]));
  log.info(ptys ? tr('   Terminal interativo: ligado ({0}).', [claudeBin]) : tr('   Terminal interativo: {0}.', [ptyOff ?? tr('desligado')]));
  log.info(
    !spawn
      ? tr('   Novo agente: desligado ({0}).', [!ptyOptIn ? tr('ligue com OFFICECLAUDE_PTY=1') : tr('mesma trava das mensagens')])
      : config.inDocker
        ? tr('   Novo agente: ligado, pelo auxiliar do host (deixe npm run codex:bridge rodando no computador).')
        : spawnBin
          ? tr('   Novo agente: ligado ({0} --bg; pasta ainda não confiável abre no app do Claude).', [spawnBin])
          : tr('   Novo agente: ligado, só pelo app do Claude (claude não encontrado no PATH).'),
  );
  log.info(timeline ? tr('   Linha do tempo (timelapse): gravando em {0}.', [timelineDir]) : tr('   Linha do tempo (timelapse): gravação desligada (OFFICECLAUDE_TIMELINE).'));
  log.info(tr('   Responder pelo escritório: {0}.', [config.terminal ? tr('ligado (precisa do mod: npm run mod:install; ou do hook antigo: npm run hooks:install)') : tr('desligado (mesma trava do terminal)')]));
  log.info(
    config.messages
      ? tr('   Mensagens pelo escritório: ligadas (precisa do plugin officeclaude-mensagens: npm run mod:install).')
      : tr('   Mensagens pelo escritório: desligadas ({0}).', [messagesOffReason(process.env, config.host, config.inDocker)]),
  );
  if (config.messages) {
    log.info(
      codexBin
        ? tr('   Mensagens ao Codex: pelo codex queue ({0}).', [codexBin])
        : config.inDocker
          ? tr('   Mensagens ao Codex: pelo auxiliar do host (deixe npm run codex:bridge rodando no Mac).')
          : tr('   Mensagens ao Codex: sem o binário do Codex (codex no PATH ou OFFICECLAUDE_CODEX_BIN); o auxiliar npm run codex:bridge também serve.'),
    );
  }
  if (!config.network.enabled) log.info(tr('   Rede: desligada (OFFICECLAUDE_NETWORK=0).'));
  else if (!network.identity.configured()) log.info(tr('   Rede: escolha seu nome e o nome do escritório na página para aparecer para os colegas.'));
  else {
    const id = network.identity.get();
    log.info(tr('   Rede: você aparece como "{0}" ({1}).', [id.name, id.office]));
  }
  log.info(
    updates.enabled
      ? tr('   Versão nova: verificando as releases de github.com/{0} a cada 6 h.', [config.repo])
      : tr('   Versão nova: verificação desligada ({0}).', [config.repo ? 'OFFICECLAUDE_UPDATE_CHECK' : tr('package.json sem repositório no GitHub')]),
  );
});

let shuttingDown = false;
function shutdown(signal: string): void {
  if (shuttingDown) return;
  shuttingDown = true;
  log.info(tr('Encerrando ({0})…', [signal]));
  clearInterval(ticker);
  stats.stop();
  officeSvc.stop();
  moodSvc.stop();
  loansSvc.stop();
  agents.stop();
  accounts.stop();
  hub.stop();
  terminals?.stop();
  timeline?.stop();
  codexAppServer?.stop();
  permissions?.stop();
  messages?.stop();
  ptys?.stopAll();
  updates.stop();
  names.flush();
  void closeVite?.();
  remoteListener?.close();
  // A rede manda o `bye` aos colegas e grava o cache dos pares antes de sair.
  void network.stop().finally(() => server.close(() => process.exit(0)));
  setTimeout(() => process.exit(0), 1_500).unref();
}
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
// Ctrl+Break no console do Windows (no macOS e no Linux o Node só ignora o registro).
process.on('SIGBREAK', () => shutdown('SIGBREAK'));
