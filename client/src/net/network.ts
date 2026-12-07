// Cliente das rotas locais da rede do OfficeClaude (shared/network/routes.ts, NET_LOCAL_ROUTES): identidade (nome e
// escritório), lista de pares e "atualizar agora". Só vale pela porta local com Host loopback (o servidor responde 403
// `local_only` no resto); a página só chama com `access().network`.
//
// Modo demonstração (?mock=1): tudo em memória, com dois pares de exemplo (um online, um offline), para dar para ver o
// painel e a visita sem servidor. A rede online (aba Online) também: criar, entrar, gerar código novo e sair.
import { NET_LOCAL_ROUTES } from '../../../shared/network/routes';
import { parseIdentityName } from '../../../shared/network/identity';
import { MESH_CODE_PREFIX, type MeshAction, type MeshStatus } from '../../../shared/network/mesh';
import { NET_DEFAULTS, type NetIdentityResponse, type NetIdentityUpdate, type NetPeer, type NetPeersResponse } from '../../../shared/network/types';
import { samplePeerSummary } from '../../../shared/world/visit-sample';
import { installmentValue, loanTotal } from '../../../shared/economy';
import { SOCIAL_LOCAL_ROUTES, type LoanAction, type LoansResponse, type LoanView, type VisitPing } from '../../../shared/network/social';
import { tr } from '../../../shared/i18n';

export type IdentitySaveResult = { ok: true; response: NetIdentityResponse } | { ok: false; error: string };
export type MeshActionResult = { ok: true; status: MeshStatus } | { ok: false; error: string };
export type LoanActionResult = { ok: true; response: LoansResponse } | { ok: false; error: string };

export interface NetworkClient {
  identity(): Promise<NetIdentityResponse | null>;
  saveIdentity(update: NetIdentityUpdate): Promise<IdentitySaveResult>;
  peers(): Promise<NetPeersResponse | null>;
  refresh(): Promise<boolean>;
  /** Estado da rede online (GET /api/net/mesh); null se o servidor não respondeu. */
  mesh(): Promise<MeshStatus | null>;
  /** Criar, entrar com código, gerar código novo ou sair (POST /api/net/mesh). */
  meshAction(a: MeshAction): Promise<MeshActionResult>;
  /** A visita aberta avisa o anfitrião e pede o resumo dele ao vivo (POST /api/net/visit). */
  visit?(p: VisitPing): Promise<void>;
  /** Empréstimos (GET /api/net/loans); null se o servidor não respondeu. */
  loans?(): Promise<LoansResponse | null>;
  /** Pedir, propor juros, aceitar ou recusar (POST /api/net/loans). */
  loanAction?(a: LoanAction): Promise<LoanActionResult>;
}

function isLoansResponse(v: unknown): v is LoansResponse {
  const r = v as Partial<LoansResponse> | null;
  return !!r && typeof r.enabled === 'boolean' && Array.isArray(r.loans) && Array.isArray(r.peers);
}

function isMeshStatus(v: unknown): v is MeshStatus {
  const r = v as Partial<MeshStatus> | null;
  return !!r && typeof r.enabled === 'boolean' && typeof r.joined === 'boolean' && Array.isArray(r.members) && !!r.portMap && typeof r.portMap.state === 'string';
}

/** Mensagem de erro do corpo `{error}` (texto ou `{code, message}`), ou o texto padrão. */
export function errorMessage(body: unknown, fallback: string): string {
  const e = (body as { error?: unknown } | null)?.error;
  if (typeof e === 'string' && e) return e;
  const m = (e as { message?: unknown } | null)?.message;
  return typeof m === 'string' && m ? m : fallback;
}

async function json(res: Response): Promise<unknown> {
  try {
    return await res.json();
  } catch {
    return null;
  }
}

function isIdentityResponse(v: unknown): v is NetIdentityResponse {
  const r = v as Partial<NetIdentityResponse> | null;
  const i = r?.identity;
  return !!i && typeof i.id === 'string' && typeof i.name === 'string' && typeof i.office === 'string' && typeof r.configured === 'boolean';
}

function isPeersResponse(v: unknown): v is NetPeersResponse {
  const r = v as Partial<NetPeersResponse> | null;
  return !!r && !!r.network && typeof r.network.enabled === 'boolean' && Array.isArray(r.peers);
}

