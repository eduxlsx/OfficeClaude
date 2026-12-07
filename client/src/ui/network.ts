// Painel "Rede" (botão Rede da barra do topo) e o chip "N online": quem está conectado na rede do OfficeClaude. Você no
// topo (o resumo que esta máquina publica), depois os colegas, online primeiro, com escritório, salas e andares,
// agentes, tokens, uso 5h/semanal por conta, versão e o botão Visitar (desenha o escritório do colega a partir do
// resumo dele). A lista vem de GET /api/net/peers, com polling enquanto o painel está aberto; o chip usa só as
// contagens de meta.network, que chegam pelo snapshot.
//
// Duas abas: "Rede local" (a lista acima) e "Online" (a rede online própria, server/mesh/: código de convite com
// copiar, criar/entrar/gerar código novo/sair, membros com "direto" ou "via repasse", o estado da porta no roteador e
// o aviso honesto quando ninguém é alcançável). A aba Online lê GET /api/net/mesh no mesmo polling.
//
// Nome e escritório de um par chegam de outra máquina da rede: entram SÓ como texto (h() com `text`/textContent).
import { access } from '../net/access';
import type { NetworkClient } from '../net/network';
import type { MeshAction, MeshStatus } from '../../../shared/network/mesh';
import type { NetPeer, NetPeersResponse } from '../../../shared/network/types';
import { tr } from '../../../shared/i18n';
import type { UiComponent, UiContext } from './context';
import { copyText, h, iconButton, setHidden, setText, setTitle } from './dom';
import { ICONS } from './icons';
import { meshView, networkView, onlineLabel, shortId, type MeshMemberRow, type PeerView } from './network-model';

type NetTab = 'local' | 'online';

/** Intervalo do polling com o painel aberto (o servidor consulta os pares a cada 15 s). */
export const NETWORK_POLL_MS = 5_000;

export interface NetworkPanelDeps {
  net: NetworkClient;
  /** Visitar o escritório de um par (a cena da visita, montada em app.ts); ausente = sem o botão. */
  visit?: (peerId: string) => void;
  /** Editar nome e escritório (a tela de primeira abertura em modo edição). */
  editIdentity(): void;
}

export class NetworkPanel implements UiComponent {
  readonly el: HTMLDialogElement;
  private readonly statusEl: HTMLElement;
  private readonly warnEl: HTMLElement;
  private readonly listEl: HTMLElement;
  private readonly emptyEl: HTMLElement;
  private readonly refreshBtn: HTMLButtonElement;
  private readonly summaryEl: HTMLElement;
  private timer: ReturnType<typeof setInterval> | null = null;
  private last: NetPeersResponse | null = null;
  private loading = false;
  private failed = false;
  private sig = '';
  private opener: HTMLElement | null = null;
  private tab: NetTab = 'local';
  private readonly tabBtns: Record<NetTab, HTMLButtonElement>;
  private readonly localEl: HTMLElement;
  private readonly onlineEl: HTMLElement;
  private readonly meshStatusEl: HTMLElement;
  private readonly meshPortEl: HTMLElement;
  private readonly meshWarnEl: HTMLElement;
  private readonly meshErrEl: HTMLElement;
  private readonly meshOutEl: HTMLElement;
  private readonly meshInEl: HTMLElement;
  private readonly meshCodeInput: HTMLInputElement;
  private readonly meshJoinInput: HTMLInputElement;
  private readonly meshListEl: HTMLElement;
  private readonly meshEmptyEl: HTMLElement;
  private readonly meshSummaryEl: HTMLElement;
  private mesh: MeshStatus | null = null;
  private meshBusy = false;
  private meshSig = '';

