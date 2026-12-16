import {
  add, apply, bezBounds, bezFlatten, boxFromPoints, decompose, det, dist, mul, mulv, norm, perp, sub,
  unionBox, v, type Box, type Mat, type Vec,
} from './geom';
import { boxMatrix } from './box';
import { advanceEm, metrics, syncTextBox, textToSubpaths } from './text';
import type {
  BoxShape, DimShape, EllipseShape, GroupShape, PathNode, PathShape, PolygonShape, RectShape, Shape, StarShape,
  Style, SubPath, TextShape, Unit,
} from './types';
import { formatLen, PT_TO_MM } from './units';

export { boxMatrix };
export const KAPPA = 0.5522847498;

let idCounter = 0;
export function uid(prefix = 's'): string {
  idCounter = (idCounter + 1) % 1e6;
  return prefix + Date.now().toString(36).slice(-5) + Math.random().toString(36).slice(2, 7) + idCounter.toString(36);
}

export function defaultStyle(over: Partial<Style> = {}): Style {
  return {
    fill: null, fillOpacity: 1, stroke: '#000000', strokeWidth: 0.5 * 25.4 / 72 /* 0.5pt */, strokeOpacity: 1, dash: [],
    cap: 'butt', join: 'miter', opacity: 1, fillRule: 'nonzero', ...over,
  };
}

export const isBox = (s: Shape): s is BoxShape =>
  s.type === 'rect' || s.type === 'ellipse' || s.type === 'polygon' || s.type === 'star' || s.type === 'text' || s.type === 'image';

export const node = (x: number, y: number, mode: PathNode['mode'] = 'corner'): PathNode => ({ x, y, ix: x, iy: y, ox: x, oy: y, mode });
export const hasIn = (n: PathNode) => Math.abs(n.ix - n.x) > 1e-9 || Math.abs(n.iy - n.y) > 1e-9;
export const hasOut = (n: PathNode) => Math.abs(n.ox - n.x) > 1e-9 || Math.abs(n.oy - n.y) > 1e-9;

/** The label unit for dimension shapes (set from document settings). */
export const labelSettings = { unit: 'mm' as Unit };

// ---------------- outlines ----------------

function rectLocal(s: RectShape): SubPath {
  const { w, h } = s;
  const maxR = Math.max(0, Math.min(w, h) / 2);
  const C = [v(0, 0), v(w, 0), v(w, h), v(0, h)];
  const nodes: PathNode[] = [];
  for (let k = 0; k < 4; k++) {
    const c = C[k], prev = C[(k + 3) % 4], next = C[(k + 1) % 4];
    const r = Math.min(Math.max(0, s.radii[k] || 0), maxR);
    if (r < 1e-9) { nodes.push(node(c.x, c.y)); continue; }
    const din = norm(sub(c, prev)), dout = norm(sub(next, c));
    const A = sub(c, mulv(din, r)), B = add(c, mulv(dout, r));
    const a = node(A.x, A.y), b = node(B.x, B.y);
    switch (s.corner) {
      case 'round': {
        const ho = add(A, mulv(din, r * KAPPA)), hi = sub(B, mulv(dout, r * KAPPA));
        a.ox = ho.x; a.oy = ho.y; b.ix = hi.x; b.iy = hi.y; nodes.push(a, b); break;
      }
      case 'inverse': {
        const ho = add(A, mulv(dout, r * KAPPA)), hi = sub(B, mulv(din, r * KAPPA));
        a.ox = ho.x; a.oy = ho.y; b.ix = hi.x; b.iy = hi.y; nodes.push(a, b); break;
      }
      case 'chamfer': nodes.push(a, b); break;
      case 'inset': { const p = add(A, mulv(dout, r)); nodes.push(a, node(p.x, p.y), b); break; }
    }
  }
  return { nodes, closed: true };
}

