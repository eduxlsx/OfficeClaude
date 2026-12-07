// CONTRATO da rede do OfficeClaude (PLANO.md, seção 4). Tipos puros, sem Node nem DOM: importados pelo servidor
// (server/net/*) e pela página (client/src/ui/network*.ts, visita a pares). Mudança aqui = mudança de contrato:
// registre no PLANO.md ("Registro de mudanças do contrato") e avise o outro dev antes.
//
// Modelo: sem servidor central. Cada instalação PUBLICA um resumo só de leitura (NetOfficeSummary) numa porta de rede
// própria e as outras PUXAM direto de cada máquina. A descoberta é por anúncio UDP na LAN (NetAnnounce) mais a lista
// manual OFFICECLAUDE_PEERS. Cada instância guarda o último resumo de cada par no próprio cache (<dataDir>/peers.json).
//
// Dados REAIS desta máquina, nunca inventados nem inflados. NUNCA saem pela rede: caminhos, nomes de pasta/sala,
// títulos de sessão, prompts, o conteúdo das atividades (só o verbo sai: digitando, gravando...), tarefas, e-mails,
// organização, configDir e ids locais de agente/sala (contêm pid, sessionId ou caminho). O nome do personagem sai como
// está agora (o sorteado ou o editado), por decisão do usuário.

import type { AppearanceParts } from '../appearance';
import type { WorkType } from '../worktype';
import type { TraitId } from '../world/traits';
import type { NetAct } from './live';

/** Versão do protocolo da rede (anúncio UDP e resumo). Sobe só com mudança incompatível. */
export const NET_PROTOCOL_VERSION = 1 as const;

/** Marca do app no anúncio UDP e no resumo: pacote sem isso é ignorado. */
export const NET_APP = 'officeclaude' as const;

/** Portas padrão (o Habblaud usa 4747/4748: nada aqui colide). */
export const NET_DEFAULTS = {
  /** Porta local da interface (OFFICECLAUDE_PORT). */
  localPort: 4848,
  /** Porta de rede só leitura, bind 0.0.0.0 (OFFICECLAUDE_NETWORK_PORT). */
  networkPort: 4849,
  /** Porta UDP da descoberta (OFFICECLAUDE_DISCOVERY_PORT). */
  discoveryPort: 4850,
  /** Porta remota com login, a do celular (OFFICECLAUDE_REMOTE_PORT). */
  remotePort: 4851,
  /** Porta TCP da rede online própria, ponto a ponto e cifrada (OFFICECLAUDE_MESH_PORT; 0 desliga). */
  meshPort: 4852,
  /** Intervalo do anúncio UDP. */
  announceMs: 10_000,
  /** Intervalo da consulta a cada par (GET /api/net/office). */
  pollMs: 15_000,
  /** Timeout de cada consulta a um par. */
  fetchTimeoutMs: 4_000,
  /** Sem resposta nem anúncio há mais que isto = offline. */
  offlineAfterMs: 45_000,
  /** Par offline há mais que isto sai do cache (peers.json). */
  forgetAfterMs: 30 * 24 * 60 * 60 * 1000,
  /** Requisições por minuto por IP às rotas públicas da porta de rede (OFFICECLAUDE_NETWORK_RATE_LIMIT). */
  rateLimitPerMinute: 600,
} as const;

/** Limites de tamanho: validar tudo que chega de um par (pode ser defeituoso ou malicioso). */
export const NET_LIMITS = {
  /** Nome da pessoa e nome do escritório: depois de NFC + trim (shared/network/identity.ts). */
  nameMin: 1,
  nameMax: 40,
  /** Datagrama UDP de anúncio. */
  announceBytes: 1024,
  /** Corpo de GET /api/net/office. */
  summaryBytes: 128 * 1024,
  floors: 64,
  agentsPerFloor: 64,
  agentsTotal: 256,
  accounts: 16,
  /** Pares guardados no cache. */
  peers: 256,
} as const;

// ---------------------------------------------------------------------------------------------------------------
// Identidade local (<dataDir>/identity.json)
// ---------------------------------------------------------------------------------------------------------------

/**
 * Identidade desta instalação, sem conta nem servidor externo. `id` = aleatório (16 hex, crypto.randomBytes(8)),
 * gerado na primeira execução e nunca mais muda (é como os pares reconhecem esta máquina mesmo trocando de IP).
 * `name`/`office` vazios = ainda não configurado (a página abre a tela de primeira abertura).
 */
export interface NetIdentity {
  id: string;
  name: string;
  office: string;
  /** ISO 8601 da criação do id. */
  createdAt: string;
  /** ISO 8601 da última edição de nome/escritório. */
  updatedAt: string;
}

