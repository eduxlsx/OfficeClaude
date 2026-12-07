// Painel do escritório (botão na barra superior, só pela página do próprio computador): o modo das salas, as áreas
// (abrir, mudar o tipo, renomear, sala dupla, mobiliar, voltar ao padrão, remover), em que sala cada projeto
// trabalha e a loja de móveis. Tudo passa pelo servidor (POST /api/office), que confere nível e moedas.
import {
  AREA_TYPES,
  areaTypeName,
  CATALOG,
  OFFICE_MODES,
  type AreaType,
  type CatalogCategory,
  type OfficeArea,
  type OfficeMode,
  MAX_RESIDENTS,
} from '../../../../shared/office';
import { AREA_TYPE_LEVEL, AREA_TYPE_PRICE, EXPAND_LEVEL, EXPAND_PRICE, maxAreas, MODE_LEVEL } from '../../../../shared/progress';
import { tr } from '../../../../shared/i18n';
import type { UiComponent, UiContext } from '../context';
import { h, iconButton, setAttr, setHidden, setText } from '../dom';
import { formatInt } from '../format';
import { ICONS } from '../icons';
import { canEditOffice, officeOp, officeState, type OfficeState } from './api';
import { FurnishEditor } from './furnish';
import { levelFraction } from './progress-chip';
import { renderBank } from './bank';
import { sellPrice } from '../../../../shared/economy';
import type { LoanAction, LoansResponse } from '../../../../shared/network/social';
import type { NetworkClient } from '../../net/network';

export const MODE_NAMES: Readonly<Record<OfficeMode, string>> = {
  typed: 'Por tipo',
  project: 'Por projeto',
  open: 'Todos juntos',
};

const MODE_HINTS: Readonly<Record<OfficeMode, string>> = {
  typed: 'Cada agente vai para a sala do que está fazendo: código, vídeo, design ou redação.',
  project: 'Uma sala por projeto, como antes.',
  open: 'Uma sala grande só, com todo mundo trabalhando junto.',
};

export const CATEGORY_NAMES: Readonly<Record<CatalogCategory, string>> = {
  desks: 'Mesas de trabalho',
  seats: 'Assentos',
  tables: 'Mesas',
  decor: 'Decoração',
  plants: 'Plantas',
  wall: 'Parede',
  video: 'Vídeo',
  design: 'Design',
  writing: 'Redação',
  code: 'Código',
  manager: 'Sala do Gestor',
  meeting: 'Sala de reuniões',
};

/** Cor de cada tipo de sala (a mesma do piso no mundo, mais forte). */
export const TYPE_COLOR: Readonly<Record<AreaType, string>> = {
  code: '#4f78b8',
  video: '#8a63c9',
  design: '#d0668f',
  writing: '#b5804f',
  general: '#4f9a6b',
  manager: '#c9a24a',
  meeting: '#6f8fd8',
};

type Tab = 'rooms' | 'shop' | 'bank';

export class OfficePanel implements UiComponent {
  readonly el: HTMLElement;
  readonly button: HTMLButtonElement;
  private readonly editor: FurnishEditor;
  private readonly head: HTMLElement;
  private readonly levelText: HTMLElement;
  private readonly coinsText: HTMLElement;
  private readonly bar: HTMLElement;
  private readonly msg: HTMLElement;
  private readonly tabs: Record<Tab, HTMLButtonElement>;
  private readonly bodies: Record<Tab, HTMLElement>;
  private tab: Tab = 'rooms';
  private drawn = '';
  private busy = false;
  private loans: LoansResponse | null = null;
  private loansTimer: ReturnType<typeof setInterval> | null = null;