function ellipseLocal(s: { w: number; h: number }): SubPath {
  const rx = s.w / 2, ry = s.h / 2, cx = rx, cy = ry, kx = rx * KAPPA, ky = ry * KAPPA;
  const mk = (x: number, y: number, ix: number, iy: number, ox: number, oy: number): PathNode => ({ x, y, ix, iy, ox, oy, mode: 'mirror' });
  return {
    closed: true,
    nodes: [
      mk(cx, 0, cx - kx, 0, cx + kx, 0),
      mk(s.w, cy, s.w, cy - ky, s.w, cy + ky),
      mk(cx, s.h, cx + kx, s.h, cx - kx, s.h),
      mk(0, cy, 0, cy + ky, 0, cy - ky),
    ],
  };
}

function polyLocal(s: PolygonShape | StarShape): SubPath {
  const rx = s.w / 2, ry = s.h / 2;
  const n = s.type === 'polygon' ? Math.max(3, Math.round(s.sides)) : Math.max(3, Math.round(s.points));
  const nodes: PathNode[] = [];
  const count = s.type === 'polygon' ? n : n * 2;
  for (let i = 0; i < count; i++) {
    const a = -Math.PI / 2 + (i * 2 * Math.PI) / count;
    const r = s.type === 'star' && i % 2 === 1 ? s.inner : 1;
    nodes.push(node(rx + Math.cos(a) * rx * r, ry + Math.sin(a) * ry * r));
  }
  return { nodes, closed: true };
}

export function boxLocalOutline(s: BoxShape): SubPath[] {
  switch (s.type) {
    case 'rect': return [rectLocal(s)];
    case 'ellipse': return [ellipseLocal(s)];
    case 'polygon': case 'star': return [polyLocal(s)];
    case 'text': case 'image': return [rectLocal({ ...s, type: 'rect', radii: [0, 0, 0, 0], corner: 'round' } as RectShape)];
  }
}

export function transformSubpaths(subs: SubPath[], M: Mat): SubPath[] {
  return subs.map((sp) => ({
    closed: sp.closed,
    nodes: sp.nodes.map((n) => {
      const p = apply(M, n), i = apply(M, v(n.ix, n.iy)), o = apply(M, v(n.ox, n.oy));
      return { x: p.x, y: p.y, ix: i.x, iy: i.y, ox: o.x, oy: o.y, mode: n.mode };
    }),
  }));
}

/** World-space outline of a shape (what gets stroked/filled). Text returns its box. */
export function outline(s: Shape): SubPath[] {
  switch (s.type) {
    case 'path': return s.subpaths;
    case 'group': return s.children.flatMap(outline);
    case 'dim': { const g = dimGeometry(s); return [...g.lines, ...g.arrows]; }
    default: return transformSubpaths(boxLocalOutline(s), boxMatrix(s));
  }
}

export function subpathsBounds(subs: SubPath[]): Box | null {
  let b: Box | null = null;
  for (const sp of subs) {
    const ns = sp.nodes; if (!ns.length) continue;
    const segs = sp.closed ? ns.length : ns.length - 1;
    if (ns.length === 1) b = unionBox(b, { x: ns[0].x, y: ns[0].y, w: 0, h: 0 });
    for (let i = 0; i < segs; i++) {
      const a = ns[i], c = ns[(i + 1) % ns.length];
      b = unionBox(b, bezBounds(a, v(a.ox, a.oy), v(c.ix, c.iy), c));
    }
  }
  return b;
}

export function shapeBounds(s: Shape): Box | null {
  switch (s.type) {
    case 'group': return s.children.reduce<Box | null>((b, c) => unionBox(b, shapeBounds(c)), null);
    case 'path': return subpathsBounds(s.subpaths);
    case 'dim': {
      const g = dimGeometry(s);
      return unionBox(subpathsBounds([...g.lines, ...g.arrows]), boxFromPoints(g.labelCorners));
    }
    case 'text': case 'image': {
      const M = boxMatrix(s);
      return boxFromPoints([v(0, 0), v(s.w, 0), v(s.w, s.h), v(0, s.h)].map((p) => apply(M, p)));
    }
    default: return subpathsBounds(outline(s));
  }
}

export function boundsOf(shapes: Shape[]): Box | null {
  return shapes.reduce<Box | null>((b, s) => unionBox(b, shapeBounds(s)), null);
}

// ---------------- path data / flattening ----------------

