// Pointer interaction for every tool.
import {
  apply, bezPoint, bezSplit, deg, dist, inv, mul, rotate, scale, translate, v, type Box, type Mat, type Vec,
} from '../model/geom';
import {
  applyMatrix, defaultStyle, dimGeometry, hasIn, hasOut, makeDim, makeEllipse, makeLine, makePath, makePolygon, makeRect,
  makeStar, makeText, node, toPath,
} from '../model/shapes';
import { FONT_FAMILY, syncTextBox, textSizeMm } from '../model/text';
import type { DimShape, PathNode, PathShape, Shape, Style, TextShape } from '../model/types';
import { fitFreehand, stabilize } from '../core/freehand';
import type { Editor } from './editor';
import { hitTest, marqueeHits, hitSubpaths } from './hit';
import { frameHandles, snapSvg, SEL } from './render';
import { Snapper } from './snap';

type Drag =
  | { kind: 'move'; start: Vec; orig: Map<string, Shape>; box: Box; moved: boolean }
  | { kind: 'scale'; handle: number; M: Mat; w: number; h: number; orig: Map<string, Shape> }
  | { kind: 'rotate'; centre: Vec; a0: number; orig: Map<string, Shape> }
  | { kind: 'marquee'; start: Vec; cur: Vec; additive: boolean; nodes: boolean }
  | { kind: 'pan'; start: Vec; pan: Vec }
  | { kind: 'zoombox'; start: Vec; cur: Vec }
  | { kind: 'guide'; axis: 'x' | 'y'; index: number }
  | { kind: 'dimhandle'; id: string; which: 0 | 1 | 2 }
  | { kind: 'nodes'; start: Vec; anchor: Vec; orig: Map<string, PathShape>; moved: boolean }
  | { kind: 'handle'; id: string; si: number; ni: number; which: 'in' | 'out' }
  | { kind: 'create'; start: Vec; id: string | null }
  | { kind: 'freehand'; pts: Vec[] }
  | { kind: 'knife'; start: Vec; cur: Vec }
  | { kind: 'pen'; anchor: Vec; closing: boolean };

const r2 = (x: number) => Math.round(x * 100) / 100;

export class Tools {
  snapper: Snapper;
  drag: Drag | null = null;
  pen: { id: string; si: number; auto: Set<number> } | null = null;
  penHover: Vec | null = null;
  tempHand = false;
  textEdit: { id: string; el: HTMLTextAreaElement; isNew: boolean } | null = null;
  lastStyle: Style = defaultStyle();
  /** The stroke drawn last, kept so a new stabiliser setting can be tried on it right away. */
  private lastFreehand: { id: string; raw: Vec[]; zoom: number } | null = null;
  hideIds = new Set<string>();
  private down: { x: number; y: number; t: number } | null = null;

  constructor(private ed: Editor, private stage: HTMLElement) {
    this.snapper = new Snapper(ed);
  }

  // --------- helpers ---------
  private local(e: PointerEvent | MouseEvent): Vec {
    const r = this.stage.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  }
  private world(e: PointerEvent | MouseEvent): Vec { return this.ed.toWorld(this.local(e)); }
  private snapDisabled(e: { ctrlKey: boolean; metaKey: boolean }) { return e.ctrlKey || e.metaKey; }
  private snap(p: Vec, e: PointerEvent, exclude: Set<string> = new Set()) { return this.snapper.snapPoint(p, exclude, this.snapDisabled(e)).p; }
  private cloneSel(): Map<string, Shape> {
    const m = new Map<string, Shape>();
    for (const s of this.ed.selectedShapes()) if (this.ed.isEditable(s.id)) m.set(s.id, structuredClone(s));
    return m;
  }
  private applyFromOrig(orig: Map<string, Shape>, A: Mat) {
    for (const [id, o] of orig) {
      const s = applyMatrix(structuredClone(o), A, { scaleStroke: this.ed.scaleStroke });
      if (s.id !== id) s.id = id;
      this.ed.replace(id, s);
    }
  }
  private constrain(from: Vec, to: Vec): Vec {
    const dx = to.x - from.x, dy = to.y - from.y;
    const a = Math.round(Math.atan2(dy, dx) / (Math.PI / 4)) * (Math.PI / 4);
    const L = Math.hypot(dx, dy);
    return { x: from.x + Math.cos(a) * L, y: from.y + Math.sin(a) * L };
  }
  get activeTool() { return this.tempHand ? 'hand' : this.ed.tool; }

  // --------- frame handle hit ---------
  private frameHit(sp: Vec): { kind: 'scale' | 'rotate'; index: number } | null {
    const fh = frameHandles(this.ed); if (!fh) return null;
    for (let i = 0; i < 8; i++) if (Math.abs(fh.handles[i].x - sp.x) <= 6 && Math.abs(fh.handles[i].y - sp.y) <= 6) return { kind: 'scale', index: i };
    for (let i = 0; i < 4; i++) {
      const c = fh.corners[i];
      const d = dist(c, sp);
      if (d > 6 && d < 22) {
        // only outside the frame
        const out = { x: c.x - fh.centre.x, y: c.y - fh.centre.y };
        const rel = { x: sp.x - c.x, y: sp.y - c.y };
        if (out.x * rel.x + out.y * rel.y > 0) return { kind: 'rotate', index: i };
      }
    }
    return null;
  }
  private guideHit(sp: Vec): { axis: 'x' | 'y'; index: number } | null {
    const g = this.ed.page.guides; if (!this.ed.doc.settings.showGuides) return null;
    for (let i = 0; i < g.x.length; i++) if (Math.abs(this.ed.toScreen({ x: g.x[i], y: 0 }).x - sp.x) < 4) return { axis: 'x', index: i };
    for (let i = 0; i < g.y.length; i++) if (Math.abs(this.ed.toScreen({ x: 0, y: g.y[i] }).y - sp.y) < 4) return { axis: 'y', index: i };
    return null;
  }
  private dimHandleHit(sp: Vec): { id: string; which: 0 | 1 | 2 } | null {
    const sel = this.ed.selectedShapes();
    if (sel.length !== 1 || sel[0].type !== 'dim') return null;
    const d = sel[0]; const g = dimGeometry(d);
    const pts = [{ x: d.x1, y: d.y1 }, { x: d.x2, y: d.y2 }, g.label.centre];
    for (let i = 0; i < 3; i++) if (dist(this.ed.toScreen(pts[i]), sp) < 7) return { id: d.id, which: i as 0 | 1 | 2 };
    return null;
  }

