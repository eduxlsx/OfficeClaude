// CONTRATO da rede online própria do OfficeClaude (server/mesh/, PLANO.md "Fase 4"). Tipos puros, sem Node nem DOM:
// importados pelo servidor (server/mesh/*, server/net/routes.ts) e pela página (client/src/net/network.ts e
// client/src/ui/network*.ts, aba Online do painel Rede).
//
// Modelo: sem servidor de terceiros. É uma malha ponto a ponto entre as máquinas dos membros, que entram por um código
// de convite (OC1-...). Cada máquina abre a porta TCP 4852 (OFFICECLAUDE_MESH_PORT) e, para ser achada de fora, pede
// o mapeamento da porta ao PRÓPRIO roteador (UPnP-IGD ou NAT-PMP); IPv6 global é anunciado direto. Quem não fica
// alcançável mantém conexões de saída com membros alcançáveis, que repassam os resumos assinados.
//
// O que circula: o mesmo NetOfficeSummary da rede local (só números reais, validado pelo mesmo parseNetSummary),
// assinado com ed25519 por quem o gerou, o "cartão" de cada membro (id, chave pública, endpoints ip:porta) e mensagens
// diretas assinadas entre dois membros (visita e empréstimo, MeshDirectKind). O código
// de convite e o segredo da rede só aparecem na porta local (GET /api/net/mesh), nunca em log nem no resumo.

/** Porta mapeada no roteador: como ficou. */
export type MeshPortState =
  /** Malha parada (sem rede ou porta 0). */
  | 'off'
  /** Ainda tentando (UPnP e depois NAT-PMP). */
  | 'pending'
  /** Mapeada por UPnP-IGD. */
  | 'upnp'
  /** Mapeada por NAT-PMP. */
  | 'natpmp'
  /** O roteador respondeu, mas o IP "externo" dele é privado ou CGNAT (100.64/10): a porta não chega à internet. */
  | 'cgnat'
  /** Nenhum roteador aceitou (UPnP desligado, sem NAT-PMP). */
  | 'failed';

export interface MeshPortStatus {
  state: MeshPortState;
  /** IP público informado pelo roteador (só com state upnp/natpmp). */
  externalIp?: string;
  /** Detalhe curto do último erro (ex.: "timeout", "fault 718"). */
  detail?: string;
}

/** Como este computador chega a um membro agora. */
export type MeshLink = 'direct' | 'relay' | 'none';

/** Um membro da rede online, para a aba Online. Nome e escritório vêm do último resumo assinado dele (só texto). */
export interface MeshMemberView {
  /** NetIdentity.id do membro. */
  id: string;
  name: string;
  office: string;
  online: boolean;
  /** Nível do resumo dele, se houver. */
  level?: number;
  link: MeshLink;
  /** O membro se declara alcançável de fora (porta mapeada ou IPv6). */
  reachable: boolean;
  /** ISO 8601 do último resumo recebido. */
  lastSeenAt?: string;
}

/** Resposta de GET /api/net/mesh e de POST /api/net/mesh (porta local). */
export interface MeshStatus {
  /** Rede ligada e OFFICECLAUDE_MESH_PORT != 0. */
  enabled: boolean;
  /** Esta máquina está numa rede online (tem segredo). */
  joined: boolean;
  /** Código de convite atual (OC1-...), só com joined. Só pela porta local. */
  code?: string;
  port: number;
  /** Porta TCP da malha escutando de fato. */
  listening: boolean;
  /** Erro curto do bind (ex.: "EADDRINUSE 4852"). */
  error?: string;
  /** Estado do mapeamento no roteador. */
  portMap: MeshPortStatus;
  /** Há IPv6 global anunciado. */
  ipv6: boolean;
  /** Esta máquina é alcançável de fora (porta mapeada, conexão de fora recebida). */
  reachable: boolean;
  /** Conexões abertas com outros membros (vizinhos). */
  neighbors: number;
  /** Algum membro (este ou outro) se declara alcançável. false com outros membros = ninguém se conecta sem ajuda. */
  anyReachable: boolean;
  members: MeshMemberView[];
}

/** Corpo de POST /api/net/mesh. */
export type MeshAction = { action: 'create' } | { action: 'join'; code: string } | { action: 'rotate' } | { action: 'leave' };

/** Limites da malha. */
export const MESH_LIMITS = {
  /** Conexões de saída que cada nó mantém (vizinhos). */
  neighbors: 8,
  /** Conexões de entrada aceitas (os nós sem porta aberta se penduram nos alcançáveis). */
  inbound: 32,
  /** Membros conhecidos na rede. */
  members: 256,
  /** Endpoints por cartão de membro. */
  endpoints: 4,
  /** Endpoints dentro do código de convite. */
  codeEndpoints: 3,
  /** Quadro (mensagem) de no máximo isto, cifrado. */
  frameBytes: 128 * 1024,
  /** Saltos de um resumo repassado. */
  ttl: 4,
  /** Mensagens por minuto por conexão (acima disso a conexão cai). */
  messagesPerMinute: 600,
  /** Corpo (JSON) de uma mensagem direta entre dois membros (visita, empréstimo). */
  directBytes: 4096,
} as const;

/**
 * Mensagem direta de um membro para outro (assinada por quem manda, repassada pelos outros membros como os resumos):
 * - 'visit': quem está visitando o escritório do outro (entrou, em qual andar, saiu). Só o id do andar opaco.
 * - 'loan': empréstimo de moedas entre os dois (pedido, proposta com juros, aceite, parcela, confirmação).
 * Nunca leva caminho, prompt, e-mail, segredo nem código de convite.
 */
export type MeshDirectKind = 'visit' | 'loan';
export const MESH_DIRECT_KINDS: readonly MeshDirectKind[] = ['visit', 'loan'];

/** Prefixo do código de convite (versão 1 do formato). */
export const MESH_CODE_PREFIX = 'OC1-';
