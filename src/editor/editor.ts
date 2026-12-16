// Central editor state: document, selection, view, history and commands.
import { History } from '../model/history';
import { FREEHAND_SMOOTH_DEFAULT } from '../core/freehand';
import { locate, newDoc, newLayer, newPage, normalizeDoc } from '../model/doc';
import {
  add, apply, boxCenter, inv, mul, rotate, scale, translate, type Box, type Mat, type Vec,
} from '../model/geom';
import {
  applyMatrix, boundsOf, boxMatrix, cloneShape, isBox, labelSettings, makeGroup, makePath, outline, shapeBounds, toPath, uid,
} from '../model/shapes';
import { syncTextBox } from '../model/text';
import type { Doc, Layer, Page, PathShape, Shape, SubPath } from '../model/types';
import { booleanOp, type BoolOp, knifeCut, simplifySubpaths } from '../core/paperbridge';
import { offsetSubpaths, type JoinKind } from '../core/offset';

export type ToolName =
  | 'pointer' | 'subselect' | 'pen' | 'bezigon' | 'line' | 'freehand' | 'knife'
  | 'rect' | 'ellipse' | 'polygon' | 'star' | 'text' | 'dim' | 'hand' | 'zoom';

export const PX_PER_MM = 96 / 25.4;

type Listener = (what: Set<string>) => void;

export interface Frame { M: Mat; w: number; h: number }

/** Everything that belongs to one open document (one tab). */
export interface TabState {
  doc: Doc; history: History; pageIndex: number; selection: string[]; activeLayerId: string;
  view: { zoom: number; panX: number; panY: number }; fileHandle: any; dirty: boolean;
}

export class Editor {
  doc: Doc = newDoc();
  pageIndex = 0;
  selection: string[] = [];
  /** subselected nodes: shapeId -> set of "subIndex:nodeIndex" */
  nodeSel = new Map<string, Set<string>>();
  activeLayerId = '';
  tool: ToolName = 'pointer';
  view = { zoom: PX_PER_MM, panX: 40, panY: 40 };
  history = new History();
  clipboard: Shape[] = [];
  hoverId: string | null = null;
  fileHandle: any = null;
  dirty = false;
  /** scale corner radii / stroke width when resizing */
  scaleStroke = false;
  /** Freehand stabiliser (手ブレ補正), 0–100. A personal preference, shared by all tabs. */
  freehandSmooth = FREEHAND_SMOOTH_DEFAULT;
  private listeners: Listener[] = [];
  private pending = new Set<string>();
  private raf = 0;
  status = '';

  /** open documents; the active one lives in the fields above and is written back on switch */
  tabs: TabState[] = [];
  tabIndex = 0;

  constructor() {
    this.activeLayerId = this.page.layers[0].id;
    this.history.reset(this.serialize());
    this.tabs = [this.captureTab()];
  }