const f = (n: number) => (Math.round(n * 10000) / 10000).toString();

export function pathData(subs: SubPath[], M?: Mat): string {
  let d = '';
  for (const sp0 of subs) {
    const sp = M ? transformSubpaths([sp0], M)[0] : sp0;
    const ns = sp.nodes; if (!ns.length) continue;
    d += `M${f(ns[0].x)} ${f(ns[0].y)}`;
    const segs = sp.closed ? ns.length : ns.length - 1;
    for (let i = 0; i < segs; i++) {
      const a = ns[i], b = ns[(i + 1) % ns.length];
      if (!hasOut(a) && !hasIn(b)) d += `L${f(b.x)} ${f(b.y)}`;
      else d += `C${f(a.ox)} ${f(a.oy)} ${f(b.ix)} ${f(b.iy)} ${f(b.x)} ${f(b.y)}`;
    }
    if (sp.closed) d += 'Z';
  }
  return d;
}

export interface Poly { pts: Vec[]; closed: boolean }
export function flatten(subs: SubPath[], tol = 0.02): Poly[] {
  return subs.map((sp) => {
    const ns = sp.nodes; const pts: Vec[] = [];
    if (!ns.length) return { pts, closed: sp.closed };
    pts.push(v(ns[0].x, ns[0].y));
    const segs = sp.closed ? ns.length : ns.length - 1;
    for (let i = 0; i < segs; i++) {
      const a = ns[i], b = ns[(i + 1) % ns.length];
      if (!hasOut(a) && !hasIn(b)) pts.push(v(b.x, b.y));
      else bezFlatten(a, v(a.ox, a.oy), v(b.ix, b.iy), b, tol, pts);
    }
    if (sp.closed && pts.length > 1 && dist(pts[0], pts[pts.length - 1]) < 1e-9) pts.pop();
    return { pts, closed: sp.closed };
  });
}

export function polyLength(p: Poly): number {
  let l = 0;
  for (let i = 1; i < p.pts.length; i++) l += dist(p.pts[i - 1], p.pts[i]);
  if (p.closed && p.pts.length > 1) l += dist(p.pts[p.pts.length - 1], p.pts[0]);
  return l;
}

// ---------------- dimension ----------------

export function dimValue(s: DimShape) { return dist(v(s.x1, s.y1), v(s.x2, s.y2)); }
export function dimLabel(s: DimShape): string {
  const m = formatLen(dimValue(s), labelSettings.unit, s.precision);
  if (!s.text) return m;
  return s.text.replace(/\{d\}/g, m);
}

