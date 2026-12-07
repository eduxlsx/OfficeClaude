// Escritório montável pela página (só do próprio computador): GET/POST /api/office (server/office/service.ts).
import { access } from '../../net/access';
import type { OfficeLayout } from '../../../../shared/office';
import type { ProgressInfo } from '../../../../shared/progress';
import type { UiContext } from '../context';
import { tr } from '../../../../shared/i18n';

export interface OfficeState {
  office: OfficeLayout;
  progress: ProgressInfo;
}

/** Dá para montar o escritório por esta página? (o servidor recusa as outras: 403 local_only) */
export function canEditOffice(ctx: UiContext): boolean {
  return access().network === true && !ctx.store.mock && !ctx.store.replaying && !!ctx.store.snapshot?.meta.office;
}

/** Estado atual que veio no snapshot. */
export function officeState(ctx: UiContext): OfficeState | null {
  const meta = ctx.store.snapshot?.meta;
  return meta?.office && meta.progress ? { office: meta.office, progress: meta.progress } : null;
}

/** Manda uma operação (mode, addArea, items, buy...). Falha com a mensagem do servidor. */
export async function officeOp(op: Record<string, unknown>): Promise<OfficeState> {
  let res: Response;
  try {
    res = await fetch('/api/office', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(op), credentials: 'same-origin' });
  } catch {
    throw new Error(tr('sem conexão com o servidor'));
  }
  const body = (await res.json().catch(() => null)) as { error?: string } | OfficeState | null;
  if (!res.ok) throw new Error((body && 'error' in body && body.error) || tr('não deu ({0})', [String(res.status)]));
  return body as OfficeState;
}
