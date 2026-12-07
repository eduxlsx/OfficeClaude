// Modo Mobiliar: planta de uma sala em grade, vista de cima. Escolha um móvel do inventário e clique para pôr (o
// fantasma fica verde onde cabe e vermelho onde não); arraste para mover; R gira, V troca a cor, Delete guarda.
// Antes de salvar, confere que todo lugar continua alcançável a pé (world/layout/validate.ts); o servidor
// confere de novo o encaixe, o inventário e as moedas.
import {
  areaItems,
  areaTypeName,
  areaWidth,
  AREA_H,
  catalogItem,
  CATALOG,
  defaultItems,
  deskCount,
  itemTiles,
  newId,
  ownedItems,
  placementProblem,
  reservedTiles,
  reservedWall,
  type CatalogCategory,
  type OfficeArea,
  type PlacedItem,
} from '../../../../shared/office';
import { tr } from '../../../../shared/i18n';
import { checkArea } from '../../world/layout/validate';
import type { UiContext } from '../context';
import { h, setHidden, setText } from '../dom';
import { officeOp, officeState } from './api';
import { CATEGORY_NAMES, TYPE_COLOR } from './panel';

const T = 24;

const CAT_COLOR: Readonly<Record<CatalogCategory, string>> = {
  desks: '#9b7653',
  seats: '#c05c5c',
  tables: '#b08850',
  decor: '#6d7a8c',
  plants: '#4e9a5a',
  wall: '#8f7fb8',
  video: '#6b4fa3',
  design: '#d0668f',
  writing: '#a9744a',
  code: '#3f6fa8',
  manager: '#c9a24a',
  meeting: '#6f8fd8',
};

const PROBLEM_TEXT: Readonly<Record<string, string>> = {
  outside: 'fora da sala',
  reserved: 'na passagem da porta, do quadro ou da placa',
  overlap: 'em cima de outro móvel',
  wall_overlap: 'em cima de outro quadro da parede',
  unknown: 'móvel desconhecido',
};

interface Ghost {
  sku: string;
  v?: string;
  d?: PlacedItem['d'];
}

export class FurnishEditor {
  readonly el: HTMLDialogElement;
  private readonly title: HTMLElement;
  private readonly canvas: HTMLCanvasElement;
  private readonly palette: HTMLElement;
  private readonly status: HTMLElement;
  private readonly selInfo: HTMLElement;
  private readonly saveBtn: HTMLButtonElement;
  private readonly rotateBtn: HTMLButtonElement;
  private readonly variantBtn: HTMLButtonElement;
  private readonly storeBtn: HTMLButtonElement;
  private area: OfficeArea | null = null;
  /** Móveis da sala como estavam salvos (para a conta do inventário). */
  private saved: PlacedItem[] = [];
  private items: PlacedItem[] = [];
  private selected: string | null = null;
  private ghost: Ghost | null = null;
  private hover: { x: number; y: number } | null = null;
  private drag: { id: string; dx: number; dy: number; from: PlacedItem; moved: boolean } | null = null;
  private blocked = new Set<string>();
  private busy = false;