export function dimGeometry(s: DimShape) {
  const p1 = v(s.x1, s.y1), p2 = v(s.x2, s.y2);
  let d = norm(sub(p2, p1));
  if (d.x === 0 && d.y === 0) d = v(1, 0);
  const n = perp(d);
  const o = s.offset;
  const a = add(p1, mulv(n, o)), b = add(p2, mulv(n, o));
  const sgn = o >= 0 ? 1 : -1;
  const gap = Math.min(1, Math.abs(o) * 0.3), ext = 1.5;
  const line = (p: Vec, q: Vec): SubPath => ({ nodes: [node(p.x, p.y), node(q.x, q.y)], closed: false });
  const lines: SubPath[] = [];
  if (Math.abs(o) > 1e-6) {
    lines.push(line(add(p1, mulv(n, gap * sgn)), add(a, mulv(n, ext * sgn))));
    lines.push(line(add(p2, mulv(n, gap * sgn)), add(b, mulv(n, ext * sgn))));
  }
  lines.push(line(a, b));
  const L = dist(a, b);
  const al = Math.min(2.2, L / 3), aw = al * 0.32;
  const arrow = (tip: Vec, dir: Vec): SubPath => {
    const base = sub(tip, mulv(dir, al));
    const l = add(base, mulv(perp(dir), aw)), r = sub(base, mulv(perp(dir), aw));
    return { nodes: [node(tip.x, tip.y), node(l.x, l.y), node(r.x, r.y)], closed: true };
  };
  const arrows = L > 0.5 ? [arrow(a, mulv(d, -1)), arrow(b, d)] : [];
  // label
  const text = dimLabel(s);
  const size = s.fontSize * PT_TO_MM;
  let angle = Math.atan2(d.y, d.x) * 180 / Math.PI;
  let up = mulv(n, -1);           // screen "up" relative to text
  if (angle > 90.001 || angle <= -90) { angle += 180; up = n; }
  // place label on the side away from the measured points
  const side = o >= 0 ? n : mulv(n, -1);
  const tw = advanceEm(text) * size, th = (metrics.ascent + metrics.descent) * size;
  const pad = s.boxed ? size * 0.35 : 0;
  const mid = mulv(add(a, b), 0.5);
  const centre = add(mid, mulv(side, th / 2 + pad + 0.6));
  const ux = norm(v(Math.cos(angle * Math.PI / 180), Math.sin(angle * Math.PI / 180)));
  const uy = perp(ux); // down direction of text
  void up;
  const hw = tw / 2 + pad, hh = th / 2 + pad;
  const labelCorners = [
    add(centre, add(mulv(ux, -hw), mulv(uy, -hh))), add(centre, add(mulv(ux, hw), mulv(uy, -hh))),
    add(centre, add(mulv(ux, hw), mulv(uy, hh))), add(centre, add(mulv(ux, -hw), mulv(uy, hh))),
  ];
  const labelBox: SubPath | null = s.boxed ? { nodes: labelCorners.map((p) => node(p.x, p.y)), closed: true } : null;
  // baseline origin of text (left)
  const baselineY = -th / 2 + metrics.ascent * size;
  const origin = add(centre, add(mulv(ux, -tw / 2), mulv(uy, baselineY)));
  return { lines, arrows, labelBox, labelCorners, label: { text, size, angle, origin, centre, w: tw, h: th } };
}

// ---------------- transforms ----------------

/** Apply an affine matrix. Returns the (possibly replaced) shape. */
export function applyMatrix(s: Shape, A: Mat, opts: { scaleStroke?: boolean } = {}): Shape {
  const k = Math.sqrt(Math.abs(det(A)));
  if (opts.scaleStroke && Math.abs(k - 1) > 1e-9) {
    s.style.strokeWidth *= k; s.style.dash = s.style.dash.map((x) => x * k);
  }
  switch (s.type) {
    case 'path':
      s.subpaths = transformSubpaths(s.subpaths, A); return s;
    case 'group':
      s.children = s.children.map((c) => applyMatrix(c, A, opts)); return s;
    case 'dim': {
      const p1 = apply(A, v(s.x1, s.y1)), p2 = apply(A, v(s.x2, s.y2));
      s.x1 = p1.x; s.y1 = p1.y; s.x2 = p2.x; s.y2 = p2.y;
      s.offset *= Math.sign(det(A)) || 1;
      return s;
    }
    default: {
      const M = mul(A, boxMatrix(s));
      const lin: Mat = [M[0], M[1], M[2], M[3], 0, 0];
      const { rot, sx, sy, shear } = decompose(lin);
      const c = apply(A, v(s.x + s.w / 2, s.y + s.h / 2));
      if (Math.abs(shear) > 1e-6 && s.type !== 'text') {
        const p = toPath(s);
        return applyMatrix(p, A, { scaleStroke: false });
      }
      if (s.type === 'text') {
        // text keeps its glyph shapes: only size and rotation follow the transform
        s.fontSize = Math.max(0.5, s.fontSize * Math.abs(sy));
        s.rot = normAngle(rot); s.flip = false;
        syncTextBoxCentered(s, c);
        return s;
      }
      s.w = Math.max(1e-6, s.w * sx); s.h = Math.max(1e-6, s.h * Math.abs(sy));
      s.rot = normAngle(rot); s.flip = sy < 0;
      s.x = c.x - s.w / 2; s.y = c.y - s.h / 2;
      return s;
    }
  }
}

function syncTextBoxCentered(s: TextShape, c: Vec) {
  syncTextBox(s);
  s.x = c.x - s.w / 2; s.y = c.y - s.h / 2;
}