/** Corpo de PUT /api/net/identity. Os dois obrigatórios; validados com parseIdentityName. */
export interface NetIdentityUpdate {
  name: string;
  office: string;
}

/** Resposta de GET e PUT /api/net/identity. */
export interface NetIdentityResponse {
  identity: NetIdentity;
  /** name e office preenchidos. */
  configured: boolean;
}

// ---------------------------------------------------------------------------------------------------------------
// Resumo público (GET /api/net/office na porta de rede)
// ---------------------------------------------------------------------------------------------------------------

/** Status de agente que sai na rede: 'shell' vira 'idle'; done/offline não saem. */
export type NetAgentStatus = 'working' | 'waiting' | 'idle';

/** Ferramenta do agente. Valor desconhecido de um par mais novo vira 'claude' na visita. */
export type NetProvider = 'claude' | 'codex' | 'opencode' | 'grok' | 'external';

/** Um personagem para a visita. Formato espelha o WorldAgent de shared/world/protocol.ts (reuso de office-from-world). */
export interface NetAgent {
  /** Opaco e estável enquanto o agente existir ("a_" + 8 hex aleatórios); NUNCA o id local. */
  id: string;
  kind: 'main' | 'sub';
  /** sub: id opaco do pai (ausente se o pai não está no resumo). */
  parentId?: string;
  provider: NetProvider;
  status: NetAgentStatus;
  look: 'f' | 'm';
  /**
   * Nome atual do personagem (o sorteado ou o que o usuário deu: decisão do usuário, para os colegas reconhecerem quem é
   * quem no ao vivo). Nome fora do formato vira pickName(id opaco).
   */
  name: string;
  /** Aparência achatada (shared/world/appearance-flat.ts), sem a semente. */
  parts: AppearanceParts;
  /** O que está fazendo agora, só o verbo (shared/network/live.ts): nunca em quê. Ausente em versões antigas. */
  act?: NetAct;
  /** Função: o tipo de trabalho do momento (código, vídeo, design, redação), se a atividade diz. */
  role?: WorkType;
  /** Personalidade: os ids dos traços (shared/world/traits.ts), 2 ou 3. */
  traits?: TraitId[];
  /** Humor 0..100 (inteiro). */
  mood?: number;
}

/** Um andar = uma sala com agentes, na ordem do escritório. */
export interface NetFloor {
  /** Opaco ("f_" + 10 hex aleatórios); NUNCA o id local (é o cwd). */
  id: string;
  /** Id do nome fictício (shared/world/floor-names.ts, ex.: "ipe"), traduzido na página com floorLabel. */
  label: string;
  agents: NetAgent[];
}

export interface NetAgentCounts {
  total: number;
  working: number;
  waiting: number;
  /** idle + shell. */
  idle: number;
}

/** Uso do plano de uma conta (5h e semanal). Sem e-mail, organização, configDir nem id da pasta. */
export interface NetAccountUsage {
  /** Rótulo opaco e estável por resumo ("c1", "c2"...). */
  id: string;
  provider: NetProvider;
  /** Sigla curta que o escritório já mostra (AccountInfo.short), ex.: "C1". */
  short?: string;
  plan?: string;
  /** Percentual 0..100 da janela de 5 h; ausente sem dado. */
  fiveHour?: number;
  fiveHourResetsAt?: string;
  /** Percentual 0..100 da janela semanal; ausente sem dado. */
  sevenDay?: number;
  sevenDayResetsAt?: string;
  /** AccountUsageStatus resumido. */
  status: 'ok' | 'stale' | 'none';
}

/**
 * O que cada instalação publica. Projeção campo a campo (whitelist) do OfficeSnapshot, feita por uma função pura
 * (server/net/summary.ts projectNetSummary), com teste de chaves e teste de canário.
 */
export interface NetOfficeSummary {
  app: typeof NET_APP;
  v: typeof NET_PROTOCOL_VERSION;
  /** NetIdentity.id. */
  id: string;
  name: string;
  office: string;
  /** Versão do OfficeClaude (package.json). */
  version: string;
  /** ISO 8601 de quando o resumo foi montado. */
  generatedAt: string;
  /** Tamanho do escritório: salas não-demo abertas e andares (salas com agentes). */
  size: { rooms: number; floors: number };
  agents: NetAgentCounts;
  /** Tokens (entrada + saída) de agentes reais: hoje e últimos 7 dias, no fuso desta máquina. */
  tokens: { day: number; week: number };
  accounts: NetAccountUsage[];
  /** Para a visita. Limites em NET_LIMITS. */
  floors: NetFloor[];
  /**
   * Nível do escritório (progressão local, inteiro de NET_LEVEL.min a NET_LEVEL.max). Opcional: ausente em versões
   * sem progressão ou enquanto ela não está ligada (NetworkService.setLevelSource).
   */
  level?: number;
}