/** O cliente de verdade (fetch na mesma origem). */
export function httpNetworkClient(fetchImpl: typeof fetch = (...a) => fetch(...a)): NetworkClient {
  return {
    async identity() {
      try {
        const res = await fetchImpl(NET_LOCAL_ROUTES.identity, { cache: 'no-store' });
        if (!res.ok) return null;
        const body = await json(res);
        return isIdentityResponse(body) ? body : null;
      } catch {
        return null;
      }
    },
    async saveIdentity(update) {
      const name = parseIdentityName(update.name);
      const office = parseIdentityName(update.office);
      if (!name || !office) return { ok: false, error: tr('Nome e escritório: de 1 a 40 caracteres, sem caracteres de controle.') };
      try {
        const res = await fetchImpl(NET_LOCAL_ROUTES.identity, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ name, office } satisfies NetIdentityUpdate),
        });
        const body = await json(res);
        if (res.ok && isIdentityResponse(body)) return { ok: true, response: body };
        return { ok: false, error: errorMessage(body, tr('Não foi possível salvar (o servidor respondeu {0}).', [res.status])) };
      } catch {
        return { ok: false, error: tr('Não foi possível falar com o servidor.') };
      }
    },
    async peers() {
      try {
        const res = await fetchImpl(NET_LOCAL_ROUTES.peers, { cache: 'no-store' });
        if (!res.ok) return null;
        const body = await json(res);
        return isPeersResponse(body) ? body : null;
      } catch {
        return null;
      }
    },
    async refresh() {
      try {
        const res = await fetchImpl(NET_LOCAL_ROUTES.refresh, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
        return res.ok;
      } catch {
        return false;
      }
    },
    async mesh() {
      try {
        const res = await fetchImpl(NET_LOCAL_ROUTES.mesh, { cache: 'no-store' });
        if (!res.ok) return null;
        const body = await json(res);
        return isMeshStatus(body) ? body : null;
      } catch {
        return null;
      }
    },
    async meshAction(a) {
      try {
        const res = await fetchImpl(NET_LOCAL_ROUTES.mesh, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(a) });
        const body = await json(res);
        if (res.ok && isMeshStatus(body)) return { ok: true, status: body };
        return { ok: false, error: errorMessage(body, tr('Não foi possível concluir (o servidor respondeu {0}).', [res.status])) };
      } catch {
        return { ok: false, error: tr('Não foi possível falar com o servidor.') };
      }
    },
    async visit(p) {
      try {
        await fetchImpl(SOCIAL_LOCAL_ROUTES.visit, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(p), keepalive: p.op === 'leave' });
      } catch {
        /* a visita continua com o último resumo */
      }
    },
    async loans() {
      try {
        const res = await fetchImpl(SOCIAL_LOCAL_ROUTES.loans, { cache: 'no-store' });
        if (!res.ok) return null;
        const body = await json(res);
        return isLoansResponse(body) ? body : null;
      } catch {
        return null;
      }
    },
    async loanAction(a) {
      try {
        const res = await fetchImpl(SOCIAL_LOCAL_ROUTES.loans, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(a) });
        const body = await json(res);
        if (res.ok && isLoansResponse(body)) return { ok: true, response: body };
        return { ok: false, error: errorMessage(body, tr('Não foi possível concluir (o servidor respondeu {0}).', [res.status])) };
      } catch {
        return { ok: false, error: tr('Não foi possível falar com o servidor.') };
      }
    },
  };
}

