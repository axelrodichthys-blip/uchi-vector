// Snapping to grid, guides, page and other objects, with smart-guide feedback.
import { boxCenter, type Box, type Vec } from '../model/geom';
import { dimGeometry, shapeBounds } from '../model/shapes';
import type { Shape } from '../model/types';
import type { Editor } from './editor';

export interface SnapGuide { axis: 'x' | 'y'; value: number; from: number; to: number }
export interface SnapResult { p: Vec; guides: SnapGuide[]; point?: Vec }

interface Targets { xs: { v: number; span: [number, number] }[]; ys: { v: number; span: [number, number] }[]; pts: Vec[] }

export class Snapper {
  guides: SnapGuide[] = [];
  marker: Vec | null = null;
  private cache: Targets | null = null;
  private cacheKey = '';
  constructor(private ed: Editor) {}

  get enabled() { return this.ed.doc.settings.snap; }
  clear() { this.guides = []; this.marker = null; }
  invalidate() { this.cache = null; }

  private targets(exclude: Set<string>): Targets {
    const key = [...exclude].join(',') + '|' + this.ed.history.current().length;
    if (this.cache && this.cacheKey === key) return this.cache;
    const st = this.ed.doc.settings, page = this.ed.page;
    const t: Targets = { xs: [], ys: [], pts: [] };
    if (st.snapPage) {
      for (const x of [0, page.w / 2, page.w]) t.xs.push({ v: x, span: [0, page.h] });
      for (const y of [0, page.h / 2, page.h]) t.ys.push({ v: y, span: [0, page.w] });
      t.pts.push({ x: 0, y: 0 }, { x: page.w, y: 0 }, { x: page.w, y: page.h }, { x: 0, y: page.h }, { x: page.w / 2, y: page.h / 2 });
    }
    if (st.snapGuides && st.showGuides) {
      for (const x of page.guides.x) t.xs.push({ v: x, span: [-1e5, 1e5] });
      for (const y of page.guides.y) t.ys.push({ v: y, span: [-1e5, 1e5] });
    }
    if (st.snapObjects) {
      const visit = (s: Shape) => {
        if (s.hidden || exclude.has(s.id)) return;
        const b = shapeBounds(s); if (!b) return;
        const c = boxCenter(b);
        for (const x of [b.x, c.x, b.x + b.w]) t.xs.push({ v: x, span: [b.y, b.y + b.h] });
        for (const y of [b.y, c.y, b.y + b.h]) t.ys.push({ v: y, span: [b.x, b.x + b.w] });
        t.pts.push({ x: b.x, y: b.y }, { x: b.x + b.w, y: b.y }, { x: b.x + b.w, y: b.y + b.h }, { x: b.x, y: b.y + b.h }, c);
        if (s.type === 'path') for (const sp of s.subpaths) for (const n of sp.nodes) t.pts.push({ x: n.x, y: n.y });
        if (s.type === 'dim') { const g = dimGeometry(s); void g; t.pts.push({ x: s.x1, y: s.y1 }, { x: s.x2, y: s.y2 }); }
        if (s.type === 'group') s.children.forEach(visit);
      };
      for (const l of this.ed.page.layers) if (l.visible) l.children.forEach(visit);
    }
    this.cache = t; this.cacheKey = key;
    return t;
  }

  private tol() { return 6 / this.ed.view.zoom; }

  private gridSnap(v: number): number | null {
    const st = this.ed.doc.settings;
    if (!st.snapGrid || !st.showGrid) return null;
    const g = st.gridSize / Math.max(1, st.gridSubdiv);
    const step = g * this.ed.view.zoom < 6 ? st.gridSize : g;
    return Math.round(v / step) * step;
  }

