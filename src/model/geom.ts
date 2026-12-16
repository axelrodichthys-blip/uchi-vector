// 2D geometry primitives. World units are millimetres, y axis points down.

export interface Vec { x: number; y: number }
/** Affine matrix [a, b, c, d, e, f]: x' = a*x + c*y + e, y' = b*x + d*y + f */
export type Mat = [number, number, number, number, number, number];

export const IDENTITY: Mat = [1, 0, 0, 1, 0, 0];
export const EPS = 1e-9;

export const v = (x: number, y: number): Vec => ({ x, y });
export const add = (a: Vec, b: Vec): Vec => ({ x: a.x + b.x, y: a.y + b.y });
export const sub = (a: Vec, b: Vec): Vec => ({ x: a.x - b.x, y: a.y - b.y });
export const mulv = (a: Vec, s: number): Vec => ({ x: a.x * s, y: a.y * s });
export const dot = (a: Vec, b: Vec) => a.x * b.x + a.y * b.y;
export const cross = (a: Vec, b: Vec) => a.x * b.y - a.y * b.x;
export const len = (a: Vec) => Math.hypot(a.x, a.y);
export const dist = (a: Vec, b: Vec) => Math.hypot(a.x - b.x, a.y - b.y);
export const lerp = (a: Vec, b: Vec, t: number): Vec => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
export const norm = (a: Vec): Vec => { const l = len(a); return l < EPS ? { x: 0, y: 0 } : { x: a.x / l, y: a.y / l }; };
export const perp = (a: Vec): Vec => ({ x: -a.y, y: a.x });
export const eq = (a: Vec, b: Vec, e = 1e-7) => Math.abs(a.x - b.x) < e && Math.abs(a.y - b.y) < e;
export const deg = (r: number) => (r * 180) / Math.PI;
export const rad = (d: number) => (d * Math.PI) / 180;

export function mul(A: Mat, B: Mat): Mat {
  // A·B (B applied first)
  return [
    A[0] * B[0] + A[2] * B[1],
    A[1] * B[0] + A[3] * B[1],
    A[0] * B[2] + A[2] * B[3],
    A[1] * B[2] + A[3] * B[3],
    A[0] * B[4] + A[2] * B[5] + A[4],
    A[1] * B[4] + A[3] * B[5] + A[5],
  ];
}
export function apply(M: Mat, p: Vec): Vec {
  return { x: M[0] * p.x + M[2] * p.y + M[4], y: M[1] * p.x + M[3] * p.y + M[5] };
}
export function applyLinear(M: Mat, p: Vec): Vec {
  return { x: M[0] * p.x + M[2] * p.y, y: M[1] * p.x + M[3] * p.y };
}
export function inv(M: Mat): Mat {
  const det = M[0] * M[3] - M[1] * M[2];
  if (Math.abs(det) < 1e-15) return [...IDENTITY] as Mat;
  const a = M[3] / det, b = -M[1] / det, c = -M[2] / det, d = M[0] / det;
  return [a, b, c, d, -(a * M[4] + c * M[5]), -(b * M[4] + d * M[5])];
}
export const translate = (tx: number, ty: number): Mat => [1, 0, 0, 1, tx, ty];
export function rotate(degrees: number, cx = 0, cy = 0): Mat {
  const r = rad(degrees), c = Math.cos(r), s = Math.sin(r);
  return mul(translate(cx, cy), mul([c, s, -s, c, 0, 0], translate(-cx, -cy)));
}
export function scale(sx: number, sy: number, cx = 0, cy = 0): Mat {
  return mul(translate(cx, cy), mul([sx, 0, 0, sy, 0, 0], translate(-cx, -cy)));
}
export const det = (M: Mat) => M[0] * M[3] - M[1] * M[2];

/** Decompose linear part into rotate(rot) · scale(sx, sy) · shearX(k). sx > 0 always. */
export function decompose(M: Mat) {
  const [a, b, c, d] = M;
  const sx = Math.hypot(a, b);
  const rot = deg(Math.atan2(b, a));
  const D = a * d - b * c;
  const sy = sx < EPS ? 0 : D / sx;
  const shear = sx < EPS ? 0 : (a * c + b * d) / (sx * sx);
  return { tx: M[4], ty: M[5], rot, sx, sy, shear };
}

export interface Box { x: number; y: number; w: number; h: number }
export const emptyBox = (): Box => ({ x: Infinity, y: Infinity, w: -Infinity, h: -Infinity });
export function boxFromPoints(pts: Vec[]): Box | null {
  if (!pts.length) return null;
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const p of pts) { if (p.x < x0) x0 = p.x; if (p.y < y0) y0 = p.y; if (p.x > x1) x1 = p.x; if (p.y > y1) y1 = p.y; }
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}
export function unionBox(a: Box | null, b: Box | null): Box | null {
  if (!a) return b; if (!b) return a;
  const x0 = Math.min(a.x, b.x), y0 = Math.min(a.y, b.y);
  const x1 = Math.max(a.x + a.w, b.x + b.w), y1 = Math.max(a.y + a.h, b.y + b.h);
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}
export const boxCenter = (b: Box): Vec => ({ x: b.x + b.w / 2, y: b.y + b.h / 2 });
export const boxContains = (outer: Box, inner: Box) =>
  inner.x >= outer.x - 1e-9 && inner.y >= outer.y - 1e-9 && inner.x + inner.w <= outer.x + outer.w + 1e-9 && inner.y + inner.h <= outer.y + outer.h + 1e-9;