/** Faixa do campo `level` do resumo. Fora dela, o resumo inteiro é recusado. */
export const NET_LEVEL = { min: 1, max: 50 } as const;

/** Resposta de GET /api/net/ping na porta de rede (barato, para saber se está vivo). */
export interface NetPing {
  app: typeof NET_APP;
  v: typeof NET_PROTOCOL_VERSION;
  id: string;
  name: string;
  office: string;
  version: string;
}

// ---------------------------------------------------------------------------------------------------------------
// Descoberta (UDP, porta NET_DEFAULTS.discoveryPort)
// ---------------------------------------------------------------------------------------------------------------

/**
 * Datagrama JSON anunciado a cada NET_DEFAULTS.announceMs por broadcast (255.255.255.255 e o broadcast de cada
 * interface IPv4). Quem recebe usa o IP de origem do datagrama + `port` para puxar o resumo. Anúncio com o próprio
 * `id` é ignorado. Máx. NET_LIMITS.announceBytes; JSON inválido ou campos fora do tipo = ignorado.
 */
export interface NetAnnounce {
  app: typeof NET_APP;
  v: typeof NET_PROTOCOL_VERSION;
  id: string;
  name: string;
  office: string;
  /** Porta de rede (TCP) onde o resumo está. */
  port: number;
  /** 'bye' ao desligar (marca offline na hora); ausente = presente. */
  bye?: true;
}

// ---------------------------------------------------------------------------------------------------------------
// Pares (cache local <dataDir>/peers.json e GET /api/net/peers na porta local)
// ---------------------------------------------------------------------------------------------------------------

/**
 * De onde o par veio: anúncio UDP, lista OFFICECLAUDE_PEERS, a rede online própria (server/mesh/, resumo assinado
 * que chega por push) ou mais de um deles.
 */
export type NetPeerSource = 'lan' | 'manual' | 'mesh';

export interface NetPeer {
  /** NetIdentity.id do par; para um endereço manual que nunca respondeu, "manual:<host>:<porta>". */
  id: string;
  name: string;
  office: string;
  /** "host:porta" usado na última consulta. */
  address: string;
  sources: NetPeerSource[];
  online: boolean;
  /** ISO 8601 da última resposta ou anúncio; ausente se nunca respondeu. */
  lastSeenAt?: string;
  /** ISO 8601 da última consulta (com ou sem sucesso). */
  lastCheckAt?: string;
  /** Erro curto da última consulta que falhou (ex.: "timeout", "ECONNREFUSED", "invalid"). */
  lastError?: string;
  /** Último resumo válido (fica no cache mesmo offline). */
  summary?: NetOfficeSummary;
}

/** Arquivo <dataDir>/peers.json. */
export interface NetPeerCacheFile {
  v: typeof NET_PROTOCOL_VERSION;
  peers: NetPeer[];
}

/** Resposta de GET /api/net/peers (porta local). */
export interface NetPeersResponse {
  /** Estado da rede nesta máquina. */
  network: NetStatus;
  /** O resumo que esta máquina publica (para "você" no topo da lista); ausente se a rede está desligada. */
  self?: NetOfficeSummary;
  /** Pares conhecidos, online primeiro, depois por nome. */
  peers: NetPeer[];
}

// ---------------------------------------------------------------------------------------------------------------
// Estado da rede (meta do snapshot e /api/net/peers)
// ---------------------------------------------------------------------------------------------------------------

export interface NetStatus {
  /** OFFICECLAUDE_NETWORK != 0. */
  enabled: boolean;
  /** Porta de rede TCP escutando de fato (false se o bind falhou). */
  listening: boolean;
  port: number;
  /** Descoberta UDP ativa (false se o bind falhou ou foi desligada). */
  discovery: boolean;
  discoveryPort: number;
  /** Erro curto do bind/broadcast, se houver (ex.: "EADDRINUSE 4849"). */
  error?: string;
  /** IPs IPv4 da LAN onde os colegas acham esta máquina (para mostrar "host:porta" na página). */
  addresses: string[];
}

/**
 * Campo `meta.network` do OfficeSnapshot (vai no SSE: só contagens, a lista vem por /api/net/peers).
 * Ausente nos testes e no timelapse.
 */
export interface NetMeta {
  enabled: boolean;
  listening: boolean;
  online: number;
  total: number;
}

/** Campo `meta.identity` do OfficeSnapshot: o que a página precisa para a barra e a primeira abertura. */
export interface NetIdentityMeta {
  id: string;
  name: string;
  office: string;
  configured: boolean;
}
