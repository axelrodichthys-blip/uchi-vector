// Leather-craft helpers: stitch lines and stitch holes (菱目 / 丸穴) along an inset path.
import { add, dist, mulv, norm, perp, rad, sub, type Vec } from '../model/geom';
import { defaultStyle, flatten, KAPPA, makePath, node, outline, toPath } from '../model/shapes';
import type { PathNode, Shape, Style, SubPath } from '../model/types';
import { offsetClosed, offsetOpen } from './offset';

export type HoleKind = 'none' | 'round' | 'slit' | 'dot';

export interface StitchOptions {
  distance: number;      // inset from the edge (mm); for open paths: side distance
  flipSide: boolean;     // open paths: other side; closed: outside instead of inside
  pitch: number;         // stitch spacing (mm)
  line: boolean;         // also create the stitch guide line
  dashed: boolean;       // guide line dashed with the pitch
  holes: HoleKind;
  holeSize: number;      // round hole diameter / slit length (mm)
  slitAngle: number;     // diamond chisel angle relative to stitch direction (deg)
  alignCorners: boolean; // put a hole exactly on every corner
  cornerAngle: number;   // minimum turning angle treated as a corner (deg)
}

export const defaultStitch = (): StitchOptions => ({
  distance: 3, flipSide: false, pitch: 4, line: true, dashed: true, holes: 'slit', holeSize: 1.2,
  slitAngle: 60, alignCorners: true, cornerAngle: 30,
});

interface Station { p: Vec; t: Vec }

/** Evenly distribute stations along a polyline; when alignCorners, every corner gets a station. */
export function stations(pts: Vec[], closed: boolean, pitch: number, alignCorners: boolean, cornerAngle: number): Station[] {
  if (pts.length < 2 || pitch <= 0) return [];
  const P = closed ? [...pts, pts[0]] : pts.slice();
  // cumulative lengths
  const cum = [0];
  for (let i = 1; i < P.length; i++) cum.push(cum[i - 1] + dist(P[i - 1], P[i]));
  const total = cum[cum.length - 1];
  if (total < 1e-6) return [];
  // split positions (corners)
  let breaks: number[] = [];
  if (alignCorners) {
    const n = pts.length;
    for (let i = 0; i < n; i++) {
      if (!closed && (i === 0 || i === n - 1)) continue;
      const prev = pts[(i - 1 + n) % n], cur = pts[i], next = pts[(i + 1) % n];
      const a = norm(sub(cur, prev)), b = norm(sub(next, cur));
      const ang = Math.acos(Math.max(-1, Math.min(1, a.x * b.x + a.y * b.y))) * 180 / Math.PI;
      if (ang >= cornerAngle) breaks.push(cum[i]);
    }
  }
  breaks = breaks.sort((x, y) => x - y);
  const marks: number[] = [];
  if (closed) {
    if (!breaks.length) {
      const n = Math.max(3, Math.round(total / pitch));
      for (let i = 0; i < n; i++) marks.push((i * total) / n);
    } else {
      for (let k = 0; k < breaks.length; k++) {
        const s = breaks[k], e = k + 1 < breaks.length ? breaks[k + 1] : breaks[0] + total;
        const n = Math.max(1, Math.round((e - s) / pitch));
        for (let i = 0; i < n; i++) marks.push((s + (i * (e - s)) / n) % total);
      }
    }
  } else {
    const bounds = [0, ...breaks, total];
    for (let k = 0; k < bounds.length - 1; k++) {
      const s = bounds[k], e = bounds[k + 1];
      const n = Math.max(1, Math.round((e - s) / pitch));
      for (let i = 0; i < n; i++) marks.push(s + (i * (e - s)) / n);
    }
    marks.push(total);
  }
  marks.sort((x, y) => x - y);
  const out: Station[] = [];
  let seg = 1;
  for (const m of marks) {
    while (seg < cum.length - 1 && cum[seg] < m - 1e-9) seg++;
    const a = P[seg - 1], b = P[seg];
    const L = cum[seg] - cum[seg - 1];
    const t = L < 1e-12 ? 0 : (m - cum[seg - 1]) / L;
    out.push({ p: add(a, mulv(sub(b, a), t)), t: norm(sub(b, a)) });
  }
  return out;
}