  constructor(
    private readonly ctx: UiContext,
    private readonly onDone: () => void,
  ) {
    this.title = h('h2', {});
    this.canvas = h('canvas', { class: 'ui-furnish__grid', attrs: { 'aria-label': tr('Planta da sala') } });
    this.palette = h('div', { class: 'ui-furnish__palette', attrs: { 'aria-label': tr('Inventário') } });
    this.status = h('p', { class: 'ui-furnish__status', role: 'status' });
    this.selInfo = h('span', { class: 'ui-furnish__sel' });
    const tool = (text: string, title: string, fn: () => void) => h('button', { class: 'ui-btn ui-btn--sm', type: 'button', text, title, on: { click: fn } }) as HTMLButtonElement;
    this.rotateBtn = tool(tr('Girar (R)'), tr('Gira o móvel escolhido'), () => this.rotate());
    this.variantBtn = tool(tr('Cor (V)'), tr('Troca a cor ou o modelo'), () => this.cycleVariant());
    this.storeBtn = tool(tr('Guardar (Del)'), tr('Tira o móvel da sala e devolve ao inventário'), () => this.storeSelected());
    this.saveBtn = h('button', { class: 'ui-btn ui-btn--primary', type: 'button', text: tr('Salvar'), on: { click: () => void this.save() } }) as HTMLButtonElement;
    const cancel = h('button', { class: 'ui-btn', type: 'button', text: tr('Cancelar'), on: { click: () => this.close() } });
    const kit = tool(tr('Kit padrão'), tr('Põe os móveis padrão do tipo na planta (salve para valer)'), () => {
      if (!this.area) return;
      this.items = defaultItems(this.area.type, this.area.span);
      this.selected = null;
      this.changed();
    });
    this.el = h(
      'dialog',
      { class: 'ui-furnish', attrs: { 'aria-label': tr('Mobiliar') } },
      h('div', { class: 'ui-furnish__head' }, this.title, h('span', { class: 'ui-furnish__keys', text: tr('Clique para pôr · arraste para mover · R gira · V cor · Del guarda · Esc solta') })),
      h('div', { class: 'ui-furnish__main' }, h('div', { class: 'ui-furnish__stage' }, this.canvas), this.palette),
      h('div', { class: 'ui-furnish__tools' }, this.selInfo, this.rotateBtn, this.variantBtn, this.storeBtn, kit),
      this.status,
      h('div', { class: 'ui-furnish__foot' }, cancel, this.saveBtn),
    ) as HTMLDialogElement;

    this.canvas.addEventListener('pointermove', (e) => this.onMove(e));
    this.canvas.addEventListener('pointerdown', (e) => this.onDown(e));
    this.canvas.addEventListener('pointerup', () => this.onUp());
    this.canvas.addEventListener('pointerleave', () => {
      this.hover = null;
      this.draw();
    });
    this.el.addEventListener('keydown', (e) => this.onKey(e));
    this.el.addEventListener('close', () => this.onDone());
  }

  open(areaId: string): void {
    const st = officeState(this.ctx);
    const a = st?.office.manager?.id === areaId ? st.office.manager : st?.office.meeting?.id === areaId ? st.office.meeting : st?.office.areas.find((x) => x.id === areaId);
    if (!a) return;
    this.area = a;
    this.saved = areaItems(a);
    this.items = this.saved.map((i) => ({ ...i }));
    this.selected = null;
    this.ghost = null;
    this.drag = null;
    setText(this.title, tr('Mobiliar: {0}', [a.name || tr(areaTypeName(a.type))]));
    this.canvas.width = areaWidth(a.span) * T;
    this.canvas.height = AREA_H * T;
    // na tela, maior que o desenho (o CSS limita à largura disponível; tileAt converte a escala)
    this.canvas.style.width = `${Math.round(areaWidth(a.span) * T * 1.75)}px`;
    this.el.style.setProperty('--type', TYPE_COLOR[a.type]);
    if (!this.el.open) this.el.showModal();
    this.changed();
  }

  close(): void {
    if (this.el.open) this.el.close();
  }

  // ------------------------------------------------------------------ inventário

  /**
   * Quantos ainda dá para pôr de um sku. O servidor aceita se os comprados a mais (além do kit grátis do tipo) não
   * passam do inventário: max(0, n + k - kit) - antes <= inventário, logo k <= inventário + antes + kit - n.
   */
  private available(sku: string): number {
    const st = officeState(this.ctx);
    if (!st || !this.area) return 0;
    const { type, span } = this.area;
    const inv = st.office.inventory[sku] ?? 0;
    const before = ownedItems(type, span, this.saved).get(sku) ?? 0;
    const kit = defaultItems(type, span).filter((i) => i.sku === sku).length;
    const n = this.items.filter((i) => i.sku === sku).length;
    return Math.max(0, inv + before + kit - n);
  }