  // ---------------- tabs ----------------
  private captureTab(): TabState {
    return { doc: this.doc, history: this.history, pageIndex: this.pageIndex, selection: [...this.selection], activeLayerId: this.activeLayerId, view: { ...this.view }, fileHandle: this.fileHandle, dirty: this.dirty };
  }
  private applyTab(t: TabState) {
    this.doc = t.doc; this.history = t.history; this.pageIndex = t.pageIndex; this.selection = [...t.selection];
    this.activeLayerId = t.activeLayerId; this.view = { ...t.view }; this.fileHandle = t.fileHandle; this.dirty = t.dirty;
    this.nodeSel.clear(); this.hoverId = null;
    this.validateSelection();
    this.emit('doc', 'selection', 'page', 'history', 'view', 'tabs');
  }
  /** Current state of every tab (the active one refreshed). */
  allTabs(): TabState[] { this.tabs[this.tabIndex] = this.captureTab(); return this.tabs; }
  /** True for an untouched empty document, which can be replaced by an opened file. */
  isBlank() {
    return !this.dirty && !this.fileHandle && this.doc.pages.length === 1 && this.doc.pages[0].layers.every((l) => !l.children.length) && !this.history.canUndo();
  }
  switchTab(i: number) {
    if (i === this.tabIndex || i < 0 || i >= this.tabs.length) return;
    this.tabs[this.tabIndex] = this.captureTab();
    this.tabIndex = i;
    this.applyTab(this.tabs[i]);
  }
  /** Open a document in a new tab (or in the current tab when it is blank). */
  openDocument(doc: Doc, fileHandle: any = null) {
    if (!this.isBlank()) {
      this.tabs[this.tabIndex] = this.captureTab();
      this.history = new History();
      this.tabs.push(this.captureTab());
      this.tabIndex = this.tabs.length - 1;
    }
    this.fileHandle = fileHandle;
    this.loadDoc(doc);
    this.tabs[this.tabIndex] = this.captureTab();
    this.fitPage();
    this.emit('tabs');
  }
  closeTab(i: number) {
    if (i < 0 || i >= this.tabs.length) return;
    this.tabs[this.tabIndex] = this.captureTab();
    this.tabs.splice(i, 1);
    if (!this.tabs.length) {
      this.history = new History(); this.fileHandle = null; this.loadDoc(newDoc());
      this.tabs = [this.captureTab()]; this.tabIndex = 0; this.fitPage(); this.emit('tabs'); return;
    }
    if (i < this.tabIndex) this.tabIndex--;
    this.tabIndex = Math.min(this.tabIndex, this.tabs.length - 1);
    this.applyTab(this.tabs[this.tabIndex]);
  }
  moveTab(from: number, to: number) {
    if (from === to || to < 0 || to >= this.tabs.length) return;
    this.tabs[this.tabIndex] = this.captureTab();
    const active = this.tabs[this.tabIndex];
    const [t] = this.tabs.splice(from, 1); this.tabs.splice(to, 0, t);
    this.tabIndex = this.tabs.indexOf(active);
    this.emit('tabs');
  }

  get page(): Page { return this.doc.pages[Math.min(this.pageIndex, this.doc.pages.length - 1)]; }
  get layer(): Layer {
    return this.page.layers.find((l) => l.id === this.activeLayerId) ?? this.page.layers[this.page.layers.length - 1];
  }
  get unit() { return this.doc.settings.unit; }

  on(fn: Listener) { this.listeners.push(fn); }
  /** Schedule a UI update. Topics: doc, selection, view, tool, page, status */
  emit(...topics: string[]) {
    topics.forEach((t) => this.pending.add(t));
    if (this.raf) return;
    this.raf = requestAnimationFrame(() => this.flush());
  }
  flush() {
    if (this.raf) cancelAnimationFrame(this.raf);
    this.raf = 0;
    const set = new Set(this.pending); this.pending.clear();
    labelSettings.unit = this.unit;
    for (const l of this.listeners) l(set);
  }
  setStatus(msg: string) { this.status = msg; this.emit('status'); }

  // ---------------- history ----------------
  serialize() { return JSON.stringify({ doc: this.doc, pageIndex: this.pageIndex }); }
  commit() {
    if (this.history.push(this.serialize())) { this.dirty = true; this.emit('doc', 'history'); }
  }
  private restore(state: string | null) {
    if (!state) return;
    const { doc, pageIndex } = JSON.parse(state);
    this.doc = doc; this.pageIndex = pageIndex;
    this.validateSelection();
    this.emit('doc', 'selection', 'page', 'history');
  }
  undo() { this.restore(this.history.undo()); }
  redo() { this.restore(this.history.redo()); }

  loadDoc(doc: Doc, keepHistory = false) {
    this.doc = normalizeDoc(doc);
    this.pageIndex = 0; this.selection = []; this.nodeSel.clear();
    this.activeLayerId = this.page.layers[0].id;
    if (keepHistory) this.commit(); else this.history.reset(this.serialize());
    this.dirty = false;
    this.emit('doc', 'selection', 'page', 'history');
  }
  /** New empty document in a new tab. */
  newDocument() {
    this.tabs[this.tabIndex] = this.captureTab();
    this.history = new History(); this.fileHandle = null;
    this.tabs.push(this.captureTab()); this.tabIndex = this.tabs.length - 1;
    this.loadDoc(newDoc(`無題の型紙 ${this.tabs.length}`));
    this.tabs[this.tabIndex] = this.captureTab();
    this.fitPage(); this.emit('tabs');
  }

