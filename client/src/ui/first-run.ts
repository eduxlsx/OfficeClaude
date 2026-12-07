// Tela de primeira abertura (e edição depois, pelas Configurações): o nome da pessoa e o nome do escritório, no lugar
// da conta do Habblaud. É assim que esta máquina aparece para os colegas na rede do OfficeClaude. Abre sozinha depois
// do splash quando o servidor diz que a identidade ainda não foi escolhida (meta.identity.configured === false) e a
// página é a do próprio computador (access().network); salva com PUT /api/net/identity. O servidor republica o
// snapshot depois de salvar, e a barra/painel se atualizam por ele.
import { access } from '../net/access';
import type { NetworkClient } from '../net/network';
import { NET_LIMITS } from '../../../shared/network/types';
import { parseIdentityName } from '../../../shared/network/identity';
import { tr } from '../../../shared/i18n';
import type { UiComponent, UiContext } from './context';
import { h, iconButton, setHidden, setText } from './dom';
import { ICONS } from './icons';

/** Espera depois do primeiro snapshot (o splash some em ~600 ms) antes de abrir sozinha. */
export const FIRST_RUN_DELAY_MS = 700;

/** Pode abrir sozinha: a página local, com o servidor dizendo que falta escolher nome e escritório. */
export function needsFirstRun(identity: { configured: boolean } | undefined, a: { network?: boolean; local: boolean; remote: boolean }): boolean {
  return !!identity && identity.configured === false && !a.remote && a.local && a.network === true;
}

/** Erro de um campo (texto para mostrar) ou null se válido. */
export function fieldError(raw: string): string | null {
  if (!raw.trim()) return tr('Preencha este campo.');
  return parseIdentityName(raw) ? null : tr('Use de {0} a {1} caracteres, sem caracteres de controle.', [NET_LIMITS.nameMin, NET_LIMITS.nameMax]);
}

export class FirstRunDialog implements UiComponent {
  readonly el: HTMLDialogElement;
  private readonly nameInput: HTMLInputElement;
  private readonly officeInput: HTMLInputElement;
  private readonly nameError: HTMLElement;
  private readonly officeError: HTMLElement;
  private readonly formError: HTMLElement;
  private readonly title: HTMLElement;
  private readonly lead: HTMLElement;
  private readonly saveBtn: HTMLButtonElement;
  private readonly closeBtn: HTMLButtonElement;
  /** Já abriu sozinha nesta página (não insiste se a pessoa fechar). */
  private autoOpened = false;
  private autoTimer: ReturnType<typeof setTimeout> | null = null;
  private busy = false;
  private editing = false;

