// Selo de progresso na barra superior: nível, moedas e barra de XP do escritório (ganhos com trabalho real:
// shared/progress.ts). Clicar abre o painel do escritório. Ao subir de nível, um aviso diz o que foi liberado.
import { unlocksAt, type ProgressInfo } from '../../../../shared/progress';
import type { Notice } from '../../../../shared/types';
import type { UiComponent, UiContext } from '../context';
import { h, setHidden, setText, setTitle } from '../dom';
import { formatInt } from '../format';
import { tr } from '../../../../shared/i18n';
import { canEditOffice } from './api';

/** Fração do nível atual já feita (0..1). */
export function levelFraction(p: ProgressInfo): number {
  const span = p.nextXp - p.levelXp;
  return span <= 0 ? 1 : Math.max(0, Math.min(1, (p.xp - p.levelXp) / span));
}

export class ProgressChip implements UiComponent {
  readonly el: HTMLButtonElement;
  private readonly level: HTMLElement;
  private readonly coins: HTMLElement;
  private readonly fill: HTMLElement;
  private lastLevel = 0;

  constructor(
    private readonly ctx: UiContext,
    onClick: () => void,
    private readonly notify: (n: Notice) => void,
  ) {
    this.level = h('span', { class: 'ui-level-chip__lvl' });
    this.coins = h('span', { class: 'ui-level-chip__coins' });
    this.fill = h('span', { class: 'ui-level-chip__fill' });
    this.el = h(
      'button',
      { class: 'ui-level-chip', type: 'button', hidden: true, attrs: { 'aria-haspopup': 'dialog' }, on: { click: onClick } },
      this.level,
      h('span', { class: 'ui-level-chip__coin', attrs: { 'aria-hidden': 'true' } }),
      this.coins,
      h('span', { class: 'ui-level-chip__bar', attrs: { 'aria-hidden': 'true' } }, this.fill),
    );
  }

  render(): void {
    const p = this.ctx.store.snapshot?.meta.progress;
    const show = !!p && canEditOffice(this.ctx);
    setHidden(this.el, !show);
    if (!p || !show) return;
    setText(this.level, tr('Nv {0}', [p.level]));
    setText(this.coins, formatInt(p.coins));
    this.fill.style.width = `${Math.round(levelFraction(p) * 100)}%`;
    setTitle(
      this.el,
      tr('Escritório nível {0} · {1} moedas · {2}/{3} XP. Ganhe com trabalho real: tarefas concluídas, pedidos, subagentes e dias seguidos. Clique para montar o escritório.', [
        p.level,
        formatInt(p.coins),
        formatInt(p.xp),
        formatInt(p.nextXp),
      ]),
    );
    if (this.lastLevel && p.level > this.lastLevel) {
      const got: string[] = [];
      for (let l = this.lastLevel + 1; l <= p.level; l++) for (const u of unlocksAt(l)) got.push(tr(u.what));
      const text = got.length ? tr('Nível {0}! Liberou: {1}.', [p.level, got.slice(0, 6).join(', ') + (got.length > 6 ? '…' : '')]) : tr('Nível {0}!', [p.level]);
      this.notify({ id: `level-${p.level}`, level: 'success', text, at: Date.now() });
      this.ctx.announce(text);
    }
    this.lastLevel = p.level;
  }
}
