// CONTRATO: rotas da rede do OfficeClaude (PLANO.md, seção 4). Mudança aqui = mudança de contrato.

/**
 * Rotas da porta LOCAL da interface (OFFICECLAUDE_PORT, 4848), servidas por server/http/app.ts.
 * Todas só pelo próprio computador: porta local + Host loopback (`isRemote(req) || !isLoopbackHost(host)` -> 403
 * `{error: {code: 'local_only', message}}`), como era /api/world. A porta do celular nunca passa.
 */
export const NET_LOCAL_ROUTES = {
  /** GET -> NetIdentityResponse. PUT NetIdentityUpdate -> NetIdentityResponse (400 `{error}` se inválido). */
  identity: '/api/net/identity',
  /** GET -> NetPeersResponse (o servidor junta o cache; a página faz polling a cada ~5 s com o painel aberto). */
  peers: '/api/net/peers',
  /** POST (corpo vazio) -> 202: pede uma consulta imediata a todos os pares (botão "Atualizar"). */
  refresh: '/api/net/refresh',
  /**
   * Rede online própria (shared/network/mesh.ts). GET -> MeshStatus (com o código de convite). POST MeshAction
   * (`create`, `join` + code, `rotate`, `leave`) -> MeshStatus (400 `{error}` se o código for inválido; 409 se a malha
   * estiver desligada).
   */
  mesh: '/api/net/mesh',
} as const;

/**
 * Rotas da porta de REDE (OFFICECLAUDE_NETWORK_PORT, 4849, bind 0.0.0.0), servidas por server/net/listener.ts com
 * handler PRÓPRIO (nunca createApiHandler nem o guard da porta local). Só GET/HEAD; qualquer outro caminho = 404,
 * outro método = 405. Sem cookies, sem CORS amplo (`Access-Control-Allow-Origin` ausente), JSON com
 * `Cache-Control: no-store`. Nenhuma rota de escrita, terminal, permissões, mensagens ou identidade.
 */
export const NET_PUBLIC_ROUTES = {
  /** GET -> NetOfficeSummary. */
  office: '/api/net/office',
  /** GET -> NetPing. */
  ping: '/api/net/ping',
} as const;

/** Prefixo dos ids da visita a um par (agentes, salas e contas do snapshot desenhado). */
export const PEER_ID_PREFIX = 'peer:';