  validateSelection() {
    this.selection = this.selection.filter((id) => !!locate(this.page, id));
    for (const id of [...this.nodeSel.keys()]) if (!this.selection.includes(id)) this.nodeSel.delete(id);
    if (!this.page.layers.some((l) => l.id === this.activeLayerId)) this.activeLayerId = this.page.layers[0].id;
  }

  // ---------------- lookup ----------------
  find(id: string) { return locate(this.page, id); }
  shape(id: string): Shape | null { return this.find(id)?.shape ?? null; }
  selectedShapes(): Shape[] { return this.selection.map((id) => this.shape(id)).filter((s): s is Shape => !!s); }
  /** All top-level shapes of visible layers, bottom to top */
  allTop(includeLocked = true): Shape[] {
    return this.page.layers.filter((l) => l.visible && (includeLocked || !l.locked)).flatMap((l) => l.children.filter((s) => !s.hidden && (includeLocked || !s.locked)));
  }
  isEditable(id: string) {
    const loc = this.find(id); if (!loc) return false;
    return !loc.layer.locked && loc.layer.visible && !loc.shape.locked && !loc.parents.some((p) => p.locked);
  }

  // ---------------- selection ----------------
  select(ids: string[], additive = false) {
    if (additive) {
      const s = new Set(this.selection);
      for (const id of ids) { if (s.has(id)) s.delete(id); else s.add(id); }
      this.selection = [...s];
    } else this.selection = [...ids];
    this.nodeSel.clear();
    const first = this.selection[0] && this.find(this.selection[0]);
    if (first) this.activeLayerId = first.layer.id;
    this.emit('selection');
  }
  clearSelection() { this.select([]); }
  selectAll() {
    this.select(this.page.layers.filter((l) => l.visible && !l.locked).flatMap((l) => l.children.filter((s) => !s.hidden && !s.locked).map((s) => s.id)));
  }
  invertSelection() {
    const cur = new Set(this.selection);
    this.select(this.allTop(false).map((s) => s.id).filter((id) => !cur.has(id)));
  }

  selectionBounds(): Box | null { return boundsOf(this.selectedShapes()); }

  /** Transform frame of the selection (rotated for a single box shape). */
  selectionFrame(): Frame | null {
    const sel = this.selectedShapes();
    if (!sel.length) return null;
    if (sel.length === 1 && isBox(sel[0]) && sel[0].type !== 'text' || (sel.length === 1 && sel[0].type === 'text')) {
      const s = sel[0] as any;
      return { M: boxMatrix({ ...s, flip: false }), w: s.w, h: s.h };
    }
    const b = this.selectionBounds(); if (!b) return null;
    return { M: translate(b.x, b.y), w: b.w, h: b.h };
  }

  // ---------------- view ----------------
  get zoomPercent() { return (this.view.zoom / PX_PER_MM) * 100; }
  toScreen(p: Vec): Vec { return { x: p.x * this.view.zoom + this.view.panX, y: p.y * this.view.zoom + this.view.panY }; }
  toWorld(p: Vec): Vec { return { x: (p.x - this.view.panX) / this.view.zoom, y: (p.y - this.view.panY) / this.view.zoom }; }
  viewMatrix(): Mat { return [this.view.zoom, 0, 0, this.view.zoom, this.view.panX, this.view.panY]; }
  viewport = { w: 800, h: 600 };
  zoomAt(factor: number, screen: Vec) {
    const z = Math.min(Math.max(this.view.zoom * factor, PX_PER_MM * 0.02), PX_PER_MM * 64);
    const w = this.toWorld(screen);
    this.view.zoom = z;
    this.view.panX = screen.x - w.x * z; this.view.panY = screen.y - w.y * z;
    this.emit('view');
  }
  setZoomPercent(pct: number) {
    this.zoomAt((PX_PER_MM * pct / 100) / this.view.zoom, { x: this.viewport.w / 2, y: this.viewport.h / 2 });
  }
  fitBox(b: Box, margin = 40) {
    if (b.w <= 0 && b.h <= 0) return;
    const z = Math.min((this.viewport.w - margin * 2) / Math.max(b.w, 1e-3), (this.viewport.h - margin * 2) / Math.max(b.h, 1e-3));
    this.view.zoom = Math.min(Math.max(z, PX_PER_MM * 0.02), PX_PER_MM * 64);
    const c = boxCenter(b);
    this.view.panX = this.viewport.w / 2 - c.x * this.view.zoom;
    this.view.panY = this.viewport.h / 2 - c.y * this.view.zoom;
    this.emit('view');
  }
  fitPage() { this.fitBox({ x: 0, y: 0, w: this.page.w, h: this.page.h }); }
  fitSelection() { const b = this.selectionBounds(); if (b) this.fitBox(b, 80); }

