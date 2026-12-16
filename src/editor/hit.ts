// Geometric hit testing in world coordinates.
import { closestOnSegment, dist, pointInPolygon, boxIntersects, boxContains, type Box, type Vec } from '../model/geom';
import { dimGeometry, flatten, outline, shapeBounds } from '../model/shapes';
import type { Shape, SubPath } from '../model/types';
import type { Editor } from './editor';

export function hitSubpaths(subs: SubPath[], p: Vec, tol: number, filled: boolean): boolean {
  for (const poly of flatten(subs, Math.max(tol / 4, 0.005))) {
    const pts = poly.pts; const n = pts.length;
    if (n === 1 && dist(pts[0], p) <= tol) return true;
    const segs = poly.closed ? n : n - 1;
    for (let i = 0; i < segs; i++) if (dist(closestOnSegment(p, pts[i], pts[(i + 1) % n]).p, p) <= tol) return true;
  }
  if (filled) {
    // even-odd over all closed polygons
    let inside = false;
    for (const poly of flatten(subs.map((s) => ({ ...s, closed: true })), tol)) if (pointInPolygon(p, poly.pts)) inside = !inside;
    if (inside) return true;
  }
  return false;
}

export function hitShape(s: Shape, p: Vec, tol: number, outlineMode = false): boolean {
  if (s.hidden) return false;
  const b = shapeBounds(s);
  if (!b || p.x < b.x - tol || p.x > b.x + b.w + tol || p.y < b.y - tol || p.y > b.y + b.h + tol) return false;
  switch (s.type) {
    case 'group': return s.children.some((c) => hitShape(c, p, tol, outlineMode));
    case 'text': case 'image': return hitSubpaths(outline(s), p, tol, true);
    case 'dim': {
      const g = dimGeometry(s);
      return hitSubpaths([...g.lines, ...g.arrows], p, tol, false) || pointInPolygon(p, g.labelCorners);
    }
    default: {
      const sw = s.style.stroke ? s.style.strokeWidth / 2 : 0;
      return hitSubpaths(outline(s), p, tol + sw, !outlineMode && !!s.style.fill);
    }
  }
}

/** Topmost editable shape under the point. deep=true returns the leaf inside groups. */
export function hitTest(ed: Editor, p: Vec, opts: { deep?: boolean; includeLocked?: boolean; skip?: Set<string> } = {}): { top: Shape; leaf: Shape } | null {
  const tol = 4 / ed.view.zoom;
  const layers = ed.page.layers;
  for (let li = layers.length - 1; li >= 0; li--) {
    const l = layers[li];
    if (!l.visible || (l.locked && !opts.includeLocked)) continue;
    for (let i = l.children.length - 1; i >= 0; i--) {
      const s = l.children[i];
      if (s.hidden || (s.locked && !opts.includeLocked) || opts.skip?.has(s.id)) continue;
      if (hitShape(s, p, tol, ed.doc.settings.outline)) {
        let leaf: Shape = s;
        if (opts.deep) leaf = deepest(s, p, tol, ed.doc.settings.outline) ?? s;
        return { top: s, leaf };
      }
    }
  }
  return null;
}
function deepest(s: Shape, p: Vec, tol: number, om: boolean): Shape | null {
  if (s.type !== 'group') return s;
  for (let i = s.children.length - 1; i >= 0; i--) {
    const c = s.children[i];
    if (hitShape(c, p, tol, om)) return deepest(c, p, tol, om);
  }
  return null;
}

/** Shapes whose bounds intersect (or are contained in, when `contain`) the box. */
export function marqueeHits(ed: Editor, box: Box, contain: boolean): Shape[] {
  const out: Shape[] = [];
  for (const l of ed.page.layers) {
    if (!l.visible || l.locked) continue;
    for (const s of l.children) {
      if (s.hidden || s.locked) continue;
      const b = shapeBounds(s); if (!b) continue;
      if (contain ? boxContains(box, b) : boxIntersects(box, b) && touches(s, box)) out.push(s);
    }
  }
  return out;
}
// refine: the outline actually passes through the box or the box is inside a filled shape
function touches(s: Shape, box: Box): boolean {
  const subs = s.type === 'dim' || s.type === 'text' || s.type === 'image' ? null : outline(s);
  if (!subs) return true;
  for (const poly of flatten(subs, 0.1)) for (const q of poly.pts) if (q.x >= box.x && q.x <= box.x + box.w && q.y >= box.y && q.y <= box.y + box.h) return true;
  const c = { x: box.x + box.w / 2, y: box.y + box.h / 2 };
  if (hitSubpaths(subs, c, Math.max(box.w, box.h) / 2, true)) return true;
  return false;
}
