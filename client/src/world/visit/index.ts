// Cena Visita: o escritório de um colega da rede, desenhado a partir do resumo que ele publica (o último guardado pelo
// servidor local em peers.json). Montada por app.ts (botão Visitar do painel Rede) e desmontada ao sair.
//
// Um mundo próprio (createWorld com `visit: true`) num canvas próprio, alimentado por um OfficeStore próprio que nunca
// conecta (só `pushReplay`): o escritório desta máquina, o snapshot global e a interface dele nem ficam sabendo. Por
// construção, nada que age é montado aqui: nem terminal, gaveta, feed, pedidos de permissão, mensagens, timelapse,
// editor de personagem ou renomear sala. Só a faixa do topo, o painel só-leitura (salas e agentes, com um cartão de
// nome, papel, ferramenta e status) e Sair (botão, Esc ou o elevador da recepção). O visitante (o meu personagem, com
// crachá) anda com o teclado e o clique; nenhum passo sai deste navegador. A cada poll o resumo novo é aplicado sem
// reiniciar os personagens; o par offline aparece com as luzes apagadas e as salas vazias.
import { VISIT_PING_MS, type VisitOp } from '../../../../shared/network/social';
import { tr } from '../../../../shared/i18n';
import type { NetPeer } from '../../../../shared/network/types';
import type { AppearanceParts } from '../../../../shared/appearance';
import { OfficeStore } from '../../net/store';
import { h, setHidden, setText } from '../../ui/dom';
import type { WorldOptions } from '../api';
import { createWorld } from '../index';
import { modalOpen } from '../input';
import { browserStorage, clearVisitWallets } from '../social/wallet';
import { PeerVisitController } from './controller';
import { intentFrom, moveKeyOf } from './input';
import { findAgent, visitBanner, visitPanel } from './model';

/** Intervalo do poll do par durante a visita (ao vivo: o servidor consulta o colega a cada aviso). */
export const VISIT_POLL_MS = VISIT_PING_MS;
const NARROW_QUERY = '(max-width: 760px)';

export interface PeerVisitOptions {
  uiRoot: HTMLElement;
  /** O canvas do escritório: o da visita entra logo depois dele. */
  after: HTMLElement;
  peer: NetPeer;
  /** O par de novo (poll): `undefined` = sumiu da lista; `null` = o servidor não respondeu (fica o último). */
  loadPeer(): Promise<NetPeer | undefined | null>;
  /** Avisa o anfitrião da visita (entrou, em qual andar está, saiu) e pede o resumo dele ao vivo. */
  ping?(op: VisitOp, floor?: string): void;
  /** Eu na visita (nome, look e peças do personagem). */
  me: { name: string; look: 'f' | 'm'; parts?: AppearanceParts };
  /** As opções do escritório (nomes, balões, dia e noite, tema). */
  options: () => WorldOptions;
  /** Saiu (botão, Esc ou elevador): quem montou desmonta. */
  exit(): void;
}

export interface PeerVisitScene {
  readonly id: string;
  readonly controller: PeerVisitController;
  readonly world: ReturnType<typeof createWorld>;
  /** Esc: fecha o cartão aberto ou a folha do celular; senão, sai. Sempre true (na visita, o Esc é dela). */
  escape(): boolean;
  /** Sair agora (o mesmo do botão). */
  leave(): void;
  destroy(): void;
}

