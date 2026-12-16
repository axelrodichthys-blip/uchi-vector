// Font handling and text layout. The same font (Noto Sans JP) is used for screen, SVG and PDF,
// so measurements match exactly between the editor and the exported file.
import { apply, type Vec } from './geom';
import { boxMatrix } from './box';
import type { PathNode, SubPath, TextShape } from './types';
import { PT_TO_MM } from './units';

export const FONT_FAMILY = 'UV Noto Sans JP';
export const FONT_URL = 'fonts/NotoSansJP-Regular.ttf';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
let font: any = null;
let fontBytes: Uint8Array | null = null;
const advCache = new Map<string, number>();
export const metrics = { ascent: 1.16, descent: 0.288 };
const listeners: (() => void)[] = [];

export function onFontLoaded(cb: () => void) { if (font) cb(); else listeners.push(cb); }
export function fontReady() { return !!font; }
export function getFontBytes() { return fontBytes; }

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function setFont(fk: any, bytes: Uint8Array) {
  font = fk; fontBytes = bytes; advCache.clear();
  metrics.ascent = font.ascent / font.unitsPerEm;
  metrics.descent = -font.descent / font.unitsPerEm;
  listeners.splice(0).forEach((f) => f());
}

export async function loadFont(url = FONT_URL) {
  const fontkit = (await import('@pdf-lib/fontkit')).default;
  const res = await fetch(url);
  if (!res.ok) throw new Error('font fetch failed: ' + res.status);
  const bytes = new Uint8Array(await res.arrayBuffer());
  setFont(fontkit.create(bytes), bytes);
}

function approxAdvance(str: string): number {
  let w = 0;
  for (const ch of str) {
    const c = ch.codePointAt(0)!;
    if (c < 0x80) w += ch === ' ' ? 0.224 : /[A-Z0-9]/.test(ch) ? 0.6 : 0.52;
    else if (c >= 0xff61 && c <= 0xff9f) w += 0.5;
    else w += 1;
  }
  return w;
}

/** advance width in em */
export function advanceEm(str: string): number {
  let a = advCache.get(str);
  if (a !== undefined) return a;
  if (!font) return approxAdvance(str);
  a = font.layout(str).advanceWidth / font.unitsPerEm;
  if (advCache.size > 5000) advCache.clear();
  advCache.set(str, a!);
  return a!;
}

export const textSizeMm = (s: { fontSize: number }) => s.fontSize * PT_TO_MM;

export interface TextLine { text: string; x: number; baseline: number; width: number }
export function textLayout(s: TextShape): { lines: TextLine[]; w: number; h: number } {
  const size = textSizeMm(s);
  const lh = s.lineHeight * size;
  const raw = s.text.split('\n');
  const widths = raw.map((t) => advanceEm(t) * size);
  const w = Math.max(size * 0.3, ...widths);
  const lines = raw.map((t, i) => {
    const lw = widths[i];
    const x = s.align === 'center' ? (w - lw) / 2 : s.align === 'right' ? w - lw : 0;
    const baseline = i * lh + (lh - (metrics.ascent + metrics.descent) * size) / 2 + metrics.ascent * size;
    return { text: t, x, baseline, width: lw };
  });
  return { lines, w, h: raw.length * lh };
}

/** Update the text box size to its content, keeping the anchor corner (top-left in local space) fixed. */
export function syncTextBox(s: TextShape) {
  const before = apply(boxMatrix(s), { x: 0, y: 0 });
  const { w, h } = textLayout(s);
  s.w = w; s.h = h;
  const after = apply(boxMatrix(s), { x: 0, y: 0 });
  s.x += before.x - after.x; s.y += before.y - after.y;
}

/** Convert text to outline subpaths (world coordinates). Requires the font to be loaded. */
export function textToSubpaths(s: TextShape): SubPath[] {
  if (!font) return [];
  const size = textSizeMm(s);
  const k = size / font.unitsPerEm;
  const M = boxMatrix(s);
  const out: SubPath[] = [];
  for (const line of textLayout(s).lines) {
    if (!line.text) continue;
    const run = font.layout(line.text);
    let pen = 0;
    run.glyphs.forEach((g: any, gi: number) => {
      const pos = run.positions[gi];
      const ox = line.x + (pen + pos.xOffset) * k;
      const oy = line.baseline - pos.yOffset * k;
      const tp = (x: number, y: number): Vec => apply(M, { x: ox + x * k, y: oy - y * k });
      let cur: SubPath | null = null;
      let last: Vec = { x: 0, y: 0 };
      const node = (p: Vec): PathNode => ({ x: p.x, y: p.y, ix: p.x, iy: p.y, ox: p.x, oy: p.y, mode: 'corner' });
      for (const c of g.path.commands) {
        const a = c.args as number[];
        if (c.command === 'moveTo') {
          if (cur && cur.nodes.length > 1) out.push(cur);
          last = tp(a[0], a[1]); cur = { nodes: [node(last)], closed: false };
        } else if (!cur) continue;
        else if (c.command === 'lineTo') {
          last = tp(a[0], a[1]); cur.nodes.push(node(last));
        } else if (c.command === 'quadraticCurveTo' || c.command === 'bezierCurveTo') {
          let c1: Vec, c2: Vec, p: Vec;
          if (c.command === 'quadraticCurveTo') {
            const q = tp(a[0], a[1]); p = tp(a[2], a[3]);
            c1 = { x: last.x + (2 / 3) * (q.x - last.x), y: last.y + (2 / 3) * (q.y - last.y) };
            c2 = { x: p.x + (2 / 3) * (q.x - p.x), y: p.y + (2 / 3) * (q.y - p.y) };
          } else { c1 = tp(a[0], a[1]); c2 = tp(a[2], a[3]); p = tp(a[4], a[5]); }
          const prev = cur.nodes[cur.nodes.length - 1];
          prev.ox = c1.x; prev.oy = c1.y;
          const n = node(p); n.ix = c2.x; n.iy = c2.y; cur.nodes.push(n);
          last = p;
        } else if (c.command === 'closePath') {
          const n0 = cur.nodes[0], nl = cur.nodes[cur.nodes.length - 1];
          if (cur.nodes.length > 1 && Math.abs(n0.x - nl.x) < 1e-9 && Math.abs(n0.y - nl.y) < 1e-9) {
            n0.ix = nl.ix; n0.iy = nl.iy; cur.nodes.pop();
          }
          cur.closed = true;
          if (cur.nodes.length > 1) out.push(cur);
          cur = null;
        }
      }
      if (cur && cur.nodes.length > 1) out.push(cur);
      pen += pos.xAdvance;
    });
  }
  return out;
}