  constructor(
    private readonly ctx: UiContext,
    private readonly net: NetworkClient,
  ) {
    const field = (id: string, label: string, hint: string) => {
      const input = h('input', { class: 'ui-input', type: 'text', attrs: { id, maxlength: NET_LIMITS.nameMax * 2, autocomplete: 'off', spellcheck: 'false', 'aria-describedby': `${id}-hint ${id}-err` } });
      const err = h('span', { class: 'ui-first-run__error', role: 'alert', attrs: { id: `${id}-err` }, hidden: true });
      const row = h('label', { class: 'ui-first-run__field', attrs: { for: id } }, h('span', { class: 'ui-first-run__label', text: label }), input, h('span', { class: 'ui-set__hint', text: hint, attrs: { id: `${id}-hint` } }), err);
      input.addEventListener('input', () => setHidden(err, true));
      return { input, err, row };
    };
    const name = field('ui-first-run-name', tr('Seu nome'), tr('Como os colegas veem você na rede.'));
    const office = field('ui-first-run-office', tr('Nome do escritório'), tr('O nome do seu escritório (ex.: "Time de Dados").'));
    this.nameInput = name.input;
    this.officeInput = office.input;
    this.nameError = name.err;
    this.officeError = office.err;
    this.formError = h('p', { class: 'ui-first-run__error', role: 'alert', hidden: true });
    this.saveBtn = h('button', { class: 'ui-btn ui-btn--primary', type: 'submit', text: tr('Salvar') }) as HTMLButtonElement;
    this.closeBtn = iconButton(ICONS.close, tr('Fechar'), () => this.close(), 'ui-icon-btn--sm');
    this.title = h('h2', { attrs: { id: 'ui-first-run-title' } });
    this.lead = h('p', { class: 'ui-first-run__lead' });
    const form = h(
      'form',
      { class: 'ui-first-run__form', attrs: { novalidate: true } },
      name.row,
      office.row,
      h(
        'p',
        { class: 'ui-set__hint' },
        tr('Vai para a rede só um resumo: seu nome, o nome do escritório, quantas salas e agentes, o status deles, os tokens do dia e o uso 5h/semanal. Nunca pastas, conversas, prompts ou e-mails.'),
      ),
      this.formError,
      h('div', { class: 'ui-first-run__actions' }, this.saveBtn),
    );
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      void this.save();
    });
    this.el = h(
      'dialog',
      { class: 'ui-dialog ui-first-run', attrs: { 'aria-labelledby': 'ui-first-run-title' } },
      h('div', { class: 'ui-dialog__head' }, this.title, this.closeBtn),
      h('div', { class: 'ui-dialog__body' }, this.lead, form),
    ) as HTMLDialogElement;
    this.el.addEventListener('close', () => this.ctx.invalidate());
  }

  get isOpen(): boolean {
    return this.el.open;
  }

  /** Abre para escolher (primeira vez) ou editar (Configurações), com os valores atuais. */
  open(opts: { editing?: boolean } = {}): void {
    const id = this.ctx.store.liveSnapshot?.meta.identity;
    this.editing = !!opts.editing || !!id?.configured;
    setText(this.title, this.editing ? tr('Identidade na rede') : tr('Boas-vindas ao OfficeClaude'));
    setText(
      this.lead,
      this.editing
        ? tr('Mude como você e seu escritório aparecem para os colegas conectados na rede.')
        : tr('Escolha seu nome e o nome do seu escritório. É assim que você aparece para os colegas conectados na mesma rede.'),
    );
    this.nameInput.value = id?.name ?? '';
    this.officeInput.value = id?.office ?? '';
    for (const el of [this.nameError, this.officeError, this.formError]) setHidden(el, true);
    this.saveBtn.disabled = false;
    if (!this.el.open) {
      if (typeof this.el.showModal === 'function') this.el.showModal();
      else this.el.setAttribute('open', '');
    }
    requestAnimationFrame(() => (this.nameInput.value ? this.officeInput : this.nameInput).focus());
  }

  close(): void {
    if (typeof this.el.close === 'function' && this.el.open) this.el.close();
    else this.el.removeAttribute('open');
  }

  /** Enquanto devolver true, não abre sozinha (o "Crie seu gestor" já pede nome e escritório). */
  blockedBy?: () => boolean;

  render(): void {
    if (this.autoOpened || this.autoTimer || this.ctx.store.replaying || this.blockedBy?.()) return;
    const identity = this.ctx.store.liveSnapshot?.meta.identity;
    if (!needsFirstRun(identity, access())) return;
    this.autoTimer = setTimeout(() => {
      this.autoTimer = null;
      if (this.autoOpened || this.el.open) return;
      // continua faltando (outra aba pode ter salvo nesse meio-tempo)
      if (!needsFirstRun(this.ctx.store.liveSnapshot?.meta.identity, access())) return;
      this.autoOpened = true;
      // não abre por cima de outro diálogo (a ajuda, por exemplo): tenta de novo no próximo quadro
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
    const nameErr = fieldError(this.nameInput.value);
    const officeErr = fieldError(this.officeInput.value);
    setText(this.nameError, nameErr ?? '');
    setHidden(this.nameError, !nameErr);
    setText(this.officeError, officeErr ?? '');
    setHidden(this.officeError, !officeErr);
    setHidden(this.formError, true);
    if (nameErr || officeErr) {
      (nameErr ? this.nameInput : this.officeInput).focus();
      return;
    }
    this.busy = true;
    this.saveBtn.disabled = true;
    const r = await this.net.saveIdentity({ name: this.nameInput.value, office: this.officeInput.value });
    this.busy = false;
    this.saveBtn.disabled = false;
    if (!r.ok) {
      setText(this.formError, r.error);
      setHidden(this.formError, false);
      return;
    }
    this.ctx.announce(tr('Identidade salva: {0}, {1}.', [r.response.identity.name, r.response.identity.office]));
    this.close();
    this.onSaved?.(r.response.identity.name, r.response.identity.office);
  }

  /** Avisado depois de salvar (o modo demonstração não tem snapshot do servidor para atualizar a barra). */
  onSaved?: (name: string, office: string) => void;
}