  constructor(
    private readonly ctx: UiContext,
    private readonly deps: NetworkPanelDeps,
  ) {
    this.statusEl = h('p', { class: 'ui-net__status' });
    this.warnEl = h('p', { class: 'ui-net__warn', role: 'alert', hidden: true });
    this.summaryEl = h('p', { class: 'ui-net__summary', attrs: { 'aria-live': 'polite' } });
    this.listEl = h('ul', { class: 'ui-net__list', attrs: { 'aria-label': tr('Computadores na rede') } });
    this.emptyEl = h('p', { class: 'ui-net__empty', hidden: true, text: tr('Ninguém encontrado ainda. Os colegas aparecem sozinhos quando abrem o OfficeClaude na mesma rede; em outra sub-rede ou VPN, liste os endereços em OFFICECLAUDE_PEERS (host:porta, separados por vírgula).') });
    this.refreshBtn = h('button', { class: 'ui-btn', type: 'button', text: tr('Atualizar'), title: tr('Consultar todos os colegas agora'), on: { click: () => void this.refreshNow() } }) as HTMLButtonElement;
    const editBtn = h('button', { class: 'ui-btn', type: 'button', text: tr('Editar nome e escritório'), on: { click: () => this.deps.editIdentity() } });
    const close = iconButton(ICONS.close, tr('Fechar a rede'), () => this.close(), 'ui-icon-btn--sm');
    const tabBtn = (t: NetTab, text: string) =>
      h('button', { class: 'ui-seg__opt', type: 'button', role: 'radio', text, attrs: { 'aria-checked': 'false' }, on: { click: () => this.pickTab(t) } }) as HTMLButtonElement;
    this.tabBtns = { local: tabBtn('local', tr('Rede local')), online: tabBtn('online', tr('Online')) };
    this.localEl = h(
      'div',
      { class: 'ui-net__pane' },
      h('p', { class: 'ui-net__lead', text: tr('Colegas com o OfficeClaude aberto na mesma rede. Cada computador publica só um resumo (nome, escritório, salas, agentes e consumo); nada de pastas, conversas ou prompts.') }),
      this.statusEl,
      this.warnEl,
      h('div', { class: 'ui-net__toolbar' }, this.summaryEl, h('div', { class: 'ui-net__actions' }, editBtn, this.refreshBtn)),
      this.listEl,
      this.emptyEl,
    );

    // Aba Online.
    this.meshStatusEl = h('p', { class: 'ui-net__status' });
    this.meshPortEl = h('p', { class: 'ui-net__status' });
    this.meshWarnEl = h('p', { class: 'ui-net__warn', role: 'alert', hidden: true });
    this.meshErrEl = h('p', { class: 'ui-net__warn', role: 'alert', hidden: true });
    this.meshSummaryEl = h('p', { class: 'ui-net__summary', attrs: { 'aria-live': 'polite' } });
    this.meshCodeInput = h('input', { class: 'ui-input', type: 'text', attrs: { readonly: true, spellcheck: 'false', autocomplete: 'off', 'aria-label': tr('Código de convite desta rede') } }) as HTMLInputElement;
    this.meshCodeInput.addEventListener('focus', () => this.meshCodeInput.select());
    const copyBtn = h('button', { class: 'ui-btn ui-btn--primary', type: 'button', text: tr('Copiar'), title: tr('Copiar o código de convite'), on: { click: () => void this.copyCode() } });
    const rotateBtn = h('button', { class: 'ui-btn', type: 'button', text: tr('Gerar código novo'), title: tr('Troca o segredo: quem só tem o código antigo sai da rede'), on: { click: () => void this.rotate() } });
    const leaveBtn = h('button', { class: 'ui-btn', type: 'button', text: tr('Sair da rede'), on: { click: () => void this.leave() } });
    this.meshListEl = h('ul', { class: 'ui-net__list', attrs: { 'aria-label': tr('Membros da rede online') } });
    this.meshEmptyEl = h('p', { class: 'ui-net__empty', hidden: true, text: tr('Ninguém mais nesta rede ainda. Mande o código para um colega e peça para ele colar em Online › Entrar com código.') });
    this.meshInEl = h(
      'div',
      { class: 'ui-net__pane', hidden: true },
      h('p', { class: 'ui-net__lead', text: tr('Código de convite (é um segredo: quem tem o código entra na rede).') }),
      h('div', { class: 'ui-net__toolbar' }, this.meshCodeInput, h('div', { class: 'ui-net__actions' }, copyBtn)),
      this.meshPortEl,
      h('div', { class: 'ui-net__toolbar' }, this.meshSummaryEl, h('div', { class: 'ui-net__actions' }, rotateBtn, leaveBtn)),
      this.meshListEl,
      this.meshEmptyEl,
    );
    this.meshJoinInput = h('input', { class: 'ui-input', type: 'text', attrs: { placeholder: 'OC1-…', spellcheck: 'false', autocomplete: 'off', 'aria-label': tr('Código de convite recebido') } }) as HTMLInputElement;
    this.meshJoinInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') void this.join();
    });
    const createBtn = h('button', { class: 'ui-btn ui-btn--primary', type: 'button', text: tr('Criar rede'), title: tr('Cria uma rede online nova e mostra o código para os colegas'), on: { click: () => void this.runMesh({ action: 'create' }) } });
    const joinBtn = h('button', { class: 'ui-btn', type: 'button', text: tr('Entrar com código'), on: { click: () => void this.join() } });
    this.meshOutEl = h(
      'div',
      { class: 'ui-net__pane', hidden: true },
      h('div', { class: 'ui-net__toolbar' }, h('p', { class: 'ui-net__summary', text: tr('Uma rede nova, só sua e dos colegas que receberem o código.') }), h('div', { class: 'ui-net__actions' }, createBtn)),
      h('div', { class: 'ui-net__toolbar' }, this.meshJoinInput, h('div', { class: 'ui-net__actions' }, joinBtn)),
    );
    this.onlineEl = h(
      'div',
      { class: 'ui-net__pane', hidden: true },
      h('p', {
        class: 'ui-net__lead',
        text: tr('Colegas em qualquer lugar, ligados direto entre os computadores, sem servidor de terceiros. Cada um entra com o código de convite; o tráfego é cifrado e cada resumo vai assinado por quem o gerou. Só o mesmo resumo da rede local circula.'),
      }),
      this.meshStatusEl,
      this.meshWarnEl,
      this.meshErrEl,
      this.meshOutEl,
      this.meshInEl,
    );
    this.el = h(
      'dialog',
      { class: 'ui-dialog ui-net', attrs: { 'aria-labelledby': 'ui-net-title' } },
      h('div', { class: 'ui-dialog__head' }, h('h2', { text: tr('Rede'), attrs: { id: 'ui-net-title' } }), close),
      h(
        'div',
        { class: 'ui-dialog__body' },
        h('div', { class: 'ui-seg', role: 'radiogroup', attrs: { 'aria-label': tr('Tipo de rede') } }, this.tabBtns.local, this.tabBtns.online),
        this.localEl,
        this.onlineEl,
      ),
    ) as HTMLDialogElement;
    this.pickTab('local');
    this.el.addEventListener('close', () => {
      this.stopPolling();
      this.opener?.setAttribute('aria-expanded', 'false');
      this.ctx.invalidate();
    });
    this.el.addEventListener('click', (e) => {
      if (e.target === this.el) this.close();
    });
  }

  get isOpen(): boolean {
    return this.el.open;
  }

  /** A última resposta de /api/net/peers (o chip usa no modo demonstração, sem meta.network). */
  get lastResponse(): NetPeersResponse | null {
    return this.last;
  }

  toggle(opener?: HTMLElement): void {
    if (this.isOpen) this.close();
    else this.open(opener);
  }

  open(opener?: HTMLElement): void {
    this.opener = opener ?? null;
    if (!this.el.open) {
      if (typeof this.el.showModal === 'function') this.el.showModal();
      else this.el.setAttribute('open', '');
    }
    this.opener?.setAttribute('aria-expanded', 'true');
    this.paint();
    void this.load();
    this.stopPolling();
    this.timer = setInterval(() => {
      if (!document.hidden) void this.load();
    }, NETWORK_POLL_MS);
  }

  close(): void {
    if (typeof this.el.close === 'function' && this.el.open) this.el.close();
    else {
      this.el.removeAttribute('open');
      this.stopPolling();
    }
  }

  /** Um par pelo id na última lista (a visita começa por aqui). */
  peer(id: string): NetPeer | undefined {
    return this.last?.peers.find((p) => p.id === id);
  }

  render(): void {
    if (this.isOpen) this.paint();
  }

  private stopPolling(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  private async load(): Promise<void> {
    if (this.loading) return;
    this.loading = true;
    const [r, m] = await Promise.all([this.deps.net.peers(), this.deps.net.mesh()]);
    this.loading = false;
    this.failed = !r;
    if (r) this.last = r;
    if (m) this.mesh = m;
    this.paint();
    this.ctx.invalidate();
  }

  private pickTab(t: NetTab): void {
    this.tab = t;
    for (const [k, b] of Object.entries(this.tabBtns) as [NetTab, HTMLButtonElement][]) b.setAttribute('aria-checked', String(k === t));
    setHidden(this.localEl, t !== 'local');
    setHidden(this.onlineEl, t !== 'online');
    if (this.isOpen) this.paint();
  }

  private async runMesh(a: MeshAction): Promise<boolean> {
    if (this.meshBusy) return false;
    this.meshBusy = true;
    setHidden(this.meshErrEl, true);
    const r = await this.deps.net.meshAction(a);
    this.meshBusy = false;
    if (r.ok) {
      this.mesh = r.status;
      this.meshSig = '';
    } else {
      setText(this.meshErrEl, r.error);
      setHidden(this.meshErrEl, false);
    }
    this.paint();
    void this.load();
    return r.ok;
  }

  private async join(): Promise<void> {
    const code = this.meshJoinInput.value.trim();
    if (!code) {
      this.meshJoinInput.focus();
      return;
    }
    if (await this.runMesh({ action: 'join', code })) {
      this.meshJoinInput.value = '';
      this.ctx.announce(tr('Entrando na rede online…'));
    }
  }

  private async rotate(): Promise<void> {
    if (!window.confirm(tr('Gerar um código novo? Quem só tem o código atual sai da rede e vai precisar do novo.'))) return;
    if (await this.runMesh({ action: 'rotate' })) this.ctx.announce(tr('Código novo gerado.'));
  }

  private async leave(): Promise<void> {
    if (!window.confirm(tr('Sair da rede online? Para voltar, você vai precisar de um código de convite.'))) return;
    if (await this.runMesh({ action: 'leave' })) this.ctx.announce(tr('Você saiu da rede online.'));
  }

  private async copyCode(): Promise<void> {
    const code = this.mesh?.code;
    if (!code) return;
    const ok = await copyText(code);
    this.ctx.announce(ok ? tr('Código copiado.') : tr('Não deu para copiar; selecione o código e copie à mão.'));
  }

  private paintMesh(): void {
    const st = this.mesh;
    if (!st) {
      setText(this.meshStatusEl, this.failed ? tr('Não foi possível ler a rede (o servidor não respondeu).') : tr('Carregando…'));
      setHidden(this.meshWarnEl, true);
      setHidden(this.meshOutEl, true);
      setHidden(this.meshInEl, true);
      return;
    }
    const v = meshView(st, this.ctx.now());
    setText(this.meshStatusEl, v.status);
    setText(this.meshWarnEl, v.warning ?? '');
    setHidden(this.meshWarnEl, !v.warning);
    setHidden(this.meshOutEl, !v.enabled || v.joined);
    setHidden(this.meshInEl, !v.joined);
    if (!v.joined) return;
    if (this.meshCodeInput.value !== (v.code ?? '')) this.meshCodeInput.value = v.code ?? '';
    setText(this.meshPortEl, v.port);
    setHidden(this.meshPortEl, !v.port);
    setText(this.meshSummaryEl, v.total ? `${onlineLabel(v.online)} · ${v.total === 1 ? tr('1 membro conhecido') : tr('{0} membros conhecidos', [v.total])}` : onlineLabel(0));
    setHidden(this.meshEmptyEl, v.total > 0);
    const sig = JSON.stringify(v.rows);
    if (sig === this.meshSig) return;
    this.meshSig = sig;
    this.meshListEl.replaceChildren(...v.rows.map((row) => this.memberEl(row)));
  }

  private memberEl(m: MeshMemberRow): HTMLElement {
    const facts = [m.link, ...(m.level ? [m.level] : []), ...(m.reachable ? [tr('alcançável')] : [])];
    return h(
      'li',
      { class: `ui-net__row${m.online ? ' is-online' : ' is-offline'}`, attrs: { 'data-member': m.id } },
      h(
        'div',
        { class: 'ui-net__head' },
        h('span', { class: 'ui-net__dot', attrs: { 'aria-hidden': 'true' } }),
        h('div', { class: 'ui-net__who' }, h('strong', { class: 'ui-net__name', text: m.name }), h('span', { class: 'ui-net__office', text: m.office })),
        h('span', { class: `ui-net__pill ${m.online ? 'is-online' : 'is-offline'}`, text: m.status }),
      ),
      h('ul', { class: 'ui-net__facts' }, ...facts.map((f) => h('li', { text: f }))),
      h('div', { class: 'ui-net__foot' }, h('span', { class: 'ui-net__meta', text: `id ${shortId(m.id)}` })),
    );
  }

  private async refreshNow(): Promise<void> {
    this.refreshBtn.disabled = true;
    const ok = await this.deps.net.refresh();
    this.ctx.announce(ok ? tr('Consultando os colegas…') : tr('Não foi possível falar com o servidor.'));
    // o servidor responde 202 e consulta em segundo plano: a lista nova chega no próximo poll (ou neste, se já deu)
    setTimeout(() => {
      this.refreshBtn.disabled = false;
      void this.load();
    }, 1_500);
  }

  private paint(): void {
    if (this.tab === 'online') this.paintMesh();
    const r = this.last;
    if (!r) {
      setText(this.statusEl, this.failed ? tr('Não foi possível ler a rede (o servidor não respondeu).') : tr('Carregando…'));
      setHidden(this.warnEl, true);
      setText(this.summaryEl, '');
      this.listEl.replaceChildren();
      setHidden(this.emptyEl, true);
      this.sig = '';
      return;
    }
    const v = networkView(r, this.ctx.now());
    setText(this.statusEl, this.failed ? `${v.status} · ${tr('sem resposta do servidor agora (mostrando a última lista)')}` : v.status);
    setText(this.warnEl, v.warning ?? '');
    setHidden(this.warnEl, !v.warning);
    setText(this.summaryEl, v.total ? `${onlineLabel(v.online)} · ${v.total === 1 ? tr('1 colega conhecido') : tr('{0} colegas conhecidos', [v.total])}` : onlineLabel(0));
    setHidden(this.emptyEl, v.total > 0 || !r.network.enabled);
    const sig = JSON.stringify(v.rows);
    if (sig === this.sig) return;
    this.sig = sig;
    this.listEl.replaceChildren(...v.rows.map((row) => this.rowEl(row)));
  }

  private rowEl(p: PeerView): HTMLElement {
    const pill = h('span', { class: `ui-net__pill ${p.self ? 'is-self' : p.online ? 'is-online' : 'is-offline'}`, text: p.status });
    const head = h(
      'div',
      { class: 'ui-net__head' },
      h('span', { class: 'ui-net__dot', attrs: { 'aria-hidden': 'true' } }),
      h('div', { class: 'ui-net__who' }, h('strong', { class: 'ui-net__name', text: p.name }), h('span', { class: 'ui-net__office', text: p.office })),
      pill,
    );
    const facts: HTMLElement[] = [];
    if (p.level) facts.push(h('li', { text: p.level }));
    if (p.size) facts.push(h('li', { text: p.size }));
    if (p.agentsText) facts.push(h('li', { text: p.agentsText }));
    if (p.tokensText) facts.push(h('li', { text: p.tokensText }));
    const accounts = p.accounts.length
      ? h(
          'ul',
          { class: 'ui-net__accounts', attrs: { 'aria-label': tr('Uso do plano por conta') } },
          ...p.accounts.map((a) =>
            h(
              'li',
              { class: 'ui-net__account' },
              h('span', { class: 'ui-net__account-label', text: a.label }),
              ...a.bars.map((b) =>
                h(
                  'span',
                  { class: `ui-net__bar is-${b.level}${b.pct === null ? ' is-unknown' : ''}`, title: b.summary, attrs: { role: 'img', 'aria-label': b.summary } },
                  h('span', { class: 'ui-net__bar-label', text: b.label }),
                  h('span', { class: 'ui-net__bar-track' }, h('span', { class: 'ui-net__bar-fill', attrs: { style: `width:${b.pct ?? 0}%` } })),
                  h('span', { class: 'ui-net__bar-value', text: b.pct === null ? '?' : `${b.pct}%` }),
                  b.reset ? h('span', { class: 'ui-net__bar-reset', text: b.reset }) : null,
                ),
              ),
              a.note ? h('span', { class: 'ui-net__account-note', text: a.note }) : null,
            ),
          ),
        )
      : null;
    const meta: string[] = [];
    if (p.version) meta.push(p.version);
    if (p.address) meta.push(p.address);
    if (!p.self) meta.push(`id ${shortId(p.id)}`);
    if (p.error) meta.push(tr('último erro: {0}', [p.error]));
    const visitBtn =
      !p.self && p.canVisit && this.deps.visit
        ? h('button', {
            class: 'ui-btn ui-btn--primary ui-net__visit',
            type: 'button',
            text: tr('Visitar'),
            title: p.online ? tr('Ver o escritório de {0}', [p.name]) : tr('Ver o escritório de {0} (último resumo guardado; agora offline)', [p.name]),
            on: {
              click: () => {
                this.close();
                this.deps.visit?.(p.id);
              },
            },
          })
        : null;
    return h(
      'li',
      { class: `ui-net__row${p.self ? ' is-self' : ''}${p.online ? ' is-online' : ' is-offline'}`, attrs: { 'data-peer': p.id } },
      head,
      facts.length ? h('ul', { class: 'ui-net__facts' }, ...facts) : h('p', { class: 'ui-net__facts-empty', text: tr('Ainda sem resumo deste computador.') }),
      accounts,
      h('div', { class: 'ui-net__foot' }, h('span', { class: 'ui-net__meta', text: meta.join(' · ') }), visitBtn),
    );
  }
}