export function createPeerVisitScene(o: PeerVisitOptions): PeerVisitScene {
  const canvas = document.createElement('canvas');
  canvas.id = 'visit';
  o.after.after(canvas);
  // Um store só desta visita, que nunca conecta: o escritório desta máquina não muda.
  const store = new OfficeStore({ search: '' });
  const world = createWorld(canvas, store, { visit: true });
  world.setOptions(o.options());
  const narrowMq = typeof matchMedia === 'function' ? matchMedia(NARROW_QUERY) : null;
  const narrow = () => !!narrowMq?.matches;
  let panelOpen = !narrow();
  let destroyed = false;
  let leaving = false;
  let raf = 0;
  let pollTimer: ReturnType<typeof setInterval> | null = null;

  // as luzes antes do primeiro snapshot: offline já entra escuro
  world.visit.setLight(o.peer.online ? 'live' : 'away');
  const controller = new PeerVisitController(o.peer, {
    push: (snap) => store.pushReplay(snap),
    now: () => Date.now(),
    changed: () => render(),
  });
  world.visit.setVisitor({ name: o.me.name, look: o.me.look, parts: o.me.parts });

  // ------------------------------------------------------------------ DOM (textos do par só com textContent)

  const title = h('strong', { class: 'ui-visit-bar__title' });
  const office = h('span', { class: 'ui-visit-bar__mode' });
  const details = h('span', { class: 'ui-visit-bar__details' });
  const gone = h('span', { class: 'ui-visit-bar__visitors', hidden: true, text: tr('não está mais na lista da rede') });
  const panelBtn = h('button', { class: 'ui-btn ui-visit-bar__panel', type: 'button', attrs: { 'aria-expanded': 'false', 'aria-controls': 'ui-visit-panel' }, on: { click: () => setPanel(!panelOpen) } });
  const leaveBtn = h('button', { class: 'ui-btn ui-btn--primary ui-visit-bar__leave', type: 'button', text: tr('Voltar ao meu escritório'), title: tr('Voltar ao meu escritório (Esc)'), on: { click: () => leave() } });
  const bar = h(
    'header',
    { class: 'ui-visit-bar', attrs: { 'aria-label': tr('Visita') } },
    h('div', { class: 'ui-visit-bar__text' }, h('div', { class: 'ui-visit-bar__line' }, title, office), h('div', { class: 'ui-visit-bar__line' }, details, gone)),
    h('div', { class: 'ui-visit-bar__actions' }, panelBtn, leaveBtn),
  );

  const cardName = h('strong', { class: 'ui-visit-card__name' });
  const cardMeta = h('span', { class: 'ui-visit-card__meta' });
  const cardStatus = h('span', { class: 'ui-visit-card__status' });
  const cardRoom = h('span', { class: 'ui-visit-card__room' });
  const cardTraits = h('div', { class: 'ui-visit-card__traits' });
  const card = h(
    'section',
    { class: 'ui-visit-card', hidden: true, attrs: { 'aria-live': 'polite', 'aria-label': tr('Agente') } },
    h(
      'div',
      { class: 'ui-visit-card__head' },
      cardName,
      h('button', { class: 'ui-visit-card__close', type: 'button', text: '×', title: tr('Fechar'), attrs: { 'aria-label': tr('Fechar') }, on: { click: () => world.select(null) } }),
    ),
    cardMeta,
    h('div', { class: 'ui-visit-card__row' }, cardStatus, cardRoom),
    cardTraits,
  );
  const emptyNote = h('p', { class: 'ui-visit-panel__empty', hidden: true });
  const roomsEl = h('ul', { class: 'ui-visit-panel__rooms' });
  const panel = h(
    'aside',
    { class: 'ui-visit-panel', attrs: { id: 'ui-visit-panel', 'aria-label': tr('Salas do escritório visitado') } },
    h('h3', { class: 'ui-visit-panel__title', text: tr('Salas') }),
    card,
    emptyNote,
    roomsEl,
    h('p', { class: 'ui-visit-panel__hint', text: tr('Só o nome, a função, a personalidade, o humor e o que cada agente está fazendo agora (sem a demanda nem o conteúdo): o resto do escritório não sai do computador do colega. Os nomes das salas são fictícios.') }),
  );
  const exitHint = h('button', { class: 'ui-visit-exit', type: 'button', hidden: true, on: { click: () => exitByElevator() } }, h('kbd', { text: 'E' }), tr('Sair pelo elevador'));
  const help = h(
    'div',
    { class: 'ui-visit-help', attrs: { 'aria-hidden': 'true' } },
    h('span', {}, h('kbd', { text: 'WASD' }), ' ', tr('andar')),
    h('span', {}, h('kbd', { text: 'Shift' }), ' ', tr('correr')),
    h('span', {}, h('kbd', { text: tr('clique') }), ' ', tr('ir até lá')),
    h('span', {}, h('kbd', { text: 'E' }), ' ', tr('elevador')),
    h('span', {}, h('kbd', { text: 'Esc' }), ' ', tr('sair')),
  );
  const layer = h('div', { class: 'ui-visit' }, bar, panel, exitHint, help);
  o.uiRoot.append(layer);
  o.uiRoot.classList.add('is-visit');

  let roomsSig = '';
  function render(): void {
    if (destroyed) return;
    const peer = controller.peer;
    const ban = visitBanner(peer, Date.now());
    setText(title, ban.title);
    setText(office, ban.office);
    setHidden(office, !ban.office);
    setText(details, ban.details.join(' · '));
    setHidden(gone, !controller.gone);
    world.visit.setLight(controller.light);
    const p = visitPanel(peer);
    setHidden(emptyNote, !p.empty);
    setText(emptyNote, p.empty ?? '');
    const sig = JSON.stringify(p.rooms);
    if (sig !== roomsSig) {
      roomsSig = sig;
      roomsEl.replaceChildren(
        ...p.rooms.map((r) =>
          h(
            'li',
            { class: 'ui-visit-room' },
            h('div', { class: 'ui-visit-room__head' }, h('span', { class: 'ui-visit-room__name', text: r.name }), h('span', { class: 'ui-visit-room__count', text: String(r.agents.length) })),
            r.agents.length
              ? h(
                  'ul',
                  { class: 'ui-visit-room__agents' },
                  ...r.agents.map((a) =>
                    h(
                      'li',
                      {},
                      h(
                        'button',
                        { class: `ui-visit-agent is-${a.status}`, type: 'button', attrs: { 'data-agent': a.id }, on: { click: () => selectAgent(a.id) } },
                        h('span', { class: 'ui-visit-agent__dot', attrs: { 'aria-hidden': 'true' } }),
                        h('span', { class: 'ui-visit-agent__name', text: a.name }),
                        h('span', { class: 'ui-visit-agent__meta', text: `${a.role} · ${a.tool}` }),
                        h('span', { class: 'ui-visit-agent__status', text: a.statusText }),
                      ),
                    ),
                  ),
                )
              : null,
          ),
        ),
      );
    }
    renderCard();
    setText(panelBtn, `${tr('Salas')} (${p.rooms.length})`);
    panelBtn.setAttribute('aria-expanded', String(panelOpen));
    layer.classList.toggle('has-panel', panelOpen);
    insets();
  }

  function renderCard(): void {
    const sel = world.getSelection();
    const a = sel?.type === 'agent' ? findAgent(controller.peer, sel.id) : null;
    setHidden(card, !a);
    if (!a) return;
    setText(cardName, a.name);
    setText(cardMeta, `${a.role} · ${a.tool}`);
    setText(cardStatus, a.statusText);
    cardStatus.className = `ui-visit-card__status is-${a.status}`;
    setText(cardRoom, a.room);
    cardTraits.replaceChildren(
      ...(a.mood ? [h('span', { class: 'ui-trait', title: tr('Humor'), text: a.mood })] : []),
      ...a.traits.map((t) => h('span', { class: 'ui-trait', title: t.desc, text: `${t.emoji} ${t.label}` })),
    );
    for (const b of roomsEl.querySelectorAll<HTMLElement>('.ui-visit-agent')) b.classList.toggle('is-selected', b.dataset.agent === a.id);
  }

  function selectAgent(id: string | null): void {
    if (!id) return world.select(null);
    world.select({ type: 'agent', id }, { focus: true });
  }

  function setPanel(open: boolean): void {
    panelOpen = open;
    render();
  }

  /** A área livre do mundo: abaixo da faixa e ao lado (ou acima, no celular) do painel. */
  function insets(): void {
    layer.style.setProperty('--ui-visit-top', '12px');
    const top = bar.getBoundingClientRect().bottom || 68;
    const pr = panel.getBoundingClientRect();
    world.setViewInsets?.({
      top: top + 4,
      right: panelOpen && !narrow() ? Math.max(0, window.innerWidth - pr.left) : 0,
      bottom: panelOpen && narrow() ? Math.max(0, window.innerHeight - pr.top) : 0,
      left: 0,
    });
  }

  const offSelect = world.onSelect(() => renderCard());

  // ------------------------------------------------------------------ poll do par

  let pinged = false;
  async function poll(): Promise<void> {
    if (destroyed || (typeof document !== 'undefined' && document.hidden)) return;
    // o anfitrião vê o visitante andando: a cada poll, em qual andar ele está
    const floor = world.visit.visitorRoom() ?? undefined;
    o.ping?.(pinged ? 'move' : 'enter', floor);
    pinged = true;
    const next = await o.loadPeer();
    if (destroyed || next === null) return;
    controller.update(next);
  }
  pollTimer = setInterval(() => void poll(), VISIT_POLL_MS);
  void poll();

  // ------------------------------------------------------------------ teclado e elevador

  const keys = new Set<string>();
  let shift = false;
  const pushIntent = () => world.visit.setIntent(leaving ? { dx: 0, dy: 0, run: false } : intentFrom(keys, shift));
  const isTyping = (t: EventTarget | null) => {
    const el = t as HTMLElement | null;
    return !!el && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName ?? ''));
  };
  const onKey = (e: KeyboardEvent, down: boolean) => {
    if (e.key === 'Shift') shift = down;
    else if (typeof e.getModifierState === 'function') shift = e.getModifierState('Shift');
    const k = moveKeyOf(e);
    if (!down) {
      if (k) keys.delete(k);
      pushIntent();
      return;
    }
    if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey || isTyping(e.target) || modalOpen(e.target as HTMLElement | null)) return;
    if (k) {
      e.preventDefault();
      keys.add(k);
      pushIntent();
      return;
    }
    if (e.key === 'e' || e.key === 'E') {
      e.preventDefault();
      exitByElevator();
    } else if (e.key === '+' || e.key === '=') {
      e.preventDefault();
      world.zoomBy(1.25);
    } else if (e.key === '-' || e.key === '_') {
      e.preventDefault();
      world.zoomBy(1 / 1.25);
    } else if (e.key === '0') {
      e.preventDefault();
      world.overview();
    }
  };
  const onDown = (e: KeyboardEvent) => onKey(e, true);
  const onUp = (e: KeyboardEvent) => onKey(e, false);
  const clearKeys = () => {
    keys.clear();
    shift = false;
    pushIntent();
  };
  addEventListener('keydown', onDown);
  addEventListener('keyup', onUp);
  addEventListener('blur', clearKeys);
  const onResize = () => insets();
  addEventListener('resize', onResize);
  narrowMq?.addEventListener('change', onResize);

  /** No elevador: o visitante entra e some; a visita termina quando a porta fecha. */
  function exitByElevator(): void {
    if (leaving || !world.visit.atExit()) return;
    if (world.visit.exit(() => leave())) {
      keys.clear();
      pushIntent();
    }
  }

  function leave(): void {
    if (leaving) return;
    leaving = true;
    keys.clear();
    pushIntent();
    o.exit();
  }

  // a dica "Sair pelo elevador (E)" acompanha o visitante
  const tick = () => {
    raf = requestAnimationFrame(tick);
    const at = !leaving && world.visit.atExit() ? world.visit.visitorScreen() : null;
    setHidden(exitHint, !at);
    if (at) {
      const w = exitHint.offsetWidth || 150;
      const x = Math.max(8, Math.min(window.innerWidth - w - 8, at.x - w / 2));
      exitHint.style.transform = `translate(${Math.round(x)}px, ${Math.round(at.y - 34)}px)`;
    }
  };
  raf = requestAnimationFrame(tick);
  render();
  requestAnimationFrame(() => insets());

  return {
    id: controller.id,
    controller,
    world,
    leave,
    escape() {
      if (world.getSelection()) {
        world.select(null);
        return true;
      }
      if (narrow() && panelOpen) {
        setPanel(false);
        return true;
      }
      leave();
      return true;
    },
    destroy() {
      if (destroyed) return;
      destroyed = true;
      if (pinged) o.ping?.('leave');
      if (pollTimer) clearInterval(pollTimer);
      cancelAnimationFrame(raf);
      offSelect();
      removeEventListener('keydown', onDown);
      removeEventListener('keyup', onUp);
      removeEventListener('blur', clearKeys);
      removeEventListener('resize', onResize);
      narrowMq?.removeEventListener('change', onResize);
      world.destroy();
      canvas.remove();
      layer.remove();
      o.uiRoot.classList.remove('is-visit');
      // depois do mundo: nenhuma gravação das carteiras da visita sai depois da limpeza
      clearVisitWallets(browserStorage());
    },
  };
}