  cursorFor(sp: Vec): string {
    const t = this.activeTool;
    if (t === 'hand') return this.drag?.kind === 'pan' ? 'grabbing' : 'grab';
    if (t === 'zoom') return 'zoom-in';
    if (t === 'text') return 'text';
    if (t === 'pointer') {
      if (this.dimHandleHit(sp)) return 'move';
      const h = this.frameHit(sp);
      if (h?.kind === 'rotate') return 'alias';
      if (h) {
        const f = this.ed.selectionFrame()!;
        const ang = (Math.atan2(f.M[1], f.M[0]) * 180) / Math.PI;
        const base = [135, 90, 45, 0, 135, 90, 45, 0][h.index] - ang;
        const k = ((Math.round(base / 45) % 4) + 4) % 4;
        return ['ew-resize', 'nesw-resize', 'ns-resize', 'nwse-resize'][k];
      }
      const g = this.guideHit(sp); if (g) return g.axis === 'x' ? 'col-resize' : 'row-resize';
      return 'default';
    }
    if (t === 'subselect') return 'default';
    return 'crosshair';
  }

  // =========================== events ===========================
  pointerDown(e: PointerEvent) {
    const ed = this.ed;
    const sp = this.local(e), p = ed.toWorld(sp);
    this.down = { x: sp.x, y: sp.y, t: performance.now() };
    if (this.textEdit) { this.closeTextEditor(); if (ed.tool === 'text') return; }
    if (e.button === 1 || this.activeTool === 'hand') {
      this.drag = { kind: 'pan', start: sp, pan: { x: ed.view.panX, y: ed.view.panY } }; return;
    }
    if (e.button !== 0) return;
    switch (ed.tool) {
      case 'pointer': return this.pointerToolDown(e, sp, p);
      case 'subselect': return this.subselectDown(e, sp, p);
      case 'pen': case 'bezigon': return this.penDown(e, sp, p);
      case 'zoom': this.drag = { kind: 'zoombox', start: sp, cur: sp }; return;
      case 'knife': { const q = this.snap(p, e); this.drag = { kind: 'knife', start: q, cur: q }; return; }
      case 'freehand': this.drag = { kind: 'freehand', pts: [p] }; return;
      case 'text': return this.textDown(e, p);
      default: { const q = this.snap(p, e); this.drag = { kind: 'create', start: q, id: null }; }
    }
  }