  setTool(t: ToolName) {
    if (this.tool === t) return;
    this.tool = t;
    this.emit('tool');
  }

  // ---------------- pages & layers ----------------
  setPage(i: number) {
    this.pageIndex = Math.max(0, Math.min(i, this.doc.pages.length - 1));
    this.selection = []; this.nodeSel.clear();
    this.activeLayerId = this.page.layers[this.page.layers.length - 1].id;
    this.emit('page', 'doc', 'selection');
  }
  addPage() {
    const cur = this.page;
    const p = newPage(`ページ ${this.doc.pages.length + 1}`, cur.w, cur.h);
    this.doc.pages.splice(this.pageIndex + 1, 0, p);
    this.setPage(this.pageIndex + 1); this.commit(); this.fitPage();
  }
  duplicatePage(i = this.pageIndex) {
    const p: Page = structuredClone(this.doc.pages[i]);
    p.id = uid('p'); p.name = p.name + ' のコピー';
    for (const l of p.layers) { l.id = uid('l'); l.children = l.children.map((s) => cloneShape(s)); }
    this.doc.pages.splice(i + 1, 0, p);
    this.setPage(i + 1); this.commit();
  }
  deletePage(i = this.pageIndex) {
    if (this.doc.pages.length <= 1) return;
    this.doc.pages.splice(i, 1);
    this.setPage(Math.min(i, this.doc.pages.length - 1)); this.commit();
  }
  movePage(i: number, dir: -1 | 1) {
    const j = i + dir; if (j < 0 || j >= this.doc.pages.length) return;
    const ps = this.doc.pages; [ps[i], ps[j]] = [ps[j], ps[i]];
    this.pageIndex = j; this.emit('page', 'doc'); this.commit();
  }
  addLayer() {
    const l = newLayer(`レイヤー ${this.page.layers.length + 1}`);
    this.page.layers.push(l); this.activeLayerId = l.id; this.commit(); this.emit('doc');
  }
  /** Move a layer next to another one. `above` is as seen in the layer panel (top = front). */
  moveLayer(id: string, targetId: string, above: boolean) {
    if (id === targetId) return;
    const ls = this.page.layers;
    const from = ls.findIndex((l) => l.id === id);
    if (from < 0 || !ls.some((l) => l.id === targetId)) return;
    const [l] = ls.splice(from, 1);
    const t = ls.findIndex((x) => x.id === targetId);
    // the panel lists the front layer first, the list keeps it last
    ls.splice(above ? t + 1 : t, 0, l);
    if (ls.findIndex((x) => x.id === id) === from) return;
    this.commit(); this.emit('doc');
  }
  deleteLayer(id: string) {
    if (this.page.layers.length <= 1) return;
    this.page.layers = this.page.layers.filter((l) => l.id !== id);
    this.validateSelection(); this.commit(); this.emit('doc', 'selection');
  }

  // ---------------- editing ----------------
  /** Insert shapes into the active layer (or above a reference shape). */
  insert(shapes: Shape[], select = true, aboveId?: string) {
    let list = this.layer.children, idx = list.length;
    if (this.layer.locked || !this.layer.visible) {
      const l = [...this.page.layers].reverse().find((x) => !x.locked && x.visible);
      if (l) { this.activeLayerId = l.id; list = l.children; idx = list.length; }
    }
    if (aboveId) { const loc = this.find(aboveId); if (loc) { list = loc.list; idx = loc.index + 1; } }
    list.splice(idx, 0, ...shapes);
    if (select) this.select(shapes.map((s) => s.id));
    this.emit('doc');
  }
  replace(id: string, s: Shape) {
    const loc = this.find(id); if (!loc) return;
    loc.list[loc.index] = s;
    if (s.id !== id) this.selection = this.selection.map((x) => (x === id ? s.id : x));
    this.emit('doc');
  }
  deleteSelection() {
    if (this.tool === 'subselect' && this.deleteSelectedNodes()) return;
    const ids = this.selection.filter((id) => this.isEditable(id));
    if (!ids.length) return;
    for (const id of ids) { const loc = this.find(id); if (loc) loc.list.splice(loc.index, 1); }
    this.select([]); this.commit();
  }

