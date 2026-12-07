// Painel do Gestor (botão na barra superior e clique no boneco; só pela página do próprio computador):
//   Nova demanda: o pedido, o setor (sugerido pelo texto), quem recebe (opcional) e se vai também como pedido de verdade;
//   Correio: todos os e-mails do Gestor, formatados na hora (shared/demand.ts), com filtro, lido e arquivo;
//   Perfil: nome, aparência e nome do escritório (profile-form.ts).
// Os textos que vêm do servidor entram só como texto (h()/textContent).
import { classifyDemand, formatEmail, sectorName } from '../../../../shared/demand';
import { intlLocale, tr } from '../../../../shared/i18n';
import { MAIL_SECTORS, type Mail, type MailSector, type MailState } from '../../../../shared/manager';
import type { AgentInfo } from '../../../../shared/types';
import type { NetworkClient } from '../../net/network';
import type { UiComponent, UiContext } from '../context';
import { h, iconButton, setAttr, setHidden, setText } from '../dom';
import { ICONS } from '../icons';
import { canUseManager, managerMeta, managerOp, type MailBox } from './api';
import { ManagerProfileForm } from './profile-form';

type Tab = 'demand' | 'mail' | 'profile';
type Filter = 'all' | 'done' | 'pending' | 'unread' | 'archived';

const STATE_NAMES: Readonly<Record<MailState, string>> = {
  pending: 'Pendente no setor',
  delivered: 'Não lido',
  read: 'Lido',
  archived: 'Arquivado',
};

/** E-mail formatado no idioma da página. */
export function mailView(m: Mail, managerName: string, officeName: string) {
  return formatEmail({
    sector: m.sector,
    text: m.text,
    at: m.at,
    toName: m.toName,
    managerName,
    officeName,
    locale: intlLocale(),
    ...(m.source === 'done' ? { source: 'done' as const, tasks: m.tasks, minutes: m.minutes } : {}),
  });
}

export class ManagerPanel implements UiComponent {
  readonly el: HTMLElement;
  readonly button: HTMLButtonElement;
  private readonly badge: HTMLElement;
  private readonly msg: HTMLElement;
  private readonly tabs: Record<Tab, HTMLButtonElement>;
  private readonly bodies: Record<Tab, HTMLElement>;
  private readonly profile: ManagerProfileForm;
  private tab: Tab = 'demand';
  private filter: Filter = 'all';
  private sectorFilter: MailSector | '' = '';
  private openMail = '';
  private drawn = '';
  private busy = false;
  // nova demanda (mantida entre aberturas)
  private readonly text: HTMLTextAreaElement;
  private readonly sector: HTMLSelectElement;
  private readonly agent: HTMLSelectElement;
  private readonly deliver: HTMLInputElement;
  private readonly sendBtn: HTMLButtonElement;
  private readonly deliverRow: HTMLElement;