  pointerMove(e: PointerEvent) {
    const ed = this.ed;
    const sp = this.local(e), p = ed.toWorld(sp);
    ed.setStatus(`X ${r2(p.x)}  Y ${r2(p.y)} mm`);
    const d = this.drag;
    if (!d) {
      // hover feedback
      if (ed.tool === 'pointer' || ed.tool === 'subselect') {
        const h = hitTest(ed, p);
        const id = h?.top.id ?? null;
        if (id !== ed.hoverId) { ed.hoverId = id; ed.emit('overlay'); }
      }
      if ((ed.tool === 'pen' || ed.tool === 'bezigon')) {
        this.penHover = this.snap(p, e);
        ed.emit('overlay');
      } else if (['rect', 'ellipse', 'polygon', 'star', 'line', 'dim', 'knife'].includes(ed.tool)) {
        this.snap(p, e); ed.emit('overlay');
      }
      this.stage.style.cursor = this.cursorFor(sp);
      return;
    }
    switch (d.kind) {
      case 'pan':
        ed.view.panX = d.pan.x + sp.x - d.start.x; ed.view.panY = d.pan.y + sp.y - d.start.y; ed.emit('view'); return;
      case 'zoombox': d.cur = sp; ed.emit('overlay'); return;
      case 'marquee': d.cur = p; ed.emit('overlay'); return;
      case 'move': {
        let delta = { x: p.x - d.start.x, y: p.y - d.start.y };
        if (!d.moved && Math.hypot(delta.x, delta.y) * ed.view.zoom < 3) return;
        if (!d.moved && e.altKey) {
          // Alt-drag duplicates
          const copies: Shape[] = [];
          for (const [id, o] of d.orig) { const c = structuredClone(o); c.id = id; copies.push(c); }
          const dup = [...d.orig.keys()].map((id) => {
            const s = ed.shape(id)!; const c = structuredClone(s);
            const re = (x: Shape) => { x.id = Math.random().toString(36).slice(2) + Date.now().toString(36); if (x.type === 'group') x.children.forEach(re); };
            re(c); return c;
          });
          const last = ed.selection[ed.selection.length - 1];
          ed.insert(dup, true, last);
          d.orig = new Map(dup.map((s) => [s.id, structuredClone(s)]));
        }
        d.moved = true;
        if (e.shiftKey) { if (Math.abs(delta.x) > Math.abs(delta.y)) delta.y = 0; else delta.x = 0; }
        delta = this.snapper.snapBox(d.box, delta, new Set(d.orig.keys()), this.snapDisabled(e));
        if (e.shiftKey) { if (Math.abs(p.x - d.start.x) > Math.abs(p.y - d.start.y)) delta.y = 0; else delta.x = 0; }
        this.applyFromOrig(d.orig, translate(delta.x, delta.y));
        ed.setStatus(`移動 ΔX ${r2(delta.x)}  ΔY ${r2(delta.y)} mm`);
        return;
      }
      case 'scale': {
        const q = this.snapper.snapPoint(p, new Set(d.orig.keys()), this.snapDisabled(e)).p;
        const pl = apply(inv(d.M), q);
        const hx = [0, 0.5, 1, 1, 1, 0.5, 0, 0][d.handle] * d.w, hy = [0, 0, 0, 0.5, 1, 1, 1, 0.5][d.handle] * d.h;
        const ax = e.altKey ? d.w / 2 : d.w - hx, ay = e.altKey ? d.h / 2 : d.h - hy;
        const affX = d.handle !== 1 && d.handle !== 5, affY = d.handle !== 3 && d.handle !== 7;
        let sx = affX && Math.abs(hx - ax) > 1e-9 ? (pl.x - ax) / (hx - ax) : 1;
        let sy = affY && Math.abs(hy - ay) > 1e-9 ? (pl.y - ay) / (hy - ay) : 1;
        if (e.shiftKey) {
          if (affX && affY) { const s = Math.max(Math.abs(sx), Math.abs(sy)); sx = Math.sign(sx || 1) * s; sy = Math.sign(sy || 1) * s; }
          else if (affX) sy = Math.abs(sx); else sx = Math.abs(sy);
        }
        if (Math.abs(sx) < 1e-4) sx = 1e-4 * Math.sign(sx || 1);
        if (Math.abs(sy) < 1e-4) sy = 1e-4 * Math.sign(sy || 1);
        const A = mul(d.M, mul(scale(sx, sy, ax, ay), inv(d.M)));
        this.applyFromOrig(d.orig, A);
        ed.setStatus(`W ${r2(Math.abs(d.w * sx))}  H ${r2(Math.abs(d.h * sy))} mm`);
        return;
      }
      case 'rotate': {
        let a = deg(Math.atan2(p.y - d.centre.y, p.x - d.centre.x)) - d.a0;
        if (e.shiftKey) a = Math.round(a / 15) * 15;
        this.applyFromOrig(d.orig, rotate(a, d.centre.x, d.centre.y));
        ed.setStatus(`回転 ${r2(a)}°`);
        return;
      }
      case 'guide': {
        const g = ed.page.guides;
        const q = this.snapper.snapPoint(p, new Set(), this.snapDisabled(e)).p;
        if (d.axis === 'x') g.x[d.index] = q.x; else g.y[d.index] = q.y;
        ed.emit('overlay', 'rulers');
        return;
      }
      case 'dimhandle': {
        const s = ed.shape(d.id) as DimShape; if (!s) return;
        if (d.which === 2) {
          const a = v(s.x1, s.y1), b = v(s.x2, s.y2);
          const dir = { x: b.x - a.x, y: b.y - a.y }; const L = Math.hypot(dir.x, dir.y) || 1;
          const nrm = { x: -dir.y / L, y: dir.x / L };
          s.offset = (p.x - a.x) * nrm.x + (p.y - a.y) * nrm.y;
        } else {
          let q = this.snap(p, e, new Set([s.id]));
          const other = d.which === 0 ? v(s.x2, s.y2) : v(s.x1, s.y1);
          if (e.shiftKey) q = Math.abs(q.x - other.x) > Math.abs(q.y - other.y) ? v(q.x, other.y) : v(other.x, q.y);
          if (d.which === 0) { s.x1 = q.x; s.y1 = q.y; } else { s.x2 = q.x; s.y2 = q.y; }
        }
        ed.emit('doc');
        return;
      }
      case 'nodes': {
        let q = this.snapper.snapPoint(p, new Set(), this.snapDisabled(e)).p;
        if (e.shiftKey) q = this.constrain(d.anchor, q);
        const dx = q.x - d.anchor.x, dy = q.y - d.anchor.y;
        if (!d.moved && Math.hypot(p.x - d.start.x, p.y - d.start.y) * ed.view.zoom < 2) return;
        d.moved = true;
        for (const [id, o] of d.orig) {
          const s = ed.shape(id) as PathShape; if (!s) continue;
          const set = ed.nodeSel.get(id); if (!set) continue;
          s.subpaths = structuredClone(o.subpaths);
          for (const k of set) {
            const [si, ni] = k.split(':').map(Number); const nd = s.subpaths[si]?.nodes[ni]; if (!nd) continue;
            nd.x += dx; nd.y += dy; nd.ix += dx; nd.iy += dy; nd.ox += dx; nd.oy += dy;
          }
        }
        ed.emit('doc');
        return;
      }
      case 'handle': {
        const s = ed.shape(d.id) as PathShape; if (!s) return;
        const nd = s.subpaths[d.si].nodes[d.ni];
        let q = this.snap(p, e, new Set());
        if (e.shiftKey) q = this.constrain(nd, q);
        if (e.altKey) nd.mode = 'corner';
        if (d.which === 'in') { nd.ix = q.x; nd.iy = q.y; } else { nd.ox = q.x; nd.oy = q.y; }
        this.adjustOpposite(nd, d.which);
        ed.emit('doc');
        return;
      }
      case 'create': return this.createMove(e, p);
      case 'freehand': d.pts.push(p); ed.emit('overlay'); return;
      case 'knife': { let q = this.snap(p, e); if (e.shiftKey) q = this.constrain(d.start, q); d.cur = q; ed.emit('overlay'); return; }
      case 'pen': return this.penDragMove(e, p);
    }
  }