  /** Apply matrix to selected shapes (in place). */
  transformSelection(A: Mat, commit = true) {
    for (const id of this.selection) {
      if (!this.isEditable(id)) continue;
      const s = this.shape(id); if (!s) continue;
      const r = applyMatrix(s, A, { scaleStroke: this.scaleStroke });
      if (r !== s) this.replace(id, r);
    }
    this.emit('doc');
    if (commit) this.commit();
  }
  nudge(dx: number, dy: number) {
    if (this.tool === 'subselect' && this.nodeSel.size) { this.moveNodes(dx, dy); this.commit(); return; }
    this.transformSelection(translate(dx, dy));
  }

  /** Change the selection's frame to a new box (x, y, w, h in frame terms). */
  setFrame(next: Partial<{ x: number; y: number; w: number; h: number }>, keepRatio = false) {
    const f = this.selectionFrame(); if (!f) return;
    const origin = apply(f.M, { x: 0, y: 0 });
    let { w, h } = f;
    let nw = next.w ?? w, nh = next.h ?? h;
    if (keepRatio && w > 0 && h > 0) {
      if (next.w !== undefined && next.h === undefined) nh = h * (nw / w);
      if (next.h !== undefined && next.w === undefined) nw = w * (nh / h);
    }
    const sx = w > 1e-9 ? nw / w : 1, sy = h > 1e-9 ? nh / h : 1;
    let A: Mat = mul(f.M, mul(scale(sx, sy), inv(f.M)));
    // for rotated frames x/y are the unrotated box origin; for AABB they are the bounds origin
    const tx = (next.x ?? origin.x) - origin.x, ty = (next.y ?? origin.y) - origin.y;
    if (this.selection.length === 1) {
      const s = this.shape(this.selection[0]);
      if (s && isBox(s) && (next.x !== undefined || next.y !== undefined)) {
        A = translate((next.x ?? s.x) - s.x, (next.y ?? s.y) - s.y);
        this.transformSelection(A); return;
      }
    }
    A = mul(translate(tx, ty), A);
    this.transformSelection(A);
  }

  rotateSelection(deltaDeg: number) {
    const b = this.selectionBounds(); if (!b) return;
    const f = this.selectionFrame()!;
    const c = apply(f.M, { x: f.w / 2, y: f.h / 2 });
    this.transformSelection(rotate(deltaDeg, c.x, c.y));
  }
  flipSelection(axis: 'h' | 'v') {
    const b = this.selectionBounds(); if (!b) return;
    const c = boxCenter(b);
    this.transformSelection(axis === 'h' ? scale(-1, 1, c.x, c.y) : scale(1, -1, c.x, c.y));
  }

  updateSelected(fn: (s: Shape) => void, commit = true) {
    const rec = (s: Shape) => { fn(s); if (s.type === 'text') syncTextBox(s); };
    for (const s of this.selectedShapes()) rec(s);
    this.emit('doc');
    if (commit) this.commit();
  }

  duplicate(offset = 0) {
    const sel = this.selectedShapes(); if (!sel.length) return;
    const copies = sel.map((s) => { const c = cloneShape(s); if (offset) applyMatrix(c, translate(offset, offset)); return c; });
    const last = this.selection[this.selection.length - 1];
    this.insert(copies, true, last);
    this.commit();
  }
  copy() { this.clipboard = this.selectedShapes().map((s) => structuredClone(s)); }
  cut() { this.copy(); this.deleteSelection(); }
  paste(inPlace = false) {
    if (!this.clipboard.length) return;
    const copies = this.clipboard.map((s) => cloneShape(s));
    if (!inPlace) {
      const b = boundsOf(copies);
      const vc = this.toWorld({ x: this.viewport.w / 2, y: this.viewport.h / 2 });
      if (b) { const d = { x: vc.x - (b.x + b.w / 2), y: vc.y - (b.y + b.h / 2) }; copies.forEach((c) => applyMatrix(c, translate(d.x, d.y))); }
    }
    this.insert(copies); this.commit();
  }