  private renderPalette(): void {
    this.palette.replaceChildren();
    const skus = CATALOG.filter((c) => this.available(c.sku) > 0);
    if (!skus.length) {
      this.palette.append(h('p', { class: 'ui-furnish__empty', text: tr('Inventário vazio. Compre móveis na Loja do painel do escritório.') }));
      return;
    }
    let cat: CatalogCategory | null = null;
    for (const c of skus) {
      if (c.category !== cat) {
        cat = c.category;
        this.palette.append(h('h3', { class: 'ui-furnish__cat', text: tr(CATEGORY_NAMES[cat]) }));
      }
      const n = this.available(c.sku);
      const b = h(
        'button',
        {
          class: 'ui-furnish__pick' + (this.ghost?.sku === c.sku ? ' is-on' : ''),
          type: 'button',
          on: {
            click: () => {
              this.ghost = this.ghost?.sku === c.sku ? null : { sku: c.sku, v: c.variants?.[0], d: c.dirs?.[0] };
              this.selected = null;
              this.changed();
            },
          },
        },
        h('span', { class: 'ui-furnish__dot', style: `background:${CAT_COLOR[c.category]}`, attrs: { 'aria-hidden': 'true' } }),
        h('span', { class: 'ui-furnish__pick-name', text: tr(c.name) }),
        h('span', { class: 'ui-furnish__pick-n', text: `×${n}` }),
      );
      this.palette.append(b);
    }
  }

  // ------------------------------------------------------------------ edição

  private changed(): void {
    if (this.area) this.blocked = new Set(checkArea({ ...this.area, items: this.items }).blocked);
    if (this.ghost && this.available(this.ghost.sku) <= 0) this.ghost = null;
    this.renderPalette();
    this.renderStatus();
    this.draw();
  }

  private renderStatus(): void {
    const sel = this.items.find((i) => i.id === this.selected);
    const c = sel ? catalogItem(sel.sku) : this.ghost ? catalogItem(this.ghost.sku) : undefined;
    setText(this.selInfo, c ? tr(c.name) : tr('Nada escolhido'));
    const target = sel ?? this.ghost;
    this.rotateBtn.disabled = !c?.dirs || c.dirs.length < 2 || !target;
    this.variantBtn.disabled = !c?.variants || c.variants.length < 2 || !target;
    this.storeBtn.disabled = !sel;
    const desks = deskCount(this.items);
    const problems: string[] = [];
    if (desks < 1 && this.area?.type !== 'meeting') problems.push(tr('A sala precisa de ao menos uma mesa de trabalho.'));
    if (this.blocked.size) problems.push(tr('{0} lugar(es) sem passagem (em vermelho): abra caminho até eles.', [this.blocked.size]));
    const dirty = JSON.stringify(this.items) !== JSON.stringify(this.saved);
    setText(this.status, problems.length ? problems.join(' ') : tr('{0} mesa(s) de trabalho. {1}', [desks, dirty ? tr('Alterações não salvas.') : tr('Tudo salvo.')]));
    this.status.classList.toggle('is-bad', problems.length > 0);
    this.saveBtn.disabled = this.busy || problems.length > 0 || !dirty;
  }

  private tileAt(e: PointerEvent): { x: number; y: number } {
    const r = this.canvas.getBoundingClientRect();
    const sx = this.canvas.width / r.width;
    const sy = this.canvas.height / r.height;
    return { x: Math.floor(((e.clientX - r.left) * sx) / T), y: Math.floor(((e.clientY - r.top) * sy) / T) };
  }

  /** Item sob o tile: os de parede ficam na faixa de cima (linhas 0-1). */
  private itemAt(x: number, y: number): PlacedItem | undefined {
    for (let i = this.items.length - 1; i >= 0; i--) {
      const it = this.items[i];
      const c = catalogItem(it.sku);
      if (!c) continue;
      if (c.mount === 'wall') {
        if (y <= 1 && x >= it.x && x < it.x + c.w) return it;
      } else if (itemTiles(it).some(([tx, ty]) => tx === x && ty === y)) return it;
    }
    return undefined;
  }

  private candidate(g: Ghost, x: number, y: number, id = 'ughost'): PlacedItem {
    const c = catalogItem(g.sku);
    const item: PlacedItem = { id, sku: g.sku, x, y: c?.mount === 'wall' ? 0 : y };
    if (g.v) item.v = g.v;
    if (g.d) item.d = g.d;
    return item;
  }

  private onMove(e: PointerEvent): void {
    const t = this.tileAt(e);
    if (this.drag) {
      const it = this.items.find((i) => i.id === this.drag!.id);
      if (it) {
        const c = catalogItem(it.sku);
        const nx = t.x - this.drag.dx;
        const ny = c?.mount === 'wall' ? 0 : t.y - this.drag.dy;
        if (nx !== it.x || ny !== it.y) {
          it.x = nx;
          it.y = ny;
          this.drag.moved = true;
        }
      }
    }
    if (!this.hover || this.hover.x !== t.x || this.hover.y !== t.y || this.drag) {
      this.hover = t;
      this.draw();
    }
  }