  constructor(
    private readonly ctx: UiContext,
    private readonly net?: NetworkClient,
  ) {
    this.editor = new FurnishEditor(ctx, () => this.render());
    ctx.root.append(this.editor.el);
    this.button = iconButton(ICONS.office, tr('Escritório: salas, móveis e loja'), () => this.toggle(), 'ui-office-btn');
    setAttr(this.button, 'aria-haspopup', 'dialog');
    setAttr(this.button, 'aria-expanded', 'false');
    this.button.hidden = true;

    this.levelText = h('strong', { class: 'ui-office__lvl' });
    this.coinsText = h('span', { class: 'ui-office__coins' });
    this.bar = h('span', { class: 'ui-office__fill' });
    this.head = h(
      'div',
      { class: 'ui-office__progress' },
      this.levelText,
      h('span', { class: 'ui-office__bar', attrs: { 'aria-hidden': 'true' } }, this.bar),
      h('span', { class: 'ui-level-chip__coin', attrs: { 'aria-hidden': 'true' } }),
      this.coinsText,
    );
    this.msg = h('p', { class: 'ui-office__msg', role: 'status', hidden: true });
    const tabBtn = (t: Tab, label: string) =>
      h('button', { class: 'ui-office__tab', type: 'button', text: label, attrs: { role: 'tab' }, on: { click: () => this.setTab(t) } });
    this.tabs = { rooms: tabBtn('rooms', tr('Salas')), shop: tabBtn('shop', tr('Loja')), bank: tabBtn('bank', tr('Banco')) };
    this.bodies = { rooms: h('div', { class: 'ui-office__body' }), shop: h('div', { class: 'ui-office__body', hidden: true }), bank: h('div', { class: 'ui-office__body', hidden: true }) };
    const close = iconButton(ICONS.close, tr('Fechar painel do escritório'), () => this.hide(), 'ui-icon-btn--sm');
    this.el = h(
      'div',
      { class: 'ui-popover ui-office', role: 'dialog', tabIndex: -1, attrs: { 'aria-label': tr('Escritório'), id: 'ui-office-panel', popover: 'auto' } },
      h('div', { class: 'ui-popover__head' }, h('h2', { text: tr('Escritório') }), close),
      this.head,
      h(
        'p',
        { class: 'ui-office__hint', text: tr('XP e moedas vêm só do trabalho real dos agentes: tarefas concluídas, pedidos respondidos, subagentes e dias seguidos de uso.') },
      ),
      h('div', { class: 'ui-office__tabs', role: 'tablist' }, this.tabs.rooms, this.tabs.shop, this.tabs.bank),
      this.msg,
      this.bodies.rooms,
      this.bodies.shop,
      this.bodies.bank,
    );
    this.el.addEventListener('toggle', () => {
      const open = this.isOpen;
      setAttr(this.button, 'aria-expanded', String(open));
      this.button.classList.toggle('is-on', open);
      this.ctx.root.classList.toggle('has-popover', open);
      this.watchLoans();
    });
    this.setTab('rooms', false);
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

  show(): void {
    const r = this.button.getBoundingClientRect();
    this.el.style.top = `${Math.round(r.bottom + 8)}px`;
    if (typeof this.el.showPopover === 'function') this.el.showPopover();
    else this.el.classList.add('is-open');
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
    this.drawn = '';
    this.watchLoans();
    if (draw) this.render();
  }

  /** Com a aba Banco aberta, os empréstimos são lidos a cada 5 s (as respostas dos colegas chegam pela rede). */
  private watchLoans(): void {
    const on = this.isOpen && this.tab === 'bank' && !!this.net?.loans;
    if (on && !this.loansTimer) {
      const load = async () => {
        const r = (await this.net?.loans?.()) ?? null;
        if (r) {
          this.loans = r;
          this.render();
        }
      };
      void load();
      this.loansTimer = setInterval(() => void load(), 5_000);
    } else if (!on && this.loansTimer) {
      clearInterval(this.loansTimer);
      this.loansTimer = null;
    }
  }

  private async loanAct(a: LoanAction, ok: string): Promise<void> {
    if (this.busy || !this.net?.loanAction) return;
    this.busy = true;
    this.render();
    try {
      const r = await this.net.loanAction(a);
      if (r.ok) {
        this.loans = r.response;
        this.say(ok);
      } else this.say(r.error, true);
    } finally {
      this.busy = false;
      this.drawn = '';
      this.render();
    }
  }

  private say(text: string, bad = false): void {
    setText(this.msg, text);
    this.msg.classList.toggle('is-bad', bad);
    setHidden(this.msg, !text);
  }

  /** Manda a operação; o snapshot traz o estado novo (e redesenha o painel). */
  private async run(op: Record<string, unknown>, ok?: string): Promise<OfficeState | null> {
    if (this.busy) return null;
    this.busy = true;
    try {
      const st = await officeOp(op);
      this.say(ok ?? '');
      return st;
    } catch (err) {
      this.say((err as Error).message, true);
      return null;
    } finally {
      this.busy = false;
      this.drawn = '';
      this.render();
    }
  }

  render(): void {
    const allowed = canEditOffice(this.ctx);
    setHidden(this.button, !allowed);
    if (!allowed) {
      if (this.isOpen) this.hide();
      return;
    }
    // empréstimo esperando uma resposta sua: bolinha no botão
    const pending = this.ctx.store.liveSnapshot?.meta.bank?.pending ?? 0;
    this.button.classList.toggle('has-alert', pending > 0);
    setAttr(this.button, 'title', pending > 0 ? tr('Escritório: {0} empréstimo(s) esperando sua resposta no Banco', [pending]) : tr('Escritório: salas, móveis e loja'));
    if (!this.isOpen) return;
    const st = officeState(this.ctx);
    if (!st) return;
    const projects = (this.ctx.store.snapshot?.rooms ?? []).map((r) => `${r.id}=${r.name}`).join('|');
    const key = JSON.stringify([this.tab, st, projects, this.busy, this.tab === 'bank' ? this.loans : null]);
    if (key === this.drawn) return;
    this.drawn = key;
    const p = st.progress;
    setText(this.levelText, tr('Nível {0}', [p.level]));
    setText(this.coinsText, tr('{0} moedas', [formatInt(p.coins)]));
    this.bar.style.width = `${Math.round(levelFraction(p) * 100)}%`;
    this.head.title = tr('{0}/{1} XP para o nível {2}', [formatInt(p.xp), formatInt(p.nextXp), p.level + 1]);
    if (this.tab === 'rooms') this.renderRooms(st);
    else if (this.tab === 'bank') renderBank(this.bodies.bank, { progress: p, loans: this.loans, busy: this.busy, act: (a, ok) => void this.loanAct(a, ok), now: Date.now() });
    else this.renderShop(st);
  }

  // ------------------------------------------------------------------ salas

  private renderRooms(st: OfficeState): void {
    const { office, progress } = st;
    const lvl = progress.level;
    const body = this.bodies.rooms;
    body.replaceChildren();

    // conversas paradas: o app do Claude deixa o processo de cada conversa vivo, e a sala não fecha sozinha
    const clear = h('button', {
      class: 'ui-btn ui-btn--sm',
      type: 'button',
      text: tr('Limpar conversas paradas'),
      title: tr('Tira do escritório os agentes ociosos; cada um volta sozinho quando a conversa dele trabalhar de novo'),
      on: {
        click: async () => {
          const r = (await this.run({ op: 'clearIdle' })) as (OfficeState & { cleared?: number }) | null;
          if (r) this.say(r.cleared ? tr('{0} conversa(s) parada(s) saíram do escritório.', [r.cleared]) : tr('Nenhuma conversa parada agora.'));
        },
      },
    }) as HTMLButtonElement;
    clear.disabled = this.busy;
    body.append(
      h('h3', { class: 'ui-office__h', text: tr('Conversas paradas') }),
      h('p', { class: 'ui-office__note', text: tr('Cada conversa aberta no Claude vira um agente, mesmo parada. Limpe as ociosas: elas voltam quando trabalharem de novo.') }),
      h('div', { class: 'ui-office__clear' }, clear),
    );

    // moradores: personagens sem sessão, só para a vida social
    const residents = office.residents ?? [];
    body.append(
      h('h3', { class: 'ui-office__h', text: tr('Moradores ({0} de {1})', [residents.length, MAX_RESIDENTS]) }),
      h('p', { class: 'ui-office__note', text: tr('Personagens que vivem no escritório mesmo sem sessões: jogam, conversam e tomam café com a equipe. Não trabalham, não rendem moedas e não aparecem para os colegas da rede.') }),
    );
    if (residents.length) {
      body.append(
        h(
          'ul',
          { class: 'ui-office__residents' },
          ...residents.map((r) => {
            const rm = h('button', {
              class: 'ui-btn ui-btn--sm',
              type: 'button',
              text: tr('Remover'),
              title: tr('{0} sai do escritório', [r.name]),
              on: { click: () => void this.run({ op: 'removeResident', id: r.id }, tr('{0} saiu do escritório.', [r.name])) },
            }) as HTMLButtonElement;
            rm.disabled = this.busy;
            return h('li', { class: 'ui-office__resident' }, h('span', { class: 'ui-office__item-name', text: r.name }), rm);
          }),
        ),
      );
    }
    if (residents.length < MAX_RESIDENTS) {
      const nameIn = h('input', { class: 'ui-input', attrs: { type: 'text', maxlength: '24', placeholder: tr('Nome (opcional)'), 'aria-label': tr('Nome do morador') } }) as HTMLInputElement;
      const add = h('button', {
        class: 'ui-btn ui-btn--sm',
        type: 'button',
        text: tr('Adicionar morador'),
        on: { click: () => void this.run({ op: 'addResident', name: nameIn.value.trim() }, tr('Morador novo no escritório!')) },
      }) as HTMLButtonElement;
      add.disabled = this.busy;
      nameIn.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') add.click();
      });
      body.append(h('div', { class: 'ui-office__clear ui-office__resident-add' }, nameIn, add));
    }