export const normAngle = (a: number) => { let r = ((a % 360) + 540) % 360 - 180; if (Math.abs(r + 180) < 1e-9) r = 180; return Math.abs(r) < 1e-9 ? 0 : r; };

/** Convert a shape to an editable path (groups convert children). */
export function toPath(s: Shape): Shape {
  switch (s.type) {
    case 'path': return s;
    case 'group': return { ...s, children: s.children.map(toPath) };
    case 'text': {
      const subs = textToSubpaths(s);
      return {
        id: s.id, name: s.name, type: 'path', subpaths: subs,
        style: { ...s.style, fill: s.style.fill ?? '#000000', stroke: null, fillRule: 'nonzero' },
      };
    }
    case 'dim': {
      const g = dimGeometry(s);
      const children: Shape[] = [
        { id: uid(), type: 'path', subpaths: g.lines, style: { ...s.style, fill: null } },
        { id: uid(), type: 'path', subpaths: g.arrows, style: { ...s.style, fill: s.style.stroke, stroke: null } },
      ];
      return { id: s.id, name: s.name, type: 'group', style: defaultStyle(), children };
    }
    case 'image': return s;
    default:
      return { id: s.id, name: s.name, type: 'path', subpaths: outline(s), style: { ...s.style } } as PathShape;
  }
}

// ---------------- constructors ----------------

export function makeRect(x: number, y: number, w: number, h: number, style = defaultStyle()): RectShape {
  return { id: uid(), type: 'rect', x, y, w, h, rot: 0, radii: [0, 0, 0, 0], corner: 'round', style };
}
export function makeEllipse(x: number, y: number, w: number, h: number, style = defaultStyle()): EllipseShape {
  return { id: uid(), type: 'ellipse', x, y, w, h, rot: 0, style };
}
export function makePolygon(x: number, y: number, w: number, h: number, sides = 6, style = defaultStyle()): PolygonShape {
  return { id: uid(), type: 'polygon', x, y, w, h, rot: 0, sides, style };
}
export function makeStar(x: number, y: number, w: number, h: number, points = 5, inner = 0.5, style = defaultStyle()): StarShape {
  return { id: uid(), type: 'star', x, y, w, h, rot: 0, points, inner, style };
}
export function makeText(x: number, y: number, text: string, fontSize = 10, style = defaultStyle({ fill: '#000000', stroke: null })): TextShape {
  const t: TextShape = { id: uid(), type: 'text', x, y, w: 1, h: 1, rot: 0, text, fontSize, align: 'left', lineHeight: 1.2, style };
  syncTextBox(t);
  return t;
}
export function makePath(subpaths: SubPath[], style = defaultStyle()): PathShape {
  return { id: uid(), type: 'path', subpaths, style };
}
export function makeLine(a: Vec, b: Vec, style = defaultStyle()): PathShape {
  return makePath([{ nodes: [node(a.x, a.y), node(b.x, b.y)], closed: false }], style);
}
export function makeDim(a: Vec, b: Vec, offset = 6, style = defaultStyle({ strokeWidth: 0.15 })): DimShape {
  return { id: uid(), type: 'dim', x1: a.x, y1: a.y, x2: b.x, y2: b.y, offset, text: '', fontSize: 8, precision: 1, boxed: false, style };
}
export function makeGroup(children: Shape[]): GroupShape {
  return { id: uid(), type: 'group', children, style: defaultStyle() };
}

/** Deep clone with fresh ids */
export function cloneShape<T extends Shape>(s: T): T {
  const c = structuredClone(s) as T;
  const re = (x: Shape) => { x.id = uid(); if (x.type === 'group') x.children.forEach(re); };
  re(c);
  return c;
}

export function shapeTypeLabel(s: Shape): string {
  const map: Record<string, string> = {
    rect: '矩形', ellipse: '楕円', polygon: '多角形', star: '星形', text: 'テキスト', image: '画像',
    path: 'パス', dim: '寸法線', group: 'グループ',
  };
  return map[s.type] || s.type;
}

export function eachShape(list: Shape[], cb: (s: Shape, parent: Shape[]) => void) {
  for (const s of list) { cb(s, list); if (s.type === 'group') eachShape(s.children, cb); }
}

export type { GroupShape };