/** Modo demonstração: identidade e pares em memória. */
export function mockNetworkClient(now: () => number = Date.now): NetworkClient {
  const created = new Date(now()).toISOString();
  let identity: NetIdentityResponse = { identity: { id: 'f00dfeedc0ffee00', name: '', office: '', createdAt: created, updatedAt: created }, configured: false };
  const peers = (): NetPeer[] => {
    const t = now();
    const online = samplePeerSummary({ generatedAt: new Date(t - 3_000).toISOString(), live: true });
    const offline = samplePeerSummary({ id: '89abcdef01234567', name: 'Caio', office: 'Time de Dados', generatedAt: new Date(t - 3 * 3_600_000).toISOString() });
    return [
      { id: online.id, name: online.name, office: online.office, address: '192.168.0.21:4849', sources: ['lan'], online: true, lastSeenAt: online.generatedAt, lastCheckAt: new Date(t - 3_000).toISOString(), summary: online },
      {
        id: offline.id,
        name: offline.name,
        office: offline.office,
        address: '10.0.4.7:4849',
        sources: ['manual'],
        online: false,
        lastSeenAt: offline.generatedAt,
        lastCheckAt: new Date(t - 5_000).toISOString(),
        lastError: 'timeout',
        summary: { ...offline, agents: { total: 0, working: 0, waiting: 0, idle: 0 }, floors: offline.floors.map((f) => ({ ...f, agents: [] })) },
      },
    ];
  };
  let meshCode: string | null = null;
  const meshStatus = (): MeshStatus => {
    const t = now();
    const helena = samplePeerSummary();
    return {
      enabled: true,
      joined: !!meshCode,
      ...(meshCode ? { code: meshCode } : {}),
      port: NET_DEFAULTS.meshPort,
      listening: !!meshCode,
      portMap: meshCode ? { state: 'upnp', externalIp: '203.0.113.10' } : { state: 'off' },
      ipv6: false,
      reachable: !!meshCode,
      neighbors: meshCode ? 2 : 0,
      anyReachable: !!meshCode,
      members: meshCode
        ? [
            { id: helena.id, name: helena.name, office: helena.office, online: true, level: helena.level, link: 'direct', reachable: true, lastSeenAt: new Date(t - 4_000).toISOString() },
            { id: '2468ace013579bdf', name: 'Marcos', office: 'Casa', online: true, level: 3, link: 'relay', reachable: false, lastSeenAt: new Date(t - 9_000).toISOString() },
            { id: '13579bdf2468ace0', name: 'Júlia', office: 'Coworking', online: false, link: 'none', reachable: false, lastSeenAt: new Date(t - 2 * 3_600_000).toISOString() },
          ]
        : [],
    };
  };
  const helenaPeer = samplePeerSummary();
  const mockLoans: LoanView[] = [
    { id: 'a1b2c3d4e5f6', role: 'lender', peer: '2468ace013579bdf', peerName: 'Marcos', amount: 120, installments: 2, paid: 0, status: 'requested', createdAt: now() - 600_000 },
  ];
  const fakeCode = () => `${MESH_CODE_PREFIX}${Array.from({ length: 66 }, () => 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'[Math.floor(Math.random() * 32)]).join('')}`;
  return {
    async identity() {
      return structuredClone(identity);
    },
    async saveIdentity(update) {
      const name = parseIdentityName(update.name);
      const office = parseIdentityName(update.office);
      if (!name || !office) return { ok: false, error: tr('Nome e escritório: de 1 a 40 caracteres, sem caracteres de controle.') };
      identity = { identity: { ...identity.identity, name, office, updatedAt: new Date(now()).toISOString() }, configured: true };
      return { ok: true, response: structuredClone(identity) };
    },
    async peers() {
      const self = samplePeerSummary({ id: identity.identity.id, name: identity.identity.name || tr('Você'), office: identity.identity.office || tr('Meu escritório'), generatedAt: new Date(now()).toISOString() });
      return {
        network: { enabled: true, listening: true, port: NET_DEFAULTS.networkPort, discovery: true, discoveryPort: NET_DEFAULTS.discoveryPort, addresses: ['192.168.0.10'] },
        self,
        peers: peers(),
      };
    },
    async refresh() {
      return true;
    },
    async mesh() {
      return meshStatus();
    },
    async visit() {},
    async loans() {
      return { enabled: !!meshCode, loans: structuredClone(mockLoans), peers: meshCode ? [{ id: helenaPeer.id, name: helenaPeer.name, office: helenaPeer.office, online: true }] : [] };
    },
    async loanAction(a) {
      if (!meshCode) return { ok: false, error: tr('entre numa rede online (painel Rede, aba Online) para pedir ou emprestar moedas') };
      const t = now();
      if (a.op === 'request') {
        // demonstração: a colega responde na hora com 20% de juros
        const total = loanTotal(a.amount, 20, a.installments);
        mockLoans.unshift({ id: Math.floor(Math.random() * 2 ** 48).toString(16).padStart(12, '0'), role: 'borrower', peer: a.peer, peerName: helenaPeer.name, amount: a.amount, installments: a.installments, rate: 20, total, installment: installmentValue(total, a.installments, 1), paid: 0, status: 'offered', createdAt: t });
      } else {
        const l = mockLoans.find((x) => x.id === a.id);
        if (!l) return { ok: false, error: tr('empréstimo não encontrado') };
        if (a.op === 'accept') Object.assign(l, { status: 'active', nextDueAt: t + 24 * 3_600_000 });
        else if (a.op === 'decline') l.status = 'declined';
        else if (a.op === 'offer') Object.assign(l, { status: 'offered', rate: a.rate, total: loanTotal(l.amount, a.rate, l.installments), installment: installmentValue(loanTotal(l.amount, a.rate, l.installments), l.installments, 1) });
      }
      return { ok: true, response: (await this.loans!())! };
    },
    async meshAction(a) {
      if (a.action === 'join' && !a.code.trim().toUpperCase().startsWith(MESH_CODE_PREFIX)) return { ok: false, error: tr('código de convite inválido (confira se copiou inteiro, começando com OC1-)') };
      if (a.action === 'rotate' && !meshCode) return { ok: false, error: tr('este computador não está em nenhuma rede online') };
      meshCode = a.action === 'leave' ? null : a.action === 'join' ? a.code.trim().toUpperCase() : fakeCode();
      return { ok: true, status: meshStatus() };
    },
  };
}