function circle(c: Vec, r: number): SubPath {
  const k = r * KAPPA;
  const mk = (x: number, y: number, ix: number, iy: number, ox: number, oy: number): PathNode => ({ x, y, ix, iy, ox, oy, mode: 'mirror' });
  return {
    closed: true,
    nodes: [
      mk(c.x, c.y - r, c.x - k, c.y - r, c.x + k, c.y - r),
      mk(c.x + r, c.y, c.x + r, c.y - k, c.x + r, c.y + k),
      mk(c.x, c.y + r, c.x + k, c.y + r, c.x - k, c.y + r),
      mk(c.x - r, c.y, c.x - r, c.y + k, c.x - r, c.y - k),
    ],
  };
}

/** Build the stitch guide path for a shape. */
export function stitchPath(src: Shape, o: StitchOptions): SubPath[] {
  const subs = outline(src.type === 'text' ? toPath(src) : src);
  const closed = subs.filter((s) => s.closed), open = subs.filter((s) => !s.closed);
  const out: SubPath[] = [];
  if (closed.length) out.push(...offsetClosed(closed, o.flipSide ? o.distance : -o.distance, 'round'));
  if (open.length) out.push(...offsetOpen(open, o.flipSide ? -o.distance : o.distance));
  return out;
}

export interface StitchResult { shapes: Shape[]; count: number; actualPitch: number[] }

export function makeStitches(src: Shape, o: StitchOptions, lineStyle?: Partial<Style>): StitchResult {
  const guide = stitchPath(src, o);
  const shapes: Shape[] = [];
  let count = 0;
  const pitches: number[] = [];
  if (!guide.length) return { shapes, count, actualPitch: pitches };
  if (o.line) {
    const st = defaultStyle({ strokeWidth: 0.5 * 25.4 / 72, dash: o.dashed ? [o.pitch * 0.6, o.pitch * 0.4] : [], ...lineStyle });
    const p = makePath(guide, st); p.name = 'ステッチライン'; shapes.push(p);
  }
  if (o.holes !== 'none') {
    const holeSubs: SubPath[] = [];
    for (const poly of flatten(guide, 0.005)) {
      const st = stations(poly.pts, poly.closed, o.pitch, o.alignCorners, o.cornerAngle);
      count += st.length;
      for (let i = 1; i < st.length; i++) pitches.push(dist(st[i - 1].p, st[i].p));
      for (const s of st) {
        if (o.holes === 'round') holeSubs.push(circle(s.p, o.holeSize / 2));
        else if (o.holes === 'dot') holeSubs.push(circle(s.p, Math.max(0.15, o.holeSize / 4)));
        else {
          // slanted slit like a diamond chisel mark
          const a = rad(o.slitAngle);
          const dir = add(mulv(s.t, Math.cos(a)), mulv(perp(s.t), Math.sin(a)));
          const h = mulv(dir, o.holeSize / 2);
          const p1 = sub(s.p, h), p2 = add(s.p, h);
          holeSubs.push({ nodes: [node(p1.x, p1.y), node(p2.x, p2.y)], closed: false });
        }
      }
    }
    const style = o.holes === 'dot'
      ? defaultStyle({ fill: '#000000', stroke: null })
      : defaultStyle({ strokeWidth: o.holes === 'slit' ? 0.3 : 0.15, cap: 'round' });
    const h = makePath(holeSubs, style);
    h.name = o.holes === 'slit' ? '菱目' : '穴';
    shapes.push(h);
  }
  return { shapes, count, actualPitch: pitches };
}
