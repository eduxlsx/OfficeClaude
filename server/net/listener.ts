// Porta de REDE do OfficeClaude (OFFICECLAUDE_NETWORK_PORT, 4849, bind 0.0.0.0): o resumo só leitura que os colegas
// puxam. Handler PRÓPRIO, separado da API local: nunca passa por createApiHandler nem pelo guard da porta local.
// Só GET/HEAD em /api/net/office e /api/net/ping; outro caminho = 404, outro método = 405. Sem cookies, sem CORS
// (nenhum Access-Control-Allow-Origin), JSON com Cache-Control: no-store, corpo de requisição ignorado.
// Host conferido contra DNS rebinding: só IP literal ou um nome da lista (comparação exata, sem diferenciar
// maiúsculas; nunca por prefixo ou sufixo), senão 403 host_not_allowed. Limite de requisições por IP que conta só as
// duas rotas públicas (404 de varredura não gasta a cota do polling). Erro de bind (porta ocupada, firewall) vai para
// o log e para NetStatus.error, sem derrubar o servidor principal.
import { VISIT_HEADER } from '../../shared/network/social';
import http, { type IncomingMessage, type ServerResponse } from 'node:http';
import { isIP } from 'node:net';
import { hostname } from 'node:os';
import { NET_PUBLIC_ROUTES } from '../../shared/network/routes';
import { NET_DEFAULTS } from '../../shared/network/types';
import type { NetOfficeSummary, NetPing } from '../../shared/network/types';

export interface NetListenerOptions {
  port: number;
  /** Padrão 0.0.0.0 (todas as interfaces). */
  host?: string;
  /** O resumo atual; undefined = identidade ainda não configurada (503). */
  summary: () => NetOfficeSummary | undefined;
  ping: () => NetPing | undefined;
  /** Requisições às rotas públicas por IP por janela (padrão NET_DEFAULTS.rateLimitPerMinute por minuto). */
  rateLimit?: { max: number; windowMs: number };
  /**
   * Nomes aceitos no Host além dos IPs literais (sem porta). Padrão: o nome desta máquina, com e sem `.local`.
   * service.ts soma os hosts de OFFICECLAUDE_PEERS e OFFICECLAUDE_NETWORK_ALLOWED_HOSTS.
   */
  allowedHosts?: readonly string[];
  now?: () => number;
  /**
   * Um colega da rede local que está visitando este escritório avisou na consulta (cabeçalho VISIT_HEADER). Quem
   * recebe confere o id e o IP; aqui só o texto cru (curto) e o IP de origem.
   */
  visit?: (value: string, ip: string) => void;
  onListening?: () => void;
  onError?: (err: NodeJS.ErrnoException) => void;
}

/** O nome desta máquina, com e sem `.local` (o padrão de allowedHosts). */
export function defaultNetHosts(): string[] {
  try {
    const h = hostname().trim().toLowerCase();
    return h ? [h, `${h}.local`] : [];
  } catch {
    return [];
  }
}

/** O host do cabeçalho Host, sem porta, sem colchetes e sem o ponto final, em minúsculas; undefined se vazio. */
export function hostHeaderName(raw: string | undefined): string | undefined {
  let h = (raw ?? '').trim();
  if (!h) return undefined;
  if (h.startsWith('[')) {
    const end = h.indexOf(']');
    if (end < 0) return undefined;
    h = h.slice(1, end);
  } else {
    const colon = h.indexOf(':');
    if (colon >= 0 && colon === h.lastIndexOf(':')) h = h.slice(0, colon);
  }
  if (h.endsWith('.')) h = h.slice(0, -1);
  return h ? h.toLowerCase() : undefined;
}

const HEADERS = {
  'Content-Type': 'application/json; charset=utf-8',
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
  'Cross-Origin-Resource-Policy': 'same-origin',
};

