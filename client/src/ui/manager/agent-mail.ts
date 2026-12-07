// Seção "E-mails do Gestor" na gaveta de um agente: os e-mails que caíram para ele (mais novos primeiro). Só na página
// do próprio computador (o texto dos e-mails não vai para o celular). Todo texto entra por textContent.
import { tr } from '../../../../shared/i18n';
import type { Mail } from '../../../../shared/manager';
import type { UiContext } from '../context';
import { h, setHidden } from '../dom';
import { relativeTime } from '../format';
import { canUseManager, type MailBox } from './api';
import { mailView } from './panel';

const SHOWN = 8;

export class AgentMailSection {
  readonly el: HTMLElement;
  mailBox: MailBox | null = null;
  private readonly list: HTMLElement;
  private sig = '';
  private readonly opened = new Set<string>();

  constructor(private readonly ctx: UiContext) {
    this.list = h('ul', { class: 'ui-manager__agent-mails' });
    this.el = h('section', { class: 'ui-sec', hidden: true }, h('div', { class: 'ui-sec__head' }, h('h3', { class: 'ui-sec__title', text: tr('E-mails do Gestor') })), this.list);
  }

  render(agentId: string): void {
    const mails = this.mailBox && canUseManager(this.ctx) ? this.mailBox.forAgent(agentId).slice().sort((a, b) => b.at - a.at).slice(0, SHOWN) : [];
    setHidden(this.el, mails.length === 0);
    const id = this.ctx.store.liveSnapshot?.meta.identity;
    const now = this.ctx.now();
    const sig = `${agentId}|${Math.floor(now / 30_000)}|${id?.name ?? ''}|${id?.office ?? ''}|${mails.map((m) => `${m.id}:${m.state}`).join(',')}`;
    if (sig === this.sig) return;
    this.sig = sig;
    this.list.replaceChildren(...mails.map((m) => this.item(m, id?.name ?? '', id?.office ?? '', now)));
  }

  private item(m: Mail, managerName: string, officeName: string, now: number): HTMLElement {
    const v = mailView(m, managerName, officeName);
    const isOpen = this.opened.has(m.id);
    const body = h('div', { class: 'ui-manager__letter', hidden: !isOpen }, h('pre', { class: 'ui-manager__body', text: v.body.join('\n') }));
    const head = h(
      'button',
      { class: 'ui-manager__mail-head', type: 'button', attrs: { 'aria-expanded': String(isOpen) } },
      h('span', { class: 'ui-manager__subject', text: v.subject }),
      h('span', { class: 'ui-manager__meta', text: relativeTime(m.at, now) }),
    );
    head.addEventListener('click', () => {
      const open = body.hidden;
      setHidden(body, !open);
      head.setAttribute('aria-expanded', String(open));
      if (open) this.opened.add(m.id);
      else this.opened.delete(m.id);
    });
    const li = h('li', { class: `ui-manager__mail${m.state === 'delivered' ? ' is-new' : ''}` }, head, body);
    return li;
  }
}
