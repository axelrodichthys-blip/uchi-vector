// Top menubar and toolbar.
import type { Editor, ToolName } from '../editor/editor';
import { h, iconButton } from './dom';
import { I } from './icons';

export interface MenuItem { label: string; key?: string; action?: () => void; enabled?: () => boolean; checked?: () => boolean }
export type MenuEntry = MenuItem | '-';
export interface Menu { label: string; items: MenuEntry[] }

const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform);
export const keyLabel = (k: string) => (isMac ? k.replace(/Ctrl\+/g, '⌘').replace(/Alt\+/g, '⌥').replace(/Shift\+/g, '⇧') : k);

/** Gravit-style menubar: click to open, hover to switch while open. */
export class MenuBar {
  private open: number | null = null;
  private btns: HTMLElement[] = [];
  private dropdown: HTMLElement | null = null;

  constructor(private host: HTMLElement, private menus: Menu[]) {
    menus.forEach((m, i) => {
      const b = h('button', { class: 'mbtn', type: 'button' }, m.label);
      b.addEventListener('mousedown', (e) => { e.preventDefault(); if (this.open === i) this.close(); else this.show(i); });
      b.addEventListener('mouseenter', () => { if (this.open !== null && this.open !== i) this.show(i); });
      this.btns.push(b); host.append(b);
    });
    document.addEventListener('mousedown', (e) => { if (this.open !== null && !this.host.contains(e.target as Node) && !this.dropdown?.contains(e.target as Node)) this.close(); });
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && this.open !== null) { this.close(); e.stopPropagation(); } }, true);
  }

  close() {
    this.dropdown?.remove(); this.dropdown = null;
    if (this.open !== null) this.btns[this.open].classList.remove('open');
    this.open = null;
  }

  private show(i: number) {
    this.close();
    this.open = i;
    const b = this.btns[i]; b.classList.add('open');
    const r = b.getBoundingClientRect();
    this.dropdown = buildMenu(this.menus[i].items, () => this.close());
    Object.assign(this.dropdown.style, { left: `${r.left}px`, top: `${r.bottom}px` });
    document.body.append(this.dropdown);
  }
}

export function buildMenu(items: MenuEntry[], close: () => void): HTMLElement {
  const box = h('div', { class: 'menu' });
  for (const it of items) {
    if (it === '-') { box.append(h('div', { class: 'msep' })); continue; }
    const en = it.enabled ? it.enabled() : true;
    const ck = it.checked?.();
    const row = h('div', { class: 'mitem' + (en ? '' : ' disabled') },
      h('span', { class: 'mcheck' }, ck ? '✓' : ''), h('span', { class: 'mlabel' }, it.label), h('span', { class: 'mkey' }, it.key ? keyLabel(it.key) : ''));
    if (en) row.addEventListener('mouseup', () => { close(); it.action?.(); });
    box.append(row);
  }
  return box;
}

export function contextMenu(x: number, y: number, items: MenuEntry[]) {
  document.querySelectorAll('.menu.ctx').forEach((m) => m.remove());
  let m: HTMLElement;
  const close = () => { m.remove(); document.removeEventListener('mousedown', outside, true); };
  const outside = (e: MouseEvent) => { if (!m.contains(e.target as Node)) close(); };
  m = buildMenu(items, close);
  m.classList.add('ctx');
  document.body.append(m);
  const r = m.getBoundingClientRect();
  m.style.left = `${Math.min(x, innerWidth - r.width - 4)}px`;
  m.style.top = `${Math.min(y, innerHeight - r.height - 4)}px`;
  setTimeout(() => document.addEventListener('mousedown', outside, true), 0);
}

// ------------------------------------------------------------------ toolbar
interface ToolDef { tool: ToolName; icon: string; label: string; key: string }
export const TOOL_GROUPS: ToolDef[][] = [
  [{ tool: 'pointer', icon: I.pointer, label: 'ポインタ', key: 'V' }, { tool: 'subselect', icon: I.subselect, label: 'サブセレクト（ノード編集）', key: 'D' }],
  [{ tool: 'rect', icon: I.rect, label: '矩形', key: 'R' }, { tool: 'ellipse', icon: I.ellipse, label: '楕円', key: 'E' }, { tool: 'polygon', icon: I.polygon, label: '多角形', key: 'Y' }, { tool: 'star', icon: I.star, label: '星形', key: 'S' }, { tool: 'line', icon: I.line, label: '直線', key: 'L' }],
  [{ tool: 'pen', icon: I.pen, label: 'ペン', key: 'P' }, { tool: 'bezigon', icon: I.bezigon, label: 'ベジゴン（クリックで曲線）', key: 'B' }],
  [{ tool: 'freehand', icon: I.freehand, label: 'フリーハンド', key: 'N' }, { tool: 'knife', icon: I.knife, label: 'ナイフ（ドラッグで切断）', key: 'K' }],
  [{ tool: 'text', icon: I.text, label: 'テキスト', key: 'T' }],
  [{ tool: 'dim', icon: I.dim, label: '寸法線', key: 'M' }],
];