  constructor(
    private readonly ctx: UiContext,
    private readonly box: MailBox,
    net: NetworkClient | null,
  ) {
    this.button = iconButton(ICONS.mail, tr('Gestor: nova demanda e correio'), () => this.toggle(), 'ui-manager-btn');
    this.badge = h('span', { class: 'ui-manager-btn__badge', hidden: true, attrs: { 'aria-hidden': 'true' } });
    this.button.append(this.badge);
    setAttr(this.button, 'aria-haspopup', 'dialog');
    setAttr(this.button, 'aria-expanded', 'false');
    this.button.hidden = true;
    this.profile = new ManagerProfileForm(ctx, net);

    this.msg = h('p', { class: 'ui-office__msg', role: 'status', hidden: true });
    const tabBtn = (t: Tab, label: string) => h('button', { class: 'ui-office__tab', type: 'button', text: label, attrs: { role: 'tab' }, on: { click: () => this.setTab(t) } }) as HTMLButtonElement;
    this.tabs = { demand: tabBtn('demand', tr('Nova demanda')), mail: tabBtn('mail', tr('Correio')), profile: tabBtn('profile', tr('Perfil')) };
    this.bodies = {
      demand: h('div', { class: 'ui-office__body' }),
      mail: h('div', { class: 'ui-office__body', hidden: true }),
      profile: h('div', { class: 'ui-office__body', hidden: true }),
    };

    // ---- nova demanda
    this.text = h('textarea', { class: 'ui-input ui-manager__text', attrs: { rows: 5, maxlength: 2000, 'aria-label': tr('Demanda'), placeholder: tr('Ex.: Editar o vídeo de lançamento com legendas em português') } }) as HTMLTextAreaElement;
    this.sector = h('select', { class: 'ui-office__select', attrs: { 'aria-label': tr('Setor') } }) as HTMLSelectElement;
    this.agent = h('select', { class: 'ui-office__select', attrs: { 'aria-label': tr('Quem recebe') } }) as HTMLSelectElement;
    this.deliver = h('input', { type: 'checkbox', attrs: { checked: true } }) as HTMLInputElement;
    this.deliverRow = h('label', { class: 'ui-manager__check' }, this.deliver, h('span', { text: tr('Enviar também como pedido ao agente (ele começa a trabalhar nisso)') }));
    this.sendBtn = h('button', { class: 'ui-btn ui-btn--primary', type: 'button', text: tr('Enviar e-mail'), on: { click: () => void this.send() } }) as HTMLButtonElement;
    this.text.addEventListener('input', () => this.refreshSectors());
    this.sector.addEventListener('change', () => this.refreshAgents());
    this.agent.addEventListener('change', () => this.refreshDeliver());
    this.bodies.demand.append(
      h('p', { class: 'ui-office__note', text: tr('O Gestor formaliza o pedido num e-mail para o setor responsável. Escolha quem recebe, ou deixe na caixa do setor: o primeiro agente que chegar a uma sala do setor recebe.') }),
      this.text,
      h('div', { class: 'ui-manager__row' }, h('span', { class: 'ui-manager__label', text: tr('Setor') }), this.sector),
      h('div', { class: 'ui-manager__row' }, h('span', { class: 'ui-manager__label', text: tr('Quem recebe') }), this.agent),
      this.deliverRow,
      h('div', { class: 'ui-office__add' }, this.sendBtn),
    );

    // ---- perfil
    const saveProfile = h('button', { class: 'ui-btn ui-btn--primary', type: 'button', text: tr('Salvar'), on: { click: () => void this.saveProfile() } });
    this.bodies.profile.append(this.profile.el, h('div', { class: 'ui-office__add' }, saveProfile));

    const close = iconButton(ICONS.close, tr('Fechar painel do Gestor'), () => this.hide(), 'ui-icon-btn--sm');
    this.el = h(
      'div',
      { class: 'ui-popover ui-office ui-manager', role: 'dialog', tabIndex: -1, attrs: { 'aria-label': tr('Gestor'), id: 'ui-manager-panel', popover: 'auto' } },
      h('div', { class: 'ui-popover__head' }, h('h2', { text: tr('Gestor') }), close),
      h('div', { class: 'ui-office__tabs', role: 'tablist' }, this.tabs.demand, this.tabs.mail, this.tabs.profile),
      this.msg,
      this.bodies.demand,
      this.bodies.mail,
      this.bodies.profile,
    );
    this.el.addEventListener('toggle', () => {
      const open = this.isOpen;
      setAttr(this.button, 'aria-expanded', String(open));
      this.button.classList.toggle('is-on', open);
      this.ctx.root.classList.toggle('has-popover', open);
    });
    this.setTab('demand', false);
  }

  get isOpen(): boolean {
    try {
      return this.el.matches(':popover-open');
    } catch {
      return this.el.classList?.contains?.('is-open') ?? false;
    }
  }

  toggle(): void {
    if (this.isOpen) this.hide();
    else this.show();
  }

