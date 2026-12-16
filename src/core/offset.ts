// Path offsetting (used for stitch lines and "offset path").
// Closed outlines are offset with Clipper (robust polygon offsetting); open paths get a one-sided parallel line.
import ClipperLib from 'clipper-lib';
import { add, cross, dist, distToLine, mulv, norm, perp, sub, type Vec } from '../model/geom';
import { flatten, node, type Poly } from '../model/shapes';
import type { SubPath } from '../model/types';

const SCALE = 10000; // 0.1 µm resolution

export type JoinKind = 'round' | 'miter' | 'square';

/** Ramer-Douglas-Peucker simplification (keeps endpoints). */
export function rdp(pts: Vec[], tol: number): Vec[] {
  if (pts.length < 3) return pts.slice();
  const keep = new Uint8Array(pts.length); keep[0] = keep[pts.length - 1] = 1;
  const stack: [number, number][] = [[0, pts.length - 1]];
  while (stack.length) {
    const [s, e] = stack.pop()!;
    let md = -1, mi = -1;
    for (let i = s + 1; i < e; i++) { const d = distToLine(pts[i], pts[s], pts[e]); if (d > md) { md = d; mi = i; } }
    if (md > tol && mi > 0) { keep[mi] = 1; stack.push([s, mi], [mi, e]); }
  }
  return pts.filter((_, i) => keep[i]);
}

function polyToSub(pts: Vec[], closed: boolean): SubPath {
  return { nodes: pts.map((p) => node(p.x, p.y)), closed };
}

/**
 * Offset closed outlines. Positive distance grows the shape, negative shrinks it (= inside, e.g. stitch line).
 */
export function offsetClosed(subs: SubPath[], distance: number, join: JoinKind = 'round', tol = 0.005): SubPath[] {
  const polys = flatten(subs.map((s) => ({ ...s, closed: true })), tol / 2)
    .filter((p) => p.pts.length > 2)
    .map((p) => p.pts.map((q) => ({ X: Math.round(q.x * SCALE), Y: Math.round(q.y * SCALE) })));
  if (!polys.length) return [];
  const cleaned = ClipperLib.Clipper.SimplifyPolygons(polys, ClipperLib.PolyFillType.pftEvenOdd);
  const co = new ClipperLib.ClipperOffset(4, tol * SCALE * 0.25);
  const jt = join === 'round' ? ClipperLib.JoinType.jtRound : join === 'miter' ? ClipperLib.JoinType.jtMiter : ClipperLib.JoinType.jtSquare;
  co.AddPaths(cleaned, jt, ClipperLib.EndType.etClosedPolygon);
  const out: { X: number; Y: number }[][] = [];
  co.Execute(out, distance * SCALE);
  return out
    .map((path) => path.map((p) => ({ x: p.X / SCALE, y: p.Y / SCALE })))
    .map((pts) => rdp([...pts, pts[0]], tol).slice(0, -1))
    .filter((pts) => pts.length > 2)
    .map((pts) => polyToSub(orientLike(pts), true));
}

// keep a consistent clockwise orientation (in y-down screen space) for predictable stitch start
function orientLike(pts: Vec[]): Vec[] {
  let a = 0;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) a += (pts[j].x * pts[i].y - pts[i].x * pts[j].y);
  return a < 0 ? pts.slice().reverse() : pts;
}

/** One-sided parallel offset of an open polyline. Positive = left of travel direction (y-down: visually right-hand normal flipped). */
export function offsetOpenPoly(pts: Vec[], d: number, miterLimit = 4): Vec[] {
  const p = pts.filter((q, i) => i === 0 || dist(q, pts[i - 1]) > 1e-9);
  if (p.length < 2) return p;
  const out: Vec[] = [];
  const normals: Vec[] = [];
  for (let i = 0; i < p.length - 1; i++) normals.push(perp(norm(sub(p[i + 1], p[i]))));
  out.push(add(p[0], mulv(normals[0], d)));
  for (let i = 1; i < p.length - 1; i++) {
    const n0 = normals[i - 1], n1 = normals[i];
    const bis = norm(add(n0, n1));
    const cosHalf = Math.max(1e-6, bis.x * n0.x + bis.y * n0.y);
    const m = 1 / cosHalf;
    const turn = cross(sub(p[i], p[i - 1]), sub(p[i + 1], p[i]));
    const outer = (turn > 0) === (d < 0);
    if (outer && m > miterLimit) {
      out.push(add(p[i], mulv(n0, d)), add(p[i], mulv(n1, d)));
    } else out.push(add(p[i], mulv(bis, d * m)));
  }
  out.push(add(p[p.length - 1], mulv(normals[normals.length - 1], d)));
  return out;
}

export function offsetOpen(subs: SubPath[], distance: number, tol = 0.005): SubPath[] {
  return flatten(subs, tol / 2).filter((p) => p.pts.length > 1)
    .map((p) => polyToSub(rdp(offsetOpenPoly(p.pts, distance), tol), false));
}

/** Offset whatever the subpaths are: closed ones as areas, open ones one-sided. */
export function offsetSubpaths(subs: SubPath[], distance: number, join: JoinKind = 'round'): SubPath[] {
  const closed = subs.filter((s) => s.closed), open = subs.filter((s) => !s.closed);
  return [...(closed.length ? offsetClosed(closed, distance, join) : []), ...(open.length ? offsetOpen(open, distance) : [])];
}

export type { Poly };