export interface ToolbarActions {
  save: () => void; exportDlg: () => void; placeImage: () => void; stitch: () => void; offset: () => void;
}

export class Toolbar {
  private groupBtns: { group: ToolDef[]; btn: HTMLButtonElement; current: ToolDef }[] = [];
  private undoBtn!: HTMLButtonElement; private redoBtn!: HTMLButtonElement;
  private zoomInput!: HTMLInputElement;
  private snapBtn!: HTMLButtonElement; private handBtn!: HTMLButtonElement;
  private selBtns: HTMLButtonElement[] = [];
  private multiBtns: HTMLButtonElement[] = [];

  constructor(private ed: Editor, host: HTMLElement, a: ToolbarActions) {
    const grp = (...kids: HTMLElement[]) => h('div', { class: 'tgroup' }, ...kids);
    this.undoBtn = iconButton(I.undo, `元に戻す (${keyLabel('Ctrl+Z')})`, () => ed.undo());
    this.redoBtn = iconButton(I.redo, `やり直し (${keyLabel('Ctrl+Shift+Z')})`, () => ed.redo());
    this.zoomInput = h('input', { class: 'zoom', type: 'text', title: 'ズーム（100% = 実寸）' }) as HTMLInputElement;
    this.zoomInput.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Enter') { const v = parseFloat(this.zoomInput.value); if (v > 0) ed.setZoomPercent(v); this.zoomInput.blur(); }
      if (e.key === 'Escape') this.zoomInput.blur();
    });
    this.zoomInput.addEventListener('blur', () => this.refresh());
    const zoomMenu = h('button', { class: 'ibtn caretbtn', html: I.caret, title: 'ズームの選択' }) as HTMLButtonElement;
    zoomMenu.addEventListener('click', () => {
      const r = zoomMenu.getBoundingClientRect();
      contextMenu(r.left - 60, r.bottom, [
        ...[25, 50, 100, 200, 400, 800].map((z) => ({ label: `${z}%`, action: () => ed.setZoomPercent(z) })), '-',
        { label: 'ページ全体を表示', key: 'Ctrl+0', action: () => ed.fitPage() },
        { label: '選択範囲を表示', key: 'Ctrl+2', action: () => ed.fitSelection(), enabled: () => ed.selection.length > 0 },
      ]);
    });
    this.handBtn = iconButton(I.hand, '手のひら (H / スペース)', () => ed.setTool('hand'));
    this.snapBtn = iconButton(I.magnet, 'スナップ（右クリックで詳細）', () => { ed.doc.settings.snap = !ed.doc.settings.snap; ed.emit('doc'); this.refresh(); });
    this.snapBtn.addEventListener('contextmenu', (e) => { e.preventDefault(); this.snapMenu(); });
    const snapCaret = h('button', { class: 'ibtn caretbtn', html: I.caret, title: 'スナップの設定' }) as HTMLButtonElement;
    snapCaret.addEventListener('click', () => this.snapMenu(snapCaret));

    const tools = h('div', { class: 'tgroup tools' });
    for (const g of TOOL_GROUPS) {
      const btn = h('button', { class: 'ibtn tool', type: 'button' }) as HTMLButtonElement;
      const entry = { group: g, btn, current: g[0] };
      btn.addEventListener('click', () => ed.setTool(entry.current.tool));
      tools.append(btn);
      if (g.length > 1) {
        const c = h('button', { class: 'ibtn caretbtn', html: I.caret, type: 'button' }) as HTMLButtonElement;
        c.addEventListener('click', () => {
          const r = btn.getBoundingClientRect();
          contextMenu(r.left, r.bottom + 2, g.map((t) => ({ label: t.label, key: t.key, checked: () => ed.tool === t.tool, action: () => { entry.current = t; ed.setTool(t.tool); } })));
        });
        tools.append(c);
      }
      this.groupBtns.push(entry);
    }
    const img = iconButton(I.image, '画像を配置（下絵のトレース用）', () => a.placeImage());
    tools.append(img);

    const sel = (icon: string, t: string, fn: () => void) => { const b = iconButton(icon, t, fn); this.selBtns.push(b); return b; };
    const multi = (icon: string, t: string, fn: () => void) => { const b = iconButton(icon, t, fn); this.multiBtns.push(b); return b; };

    const boolBtn = h('button', { class: 'ibtn caretbtn', html: I.caret, title: 'ブーリアン演算' }) as HTMLButtonElement;
    this.multiBtns.push(boolBtn);
    boolBtn.addEventListener('click', () => {
      const r = boolBtn.getBoundingClientRect();
      contextMenu(r.left - 30, r.bottom + 2, [
        { label: '合体（結合）', action: () => ed.boolean('unite') }, { label: '型抜き（前面で切り抜く）', action: () => ed.boolean('subtract') },
        { label: '交差（重なりを残す）', action: () => ed.boolean('intersect') }, { label: '中マド（重なりを除く）', action: () => ed.boolean('exclude') },
      ]);
    });

    host.append(
      grp(iconButton(I.save, `保存 (${keyLabel('Ctrl+S')})`, a.save), this.undoBtn, this.redoBtn),
      grp(iconButton(I.zoomOut, 'ズームアウト', () => ed.zoomAt(1 / 1.25, { x: ed.viewport.w / 2, y: ed.viewport.h / 2 })), this.zoomInput, zoomMenu,
        iconButton(I.zoomIn, 'ズームイン', () => ed.zoomAt(1.25, { x: ed.viewport.w / 2, y: ed.viewport.h / 2 })),
        iconButton(I.fit, `ページ全体 (${keyLabel('Ctrl+0')})`, () => ed.fitPage()), this.handBtn, this.snapBtn, snapCaret),
      tools,
      grp(sel(I.flipH, '左右反転', () => ed.flipSelection('h')), sel(I.flipV, '上下反転', () => ed.flipSelection('v')),
        sel(I.rotL, '左に 90° 回転', () => ed.rotateSelection(-90)), sel(I.rotR, '右に 90° 回転', () => ed.rotateSelection(90))),
      grp(multi(I.group, `グループ化 (${keyLabel('Ctrl+G')})`, () => ed.group()), sel(I.ungroup, `グループ解除 (${keyLabel('Ctrl+Shift+G')})`, () => ed.ungroup()),
        multi(I.unite, '合体', () => ed.boolean('unite')), multi(I.subtract, '型抜き', () => ed.boolean('subtract')), boolBtn,
        sel(I.toPath, `パスに変換 (${keyLabel('Ctrl+Shift+P')})`, () => ed.convertToPath())),
      grp(sel(I.front, `前面へ (${keyLabel('Ctrl+↑')})`, () => ed.arrange('forward')), sel(I.back, `背面へ (${keyLabel('Ctrl+↓')})`, () => ed.arrange('backward'))),
      grp(sel(I.stitch, 'ステッチ・菱目を作成', a.stitch), sel(I.offset, 'オフセット（縫い代・ヘリ）', a.offset)),
      h('div', { class: 'tspacer' }),
      h('button', { class: 'btn export', type: 'button', onclick: a.exportDlg, title: `書き出し (${keyLabel('Ctrl+Shift+E')})` }, h('span', { html: I.export }), ' 書き出し'));
    this.refresh();
  }

  private snapMenu(anchor?: HTMLElement) {
    const ed = this.ed, st = ed.doc.settings;
    const r = (anchor ?? this.snapBtn).getBoundingClientRect();
    const t = (label: string, k: 'snap' | 'snapGrid' | 'snapGuides' | 'snapObjects' | 'snapPage', key?: string) =>
      ({ label, key, checked: () => st[k], action: () => { st[k] = !st[k]; ed.emit('doc'); this.refresh(); } });
    contextMenu(r.left, r.bottom + 2, [t('スナップを使う', 'snap', 'Shift+F10'), '-', t('グリッド', 'snapGrid'), t('ガイド', 'snapGuides'), t('オブジェクト（端・中心・ノード）', 'snapObjects'), t('ページ', 'snapPage')]);
  }

  refresh() {
    const ed = this.ed;
    for (const g of this.groupBtns) {
      const hit = g.group.find((t) => t.tool === ed.tool);
      if (hit) g.current = hit;
      g.btn.innerHTML = g.current.icon;
      g.btn.title = `${g.current.label} (${g.current.key})`;
      g.btn.classList.toggle('on', !!hit);
    }
    this.handBtn.classList.toggle('on', ed.tool === 'hand');
    this.snapBtn.classList.toggle('on', ed.doc.settings.snap);
    this.undoBtn.disabled = !ed.history.canUndo(); this.redoBtn.disabled = !ed.history.canRedo();
    if (document.activeElement !== this.zoomInput) this.zoomInput.value = `${Math.round(ed.zoomPercent * 10) / 10}%`;
    const n = ed.selection.length;
    this.selBtns.forEach((b) => (b.disabled = n === 0));
    this.multiBtns.forEach((b) => (b.disabled = n < 1));
  }
}