  /** Abre (numa aba, se dada). */
  show(tab?: Tab): void {
    if (!canUseManager(this.ctx)) return;
    const r = this.button.getBoundingClientRect();
    this.el.style.top = `${Math.round((r.bottom || 48) + 8)}px`;
    if (typeof this.el.showPopover === 'function') this.el.showPopover();
    else this.el.classList.add('is-open');
    this.setTab(tab ?? this.tab, false);
    this.refreshSectors();
    this.drawn = '';
    this.render();
  }

  hide(): void {
    if (typeof this.el.hidePopover === 'function' && this.isOpen) this.el.hidePopover();
    this.el.classList.remove('is-open');
  }

  private setTab(t: Tab, draw = true): void {
    this.tab = t;
    for (const k of Object.keys(this.tabs) as Tab[]) {
      setAttr(this.tabs[k], 'aria-selected', String(k === t));
      this.tabs[k].classList.toggle('is-on', k === t);
      setHidden(this.bodies[k], k !== t);
    }
    if (t === 'profile') this.profile.load();
    this.say('');
    this.drawn = '';
    if (draw) this.render();
  }

  private say(text: string, bad = false): void {
    setText(this.msg, text);
    this.msg.classList.toggle('is-bad', bad);
    setHidden(this.msg, !text);
  }

  render(): void {
    const allowed = canUseManager(this.ctx);
    setHidden(this.button, !allowed);
    if (!allowed) {
      if (this.isOpen) this.hide();
      return;
    }
    this.box.sync();
    const meta = managerMeta(this.ctx);
    const count = (meta?.mail.unread ?? 0) + (meta?.mail.pending ?? 0);
    setText(this.badge, count > 99 ? '99+' : String(count));
    setHidden(this.badge, count === 0);
    this.button.title = count ? tr('Gestor: {0} e-mails não lidos ou pendentes', [count]) : tr('Gestor: nova demanda e correio');
    if (!this.isOpen) return;
    if (this.tab === 'demand') {
      const key = JSON.stringify(['d', this.agentsKey()]);
      if (key !== this.drawn) {
        this.drawn = key;
        this.refreshAgents();
      }
    } else if (this.tab === 'mail') {
      const id = this.ctx.store.liveSnapshot?.meta.identity;
      const key = JSON.stringify(['m', this.box.mails.length, this.box.mails[0]?.id, this.box.mails.map((m) => m.state).join(''), this.filter, this.sectorFilter, this.openMail, id?.name, id?.office, this.box.error]);
      if (key !== this.drawn) {
        this.drawn = key;
        this.renderMail();
      }
    }
  }

  // ------------------------------------------------------------------ nova demanda

  /** Agentes que podem receber: principais presentes (não offline nem concluídos). */
  private candidates(): AgentInfo[] {
    return (this.ctx.store.liveSnapshot?.agents ?? []).filter((a) => a.kind === 'main' && a.status !== 'offline' && a.status !== 'done');
  }

  private agentsKey(): string {
    return this.candidates()
      .map((a) => `${a.id}:${a.name}:${a.canMessage ? 1 : 0}`)
      .join('|');
  }

  private refreshSectors(): void {
    const keep = this.sector.value;
    const guess = classifyDemand(this.text.value);
    this.sector.replaceChildren(
      h('option', { text: tr('Automático ({0})', [sectorName(guess)]), attrs: { value: '' } }),
      ...MAIL_SECTORS.map((s) => h('option', { text: sectorName(s), attrs: { value: s } })),
    );
    this.sector.value = keep;
    this.refreshAgents();
  }

  private refreshAgents(): void {
    const keep = this.agent.value;
    const list = this.candidates();
    const rooms = new Map((this.ctx.store.liveSnapshot?.rooms ?? []).map((r) => [r.id, r.name]));
    this.agent.replaceChildren(
      h('option', { text: tr('Ninguém: fica na caixa do setor'), attrs: { value: '' } }),
      ...list.map((a) => h('option', { text: rooms.get(a.roomId) ? `${a.name} · ${rooms.get(a.roomId)}` : a.name, attrs: { value: a.id } })),
    );
    this.agent.value = list.some((a) => a.id === keep) ? keep : '';
    this.refreshDeliver();
  }