export const boxIntersects = (a: Box, b: Box) => a.x <= b.x + b.w && b.x <= a.x + a.w && a.y <= b.y + b.h && b.y <= a.y + a.h;
export function boxCorners(b: Box): Vec[] { return [v(b.x, b.y), v(b.x + b.w, b.y), v(b.x + b.w, b.y + b.h), v(b.x, b.y + b.h)]; }

// ---------- cubic bezier helpers ----------
export function bezPoint(p0: Vec, p1: Vec, p2: Vec, p3: Vec, t: number): Vec {
  const mt = 1 - t;
  const a = mt * mt * mt, b = 3 * mt * mt * t, c = 3 * mt * t * t, d = t * t * t;
  return { x: a * p0.x + b * p1.x + c * p2.x + d * p3.x, y: a * p0.y + b * p1.y + c * p2.y + d * p3.y };
}
export function bezDeriv(p0: Vec, p1: Vec, p2: Vec, p3: Vec, t: number): Vec {
  const mt = 1 - t;
  return {
    x: 3 * mt * mt * (p1.x - p0.x) + 6 * mt * t * (p2.x - p1.x) + 3 * t * t * (p3.x - p2.x),
    y: 3 * mt * mt * (p1.y - p0.y) + 6 * mt * t * (p2.y - p1.y) + 3 * t * t * (p3.y - p2.y),
  };
}
/** Split cubic at t, returns [left, right] control points */
export function bezSplit(p0: Vec, p1: Vec, p2: Vec, p3: Vec, t: number): [Vec[], Vec[]] {
  const a = lerp(p0, p1, t), b = lerp(p1, p2, t), c = lerp(p2, p3, t);
  const d = lerp(a, b, t), e = lerp(b, c, t), f = lerp(d, e, t);
  return [[p0, a, d, f], [f, e, c, p3]];
}
function quadRoots(a: number, b: number, c: number): number[] {
  if (Math.abs(a) < 1e-12) { if (Math.abs(b) < 1e-12) return []; return [-c / b]; }
  const D = b * b - 4 * a * c; if (D < 0) return [];
  const s = Math.sqrt(D); return [(-b + s) / (2 * a), (-b - s) / (2 * a)];
}
/** Exact bounding box of cubic */
export function bezBounds(p0: Vec, p1: Vec, p2: Vec, p3: Vec): Box {
  const pts = [p0, p3];
  for (const k of ['x', 'y'] as const) {
    const a = -p0[k] + 3 * p1[k] - 3 * p2[k] + p3[k];
    const b = 2 * (p0[k] - 2 * p1[k] + p2[k]);
    const c = p1[k] - p0[k];
    for (const t of quadRoots(3 * a, 3 * b, 3 * c)) if (t > 0 && t < 1) pts.push(bezPoint(p0, p1, p2, p3, t));
  }
  return boxFromPoints(pts)!;
}
/** Adaptive flatten of cubic; pushes points (excluding p0) into out */
export function bezFlatten(p0: Vec, p1: Vec, p2: Vec, p3: Vec, tol: number, out: Vec[], depth = 0) {
  // flatness: distance of control points from chord
  const d1 = distToLine(p1, p0, p3), d2 = distToLine(p2, p0, p3);
  if (depth > 16 || Math.max(d1, d2) <= tol) { out.push(p3); return; }
  const [l, r] = bezSplit(p0, p1, p2, p3, 0.5);
  bezFlatten(l[0], l[1], l[2], l[3], tol, out, depth + 1);
  bezFlatten(r[0], r[1], r[2], r[3], tol, out, depth + 1);
}
export function distToLine(p: Vec, a: Vec, b: Vec): number {
  const ab = sub(b, a); const l = len(ab);
  if (l < EPS) return dist(p, a);
  return Math.abs(cross(ab, sub(p, a))) / l;
}
export function distToSegment(p: Vec, a: Vec, b: Vec): number {
  return dist(p, closestOnSegment(p, a, b).p);
}
export function closestOnSegment(p: Vec, a: Vec, b: Vec): { p: Vec; t: number } {
  const ab = sub(b, a); const l2 = dot(ab, ab);
  if (l2 < EPS) return { p: a, t: 0 };
  let t = dot(sub(p, a), ab) / l2; t = Math.max(0, Math.min(1, t));
  return { p: add(a, mulv(ab, t)), t };
}
export function pointInPolygon(p: Vec, poly: Vec[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i], b = poly[j];
    if ((a.y > p.y) !== (b.y > p.y) && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) inside = !inside;
  }
  return inside;
}
export function polygonArea(poly: Vec[]): number {
  let s = 0;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) s += (poly[j].x * poly[i].y - poly[i].x * poly[j].y);
  return s / 2;
}
/** Segment intersection, returns t on ab and u on cd */
export function segIntersect(a: Vec, b: Vec, c: Vec, d: Vec): { t: number; u: number; p: Vec } | null {
  const r = sub(b, a), s = sub(d, c);
  const den = cross(r, s);
  if (Math.abs(den) < 1e-12) return null;
  const t = cross(sub(c, a), s) / den, u = cross(sub(c, a), r) / den;
  if (t < -1e-9 || t > 1 + 1e-9 || u < -1e-9 || u > 1 + 1e-9) return null;
  return { t, u, p: add(a, mulv(r, t)) };
}
export const round = (n: number, digits = 3) => { const f = 10 ** digits; return Math.round(n * f) / f; };