    // modo
    const modes = h('div', { class: 'ui-office__modes', role: 'radiogroup', attrs: { 'aria-label': tr('Como os agentes se dividem') } });
    for (const m of OFFICE_MODES) {
      const need = MODE_LEVEL[m] ?? 1;
      const locked = lvl < need;
      const btn = h('button', {
        class: 'ui-office__mode',
        type: 'button',
        text: locked ? `${tr(MODE_NAMES[m])} · ${tr('Nv {0}', [need])}` : tr(MODE_NAMES[m]),
        title: locked ? tr('Liberado no nível {0}', [need]) : tr(MODE_HINTS[m]),
        attrs: { role: 'radio', 'aria-checked': String(office.mode === m) },
        on: { click: () => office.mode !== m && void this.run({ op: 'mode', mode: m }) },
      }) as HTMLButtonElement;
      btn.disabled = locked || this.busy;
      btn.classList.toggle('is-on', office.mode === m);
      modes.append(btn);
    }
    body.append(h('h3', { class: 'ui-office__h', text: tr('Divisão') }), modes, h('p', { class: 'ui-office__note', text: tr(MODE_HINTS[office.mode]) }));

    // sala do Gestor (fixa: só nome, mobília e voltar ao padrão)
    if (office.manager) body.append(h('h3', { class: 'ui-office__h', text: tr('Sala do Gestor') }), h('ul', { class: 'ui-office__areas' }, this.managerRow(office.manager)));
    // sala de reuniões chique (fixa como a do Gestor)
    if (office.meeting) body.append(h('h3', { class: 'ui-office__h', text: tr('Sala de reuniões') }), h('ul', { class: 'ui-office__areas' }, this.managerRow(office.meeting)));