  /** Snap a free point (drawing, node editing). */
  snapPoint(p: Vec, exclude: Set<string> = new Set(), disabled = false): SnapResult {
    this.clear();
    if (!this.enabled || disabled) return { p, guides: [] };
    const tol = this.tol();
    const t = this.targets(exclude);
    // point targets first
    let best: Vec | null = null, bd = tol;
    for (const q of t.pts) { const d = Math.hypot(q.x - p.x, q.y - p.y); if (d < bd) { bd = d; best = q; } }
    if (best) { this.marker = best; return { p: { ...best }, guides: [], point: best }; }
    const out = { ...p };
    const gx = this.gridSnap(p.x), gy = this.gridSnap(p.y);
    let dx = tol, dy = tol;
    for (const x of t.xs) { const d = Math.abs(x.v - p.x); if (d < dx) { dx = d; out.x = x.v; } }
    for (const y of t.ys) { const d = Math.abs(y.v - p.y); if (d < dy) { dy = d; out.y = y.v; } }
    if (dx >= tol && gx !== null && Math.abs(gx - p.x) < tol) out.x = gx;
    if (dy >= tol && gy !== null && Math.abs(gy - p.y) < tol) out.y = gy;
    if (dx < tol) this.guides.push({ axis: 'x', value: out.x, from: Math.min(p.y, out.y) - 20, to: Math.max(p.y, out.y) + 20 });
    if (dy < tol) this.guides.push({ axis: 'y', value: out.y, from: Math.min(p.x, out.x) - 20, to: Math.max(p.x, out.x) + 20 });
    this.extendGuides(out);
    return { p: out, guides: this.guides };
  }

  /** Snap a moving box (selection) by delta. Returns adjusted delta. */
  snapBox(box: Box, delta: Vec, exclude: Set<string>, disabled = false): Vec {
    this.clear();
    if (!this.enabled || disabled) return delta;
    const tol = this.tol();
    const t = this.targets(exclude);
    const moved = { x: box.x + delta.x, y: box.y + delta.y, w: box.w, h: box.h };
    const kx = [moved.x, moved.x + moved.w / 2, moved.x + moved.w];
    const ky = [moved.y, moved.y + moved.h / 2, moved.y + moved.h];
    let bx = tol, by = tol, ax = 0, ay = 0, gxv: number | null = null, gyv: number | null = null;
    for (const k of kx) for (const x of t.xs) { const d = Math.abs(x.v - k); if (d < bx) { bx = d; ax = x.v - k; gxv = x.v; } }
    for (const k of ky) for (const y of t.ys) { const d = Math.abs(y.v - k); if (d < by) { by = d; ay = y.v - k; gyv = y.v; } }
    if (gxv === null) { const g = this.gridSnap(moved.x); if (g !== null && Math.abs(g - moved.x) < tol) ax = g - moved.x; }
    if (gyv === null) { const g = this.gridSnap(moved.y); if (g !== null && Math.abs(g - moved.y) < tol) ay = g - moved.y; }
    const res = { x: delta.x + ax, y: delta.y + ay };
    const fb = { x: box.x + res.x, y: box.y + res.y, w: box.w, h: box.h };
    if (gxv !== null) this.guides.push({ axis: 'x', value: gxv, from: fb.y, to: fb.y + fb.h });
    if (gyv !== null) this.guides.push({ axis: 'y', value: gyv, from: fb.x, to: fb.x + fb.w });
    this.extendGuides({ x: fb.x, y: fb.y }, fb);
    return res;
  }

  // extend guide lines to reach the matched objects
  private extendGuides(p: Vec, box?: Box) {
    const t = this.cache; if (!t) return;
    for (const g of this.guides) {
      const list = g.axis === 'x' ? t.xs : t.ys;
      for (const it of list) if (Math.abs(it.v - g.value) < 1e-6 && Math.abs(it.span[0]) < 1e4) {
        g.from = Math.min(g.from, it.span[0]); g.to = Math.max(g.to, it.span[1]);
      }
      if (box) {
        if (g.axis === 'x') { g.from = Math.min(g.from, box.y); g.to = Math.max(g.to, box.y + box.h); }
        else { g.from = Math.min(g.from, box.x); g.to = Math.max(g.to, box.x + box.w); }
      }
      void p;
    }
  }
}