function send(res: ServerResponse, status: number, body: unknown, head: boolean, extra: Record<string, string> = {}): void {
  const data = JSON.stringify(body);
  res.writeHead(status, { ...HEADERS, 'Content-Length': Buffer.byteLength(data), ...extra });
  res.end(head ? undefined : data);
}

/** O handler da porta de rede, à parte do servidor (testável sem abrir porta). */
export function createNetHandler(o: Pick<NetListenerOptions, 'summary' | 'ping' | 'rateLimit' | 'now' | 'allowedHosts' | 'visit'>): (req: IncomingMessage, res: ServerResponse) => void {
  const now = o.now ?? Date.now;
  const limit = o.rateLimit ?? { max: NET_DEFAULTS.rateLimitPerMinute, windowMs: 60_000 };
  const allowed = new Set((o.allowedHosts ?? defaultNetHosts()).map((h) => h.trim().toLowerCase()).filter(Boolean));
  const hits = new Map<string, { start: number; n: number }>();
  return (req, res) => {
    req.resume();
    const method = req.method ?? 'GET';
    const head = method === 'HEAD';
    const host = hostHeaderName(req.headers.host);
    if (!host || (isIP(host) === 0 && !allowed.has(host))) return send(res, 403, { error: 'host_not_allowed' }, head);
    let path = '/';
    try {
      path = new URL(req.url ?? '/', 'http://x').pathname;
    } catch {
      return send(res, 400, { error: 'bad_request' }, head);
    }
    const route = path === NET_PUBLIC_ROUTES.office ? 'office' : path === NET_PUBLIC_ROUTES.ping ? 'ping' : undefined;
    // Caminho desconhecido: resposta barata e sem dado, fora da cota (não atrapalha o polling dos colegas).
    if (!route) return send(res, 404, { error: 'not_found' }, head);
    const t = now();
    const ip = req.socket.remoteAddress ?? '?';
    let h = hits.get(ip);
    if (!h || t - h.start >= limit.windowMs) {
      h = { start: t, n: 0 };
      hits.set(ip, h);
      if (hits.size > 4096) for (const [k, v] of hits) if (t - v.start >= limit.windowMs) hits.delete(k);
    }
    h.n++;
    if (h.n > limit.max) return send(res, 429, { error: 'rate_limited' }, head, { 'Retry-After': String(Math.ceil(limit.windowMs / 1000)) });
    if (method !== 'GET' && !head) return send(res, 405, { error: 'method_not_allowed' }, head, { Allow: 'GET, HEAD' });
    const visit = route === 'office' ? req.headers[VISIT_HEADER] : undefined;
    if (typeof visit === 'string' && visit.length <= 80 && o.visit) {
      try {
        o.visit(visit, ip);
      } catch {
        /* aviso de visita inválido não atrapalha a consulta */
      }
    }
    const body = route === 'office' ? o.summary() : o.ping();
    if (!body) return send(res, 503, { error: 'not_configured' }, head);
    send(res, 200, body, head);
  };
}

export interface NetListener {
  server: http.Server;
  /** Escutando de fato. */
  listening(): boolean;
  close(): Promise<void>;
}

export function startNetListener(o: NetListenerOptions): NetListener {
  const server = http.createServer(createNetHandler(o));
  // Conexões lentas não seguram a porta: o resumo é pequeno.
  server.requestTimeout = 10_000;
  server.headersTimeout = 5_000;
  server.keepAliveTimeout = 2_000;
  server.maxHeadersCount = 50;
  let up = false;
  server.on('listening', () => {
    up = true;
    o.onListening?.();
  });
  server.on('error', (err: NodeJS.ErrnoException) => {
    up = false;
    o.onError?.(err);
  });
  server.on('close', () => {
    up = false;
  });
  server.listen(o.port, o.host ?? '0.0.0.0');
  return {
    server,
    listening: () => up,
    close: () =>
      new Promise((ok) => {
        if (!server.listening) return ok();
        server.closeAllConnections?.();
        server.close(() => ok());
      }),
  };
}