    // áreas
    const lots = Math.min(maxAreas(lvl), 12);
    body.append(h('h3', { class: 'ui-office__h', text: tr('Salas ({0} de {1} lotes)', [office.areas.length, lots]) }));
    if (office.mode === 'open') body.append(h('p', { class: 'ui-office__note', text: tr('No modo todos juntos, o prédio mostra só a primeira sala, em tamanho duplo.') }));
    const list = h('ul', { class: 'ui-office__areas' });
    office.areas.forEach((a, i) => list.append(this.areaRow(a, i, st)));
    body.append(list);

    // abrir sala
    if (office.areas.length < lots) {
      const sel = h('select', { class: 'ui-office__select', attrs: { 'aria-label': tr('Tipo da sala nova') } }) as HTMLSelectElement;
      for (const t of AREA_TYPES) {
        const need = AREA_TYPE_LEVEL[t];
        const o = h('option', { text: `${tr(areaTypeName(t))} · ${need > lvl ? tr('Nv {0}', [need]) : tr('{0} moedas', [AREA_TYPE_PRICE[t]])}`, attrs: { value: t } }) as HTMLOptionElement;
        o.disabled = need > lvl;
        sel.append(o);
      }
      const add = h('button', {
        class: 'ui-btn ui-btn--primary',
        type: 'button',
        text: tr('Abrir sala'),
        on: { click: () => void this.run({ op: 'addArea', type: sel.value }, tr('Sala aberta.')) },
      }) as HTMLButtonElement;
      add.disabled = this.busy;
      body.append(h('div', { class: 'ui-office__add' }, sel, add));
    } else {
      body.append(h('p', { class: 'ui-office__note', text: tr('Todos os lotes ocupados. Suba de nível para abrir mais salas.') }));
    }

