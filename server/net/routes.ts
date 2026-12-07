// Rotas LOCAIS da rede (/api/net/* na porta da interface, NET_LOCAL_ROUTES). Quem chama já conferiu a trava (porta
// local + Host loopback, server/http/app.ts): aqui só os métodos e os corpos.
//   GET  /api/net/identity  -> NetIdentityResponse
//   PUT  /api/net/identity  -> NetIdentityResponse (400 {error} se o nome ou o escritório forem recusados)
//   GET  /api/net/peers     -> NetPeersResponse
//   POST /api/net/refresh   -> 202 (consulta todos os pares agora)
//   GET  /api/net/mesh      -> MeshStatus (rede online, com o código de convite)
//   POST /api/net/mesh      -> MeshAction {action: create|join|rotate|leave, code?} -> MeshStatus
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { MeshAction, MeshStatus } from '../../shared/network/mesh';
import { NET_LOCAL_ROUTES } from '../../shared/network/routes';
import type { NetIdentityResponse, NetPeersResponse } from '../../shared/network/types';
import { tr } from '../../shared/i18n';
import { HttpError, readJson, sendJson } from '../http/app';
import { errMsg, log } from '../log';
import type { MeshActionResult } from '../mesh/node';
import type { IdentityUpdateResult } from './identity';

export interface NetRoutesDeps {
  identity: () => NetIdentityResponse;
  updateIdentity: (body: unknown) => IdentityUpdateResult;
  peers: () => NetPeersResponse;
  refresh: () => Promise<void>;
  mesh?: () => MeshStatus;
  meshAction?: (a: MeshAction) => Promise<MeshActionResult>;
}

/** Corpo de POST /api/net/mesh -> MeshAction, ou undefined. */
export function parseMeshAction(body: unknown): MeshAction | undefined {
  const b = body && typeof body === 'object' ? (body as Record<string, unknown>) : undefined;
  switch (b?.action) {
    case 'create':
    case 'rotate':
    case 'leave':
      return { action: b.action };
    case 'join':
      return typeof b.code === 'string' && b.code.length <= 400 ? { action: 'join', code: b.code } : undefined;
    default:
      return undefined;
  }
}

function notAllowed(res: ServerResponse, allow: string): void {
  res.setHeader('Allow', allow);
  sendJson(res, 405, { error: tr('método não permitido') });
}

export function createNetRoutes(deps: NetRoutesDeps): (req: IncomingMessage, res: ServerResponse, url: URL) => void {
  return (req, res, url) => {
    const method = req.method ?? 'GET';
    const isRead = method === 'GET' || method === 'HEAD';
    switch (url.pathname) {
      case NET_LOCAL_ROUTES.identity:
        if (isRead) {
          req.resume();
          return sendJson(res, 200, deps.identity());
        }
        if (method !== 'PUT') {
          req.resume();
          return notAllowed(res, 'GET, PUT');
        }
        readJson(req, 4096)
          .then((body) => {
            const r = deps.updateIdentity(body);
            if (r.ok) sendJson(res, 200, r.response);
            else sendJson(res, 400, { error: r.error });
          })
          .catch((err) => {
            if (err instanceof HttpError) sendJson(res, err.status, { error: err.message });
            else sendJson(res, 500, { error: tr('erro interno') });
          });
        return;
      case NET_LOCAL_ROUTES.peers:
        req.resume();
        if (!isRead) return notAllowed(res, 'GET');
        return sendJson(res, 200, deps.peers());
      case NET_LOCAL_ROUTES.refresh:
        req.resume();
        if (method !== 'POST') return notAllowed(res, 'POST');
        deps.refresh().catch((err) => log.warn(tr('Rede: falha ao consultar os pares ({0}).', [errMsg(err)])));
        return sendJson(res, 202, { ok: true });
      case NET_LOCAL_ROUTES.mesh: {
        const status = deps.mesh;
        const act = deps.meshAction;
        if (!status || !act) {
          req.resume();
          return sendJson(res, 404, { error: tr('rota desconhecida') });
        }
        if (isRead) {
          req.resume();
          return sendJson(res, 200, status());
        }
        if (method !== 'POST') {
          req.resume();
          return notAllowed(res, 'GET, POST');
        }
        readJson(req, 4096)
          .then(async (body) => {
            const a = parseMeshAction(body);
            if (!a) return sendJson(res, 400, { error: tr('ação inválida (use create, join, rotate ou leave)') });
            const r = await act(a);
            if (r.ok) sendJson(res, 200, r.status);
            else sendJson(res, r.status, { error: r.error });
          })
          .catch((err) => {
            if (err instanceof HttpError) sendJson(res, err.status, { error: err.message });
            else sendJson(res, 500, { error: tr('erro interno') });
          });
        return;
      }
      default:
        req.resume();
        return sendJson(res, 404, { error: tr('rota desconhecida') });
    }
  };
}
