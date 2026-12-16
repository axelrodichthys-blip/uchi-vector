// Bridge between the document model and paper.js (used for boolean operations, knife and simplify).
import paper from 'paper/dist/paper-core';
import type { PathNode, SubPath } from '../model/types';

let ready = false;
function ensure() {
  if (ready) return;
  paper.setup(new paper.Size(1, 1));
  ready = true;
}

export function toPaper(subs: SubPath[]): paper.PathItem {
  ensure();
  const paths = subs.filter((sp) => sp.nodes.length > 0).map((sp) => {
    const p = new paper.Path({ insert: false });
    for (const n of sp.nodes) {
      p.add(new paper.Segment(new paper.Point(n.x, n.y), new paper.Point(n.ix - n.x, n.iy - n.y), new paper.Point(n.ox - n.x, n.oy - n.y)));
    }
    p.closed = sp.closed;
    return p;
  });
  if (paths.length === 1) return paths[0];
  const cp = new paper.CompoundPath({ insert: false });
  cp.addChildren(paths);
  return cp;
}

export function fromPaper(item: paper.Item | null): SubPath[] {
  if (!item) return [];
  const paths: paper.Path[] = item instanceof paper.CompoundPath ? (item.children as paper.Path[]) : item instanceof paper.Path ? [item] : [];
  return paths.filter((p) => p.segments.length > 0).map((p) => ({
    closed: p.closed,
    nodes: p.segments.map((s): PathNode => {
      const x = s.point.x, y = s.point.y;
      const smooth = !s.handleIn.isZero() && !s.handleOut.isZero() && Math.abs(s.handleIn.normalize().dot(s.handleOut.normalize()) + 1) < 1e-3;
      return { x, y, ix: x + s.handleIn.x, iy: y + s.handleIn.y, ox: x + s.handleOut.x, oy: y + s.handleOut.y, mode: smooth ? 'smooth' : 'corner' };
    }),
  }));
}

export type BoolOp = 'unite' | 'subtract' | 'intersect' | 'exclude';

/** Combine outlines bottom-to-top with the given operation. */
export function booleanOp(op: BoolOp, outlines: SubPath[][]): SubPath[] {
  ensure();
  if (!outlines.length) return [];
  let acc = toPaper(closeAll(outlines[0]));
  for (let i = 1; i < outlines.length; i++) {
    const next = toPaper(closeAll(outlines[i]));
    acc = (acc as any)[op](next, { insert: false });
  }
  return fromPaper(acc);
}
const closeAll = (subs: SubPath[]) => subs.map((s) => ({ ...s, closed: true }));

/** Smooth a polyline (freehand) into bezier curves. */
export function simplifyPoints(pts: { x: number; y: number }[], tolerance: number, closed = false): SubPath {
  ensure();
  const p = new paper.Path({ insert: false, segments: pts.map((q) => [q.x, q.y]) });
  p.closed = closed;
  if (pts.length > 2) p.simplify(tolerance);
  return fromPaper(p)[0] ?? { nodes: [], closed };
}

/** Simplify an existing path (removes redundant nodes). */
export function simplifySubpaths(subs: SubPath[], tolerance: number): SubPath[] {
  ensure();
  return subs.map((sp) => {
    const p = toPaper([sp]) as paper.Path;
    p.flatten(Math.max(tolerance / 4, 0.01));
    p.simplify(tolerance);
    return fromPaper(p)[0];
  }).filter(Boolean);
}

/**
 * Cut subpaths with a straight knife line from a to b.
 * Closed subpaths crossed by the knife are split into closed pieces; open ones are split into open pieces.
 * Returns null if nothing was cut.
 */
export function knifeCut(subs: SubPath[], a: { x: number; y: number }, b: { x: number; y: number }): SubPath[][] | null {
  ensure();
  const knife = new paper.Path.Line({ from: [a.x, a.y], to: [b.x, b.y], insert: false });
  let pieces: paper.Path[] = [];
  let cut = false;
  for (const sp of subs) {
    const p = toPaper([sp]) as paper.Path;
    const res = cutPath(p, knife);
    if (res.length > 1) cut = true;
    pieces.push(...res);
  }
  if (!cut) return null;
  // closed pieces become separate shapes; holes inside them are not tracked (rare for patterns)
  pieces = pieces.filter((p) => p.segments.length > 1);
  return pieces.map((p) => fromPaper(p));
}

function cutPath(p: paper.Path, knife: paper.Path): paper.Path[] {
  const xs = p.getIntersections(knife).map((loc) => loc.point);
  if (!xs.length) return [p];
  if (!p.closed) {
    let parts: paper.Path[] = [p];
    for (const pt of xs) {
      const next: paper.Path[] = [];
      for (const part of parts) {
        const loc = part.getNearestLocation(pt);
        if (loc && loc.point.getDistance(pt) < 1e-6 && loc.offset > 1e-6 && loc.offset < part.length - 1e-6) {
          const rest = part.splitAt(loc);
          next.push(part); if (rest) next.push(rest);
        } else next.push(part);
      }
      parts = next;
    }
    return parts;
  }
  if (xs.length < 2) return [p];
  // sort along the knife and cut pairwise
  const kd = knife.lastSegment.point.subtract(knife.firstSegment.point);
  xs.sort((m, n) => m.subtract(knife.firstSegment.point).dot(kd) - n.subtract(knife.firstSegment.point).dot(kd));
  let pieces: paper.Path[] = [p];
  for (let i = 0; i + 1 < xs.length; i += 2) {
    const A = xs[i], B = xs[i + 1];
    const mid = A.add(B).divide(2);
    const next: paper.Path[] = [];
    for (const piece of pieces) {
      // only cut the piece that contains this chord
      const la = piece.getNearestLocation(A), lb = piece.getNearestLocation(B);
      if (!la || !lb || la.point.getDistance(A) > 1e-5 || lb.point.getDistance(B) > 1e-5 || !piece.contains(mid)) { next.push(piece); continue; }
      const open = piece.clone({ insert: false }) as paper.Path;
      open.splitAt(open.getNearestLocation(A)); // opens the closed path at A
      const lB = open.getNearestLocation(B);
      const second = open.splitAt(lB);
      if (!second) { next.push(piece); continue; }
      open.closed = true; second.closed = true;
      next.push(open, second);
    }
    pieces = next;
  }
  return pieces;
}

export function pathArea(subs: SubPath[]): number {
  ensure();
  const p = toPaper(subs.map((s) => ({ ...s, closed: true })));
  return Math.abs((p as any).area as number);
}
