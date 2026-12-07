// O app do cliente: store (dados) -> mundo (canvas) -> UI (painéis). Carregado por main.ts depois do dicionário do
// idioma ativo, porque vários módulos chamam tr() ao carregar.
import { loadAccess } from './net/access';
import { OfficeStore } from './net/store';
import { createWorld, type WorldApi } from './world';
import { createUI } from './ui';
import type { PeerVisitHost } from './ui/context';
import type { PeerVisitScene } from './world/visit';
import { httpNetworkClient, mockNetworkClient, type NetworkClient } from './net/network';
import { loadPrefs, safeLocalStorage } from './ui/prefs';
import { hash32 } from '../../shared/hash';
import { flattenAppearance } from '../../shared/world/appearance-flat';
import { setCoreLayout } from './world/constants';
import { getLocale, tr } from '../../shared/i18n';

export function start(): void {
  // O formato do núcleo define a coluna de cada sala: fica fixo até recarregar a página.
  setCoreLayout(loadPrefs(safeLocalStorage()).coreLayout);

  // Idioma escolhido (shared/i18n): leitores de tela e o corretor do navegador seguem o atributo lang.
  document.documentElement.lang = getLocale();
  document.querySelector('meta[name="description"]')?.setAttribute(
    'content',
    tr('Escritório virtual em pixel art que mostra, em tempo real, o que seus agentes do Claude Code estão fazendo.'),
  );

  const params = new URLSearchParams(location.search);
  const store = new OfficeStore({ mock: params.has('mock') });
  const worldCanvas = document.getElementById('world') as HTMLCanvasElement;
  const uiRoot = document.getElementById('ui') as HTMLElement;
  const world = createWorld(worldCanvas, store);
  const net = store.mock ? mockNetworkClient() : httpNetworkClient();
  const visits = peerVisitHost({ world, worldCanvas, uiRoot, net, store });
  createUI(uiRoot, store, world, { net, visits });
  // O que esta página pode fazer (porta local ou remota com login) chega antes do primeiro snapshot (ou desiste em
  // poucos segundos e fica a regra de antes).
  if (store.mock) store.connect();
  else {
    void loadAccess().finally(() => store.connect());
    // Reconexão (servidor reiniciado, celular de volta do bloqueio): o acesso pode ter mudado, e o login pode ter
    // vencido (loadAccess leva à tela de entrada).
    let opened = false;
    store.on('connection', (state) => {
      if (state === 'open') {
        if (opened) void loadAccess();
        opened = true;
      } else if (state === 'closed' && opened) void loadAccess();
    });
  }

  // Facilita a depuração pelo console do navegador.
  Object.assign(window, { officeclaude: { store, world, net, visits } });
}

/**
 * A visita ao escritório de um colega da rede (botão Visitar do painel Rede): um segundo canvas por cima do escritório,
 * desenhado a partir do resumo que o colega publica (world/visit/). Com a visita na tela, o escritório desta máquina
 * para de desenhar e o teclado é da visita; Esc, o botão Voltar ou o elevador voltam.
 */
function peerVisitHost(o: { world: WorldApi; worldCanvas: HTMLCanvasElement; uiRoot: HTMLElement; net: NetworkClient; store: OfficeStore }): PeerVisitHost & { scene(): PeerVisitScene | null } {
  let scene: PeerVisitScene | null = null;
  let loading: Promise<typeof import('./world/visit')> | null = null;
  let token = 0;
  const listeners = new Set<() => void>();
  const changed = () => listeners.forEach((cb) => cb());
  const loadPeer = async (id: string) => {
    const r = await o.net.peers();
    return r ? r.peers.find((p) => p.id === id) : null;
  };
  /** Eu na visita: o nome escolhido e um personagem sorteado pelo id da identidade (sempre o mesmo). */
  const me = () => {
    const id = o.store.liveSnapshot?.meta.identity;
    const seed = hash32(id?.id || 'officeclaude');
    const look: 'f' | 'm' = seed % 2 ? 'f' : 'm';
    return { name: id?.name || tr('Você'), look, parts: flattenAppearance(seed, undefined, look) };
  };
  const host: PeerVisitHost & { scene(): PeerVisitScene | null } = {
    get open() {
      return !!scene;
    },
    async visit(peerId) {
      const my = ++token;
      const peer = await loadPeer(peerId);
      if (my !== token) return false;
      if (!peer || !peer.summary || !peer.summary.floors.length) return false;
      const m = await (loading ??= import('./world/visit'));
      if (my !== token) return false;
      scene?.destroy();
      o.world.setSuspended?.(true);
      o.worldCanvas.hidden = true;
      scene = m.createPeerVisitScene({
        uiRoot: o.uiRoot,
        after: o.worldCanvas,
        peer,
        loadPeer: () => loadPeer(peerId),
        ping: (op, floor) => void o.net.visit?.({ peer: peerId, op, ...(floor ? { floor } : {}) }),
        me: me(),
        options: () => o.world.getOptions(),
        exit: () => host.close(),
      });
      changed();
      return true;
    },
    close() {
      token++;
      if (!scene) return;
      scene.destroy();
      scene = null;
      o.worldCanvas.hidden = false;
      o.world.setSuspended?.(false);
      changed();
    },
    escape: () => scene?.escape() ?? false,
    onChange(cb) {
      listeners.add(cb);
      return () => void listeners.delete(cb);
    },
    scene: () => scene,
  };
  return host;
}