  private refreshDeliver(): void {
    const a = this.candidates().find((x) => x.id === this.agent.value);
    const can = !!a?.canMessage;
    this.deliver.disabled = !can;
    setHidden(this.deliverRow, !a);
    this.deliverRow.title = a && !can ? tr('Este agente não recebe pedidos pelo escritório agora (sessão sem o plugin de mensagens).') : '';
  }

  private async send(): Promise<void> {
    if (this.busy) return;
    const text = this.text.value.trim();
    if (!text) {
      this.say(tr('Escreva a demanda.'), true);
      this.text.focus();
      return;
    }
    this.busy = true;
    this.sendBtn.disabled = true;
    const agentId = this.agent.value;
    try {
      const r = await managerOp({ op: 'send', text, sector: this.sector.value, agentId: agentId || undefined, deliver: !!agentId && !this.deliver.disabled && this.deliver.checked });
      this.box.replace(r.mails);
      const m = r.mail;
      const where = m ? sectorName(m.sector) : '';
      let line = m?.toName ? tr('E-mail enviado para {0} (setor de {1}).', [m.toName, where]) : tr('Demanda na caixa do setor de {0}: vai para o primeiro agente que chegar lá.', [where]);
      if (r.delivered && !r.delivered.ok) line += ' ' + tr('O pedido não foi entregue ao agente: {0}.', [r.delivered.reason]);
      else if (r.delivered?.ok) line += ' ' + tr('O pedido também foi entregue ao agente.');
      this.say(line, !!r.delivered && !r.delivered.ok);
      this.ctx.announce(line);
      this.text.value = '';
      this.refreshSectors();
    } catch (err) {
      this.say((err as Error).message, true);
    } finally {
      this.busy = false;
      this.sendBtn.disabled = false;
    }
  }

  // ------------------------------------------------------------------ correio

  private visible(m: Mail): boolean {
    if (this.sectorFilter && m.sector !== this.sectorFilter) return false;
    switch (this.filter) {
      case 'done':
        return m.source === 'done' && m.state !== 'archived';
      case 'pending':
        return m.state === 'pending';
      case 'unread':
        return m.state === 'delivered';
      case 'archived':
        return m.state === 'archived';
      default:
        return m.state !== 'archived';
    }
  }

  private renderMail(): void {
    const body = this.bodies.mail;
    const id = this.ctx.store.liveSnapshot?.meta.identity;
    const filter = h('select', { class: 'ui-office__select', attrs: { 'aria-label': tr('Mostrar') } }) as HTMLSelectElement;
    for (const [v, label] of [
      ['all', tr('Todos')],
      ['unread', tr('Não lidos')],
      ['done', tr('Demandas concluídas')],
      ['pending', tr('Pendentes no setor')],
      ['archived', tr('Arquivados')],
    ] as const)
      filter.append(h('option', { text: label, attrs: { value: v } }));
    filter.value = this.filter;
    filter.addEventListener('change', () => {
      this.filter = filter.value as Filter;
      this.render();
    });
    const sector = h('select', { class: 'ui-office__select', attrs: { 'aria-label': tr('Setor') } }) as HTMLSelectElement;
    sector.append(h('option', { text: tr('Todos os setores'), attrs: { value: '' } }), ...MAIL_SECTORS.map((s) => h('option', { text: sectorName(s), attrs: { value: s } })));
    sector.value = this.sectorFilter;
    sector.addEventListener('change', () => {
      this.sectorFilter = sector.value as MailSector | '';
      this.render();
    });
    const list = this.box.mails.filter((m) => this.visible(m));
    const ul = h('ul', { class: 'ui-manager__mails' });
    for (const m of list.slice(0, 100)) ul.append(this.mailRow(m, id?.name ?? '', id?.office ?? ''));
    body.replaceChildren(
      h('div', { class: 'ui-manager__filters' }, filter, sector),
      ...(this.box.error ? [h('p', { class: 'ui-office__msg is-bad', text: this.box.error })] : []),
      list.length ? ul : h('p', { class: 'ui-office__note', text: tr('Nenhum e-mail aqui. Cada pedido aos agentes e cada nova demanda viram um e-mail do Gestor.') }),
    );
  }