  private onDown(e: PointerEvent): void {
    const t = this.tileAt(e);
    this.canvas.focus();
    if (this.ghost) {
      const item = this.candidate(this.ghost, t.x, t.y, newId('u'));
      const p = placementProblem(item, this.items, this.area?.span ?? 1);
      if (p) {
        setText(this.status, tr('Não cabe aí: {0}.', [tr(PROBLEM_TEXT[p] ?? p)]));
        this.status.classList.add('is-bad');
        return;
      }
      this.items.push(item);
      this.changed();
      return;
    }
    const it = this.itemAt(t.x, t.y);
    this.selected = it?.id ?? null;
    if (it) {
      this.drag = { id: it.id, dx: t.x - it.x, dy: catalogItem(it.sku)?.mount === 'wall' ? 0 : t.y - it.y, from: { ...it }, moved: false };
      this.canvas.setPointerCapture(e.pointerId);
    }
    this.renderStatus();
    this.draw();
  }

  private onUp(): void {
    const d = this.drag;
    this.drag = null;
    if (!d || !d.moved) return;
    const it = this.items.find((i) => i.id === d.id);
    if (!it) return;
    const p = placementProblem(it, this.items, this.area?.span ?? 1);
    if (p) {
      it.x = d.from.x;
      it.y = d.from.y;
      this.renderStatus();
      setText(this.status, tr('Não cabe aí: {0}.', [tr(PROBLEM_TEXT[p] ?? p)]));
      this.status.classList.add('is-bad');
      this.draw();
      return;
    }
    this.changed();
  }

  private onKey(e: KeyboardEvent): void {
    if ((e.target as HTMLElement).tagName === 'INPUT') return;
    if (e.key === 'r' || e.key === 'R') this.rotate();
    else if (e.key === 'v' || e.key === 'V') this.cycleVariant();
    else if (e.key === 'Delete' || e.key === 'Backspace') this.storeSelected();
    else if (e.key === 'Escape' && (this.ghost || this.selected)) {
      // Esc solta o móvel na mão antes de fechar a janela
      e.preventDefault();
      this.ghost = null;
      this.selected = null;
      this.changed();
    } else return;
  }

  private cycle<T>(list: readonly T[] | undefined, cur: T | undefined): T | undefined {
    if (!list || list.length < 2) return cur;
    return list[(list.indexOf(cur as T) + 1) % list.length];
  }

  private rotate(): void {
    const sel = this.items.find((i) => i.id === this.selected);
    if (sel) {
      const before = sel.d;
      sel.d = this.cycle(catalogItem(sel.sku)?.dirs, sel.d ?? catalogItem(sel.sku)?.dirs?.[0]);
      if (placementProblem(sel, this.items, this.area?.span ?? 1)) sel.d = before;
      this.changed();
    } else if (this.ghost) {
      this.ghost.d = this.cycle(catalogItem(this.ghost.sku)?.dirs, this.ghost.d);
      this.renderStatus();
      this.draw();
    }
  }

  private cycleVariant(): void {
    const sel = this.items.find((i) => i.id === this.selected);
    if (sel) {
      sel.v = this.cycle(catalogItem(sel.sku)?.variants, sel.v ?? catalogItem(sel.sku)?.variants?.[0]);
      this.changed();
    } else if (this.ghost) {
      this.ghost.v = this.cycle(catalogItem(this.ghost.sku)?.variants, this.ghost.v);
      this.draw();
    }
  }

  private storeSelected(): void {
    if (!this.selected) return;
    this.items = this.items.filter((i) => i.id !== this.selected);
    this.selected = null;
    this.changed();
  }

  private async save(): Promise<void> {
    if (!this.area || this.busy) return;
    this.busy = true;
    this.renderStatus();
    try {
      await officeOp({ op: 'items', id: this.area.id, items: this.items });
      this.busy = false;
      this.close();
      this.ctx.announce(tr('Móveis salvos.'));
    } catch (err) {
      this.busy = false;
      this.renderStatus();
      setText(this.status, (err as Error).message);
      this.status.classList.add('is-bad');
    }
  }

  // ------------------------------------------------------------------ desenho