/**
 * Chip "N online" na linha de status da barra do topo (contagens de meta.network); clique abre o painel. Some com a
 * rede desligada ou pela porta do celular.
 */
export class NetworkChip implements UiComponent {
  readonly el: HTMLButtonElement;

  constructor(
    private readonly ctx: UiContext,
    private readonly panel: NetworkPanel,
    onClick: () => void,
  ) {
    this.el = h('button', { class: 'ui-net-chip', type: 'button', hidden: true, on: { click: onClick } }) as HTMLButtonElement;
  }

  render(): void {
    const meta = this.ctx.store.liveSnapshot?.meta.network;
    const last = this.panel.lastResponse;
    const counts = meta ?? (this.ctx.store.mock && last ? { enabled: last.network.enabled, listening: last.network.listening, online: last.peers.filter((p) => p.online).length, total: last.peers.length } : null);
    const show = !!counts && counts.enabled && (access().network === true || this.ctx.store.mock);
    setHidden(this.el, !show);
    if (!show || !counts) return;
    setText(this.el, onlineLabel(counts.online));
    this.el.classList.toggle('is-online', counts.online > 0);
    this.el.classList.toggle('is-down', !counts.listening);
    setTitle(
      this.el,
      counts.listening
        ? tr('Rede do OfficeClaude: {0} de {1} colegas conhecidos online. Clique para ver.', [counts.online, counts.total])
        : tr('Rede do OfficeClaude: a porta de rede não abriu (veja o painel Rede).'),
    );
  }
}