  group() {
    const sel = this.selection.filter((id) => this.isEditable(id));
    if (sel.length < 1) return;
    const locs = sel.map((id) => this.find(id)!).filter(Boolean);
    const list = locs[0].list;
    const same = locs.filter((l) => l.list === list).sort((a, b) => a.index - b.index);
    const shapes = same.map((l) => l.shape);
    const idx = same[same.length - 1].index;
    const g = makeGroup(shapes);
    list.splice(idx + 1, 0, g);
    for (const s of shapes) list.splice(list.indexOf(s), 1);
    this.select([g.id]); this.commit();
  }
  ungroup() {
    const out: string[] = [];
    for (const id of this.selection) {
      const loc = this.find(id);
      if (!loc || loc.shape.type !== 'group' || !this.isEditable(id)) { out.push(id); continue; }
      loc.list.splice(loc.index, 1, ...loc.shape.children);
      out.push(...loc.shape.children.map((c) => c.id));
    }
    this.select(out); this.commit();
  }

  arrange(where: 'front' | 'forward' | 'backward' | 'back') {
    const locs = this.selection.map((id) => this.find(id)!).filter(Boolean);
    const order = where === 'front' || where === 'forward' ? locs.sort((a, b) => b.index - a.index) : locs.sort((a, b) => a.index - b.index);
    for (const l of order) {
      const cur = l.list.indexOf(l.shape);
      l.list.splice(cur, 1);
      let to = cur;
      if (where === 'front') to = l.list.length;
      else if (where === 'back') to = 0;
      else if (where === 'forward') to = Math.min(l.list.length, cur + 1);
      else to = Math.max(0, cur - 1);
      l.list.splice(to, 0, l.shape);
    }
    this.commit(); this.emit('doc');
  }
  moveToLayer(layerId: string) {
    const target = this.page.layers.find((l) => l.id === layerId); if (!target) return;
    for (const id of this.selection) {
      const loc = this.find(id); if (!loc) continue;
      loc.list.splice(loc.index, 1); target.children.push(loc.shape);
    }
    this.activeLayerId = layerId; this.commit(); this.emit('doc');
  }

  align(mode: 'left' | 'hcenter' | 'right' | 'top' | 'vcenter' | 'bottom', toPage = false) {
    const sel = this.selectedShapes(); if (!sel.length) return;
    const ref: Box = toPage || sel.length === 1 ? { x: 0, y: 0, w: this.page.w, h: this.page.h } : this.selectionBounds()!;
    for (const s of sel) {
      if (!this.isEditable(s.id)) continue;
      const b = shapeBounds(s); if (!b) continue;
      let dx = 0, dy = 0;
      if (mode === 'left') dx = ref.x - b.x;
      if (mode === 'hcenter') dx = ref.x + ref.w / 2 - (b.x + b.w / 2);
      if (mode === 'right') dx = ref.x + ref.w - (b.x + b.w);
      if (mode === 'top') dy = ref.y - b.y;
      if (mode === 'vcenter') dy = ref.y + ref.h / 2 - (b.y + b.h / 2);
      if (mode === 'bottom') dy = ref.y + ref.h - (b.y + b.h);
      const r = applyMatrix(s, translate(dx, dy)); if (r !== s) this.replace(s.id, r);
    }
    this.commit(); this.emit('doc');
  }
  distribute(axis: 'h' | 'v') {
    const sel = this.selectedShapes().map((s) => ({ s, b: shapeBounds(s)! })).filter((x) => x.b);
    if (sel.length < 3) return;
    const k = axis === 'h' ? 'x' : 'y', sz = axis === 'h' ? 'w' : 'h';
    sel.sort((a, b) => a.b[k] - b.b[k]);
    const first = sel[0].b, last = sel[sel.length - 1].b;
    const total = sel.reduce((t, x) => t + x.b[sz], 0);
    const gap = (last[k] + last[sz] - first[k] - total) / (sel.length - 1);
    let pos = first[k] + first[sz] + gap;
    for (let i = 1; i < sel.length - 1; i++) {
      const d = pos - sel[i].b[k];
      applyMatrix(sel[i].s, axis === 'h' ? translate(d, 0) : translate(0, d));
      pos += sel[i].b[sz] + gap;
    }
    this.commit(); this.emit('doc');
  }

