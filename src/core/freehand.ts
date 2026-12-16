// Freehand drawing with hand-shake stabilisation (手ブレ補正), 0 = off … 100 = strongest.
// While drawing, the line trails the pointer like a pen pulled on a short string, which irons out
// shakes; on release the stroke is averaged once more and fitted with as few bezier nodes as possible.
import type { SubPath } from '../model/types';
import { simplifyPoints } from './paperbridge';

type Pt = { x: number; y: number };

export const FREEHAND_SMOOTH_DEFAULT = 40;

/** How far each new pointer sample pulls the pen (1 = all the way, i.e. no stabilisation). */
export function followFactor(smooth: number) {
  const s = Math.max(0, Math.min(100, smooth)) / 100;
  return 1 - 0.92 * Math.pow(s, 0.8);
}

/**
 * The stabilised pen track for raw pointer samples. With `finish`, the pen then catches up
 * with the last sample, so the stroke still ends where the pointer was released.
 */
export function stabilize(raw: Pt[], smooth: number, finish = false): Pt[] {
  const k = followFactor(smooth);
  if (raw.length < 2 || k >= 1) return raw.slice();
  const out: Pt[] = [raw[0]];
  let x = raw[0].x, y = raw[0].y;
  for (let i = 1; i < raw.length; i++) {
    x += (raw[i].x - x) * k; y += (raw[i].y - y) * k;
    out.push({ x, y });
  }
  if (finish && k < 1) {
    const end = raw[raw.length - 1];
    for (let i = 0; i < 40 && Math.hypot(end.x - x, end.y - y) > 1e-6; i++) {
      x += (end.x - x) * Math.max(k, 0.3); y += (end.y - y) * Math.max(k, 0.3);
      out.push({ x, y });
    }
    out.push(end);
  }
  return out;
}

/** Curve-fit tolerance in screen pixels for a smoothing amount of 0–100. */
export function fitTolerancePx(smooth: number) {
  const s = Math.max(0, Math.min(100, smooth)) / 100;
  return 0.5 + 10 * s * s;
}

/** Radius (screen pixels) over which hand jitter is averaged out before fitting. */
export function jitterRadiusPx(smooth: number) {
  const s = Math.max(0, Math.min(100, smooth)) / 100;
  return 12 * s * s;
}

/**
 * Average each point with its neighbours within `radius` (measured along the stroke),
 * weighting closer points more. The first and last points stay where they are.
 */
export function smoothStroke(pts: Pt[], radius: number): Pt[] {
  if (radius <= 0 || pts.length < 3) return pts.slice();
  const len = [0];
  for (let i = 1; i < pts.length; i++) len.push(len[i - 1] + Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y));
  const total = len[len.length - 1];
  const out: Pt[] = [pts[0]];
  for (let i = 1; i < pts.length - 1; i++) {
    // near the ends the window shrinks, so the stroke still starts and ends where it was drawn
    const r = Math.min(radius, len[i], total - len[i]);
    let sx = 0, sy = 0, sw = 0;
    for (let j = i; j >= 0 && len[i] - len[j] <= r; j--) { const w = 1 - (len[i] - len[j]) / (r + 1e-9); sx += pts[j].x * w; sy += pts[j].y * w; sw += w; }
    for (let j = i + 1; j < pts.length && len[j] - len[i] <= r; j++) { const w = 1 - (len[j] - len[i]) / (r + 1e-9); sx += pts[j].x * w; sy += pts[j].y * w; sw += w; }
    out.push(sw > 0 ? { x: sx / sw, y: sy / sw } : pts[i]);
  }
  out.push(pts[pts.length - 1]);
  return out;
}

/** Fit raw pointer samples (in mm), drawn at `zoom` screen pixels per mm, into a bezier path. */
export function fitFreehand(raw: Pt[], smooth: number, zoom: number): SubPath {
  const pts = stabilize(raw, smooth, true);
  const cleaned = pts.filter((p, i) => i === 0 || Math.hypot(p.x - pts[i - 1].x, p.y - pts[i - 1].y) > 1e-4);
  const smoothed = smoothStroke(cleaned, jitterRadiusPx(smooth) / zoom);
  return simplifyPoints(smoothed, fitTolerancePx(smooth) / zoom, false);
}