  private draw(): void {
    const a = this.area;
    const g = this.canvas.getContext('2d');
    if (!a || !g) return;
    const W = areaWidth(a.span);
    g.clearRect(0, 0, this.canvas.width, this.canvas.height);
    // paredes e piso
    g.fillStyle = '#3a3f4f';
    g.fillRect(0, 0, W * T, AREA_H * T);
    g.fillStyle = '#d9d2c4';
    g.fillRect(T, 0, (W - 2) * T, 2 * T);
    g.fillStyle = '#efe9dd';
    g.fillRect(T, 2 * T, (W - 2) * T, 9 * T);
    g.fillStyle = 'rgba(0,0,0,0.18)';
    for (const [x0, x1] of reservedWall()) g.fillRect(x0 * T, T, (x1 - x0) * T, T);
    for (const [x, y] of reservedTiles()) {
      g.fillStyle = 'rgba(80,120,200,0.18)';
      g.fillRect(x * T, y * T, T, T);
    }
    g.strokeStyle = 'rgba(0,0,0,0.07)';
    g.lineWidth = 1;
    for (let x = 1; x < W; x++) {
      g.beginPath();
      g.moveTo(x * T + 0.5, 2 * T);
      g.lineTo(x * T + 0.5, 11 * T);
      g.stroke();
    }
    for (let y = 2; y <= 11; y++) {
      g.beginPath();
      g.moveTo(T, y * T + 0.5);
      g.lineTo((W - 1) * T, y * T + 0.5);
      g.stroke();
    }
    // portas (uma em cima e outra em baixo: depende do lado do corredor)
    g.fillStyle = '#8a6a48';
    g.fillRect(7 * T, 11 * T, 2 * T, T);
    g.fillRect(7 * T, 0, 2 * T, T * 0.4);

    for (const it of this.items) this.drawItem(g, it, it.id === this.selected ? 'sel' : this.blocked.has(it.id) ? 'bad' : 'ok');

    // fantasma
    if (this.ghost && this.hover) {
      const item = this.candidate(this.ghost, this.hover.x, this.hover.y);
      const ok = !placementProblem(item, this.items, a.span);
      this.drawItem(g, item, ok ? 'ghost' : 'ghostBad');
    }
  }

  private drawItem(g: CanvasRenderingContext2D, it: PlacedItem, mode: 'ok' | 'sel' | 'bad' | 'ghost' | 'ghostBad'): void {
    const c = catalogItem(it.sku);
    if (!c) return;
    const ghost = mode === 'ghost' || mode === 'ghostBad';
    g.globalAlpha = ghost ? 0.6 : 1;
    const color = mode === 'ghostBad' ? '#d9534f' : mode === 'ghost' ? '#4cae6a' : CAT_COLOR[c.category];
    const x = it.x * T;
    const y = c.mount === 'wall' ? T : it.y * T;
    const w = c.w * T;
    const hh = c.mount === 'wall' ? T : c.h * T;
    g.fillStyle = color;
    if (c.desk) {
      // mesa + cadeira: a cadeira do lado de quem senta
      const down = (it.d ?? 'down') === 'down';
      const deskY = down ? y + T : y;
      const chairY = down ? y : y + T;
      g.fillRect(x + 1, deskY + 1, w - 2, T - 2);
      g.fillStyle = ghost ? color : '#2b2f3b';
      g.beginPath();
      g.arc(x + w / 2, chairY + T / 2, T * 0.32, 0, Math.PI * 2);
      g.fill();
      g.fillStyle = ghost ? color : '#5aa0e0';
      g.fillRect(x + w / 2 - 5, deskY + (down ? 2 : T - 6), 10, 4);
    } else {
      g.fillRect(x + 1, y + 1, w - 2, hh - 2);
      g.fillStyle = 'rgba(255,255,255,0.9)';
      g.font = `${Math.round(T * 0.42)}px system-ui, sans-serif`;
      g.textAlign = 'center';
      g.textBaseline = 'middle';
      const label = tr(c.name).slice(0, Math.max(2, c.w * 3));
      g.fillText(label, x + w / 2, y + hh / 2, w - 4);
    }
    if (mode === 'sel' || mode === 'bad') {
      g.strokeStyle = mode === 'sel' ? '#fac665' : '#e5484d';
      g.lineWidth = 2;
      g.strokeRect(x + 1, y + 1, w - 2, hh - 2);
    }
    g.globalAlpha = 1;
  }
}