  pointerUp(e: PointerEvent) {
    const ed = this.ed;
    const d = this.drag; this.drag = null;
    this.snapper.clear();
    if (!d) return;
    const sp = this.local(e);
    switch (d.kind) {
      case 'move': if (d.moved) ed.commit(); break;
      case 'scale': case 'rotate': case 'dimhandle': case 'handle': ed.commit(); break;
      case 'nodes': if (d.moved) ed.commit(); break;
      case 'guide': {
        const g = ed.page.guides;
        if (sp.x < 0 || sp.y < 0) { if (d.axis === 'x') g.x.splice(d.index, 1); else g.y.splice(d.index, 1); }
        ed.commit(); ed.emit('overlay');
        break;
      }
      case 'marquee': {
        const box = { x: Math.min(d.start.x, d.cur.x), y: Math.min(d.start.y, d.cur.y), w: Math.abs(d.cur.x - d.start.x), h: Math.abs(d.cur.y - d.start.y) };
        if (d.nodes) this.selectNodesInBox(box, d.additive);
        else {
          const hits = box.w * ed.view.zoom < 2 && box.h * ed.view.zoom < 2 ? [] : marqueeHits(ed, box, e.altKey);
          if (d.additive) ed.select(hits.map((s) => s.id), true); else ed.select(hits.map((s) => s.id));
        }
        break;
      }
      case 'zoombox': {
        const w = Math.abs(d.cur.x - d.start.x), h = Math.abs(d.cur.y - d.start.y);
        if (w < 5 && h < 5) ed.zoomAt(e.altKey ? 0.5 : 2, sp);
        else {
          const a = ed.toWorld(d.start), b = ed.toWorld(d.cur);
          ed.fitBox({ x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), w: Math.abs(a.x - b.x), h: Math.abs(a.y - b.y) }, 10);
        }
        break;
      }
      case 'create': this.createUp(e, d); break;
      case 'freehand': {
        if (d.pts.length > 2) {
          const sub = fitFreehand(d.pts, ed.freehandSmooth, ed.view.zoom);
          const pth = makePath([sub], { ...this.lastStyle, fill: null });
          ed.insert([pth]); ed.commit();
          this.lastFreehand = { id: pth.id, raw: d.pts, zoom: ed.view.zoom };
        }
        break;
      }
      case 'knife': if (dist(d.start, d.cur) > 0.01) ed.knife(d.start, d.cur); break;
      case 'pen': {
        if (this.pen) {
          const s = ed.shape(this.pen.id) as PathShape | null;
          ed.commit();
          if (s && d.closing) this.finishPen();
        }
        break;
      }
    }
    ed.emit('overlay', 'selection');
  }

  dblClick(e: MouseEvent) {
    const ed = this.ed; const p = this.world(e);
    if (ed.tool === 'pen' || ed.tool === 'bezigon') { this.finishPen(); return; }
    if (ed.tool === 'pointer') {
      const h = hitTest(ed, p, { deep: true });
      if (!h) return;
      if (h.top.type === 'group' && h.leaf !== h.top) { ed.select([h.leaf.id]); return; }
      if (h.leaf.type === 'text') { ed.select([h.leaf.id]); this.openTextEditor(h.leaf); return; }
      if (h.leaf.type === 'path') { ed.select([h.leaf.id]); ed.setTool('subselect'); return; }
      return;
    }
    if (ed.tool === 'subselect') {
      // add node on segment / toggle node type / convert live shapes
      for (const s of ed.selectedShapes()) {
        if (s.type !== 'path') {
          if (s.type !== 'image' && s.type !== 'text' && hitTest(ed, p)?.top.id === s.id) {
            ed.convertToPath(); ed.setStatus('パスに変換しました。ノードを編集できます'); return;
          }
          continue;
        }
        const nh = this.nodeHit(this.local(e));
        if (nh) {
          const nd = (ed.shape(nh.id) as PathShape).subpaths[nh.si].nodes[nh.ni];
          ed.nodeSel.set(nh.id, new Set([`${nh.si}:${nh.ni}`]));
          ed.setNodeMode(nd.mode === 'corner' ? 'smooth' : 'corner');
          return;
        }
        const seg = this.segmentHit(s, p);
        if (seg) { this.insertNode(s, seg.si, seg.i, seg.t); return; }
      }
    }
  }

  // =========================== pointer tool ===========================
  private pointerToolDown(e: PointerEvent, sp: Vec, p: Vec) {
    const ed = this.ed;
    const dh = this.dimHandleHit(sp);
    if (dh) { this.drag = { kind: 'dimhandle', ...dh }; return; }
    const fh = this.frameHit(sp);
    if (fh && ed.selection.some((id) => ed.isEditable(id))) {
      const f = ed.selectionFrame()!;
      if (fh.kind === 'scale') { this.drag = { kind: 'scale', handle: fh.index, M: f.M, w: f.w, h: f.h, orig: this.cloneSel() }; return; }
      const c = apply(f.M, { x: f.w / 2, y: f.h / 2 });
      this.drag = { kind: 'rotate', centre: c, a0: deg(Math.atan2(p.y - c.y, p.x - c.x)), orig: this.cloneSel() };
      return;
    }
    const deep = e.ctrlKey || e.metaKey;
    const hit = hitTest(ed, p, { deep });
    if (hit) {
      const target = deep ? hit.leaf : hit.top;
      if (e.shiftKey) ed.select([target.id], true);
      else if (!ed.selection.includes(target.id)) ed.select([target.id]);
      if (!ed.selection.includes(target.id)) return;
      const orig = this.cloneSel();
      if (!orig.size) return;
      this.drag = { kind: 'move', start: p, orig, box: ed.selectionBounds()!, moved: false };
      return;
    }
    const g = this.guideHit(sp);
    if (g) { this.drag = { kind: 'guide', ...g }; return; }
    if (!e.shiftKey) ed.clearSelection();
    this.drag = { kind: 'marquee', start: p, cur: p, additive: e.shiftKey, nodes: false };
  }

  // =========================== subselect ===========================
  private nodeHit(sp: Vec): { id: string; si: number; ni: number } | null {
    for (const s of this.ed.selectedShapes()) {
      if (s.type !== 'path') continue;
      for (let si = s.subpaths.length - 1; si >= 0; si--) {
        const ns = s.subpaths[si].nodes;
        for (let ni = ns.length - 1; ni >= 0; ni--) if (dist(this.ed.toScreen(ns[ni]), sp) <= 6) return { id: s.id, si, ni };
      }
    }
    return null;
  }
  private handleHit(sp: Vec): { id: string; si: number; ni: number; which: 'in' | 'out' } | null {
    const ed = this.ed;
    for (const [id, set] of ed.nodeSel) {
      const s = ed.shape(id); if (!s || s.type !== 'path') continue;
      const cand = new Set<string>();
      for (const k of set) {
        const [si, ni] = k.split(':').map(Number); const len = s.subpaths[si]?.nodes.length ?? 0;
        cand.add(k); cand.add(`${si}:${(ni + 1) % len}`); cand.add(`${si}:${(ni - 1 + len) % len}`);
      }
      for (const k of cand) {
        const [si, ni] = k.split(':').map(Number); const nd = s.subpaths[si]?.nodes[ni]; if (!nd) continue;
        if (hasIn(nd) && dist(ed.toScreen({ x: nd.ix, y: nd.iy }), sp) <= 6) return { id, si, ni, which: 'in' };
        if (hasOut(nd) && dist(ed.toScreen({ x: nd.ox, y: nd.oy }), sp) <= 6) return { id, si, ni, which: 'out' };
      }
    }
    return null;
  }
  private segmentHit(s: PathShape, p: Vec): { si: number; i: number; t: number } | null {
    const tol = 5 / this.ed.view.zoom;
    let best: { si: number; i: number; t: number } | null = null, bd = tol;
    s.subpaths.forEach((sp, si) => {
      const ns = sp.nodes; const segs = sp.closed ? ns.length : ns.length - 1;
      for (let i = 0; i < segs; i++) {
        const a = ns[i], b = ns[(i + 1) % ns.length];
        for (let k = 0; k <= 60; k++) {
          const t = k / 60;
          const q = bezPoint(a, v(a.ox, a.oy), v(b.ix, b.iy), b, t);
          const dd = dist(q, p);
          if (dd < bd) { bd = dd; best = { si, i, t }; }
        }
      }
    });
    return best;
  }
  private insertNode(s: PathShape, si: number, i: number, t: number) {
    const sp = s.subpaths[si]; const a = sp.nodes[i], b = sp.nodes[(i + 1) % sp.nodes.length];
    const curve = hasOut(a) || hasIn(b);
    const [l, r] = bezSplit(a, v(a.ox, a.oy), v(b.ix, b.iy), b, t);
    const nn: PathNode = node(l[3].x, l[3].y, curve ? 'smooth' : 'corner');
    if (curve) {
      a.ox = l[1].x; a.oy = l[1].y; nn.ix = l[2].x; nn.iy = l[2].y; nn.ox = r[1].x; nn.oy = r[1].y; b.ix = r[2].x; b.iy = r[2].y;
    }
    sp.nodes.splice(i + 1, 0, nn);
    this.ed.nodeSel.set(s.id, new Set([`${si}:${i + 1}`]));
    this.ed.commit(); this.ed.emit('doc', 'selection');
  }
  private adjustOpposite(nd: PathNode, moved: 'in' | 'out') {
    if (nd.mode === 'corner') return;
    const hx = moved === 'in' ? nd.ix : nd.ox, hy = moved === 'in' ? nd.iy : nd.oy;
    const dx = hx - nd.x, dy = hy - nd.y; const L = Math.hypot(dx, dy); if (L < 1e-9) return;
    const otherL = nd.mode === 'mirror' ? L : Math.hypot((moved === 'in' ? nd.ox : nd.ix) - nd.x, (moved === 'in' ? nd.oy : nd.iy) - nd.y);
    const ox = nd.x - (dx / L) * otherL, oy = nd.y - (dy / L) * otherL;
    if (moved === 'in') { nd.ox = ox; nd.oy = oy; } else { nd.ix = ox; nd.iy = oy; }
  }
  private selectNodesInBox(box: Box, additive: boolean) {
    const ed = this.ed;
    if (!additive) ed.nodeSel.clear();
    for (const s of ed.selectedShapes()) {
      if (s.type !== 'path') continue;
      const set = ed.nodeSel.get(s.id) ?? new Set<string>();
      s.subpaths.forEach((sp, si) => sp.nodes.forEach((nd, ni) => {
        if (nd.x >= box.x && nd.x <= box.x + box.w && nd.y >= box.y && nd.y <= box.y + box.h) set.add(`${si}:${ni}`);
      }));
      if (set.size) ed.nodeSel.set(s.id, set);
    }
    ed.emit('selection', 'overlay');
  }
  private subselectDown(e: PointerEvent, sp: Vec, p: Vec) {
    const ed = this.ed;
    const hh = this.handleHit(sp);
    if (hh) { this.drag = { kind: 'handle', ...hh }; return; }
    const nh = this.nodeHit(sp);
    if (nh) {
      const key = `${nh.si}:${nh.ni}`;
      const set = ed.nodeSel.get(nh.id) ?? new Set<string>();
      if (e.shiftKey) { if (set.has(key)) set.delete(key); else set.add(key); ed.nodeSel.set(nh.id, set); }
      else if (!set.has(key)) { ed.nodeSel.clear(); ed.nodeSel.set(nh.id, new Set([key])); }
      const s = ed.shape(nh.id) as PathShape;
      const nd = s.subpaths[nh.si].nodes[nh.ni];
      const orig = new Map<string, PathShape>();
      for (const id of ed.nodeSel.keys()) { const x = ed.shape(id); if (x?.type === 'path') orig.set(id, structuredClone(x)); }
      this.drag = { kind: 'nodes', start: p, anchor: { x: nd.x, y: nd.y }, orig, moved: false };
      ed.emit('selection', 'overlay');
      return;
    }
    // click on a selected path's segment keeps the path selected
    for (const s of ed.selectedShapes()) {
      if (s.type === 'path' && hitSubpaths(s.subpaths, p, 5 / ed.view.zoom, false)) {
        if (!e.shiftKey) { ed.nodeSel.clear(); ed.emit('selection'); }
        return;
      }
    }
    const hit = hitTest(ed, p, { deep: true });
    if (hit) {
      ed.select([hit.leaf.id], e.shiftKey);
      if (hit.leaf.type !== 'path' && hit.leaf.type !== 'group') ed.setStatus('ダブルクリックでパスに変換してノードを編集できます');
      return;
    }
    const nodesMode = ed.selectedShapes().some((s) => s.type === 'path');
    if (!nodesMode && !e.shiftKey) ed.clearSelection();
    this.drag = { kind: 'marquee', start: p, cur: p, additive: e.shiftKey, nodes: nodesMode };
  }

  // =========================== creation tools ===========================
  private createMove(e: PointerEvent, p0: Vec) {
    const ed = this.ed; const d = this.drag as Extract<Drag, { kind: 'create' }>;
    let p = this.snap(p0, e, d.id ? new Set([d.id]) : new Set());
    const a = d.start;
    if (!d.id && Math.hypot(p.x - a.x, p.y - a.y) * ed.view.zoom < 3) return;
    const t = ed.tool;
    if (t === 'line' || t === 'dim') {
      if (e.shiftKey) p = t === 'dim' ? (Math.abs(p.x - a.x) > Math.abs(p.y - a.y) ? v(p.x, a.y) : v(a.x, p.y)) : this.constrain(a, p);
      if (!d.id) {
        const s = t === 'line' ? makeLine(a, p, { ...this.lastStyle, fill: null }) : makeDim(a, p, -8);
        ed.insert([s]); d.id = s.id;
      } else {
        const s = ed.shape(d.id)!;
        if (s.type === 'path') { const nd = s.subpaths[0].nodes[1]; nd.x = nd.ix = nd.ox = p.x; nd.y = nd.iy = nd.oy = p.y; }
        else if (s.type === 'dim') { s.x2 = p.x; s.y2 = p.y; }
      }
      ed.setStatus(`長さ ${r2(dist(a, p))} mm`);
      ed.emit('doc');
      return;
    }
    let w = p.x - a.x, h = p.y - a.y;
    if (e.shiftKey) { const m = Math.max(Math.abs(w), Math.abs(h)); w = Math.sign(w || 1) * m; h = Math.sign(h || 1) * m; }
    let x = a.x, y = a.y;
    if (e.altKey) { x = a.x - Math.abs(w); y = a.y - Math.abs(h); w = Math.abs(w) * 2; h = Math.abs(h) * 2; }
    else { if (w < 0) { x = a.x + w; w = -w; } if (h < 0) { y = a.y + h; h = -h; } }
    w = Math.max(w, 0.01); h = Math.max(h, 0.01);
    if (!d.id) {
      const st = { ...this.lastStyle };
      const s = t === 'rect' ? makeRect(x, y, w, h, st) : t === 'ellipse' ? makeEllipse(x, y, w, h, st) : t === 'polygon' ? makePolygon(x, y, w, h, 6, st) : makeStar(x, y, w, h, 5, 0.5, st);
      ed.insert([s]); d.id = s.id;
    } else {
      const s = ed.shape(d.id) as any;
      Object.assign(s, { x, y, w, h });
    }
    ed.setStatus(`W ${r2(w)}  H ${r2(h)} mm`);
    ed.emit('doc');
  }
  private createUp(_e: PointerEvent, d: Extract<Drag, { kind: 'create' }>) {
    const ed = this.ed;
    if (!d.id) {
      // simple click: create a default sized shape at the point
      const a = d.start; const st = { ...this.lastStyle };
      let s: Shape | null = null;
      if (ed.tool === 'rect') s = makeRect(a.x, a.y, 30, 30, st);
      else if (ed.tool === 'ellipse') s = makeEllipse(a.x, a.y, 30, 30, st);
      else if (ed.tool === 'polygon') s = makePolygon(a.x, a.y, 30, 30, 6, st);
      else if (ed.tool === 'star') s = makeStar(a.x, a.y, 30, 30, 5, 0.5, st);
      if (s) { ed.insert([s]); ed.commit(); ed.setStatus('インスペクターで寸法を数値入力できます'); }
      return;
    }
    ed.commit();
  }

  private textDown(_e: PointerEvent, p: Vec) {
    const ed = this.ed;
    const h = hitTest(ed, p);
    if (h && h.top.type === 'text') { ed.select([h.top.id]); this.openTextEditor(h.top); return; }
    const t = makeText(p.x, p.y, '', 10, { ...defaultStyle({ fill: '#000000', stroke: null }) });
    // place the click at the baseline-ish top-left
    ed.insert([t]);
    this.openTextEditor(t, true);
  }

  // =========================== pen / bezigon ===========================
  private penDown(e: PointerEvent, sp: Vec, p0: Vec): void {
    const ed = this.ed;
    let p = this.snap(p0, e);
    if (this.pen) {
      const s = ed.shape(this.pen.id) as PathShape | null;
      if (!s) { this.pen = null; return this.penDown(e, sp, p0); }
      const sub = s.subpaths[this.pen.si];
      const last = sub.nodes[sub.nodes.length - 1];
      if (e.shiftKey) p = this.constrain(last, p);
      if (sub.nodes.length >= 2 && dist(ed.toScreen(sub.nodes[0]), sp) < 8) {
        sub.closed = true;
        this.drag = { kind: 'pen', anchor: { x: sub.nodes[0].x, y: sub.nodes[0].y }, closing: true };
        if (ed.tool === 'bezigon') this.updateAuto(sub);
        ed.emit('doc');
        return;
      }
      const auto = ed.tool === 'bezigon' && e.altKey;
      sub.nodes.push(node(p.x, p.y, auto ? 'smooth' : 'corner'));
      if (auto) this.pen.auto.add(sub.nodes.length - 1);
      if (ed.tool === 'bezigon') this.updateAuto(sub);
      this.drag = { kind: 'pen', anchor: p, closing: false };
      ed.emit('doc');
      return;
    }
    // continue an open path when clicking its endpoint
    for (const s of ed.selectedShapes()) {
      if (s.type !== 'path') continue;
      for (let si = 0; si < s.subpaths.length; si++) {
        const sub = s.subpaths[si]; if (sub.closed || sub.nodes.length < 1) continue;
        const first = sub.nodes[0], last = sub.nodes[sub.nodes.length - 1];
        if (dist(ed.toScreen(last), sp) < 8 || dist(ed.toScreen(first), sp) < 8) {
          if (dist(ed.toScreen(first), sp) < 8 && dist(ed.toScreen(last), sp) >= 8) {
            sub.nodes = sub.nodes.reverse().map((n) => ({ ...n, ix: n.ox, iy: n.oy, ox: n.ix, oy: n.iy }));
          }
          this.pen = { id: s.id, si, auto: new Set() };
          this.drag = { kind: 'pen', anchor: sub.nodes[sub.nodes.length - 1], closing: false };
          return;
        }
      }
    }
    const auto = ed.tool === 'bezigon' && e.altKey;
    const path = makePath([{ nodes: [node(p.x, p.y, auto ? 'smooth' : 'corner')], closed: false }], { ...this.lastStyle });
    ed.insert([path]);
    this.pen = { id: path.id, si: 0, auto: new Set(auto ? [0] : []) };
    this.drag = { kind: 'pen', anchor: p, closing: false };
    ed.emit('doc');
  }
  private penDragMove(e: PointerEvent, p0: Vec) {
    const ed = this.ed; const d = this.drag as Extract<Drag, { kind: 'pen' }>;
    if (!this.pen) return;
    const s = ed.shape(this.pen.id) as PathShape; if (!s) return;
    const sub = s.subpaths[this.pen.si];
    let p = p0;
    if (dist(p, d.anchor) * ed.view.zoom < 3) return;
    if (e.shiftKey) p = this.constrain(d.anchor, p);
    const idx = d.closing ? 0 : sub.nodes.length - 1;
    const nd = sub.nodes[idx];
    if (ed.tool === 'bezigon') { this.pen.auto.add(idx); nd.mode = 'smooth'; this.updateAuto(sub); ed.emit('doc'); return; }
    // pen: dragging defines the handles (mirrored unless Alt)
    nd.ox = p.x; nd.oy = p.y;
    if (!e.altKey) { nd.ix = 2 * nd.x - p.x; nd.iy = 2 * nd.y - p.y; nd.mode = 'mirror'; }
    else nd.mode = 'corner';
    if (d.closing) { nd.ix = 2 * nd.x - p.x; nd.iy = 2 * nd.y - p.y; nd.ox = p.x; nd.oy = p.y; }
    ed.emit('doc');
  }
  /** Catmull-Rom style automatic handles for bezigon smooth nodes */
  private updateAuto(sub: { nodes: PathNode[]; closed: boolean }) {
    if (!this.pen) return;
    const ns = sub.nodes, n = ns.length;
    for (const i of this.pen.auto) {
      const nd = ns[i]; if (!nd) continue;
      const hasPrev = sub.closed || i > 0, hasNext = sub.closed || i < n - 1;
      if (!hasPrev || !hasNext || n < 3) { nd.ix = nd.ox = nd.x; nd.iy = nd.oy = nd.y; continue; }
      const prev = ns[(i - 1 + n) % n], next = ns[(i + 1) % n];
      const tx = (next.x - prev.x) / 6, ty = (next.y - prev.y) / 6;
      nd.ix = nd.x - tx; nd.iy = nd.y - ty; nd.ox = nd.x + tx; nd.oy = nd.y + ty; nd.mode = 'smooth';
    }
  }
  finishPen() {
    if (!this.pen) return;
    const ed = this.ed;
    const s = ed.shape(this.pen.id) as PathShape | null;
    if (s) {
      s.subpaths = s.subpaths.filter((sp) => sp.nodes.length > 1);
      if (!s.subpaths.length) { const loc = ed.find(s.id); if (loc) loc.list.splice(loc.index, 1); ed.validateSelection(); }
      else ed.select([s.id]);
    }
    this.pen = null; this.penHover = null;
    ed.commit(); ed.emit('doc', 'overlay');
  }

  // =========================== text editing ===========================
  openTextEditor(t: TextShape, isNew = false) {
    const ed = this.ed;
    this.closeTextEditor();
    const el = document.createElement('textarea');
    el.className = 'text-editor';
    el.value = t.text;
    el.spellcheck = false;
    this.stage.appendChild(el);
    this.textEdit = { id: t.id, el, isNew };
    this.hideIds.add(t.id);
    const place = () => {
      const s = ed.shape(t.id) as TextShape | null; if (!s) return;
      const z = ed.view.zoom;
      const o = ed.toScreen(apply(mul(translate(s.x + s.w / 2, s.y + s.h / 2), mul(rotate(s.rot), translate(-s.w / 2, -s.h / 2))), { x: 0, y: 0 }));
      const size = textSizeMm(s) * z;
      Object.assign(el.style, {
        left: `${o.x}px`, top: `${o.y}px`, fontSize: `${size}px`, lineHeight: `${s.lineHeight}`,
        fontFamily: `'${FONT_FAMILY}', sans-serif`, color: s.style.fill ?? '#000',
        width: `${Math.max(s.w * z + size, size * 2)}px`, height: `${Math.max(s.h * z, size * s.lineHeight) + 2}px`,
        transform: `rotate(${s.rot}deg)`, textAlign: s.align,
      });
    };
    place();
    el.addEventListener('input', () => {
      const s = ed.shape(t.id) as TextShape | null; if (!s) return;
      s.text = el.value; syncTextBox(s); place(); ed.emit('doc');
    });
    el.addEventListener('keydown', (ev) => {
      ev.stopPropagation();
      if (ev.key === 'Escape' || (ev.key === 'Enter' && (ev.ctrlKey || ev.metaKey))) { ev.preventDefault(); this.closeTextEditor(); }
    });
    el.addEventListener('blur', () => setTimeout(() => { if (this.textEdit?.el === el) this.closeTextEditor(); }, 0));
    (el as any)._place = place;
    ed.emit('doc');
    setTimeout(() => { el.focus(); el.select(); }, 0);
  }
  repositionTextEditor() { (this.textEdit?.el as any)?._place?.(); }
  closeTextEditor() {
    const te = this.textEdit; if (!te) return;
    this.textEdit = null;
    this.hideIds.delete(te.id);
    te.el.remove();
    const s = this.ed.shape(te.id) as TextShape | null;
    if (s && !s.text.trim()) { const loc = this.ed.find(s.id); if (loc) loc.list.splice(loc.index, 1); this.ed.validateSelection(); }
    else if (s) this.ed.select([s.id]);
    this.ed.commit(); this.ed.emit('doc', 'selection');
  }

  // =========================== overlay ===========================
  /**
   * Fit the stroke drawn last again with the current stabiliser setting, if it is still
   * the only thing selected and has not been edited. Returns true when it was redrawn.
   */
  refitLastFreehand(): boolean {
    const ed = this.ed, lf = this.lastFreehand;
    if (!lf || ed.selection.length !== 1 || ed.selection[0] !== lf.id) return false;
    const s = ed.shape(lf.id);
    if (!s || s.type !== 'path' || s.subpaths.length !== 1) return false;
    ed.updateSelected((x) => { if (x.type === 'path') x.subpaths = [fitFreehand(lf.raw, ed.freehandSmooth, lf.zoom)]; });
    return true;
  }

  overlay(): string {
    const ed = this.ed; const d = this.drag; const out: string[] = [];
    if (d?.kind === 'marquee') {
      const a = ed.toScreen(d.start), b = ed.toScreen(d.cur);
      out.push(`<rect class="marquee" x="${Math.min(a.x, b.x)}" y="${Math.min(a.y, b.y)}" width="${Math.abs(b.x - a.x)}" height="${Math.abs(b.y - a.y)}"/>`);
    }
    if (d?.kind === 'zoombox') out.push(`<rect class="marquee" x="${Math.min(d.start.x, d.cur.x)}" y="${Math.min(d.start.y, d.cur.y)}" width="${Math.abs(d.cur.x - d.start.x)}" height="${Math.abs(d.cur.y - d.start.y)}"/>`);
    if (d?.kind === 'knife') { const a = ed.toScreen(d.start), b = ed.toScreen(d.cur); out.push(`<line x1="${a.x}" y1="${a.y}" x2="${b.x}" y2="${b.y}" stroke="#e5484d" stroke-width="1.5" stroke-dasharray="5 3"/>`); }
    if (d?.kind === 'freehand') out.push(`<polyline fill="none" stroke="${SEL}" stroke-width="1.5" points="${stabilize(d.pts, ed.freehandSmooth).map((q) => { const s = ed.toScreen(q); return `${s.x},${s.y}`; }).join(' ')}"/>`);
    if (this.pen && this.penHover && !d) {
      const s = ed.shape(this.pen.id) as PathShape | null;
      const sub = s?.subpaths[this.pen.si];
      if (sub && sub.nodes.length) {
        const last = sub.nodes[sub.nodes.length - 1];
        const a = ed.toScreen(last), c1 = ed.toScreen({ x: last.ox, y: last.oy }), b = ed.toScreen(this.penHover);
        out.push(`<path d="M${a.x} ${a.y}C${c1.x} ${c1.y} ${b.x} ${b.y} ${b.x} ${b.y}" fill="none" stroke="${SEL}" stroke-width="1" stroke-dasharray="4 3"/>`);
        const f = ed.toScreen(sub.nodes[0]);
        if (sub.nodes.length >= 2 && dist(f, b) < 8) out.push(`<circle cx="${f.x}" cy="${f.y}" r="6" fill="none" stroke="${SEL}" stroke-width="1.5"/>`);
      }
      for (const nd of sub?.nodes ?? []) { const q = ed.toScreen(nd); out.push(`<rect class="node" x="${q.x - 3}" y="${q.y - 3}" width="6" height="6"/>`); }
    }
    if (this.pen && d?.kind === 'pen') {
      const s = ed.shape(this.pen.id) as PathShape | null;
      const sub = s?.subpaths[this.pen.si];
      const nd = sub ? (d.closing ? sub.nodes[0] : sub.nodes[sub.nodes.length - 1]) : null;
      if (nd && (hasIn(nd) || hasOut(nd))) {
        const p = ed.toScreen(nd), i = ed.toScreen({ x: nd.ix, y: nd.iy }), o = ed.toScreen({ x: nd.ox, y: nd.oy });
        out.push(`<line class="hline" x1="${i.x}" y1="${i.y}" x2="${o.x}" y2="${o.y}"/><circle class="hnode" cx="${i.x}" cy="${i.y}" r="3.5"/><circle class="hnode" cx="${o.x}" cy="${o.y}" r="3.5"/><rect class="node sel" x="${p.x - 3.5}" y="${p.y - 3.5}" width="7" height="7"/>`);
      }
    }
    out.push(snapSvg(ed, this.snapper.guides, this.snapper.marker));
    return out.join('');
  }

  cancel() {
    const ed = this.ed;
    if (this.textEdit) { this.closeTextEditor(); return true; }
    if (this.pen) { this.finishPen(); return true; }
    if (this.drag) { this.drag = null; ed.undo(); ed.redo(); return true; }
    return false;
  }
}

export { toPath };