  private mailRow(m: Mail, managerName: string, officeName: string): HTMLElement {
    const e = mailView(m, managerName, officeName);
    const open = this.openMail === m.id;
    const head = h(
      'button',
      { class: 'ui-manager__mail-head', type: 'button', attrs: { 'aria-expanded': String(open) }, on: { click: () => this.toggleMail(m) } },
      h('span', { class: `ui-manager__dot is-${m.state}`, attrs: { 'aria-hidden': 'true' } }),
      h('span', { class: 'ui-manager__subject', text: e.subject }),
      h('span', { class: 'ui-manager__meta', text: `${m.source === 'done' ? `✅ ${tr('De {0}', [m.toName ?? tr('agente')])}` : (m.toName ?? tr('Setor de {0}', [sectorName(m.sector)]))} · ${e.date}` }),
    );
    const li = h('li', { class: 'ui-manager__mail' + (m.state === 'delivered' || m.state === 'pending' ? ' is-new' : '') }, head);
    if (open) {
      const act = (text: string, op: string) => h('button', { class: 'ui-btn ui-btn--sm', type: 'button', text, on: { click: () => void this.mailOp(op, m.id) } });
      li.append(
        h(
          'div',
          { class: 'ui-manager__letter' },
          h('div', { class: 'ui-manager__hdr', text: tr('De: {0}', [e.from]) }),
          h('div', { class: 'ui-manager__hdr', text: tr('Para: {0}', [e.to]) }),
          h('div', { class: 'ui-manager__hdr', text: tr('Assunto: {0}', [e.subject]) }),
          h('div', { class: 'ui-manager__hdr', text: `${tr(STATE_NAMES[m.state])} · ${m.source === 'done' ? tr('demanda concluída pelo agente') : m.source === 'prompt' ? tr('pedido feito ao agente') : tr('nova demanda')}` }),
          h('pre', { class: 'ui-manager__body', text: e.body.join('\n') }),
          h(
            'div',
            { class: 'ui-office__actions' },
            m.state === 'archived' ? act(tr('Desarquivar'), 'unarchive') : act(tr('Arquivar'), 'archive'),
            h('button', { class: 'ui-btn ui-btn--sm', type: 'button', text: tr('Copiar pedido'), on: { click: () => void this.copy(m.text) } }),
            ...(m.to && this.ctx.agent(m.to) ? [h('button', { class: 'ui-btn ui-btn--sm', type: 'button', text: tr('Ver agente'), on: { click: () => this.showAgent(m.to!) } })] : []),
          ),
        ),
      );
    }
    return li;
  }

  private toggleMail(m: Mail): void {
    this.openMail = this.openMail === m.id ? '' : m.id;
    if (this.openMail && m.state === 'delivered') void this.mailOp('read', m.id, true);
    this.render();
  }

  private async mailOp(op: string, id: string, quiet = false): Promise<void> {
    try {
      const r = await managerOp({ op, id });
      this.box.replace(r.mails);
    } catch (err) {
      if (!quiet) this.say((err as Error).message, true);
    }
  }

  private async copy(text: string): Promise<void> {
    try {
      await navigator.clipboard.writeText(text);
      this.say(tr('Pedido copiado.'));
    } catch {
      this.say(tr('Não deu para copiar.'), true);
    }
  }

  private showAgent(id: string): void {
    this.hide();
    this.ctx.select({ type: 'agent', id }, { focus: true });
  }

  private async saveProfile(): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    const ok = await this.profile.save();
    this.busy = false;
    if (ok) this.say(tr('Gestor salvo.'));
  }
}