  convertToPath() {
    for (const id of this.selection) {
      const s = this.shape(id); if (!s || !this.isEditable(id)) continue;
      const p = toPath(s); if (p !== s) this.replace(id, p);
    }
    this.commit(); this.emit('doc', 'selection');
  }

  boolean(op: BoolOp) {
    const locs = this.selection.map((id) => this.find(id)!).filter((l) => l && this.isEditable(l.shape.id) && l.shape.type !== 'image');
    if (locs.length < 2) { this.setStatus('ブーリアン演算には 2 つ以上のオブジェクトを選択してください'); return; }
    // bottom to top by layer order then index
    const layerIdx = (l: Layer) => this.page.layers.indexOf(l);
    locs.sort((a, b) => layerIdx(a.layer) - layerIdx(b.layer) || a.index - b.index);
    const outlines = locs.map((l) => outline(toPath(l.shape)));
    const result = booleanOp(op, outlines);
    const bottom = locs[0];
    const p: PathShape = makePath(result, { ...bottom.shape.style, fillRule: 'nonzero' });
    if (bottom.shape.type === 'group' || bottom.shape.type === 'text') p.style = { ...p.style, stroke: p.style.stroke ?? '#000000' };
    const list = bottom.list, at = list.indexOf(bottom.shape);
    list.splice(at, 0, p);
    for (const l of locs) { const i = l.list.indexOf(l.shape); if (i >= 0) l.list.splice(i, 1); }
    this.select([p.id]); this.commit();
  }

  joinPaths() {
    const sel = this.selectedShapes().filter((s) => this.isEditable(s.id));
    if (sel.length < 2) return;
    const subs: SubPath[] = sel.flatMap((s) => outline(toPath(s)));
    const p = makePath(subs, { ...sel[0].style });
    const first = this.find(sel[0].id)!;
    first.list.splice(first.index, 0, p);
    for (const s of sel) { const l = this.find(s.id); if (l && l.shape !== p) l.list.splice(l.index, 1); }
    this.select([p.id]); this.commit();
  }
  splitPath() {
    const out: string[] = [];
    for (const id of this.selection) {
      const loc = this.find(id);
      if (!loc || loc.shape.type !== 'path' || loc.shape.subpaths.length < 2) { out.push(id); continue; }
      const parts = loc.shape.subpaths.map((sp) => makePath([sp], { ...loc.shape.style }));
      loc.list.splice(loc.index, 1, ...parts);
      out.push(...parts.map((p) => p.id));
    }
    this.select(out); this.commit();
  }
  reversePath() {
    this.updateSelected((s) => {
      if (s.type !== 'path') return;
      s.subpaths = s.subpaths.map((sp) => ({
        closed: sp.closed,
        nodes: sp.nodes.slice().reverse().map((n) => ({ ...n, ix: n.ox, iy: n.oy, ox: n.ix, oy: n.iy })),
      }));
    });
  }
  setClosed(closed: boolean) {
    this.updateSelected((s) => { if (s.type === 'path') s.subpaths.forEach((sp) => (sp.closed = closed)); });
  }
  simplify(tolerance: number) {
    this.updateSelected((s) => { if (s.type === 'path') s.subpaths = simplifySubpaths(s.subpaths, tolerance); });
  }
  offsetPath(distance: number, join: JoinKind, replaceOriginal: boolean) {
    const created: Shape[] = [];
    for (const s of this.selectedShapes()) {
      const subs = offsetSubpaths(outline(toPath(s)), distance, join);
      if (!subs.length) continue;
      const p = makePath(subs, { ...s.style, fill: s.style.fill });
      if (replaceOriginal) this.replace(s.id, p); else { this.insert([p], false, s.id); }
      created.push(p);
    }
    if (created.length) this.select(created.map((c) => c.id));
    this.commit();
  }