    // projetos fixados
    const rooms = (this.ctx.store.snapshot?.rooms ?? []).filter((r) => !r.area);
    if (office.mode === 'typed' && rooms.length) {
      body.append(
        h('h3', { class: 'ui-office__h', text: tr('Projetos') }),
        h('p', { class: 'ui-office__note', text: tr('Fixe um projeto numa sala para os agentes dele trabalharem sempre lá.') }),
      );
      const pins = h('ul', { class: 'ui-office__pins' });
      for (const r of rooms) {
        const sel = h('select', { class: 'ui-office__select', attrs: { 'aria-label': tr('Sala do projeto {0}', [r.name]) } }) as HTMLSelectElement;
        sel.append(h('option', { text: tr('Automático (pelo trabalho)'), attrs: { value: '' } }));
        for (const a of office.areas) sel.append(h('option', { text: a.name || tr(areaTypeName(a.type)), attrs: { value: a.id } }));
        sel.value = office.pins[r.id] ?? '';
        sel.addEventListener('change', () => void this.run({ op: 'pin', roomId: r.id, areaId: sel.value || null }));
        pins.append(h('li', { class: 'ui-office__pin' }, h('span', { class: 'ui-office__pin-name', text: r.name, title: r.name }), sel));
      }
      body.append(pins);
    }
  }

  /** A sala fixa do Gestor: renomear, mobiliar e voltar ao padrão (não sai, não muda de tipo, não vira dupla). */
  private managerRow(a: OfficeArea): HTMLElement {
    const name = h('input', {
      class: 'ui-office__name',
      attrs: { value: a.name ?? '', placeholder: tr(areaTypeName(a.type)), maxlength: 40, 'aria-label': tr('Nome da sala') },
    }) as HTMLInputElement;
    name.addEventListener('change', () => {
      if (name.value.trim() !== (a.name ?? '')) void this.run({ op: 'rename', id: a.id, name: name.value });
    });
    name.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') name.blur();
    });
    const btn = (text: string, title: string, on: () => void) => {
      const b = h('button', { class: 'ui-btn ui-btn--sm', type: 'button', text, title, on: { click: on } }) as HTMLButtonElement;
      b.disabled = this.busy;
      return b;
    };
    const actions = h(
      'div',
      { class: 'ui-office__actions' },
      btn(tr('Mobiliar'), a.type === 'meeting' ? tr('Pôr, mover e guardar os móveis da sala de reuniões') : tr('Pôr, mover e guardar os móveis da sala do Gestor'), () => {
        this.hide();
        this.editor.open(a.id);
      }),
      ...(a.items ? [btn(tr('Padrão'), tr('Volta aos móveis padrão do tipo (os comprados vão para o inventário)'), () => void this.run({ op: 'reset', id: a.id }))] : []),
      h('span', { class: 'ui-office__tag', text: tr('fixa') }),
    );
    return h(
      'li',
      { class: 'ui-office__area' },
      h('span', { class: 'ui-office__swatch', style: `background:${TYPE_COLOR[a.type]}`, attrs: { 'aria-hidden': 'true' } }),
      h('div', { class: 'ui-office__area-main' }, h('div', { class: 'ui-office__area-top' }, name), actions),
    );
  }

  private areaRow(a: OfficeArea, index: number, st: OfficeState): HTMLElement {
    const { office, progress } = st;
    const lvl = progress.level;
    const name = h('input', {
      class: 'ui-office__name',
      attrs: { value: a.name ?? '', placeholder: tr(areaTypeName(a.type)), maxlength: 40, 'aria-label': tr('Nome da sala') },
    }) as HTMLInputElement;
    const saveName = () => {
      if (name.value.trim() !== (a.name ?? '')) void this.run({ op: 'rename', id: a.id, name: name.value });
    };
    name.addEventListener('change', saveName);
    name.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') name.blur();
    });

    const type = h('select', { class: 'ui-office__select', attrs: { 'aria-label': tr('Tipo da sala') } }) as HTMLSelectElement;
    for (const t of AREA_TYPES) {
      const need = AREA_TYPE_LEVEL[t];
      const o = h('option', { text: need > lvl ? `${tr(areaTypeName(t))} · ${tr('Nv {0}', [need])}` : tr(areaTypeName(t)), attrs: { value: t } }) as HTMLOptionElement;
      o.disabled = need > lvl;
      type.append(o);
    }
    type.value = a.type;
    type.addEventListener('change', () => {
      if (a.items && !confirm(tr('Mudar o tipo volta os móveis padrão do novo tipo (os comprados vão para o inventário). Continuar?'))) {
        type.value = a.type;
        return;
      }
      void this.run({ op: 'setType', id: a.id, type: type.value });
    });

    const btn = (text: string, title: string, on: () => void, disabled = false) => {
      const b = h('button', { class: 'ui-btn ui-btn--sm', type: 'button', text, title, on: { click: on } }) as HTMLButtonElement;
      b.disabled = disabled || this.busy;
      return b;
    };
    const hiddenInOpen = office.mode === 'open' && index > 0;
    const actions = h(
      'div',
      { class: 'ui-office__actions' },
      btn(tr('Mobiliar'), tr('Pôr, mover e guardar os móveis desta sala'), () => {
        this.hide();
        this.editor.open(a.id);
      }),
      a.span === 1
        ? btn(
            lvl < EXPAND_LEVEL ? tr('Dupla · Nv {0}', [EXPAND_LEVEL]) : tr('Dupla · {0}', [EXPAND_PRICE]),
            lvl < EXPAND_LEVEL ? tr('Liberado no nível {0}', [EXPAND_LEVEL]) : tr('Dobra a largura da sala ({0} moedas)', [EXPAND_PRICE]),
            () => void this.run({ op: 'expand', id: a.id }, tr('Sala ampliada.')),
            lvl < EXPAND_LEVEL,
          )
        : h('span', { class: 'ui-office__tag', text: tr('dupla') }),
      ...(a.items ? [btn(tr('Padrão'), tr('Volta aos móveis padrão do tipo (os comprados vão para o inventário)'), () => void this.run({ op: 'reset', id: a.id }))] : []),
      btn(
        tr('Remover'),
        tr('Fecha a sala (os móveis comprados voltam ao inventário)'),
        () => {
          if (confirm(tr('Remover a sala {0}? Os agentes dela vão para outra sala.', [a.name || tr(areaTypeName(a.type))]))) void this.run({ op: 'removeArea', id: a.id });
        },
        office.areas.length <= 1,
      ),
    );
    const li = h(
      'li',
      { class: 'ui-office__area' + (hiddenInOpen ? ' is-dim' : '') },
      h('span', { class: 'ui-office__swatch', style: `background:${TYPE_COLOR[a.type]}`, attrs: { 'aria-hidden': 'true' } }),
      h('div', { class: 'ui-office__area-main' }, h('div', { class: 'ui-office__area-top' }, name, type), actions),
    );
    return li;
  }

  // ------------------------------------------------------------------ loja

  private renderShop(st: OfficeState): void {
    const { office, progress } = st;
    const body = this.bodies.shop;
    body.replaceChildren(h('p', { class: 'ui-office__note', text: tr('O que você compra vai para o inventário; ponha na sala pelo Mobiliar. Guardar um móvel devolve ao inventário.') }));
    const cats = [...new Set(CATALOG.map((c) => c.category))];
    for (const cat of cats) {
      body.append(h('h3', { class: 'ui-office__h', text: tr(CATEGORY_NAMES[cat]) }));
      const ul = h('ul', { class: 'ui-office__shop' });
      for (const c of CATALOG.filter((x) => x.category === cat)) {
        const locked = progress.level < c.level;
        const have = office.inventory[c.sku] ?? 0;
        const buy = h('button', {
          class: 'ui-btn ui-btn--sm',
          type: 'button',
          text: locked ? tr('Nv {0}', [c.level]) : tr('{0} moedas', [c.price]),
          title: locked ? tr('Liberado no nível {0}', [c.level]) : tr('Comprar {0}', [tr(c.name)]),
          on: { click: () => void this.run({ op: 'buy', sku: c.sku }, tr('{0} no inventário.', [tr(c.name)])) },
        }) as HTMLButtonElement;
        buy.disabled = locked || progress.coins < c.price || this.busy;
        if (progress.coins < 0) buy.title = tr('saldo negativo: venda móveis ou peça um empréstimo antes de comprar');
        // vender o que está guardado no inventário devolve metade do preço
        const sell = have
          ? (h('button', {
              class: 'ui-btn ui-btn--sm',
              type: 'button',
              text: tr('Vender +{0}', [sellPrice(c.price)]),
              title: tr('Vender um do inventário por {0} moedas', [sellPrice(c.price)]),
              on: { click: () => void this.run({ op: 'sell', sku: c.sku }, tr('Vendido: +{0} moedas.', [sellPrice(c.price)])) },
            }) as HTMLButtonElement)
          : null;
        if (sell) sell.disabled = this.busy;
        ul.append(
          h(
            'li',
            { class: 'ui-office__item' + (locked ? ' is-locked' : '') },
            h('span', { class: 'ui-office__item-name', text: tr(c.name) }),
            h('span', { class: 'ui-office__item-have', text: have ? tr('{0} no inventário', [have]) : '' }),
            sell,
            buy,
          ),
        );
      }
      body.append(ul);
    }
  }
}
