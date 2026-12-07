// O Gestor pela página (só a do próprio computador): GET/POST /api/manager (server/manager/service.ts). O snapshot traz
// só o resumo sem texto (meta.manager); o texto dos e-mails vem por aqui, quando o `seq` muda.
import { access } from '../../net/access';
import { tr } from '../../../../shared/i18n';
import type { Mail, ManagerMeta, ManagerProfile } from '../../../../shared/manager';
import type { UiContext } from '../context';

export interface ManagerReply {
  profile: ManagerProfile;
  mails: Mail[];
  mail?: Mail;
  delivered?: { ok: true } | { ok: false; reason: string };
}

/** Dá para usar o Gestor por esta página? (o servidor recusa as outras: 403 local_only) */
export function canUseManager(ctx: UiContext): boolean {
  const a = access();
  return a.local && !a.remote && !ctx.store.mock && !ctx.store.replaying && !!ctx.store.liveSnapshot?.meta.manager;
}

export function managerMeta(ctx: UiContext): ManagerMeta | undefined {
  return ctx.store.liveSnapshot?.meta.manager;
}

async function call(init?: RequestInit): Promise<ManagerReply> {
  let res: Response;
  try {
    res = await fetch('/api/manager', { credentials: 'same-origin', ...init });
  } catch {
    throw new Error(tr('sem conexão com o servidor'));
  }
  const body = (await res.json().catch(() => null)) as { error?: string | { message?: string } } | ManagerReply | null;
  if (!res.ok) {
    const e = body && 'error' in body ? body.error : undefined;
    throw new Error((typeof e === 'string' ? e : e?.message) || tr('não deu ({0})', [String(res.status)]));
  }
  return body as ManagerReply;
}

export function managerFetch(): Promise<ManagerReply> {
  return call();
}

/** Manda uma operação (profile, send, claim, read, archive, unarchive). Falha com a mensagem do servidor. */
export function managerOp(op: Record<string, unknown>): Promise<ManagerReply> {
  return call({ method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(op) });
}

/**
 * Os e-mails do Gestor nesta página: lidos de novo quando meta.manager.mail.seq muda. Uma só cópia para o painel do
 * Gestor e a gaveta dos agentes.
 */
export class MailBox {
  mails: Mail[] = [];
  error = '';
  private seq = -1;
  private loading = false;
  private readonly claiming = new Set<string>();

  constructor(private readonly ctx: UiContext) {}

  /** Chamado a cada render: busca de novo se o resumo mudou. */
  sync(): void {
    const meta = managerMeta(this.ctx);
    if (!meta || !canUseManager(this.ctx) || this.loading || meta.mail.seq === this.seq) return;
    const seq = meta.mail.seq;
    this.loading = true;
    managerFetch()
      .then((r) => {
        this.mails = r.mails;
        this.seq = seq;
        this.error = '';
      })
      .catch((err: Error) => {
        this.error = err.message;
        this.seq = seq;
      })
      .finally(() => {
        this.loading = false;
        this.ctx.invalidate();
      });
  }

  /** Recarrega já (depois de uma operação, com a resposta dela). */
  replace(mails: Mail[]): void {
    this.mails = mails;
    this.ctx.invalidate();
  }

  forAgent(agentId: string): Mail[] {
    return this.mails.filter((m) => m.to === agentId);
  }

  /** Demanda pendente que o mundo achou quem receba: manda o claim (um de cada vez por e-mail). */
  claim(claims: ReadonlyArray<{ mailId: string; agentId: string }>): void {
    if (!canUseManager(this.ctx)) return;
    for (const c of claims) {
      if (this.claiming.has(c.mailId)) continue;
      this.claiming.add(c.mailId);
      managerOp({ op: 'claim', id: c.mailId, agentId: c.agentId })
        .then((r) => this.replace(r.mails))
        .catch(() => undefined)
        .finally(() => setTimeout(() => this.claiming.delete(c.mailId), 5_000));
    }
  }
}
