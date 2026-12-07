// Primeiro uso: "Crie seu gestor". Abre sozinha depois do splash quando o servidor diz que o Gestor ainda não foi
// criado (meta.manager.configured === false) na página do próprio computador, com ou sem a rede ligada. Pede o nome
// (o da pessoa), o nome do escritório e a aparência; tudo dá para mudar depois no painel do Gestor (aba Perfil).
// Enquanto ela é necessária, a tela de identidade (first-run.ts) não abre sozinha: este passo já pede nome e escritório.
import type { NetworkClient } from '../../net/network';
import { access } from '../../net/access';
import { tr } from '../../../../shared/i18n';
import type { UiComponent, UiContext } from '../context';
import { h, iconButton } from '../dom';
import { FIRST_RUN_DELAY_MS } from '../first-run';
import { ICONS } from '../icons';
import { managerMeta } from './api';
import { ManagerProfileForm } from './profile-form';

/** Falta criar o Gestor (e esta página pode criar). */
export function needsManagerSetup(meta: { configured: boolean } | undefined, a: { local: boolean; remote: boolean }, mock = false): boolean {
  return !!meta && meta.configured === false && a.local && !a.remote && !mock;
}

export class ManagerSetupDialog implements UiComponent {
  readonly el: HTMLDialogElement;
  private readonly form: ManagerProfileForm;
  private readonly saveBtn: HTMLButtonElement;
  private autoOpened = false;
  private autoTimer: ReturnType<typeof setTimeout> | null = null;
  private busy = false;

  constructor(
    private readonly ctx: UiContext,
    net: NetworkClient | null,
  ) {
    this.form = new ManagerProfileForm(ctx, net);
    this.saveBtn = h('button', { class: 'ui-btn ui-btn--primary', type: 'button', text: tr('Criar meu gestor'), on: { click: () => void this.save() } }) as HTMLButtonElement;
    this.el = h(
      'dialog',
      { class: 'ui-dialog ui-manager-setup', attrs: { 'aria-labelledby': 'ui-manager-setup-title' } },
      h('div', { class: 'ui-dialog__head' }, h('h2', { text: tr('Crie seu gestor'), attrs: { id: 'ui-manager-setup-title' } }), iconButton(ICONS.close, tr('Fechar'), () => this.close(), 'ui-icon-btn--sm')),
      h(
        'div',
        { class: 'ui-dialog__body' },
        h(
          'p',
          { class: 'ui-first-run__lead', text: tr('O Gestor é você no escritório: tem sala própria, manda um e-mail para o setor certo a cada demanda, sai para um café e passa nas salas para ver o trabalho. Nome, aparência e nome do escritório podem ser mudados depois.') },
        ),
        this.form.el,
        h('div', { class: 'ui-first-run__actions' }, this.saveBtn),
      ),
    ) as HTMLDialogElement;
    this.el.addEventListener('close', () => this.ctx.invalidate());
  }

  get isOpen(): boolean {
    return this.el.open;
  }

  open(): void {
    this.form.load();
    this.saveBtn.disabled = false;
    if (!this.el.open) {
      if (typeof this.el.showModal === 'function') this.el.showModal();
      else this.el.setAttribute('open', '');
    }
    requestAnimationFrame(() => this.form.focus());
  }

  close(): void {
    if (typeof this.el.close === 'function' && this.el.open) this.el.close();
    else this.el.removeAttribute('open');
  }

  /** Ainda falta criar o Gestor nesta página (a tela de identidade espera por isto). */
  pending(): boolean {
    return needsManagerSetup(managerMeta(this.ctx), access(), this.ctx.store.mock);
  }

  render(): void {
    if (this.autoOpened || this.autoTimer || this.ctx.store.replaying || !this.pending()) return;
    this.autoTimer = setTimeout(() => {
      this.autoTimer = null;
      if (this.autoOpened || this.el.open || !this.pending()) return;
      this.autoOpened = true;
      if (document.querySelector('dialog[open]')) {
        this.autoOpened = false;
        this.ctx.invalidate();
        return;
      }
      this.open();
    }, FIRST_RUN_DELAY_MS);
  }

  private async save(): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    this.saveBtn.disabled = true;
    const ok = await this.form.save();
    this.busy = false;
    this.saveBtn.disabled = false;
    if (!ok) return;
    this.ctx.announce(tr('Gestor criado.'));
    this.close();
  }
}
