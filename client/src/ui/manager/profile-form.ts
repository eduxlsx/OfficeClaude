// Formulário do Gestor: o nome (o da pessoa), o nome do escritório e a aparência do boneco, com a prévia de corpo
// inteiro (appearance-fields.ts). Usado no primeiro uso (setup.ts) e na aba Perfil do painel do Gestor. O nome e o
// escritório são a identidade da rede (PUT /api/net/identity); a aparência vai para POST /api/manager {op: 'profile'}.
import { appearanceFromSeed } from '../../art';
import type { Appearance } from '../../art/api';
import type { NetworkClient } from '../../net/network';
import { tr } from '../../../../shared/i18n';
import { NET_LIMITS } from '../../../../shared/network/types';
import { AppearanceFields } from '../appearance-fields';
import { changedParts } from '../character-model';
import type { UiContext } from '../context';
import { h, setHidden, setText } from '../dom';
import { fieldError } from '../first-run';
import { managerMeta, managerOp } from './api';

function randomSeed(): number {
  return Math.floor(Math.random() * 0xffffffff);
}

export class ManagerProfileForm {
  readonly el: HTMLElement;
  private readonly fields = new AppearanceFields();
  private readonly nameInput: HTMLInputElement;
  private readonly officeInput: HTMLInputElement;
  private readonly lookBtns: Record<'f' | 'm', HTMLButtonElement>;
  private readonly error: HTMLElement;
  private seed = 0;
  private look: 'f' | 'm' = 'f';
  private base: Appearance | null = null;

  constructor(
    private readonly ctx: UiContext,
    private readonly net: NetworkClient | null,
  ) {
    const input = (label: string, hint: string) => {
      const el = h('input', { class: 'ui-input', type: 'text', attrs: { maxlength: NET_LIMITS.nameMax, autocomplete: 'off', spellcheck: 'false', 'aria-label': label } }) as HTMLInputElement;
      return { el, row: h('label', { class: 'ui-manager__field' }, h('span', { class: 'ui-manager__label', text: label }), el, h('span', { class: 'ui-set__hint', text: hint })) };
    };
    const name = input(tr('Nome do Gestor (o seu)'), tr('Aparece em cima do boneco e assina os e-mails.'));
    const office = input(tr('Nome do escritório'), tr('Vai na assinatura dos e-mails e na rede.'));
    this.nameInput = name.el;
    this.officeInput = office.el;
    const lookBtn = (l: 'f' | 'm', text: string) =>
      h('button', { class: 'ui-office__mode', type: 'button', text, attrs: { role: 'radio' }, on: { click: () => this.setLook(l) } }) as HTMLButtonElement;
    this.lookBtns = { f: lookBtn('f', tr('Feminino')), m: lookBtn('m', tr('Masculino')) };
    const roll = h('button', { class: 'ui-btn ui-btn--sm', type: 'button', text: tr('Sortear'), title: tr('Sortear outra aparência (desfaz as peças escolhidas)'), on: { click: () => this.roll() } });
    this.error = h('p', { class: 'ui-first-run__error', role: 'alert', hidden: true });
    this.el = h(
      'div',
      { class: 'ui-manager__profile' },
      h(
        'div',
        { class: 'ui-char__top' },
        this.fields.preview,
        h('div', { class: 'ui-manager__head' }, name.row, office.row, h('div', { class: 'ui-office__modes', role: 'radiogroup', attrs: { 'aria-label': tr('Corpo') } }, this.lookBtns.f, this.lookBtns.m, roll)),
      ),
      this.fields.groups,
      this.error,
    );
  }

  /** Preenche com o Gestor e a identidade atuais. */
  load(): void {
    const meta = managerMeta(this.ctx);
    const id = this.ctx.store.liveSnapshot?.meta.identity;
    this.nameInput.value = id?.name ?? '';
    this.officeInput.value = id?.office ?? '';
    this.seed = meta?.seed ?? randomSeed();
    this.look = meta?.look ?? 'f';
    this.base = appearanceFromSeed(this.seed, { look: this.look });
    this.fields.set({ ...this.base, ...meta?.parts });
    this.paintLook();
    setHidden(this.error, true);
  }

  focus(): void {
    (this.nameInput.value ? this.officeInput : this.nameInput).focus();
  }

  private setLook(l: 'f' | 'm'): void {
    if (l === this.look) return;
    this.look = l;
    this.base = appearanceFromSeed(this.seed, { look: l });
    this.fields.set({ ...this.base });
    this.paintLook();
  }

  private paintLook(): void {
    for (const l of ['f', 'm'] as const) {
      this.lookBtns[l].classList.toggle('is-on', l === this.look);
      this.lookBtns[l].setAttribute('aria-checked', String(l === this.look));
    }
  }

  private roll(): void {
    this.seed = randomSeed();
    this.base = appearanceFromSeed(this.seed, { look: this.look });
    this.fields.set({ ...this.base });
  }

  private showError(text: string | null): void {
    setText(this.error, text ?? '');
    setHidden(this.error, !text);
  }

  /** Salva identidade (se mudou e a rede existe) e aparência. true = salvou. */
  async save(): Promise<boolean> {
    const draft = this.fields.value;
    if (!draft || !this.base) return false;
    const identity = this.ctx.store.liveSnapshot?.meta.identity;
    const name = this.nameInput.value;
    const office = this.officeInput.value;
    if (identity && this.net && (name.trim() !== identity.name || office.trim() !== identity.office || !identity.configured)) {
      const err = fieldError(name) ?? fieldError(office);
      if (err) {
        this.showError(err);
        (fieldError(name) ? this.nameInput : this.officeInput).focus();
        return false;
      }
      const r = await this.net.saveIdentity({ name, office });
      if (!r.ok) {
        this.showError(r.error);
        return false;
      }
    }
    try {
      await managerOp({ op: 'profile', seed: this.seed, look: this.look, parts: changedParts(this.base, draft) });
    } catch (err) {
      this.showError((err as Error).message);
      return false;
    }
    this.showError(null);
    return true;
  }
}