  knife(a: Vec, b: Vec) {
    const candidates = (this.selection.length ? this.selectedShapes() : this.allTop(false)).filter((s) => this.isEditable(s.id) && s.type !== 'image' && s.type !== 'text' && s.type !== 'dim');
    let any = false;
    const newSel: string[] = [];
    for (const s of candidates) {
      const p = toPath(s);
      if (p.type !== 'path') continue;
      const res = knifeCut(p.subpaths, a, b);
      if (!res) continue;
      any = true;
      const loc = this.find(s.id)!;
      const parts = res.map((subs) => makePath(subs, { ...s.style }));
      loc.list.splice(loc.index, 1, ...parts);
      newSel.push(...parts.map((x) => x.id));
    }
    if (any) { this.select(newSel); this.commit(); } else this.setStatus('切断できるパスがありません（ナイフの線でパスを横切ってください）');
  }

  // ---------------- node editing ----------------
  nodeKey(si: number, ni: number) { return `${si}:${ni}`; }
  selectedNodes(): { shape: PathShape; si: number; ni: number }[] {
    const out: { shape: PathShape; si: number; ni: number }[] = [];
    for (const [id, set] of this.nodeSel) {
      const s = this.shape(id); if (!s || s.type !== 'path') continue;
      for (const k of set) { const [si, ni] = k.split(':').map(Number); if (s.subpaths[si]?.nodes[ni]) out.push({ shape: s, si, ni }); }
    }
    return out;
  }
  moveNodes(dx: number, dy: number) {
    for (const { shape, si, ni } of this.selectedNodes()) {
      const n = shape.subpaths[si].nodes[ni];
      n.x += dx; n.y += dy; n.ix += dx; n.iy += dy; n.ox += dx; n.oy += dy;
    }
    this.emit('doc');
  }
  deleteSelectedNodes(): boolean {
    const nodes = this.selectedNodes(); if (!nodes.length) return false;
    const byShape = new Map<PathShape, { si: number; ni: number }[]>();
    for (const n of nodes) { if (!byShape.has(n.shape)) byShape.set(n.shape, []); byShape.get(n.shape)!.push(n); }
    for (const [s, list] of byShape) {
      list.sort((a, b) => b.si - a.si || b.ni - a.ni);
      for (const { si, ni } of list) s.subpaths[si].nodes.splice(ni, 1);
      s.subpaths = s.subpaths.filter((sp) => sp.nodes.length > 1 || (sp.nodes.length === 1 && false));
      if (!s.subpaths.length) { const loc = this.find(s.id); if (loc) loc.list.splice(loc.index, 1); }
    }
    this.nodeSel.clear(); this.validateSelection();
    this.commit(); this.emit('selection');
    return true;
  }
  setNodeMode(mode: 'corner' | 'smooth' | 'mirror') {
    for (const { shape, si, ni } of this.selectedNodes()) {
      const sp = shape.subpaths[si]; const n = sp.nodes[ni];
      n.mode = mode;
      if (mode === 'corner') continue;
      const prev = sp.nodes[(ni - 1 + sp.nodes.length) % sp.nodes.length], next = sp.nodes[(ni + 1) % sp.nodes.length];
      const hasNeighbours = sp.closed || (ni > 0 && ni < sp.nodes.length - 1);
      let dir = { x: next.x - prev.x, y: next.y - prev.y };
      if (!hasNeighbours) dir = ni === 0 ? { x: next.x - n.x, y: next.y - n.y } : { x: n.x - prev.x, y: n.y - prev.y };
      const L = Math.hypot(dir.x, dir.y) || 1; const u = { x: dir.x / L, y: dir.y / L };
      const lin = Math.hypot(n.x - prev.x, n.y - prev.y) / 3, lout = Math.hypot(next.x - n.x, next.y - n.y) / 3;
      const li = mode === 'mirror' ? (lin + lout) / 2 : lin, lo = mode === 'mirror' ? (lin + lout) / 2 : lout;
      n.ix = n.x - u.x * li; n.iy = n.y - u.y * li; n.ox = n.x + u.x * lo; n.oy = n.y + u.y * lo;
    }
    this.commit(); this.emit('doc');
  }
}

export { add };
