// Flattens a page into drawing primitives shared by the SVG/PDF/DXF/PNG exporters.
import { mul, rotate, translate, type Mat } from '../model/geom';
import { boxMatrix, dimGeometry, outline } from '../model/shapes';
import { textLayout, textSizeMm, textToSubpaths, fontReady } from '../model/text';
import type { Page, Shape, Style, SubPath } from '../model/types';

export type Prim =
  | { kind: 'path'; subs: SubPath[]; style: Style }
  | { kind: 'text'; lines: { text: string; x: number; baseline: number }[]; M: Mat; size: number; style: Style; source: Shape }
  | { kind: 'image'; href: string; M: Mat; w: number; h: number; opacity: number; crop?: [number, number, number, number] };

export interface PrimOptions { textAsPaths?: boolean; selection?: Set<string> }

export function shapePrims(s: Shape, opts: PrimOptions = {}, out: Prim[] = []): Prim[] {
  if (s.hidden) return out;
  switch (s.type) {
    case 'group': for (const c of s.children) shapePrims(c, opts, out); break;
    case 'text': {
      if (opts.textAsPaths && fontReady()) {
        out.push({ kind: 'path', subs: textToSubpaths(s), style: { ...s.style, fill: s.style.fill ?? '#000000', stroke: null, fillRule: 'nonzero' } });
      } else {
        const L = textLayout(s);
        out.push({ kind: 'text', lines: L.lines, M: boxMatrix(s), size: textSizeMm(s), style: s.style, source: s });
      }
      break;
    }
    case 'image': out.push({ kind: 'image', href: s.href, M: boxMatrix(s), w: s.w, h: s.h, opacity: s.style.opacity, crop: s.crop }); break;
    case 'dim': {
      const g = dimGeometry(s);
      const st = s.style;
      out.push({ kind: 'path', subs: g.lines, style: { ...st, fill: null, dash: [] } });
      if (g.arrows.length) out.push({ kind: 'path', subs: g.arrows, style: { ...st, fill: st.stroke ?? '#000000', stroke: null, dash: [] } });
      if (g.labelBox) out.push({ kind: 'path', subs: [g.labelBox], style: { ...st, fill: '#ffffff', dash: [] } });
      const M = mul(translate(g.label.origin.x, g.label.origin.y), rotate(g.label.angle));
      const textStyle = { ...st, fill: st.stroke ?? '#000000', stroke: null };
      if (opts.textAsPaths && fontReady()) {
        const fake = { id: s.id, type: 'text', x: 0, y: 0, w: g.label.w, h: 1, rot: 0, text: g.label.text, fontSize: s.fontSize, align: 'left', lineHeight: 1, style: textStyle } as const;
        // build subpaths in label space then map with M
        const subs = textToSubpaths({ ...fake, w: g.label.w, h: g.label.size } as any);
        // textToSubpaths positions glyphs inside a box; shift so the baseline sits at y=0
        const L = textLayout({ ...fake } as any);
        const dy = -L.lines[0].baseline;
        out.push({ kind: 'path', subs: subs.map((sp) => mapSub(sp, mul(M, translate(0, dy)))), style: textStyle });
      } else {
        out.push({ kind: 'text', lines: [{ text: g.label.text, x: 0, baseline: 0 }], M, size: g.label.size, style: textStyle, source: s });
      }
      break;
    }
    default: out.push({ kind: 'path', subs: outline(s), style: s.style });
  }
  return out;
}

function mapSub(sp: SubPath, M: Mat): SubPath {
  const ap = (x: number, y: number) => ({ x: M[0] * x + M[2] * y + M[4], y: M[1] * x + M[3] * y + M[5] });
  return {
    closed: sp.closed,
    nodes: sp.nodes.map((n) => {
      const p = ap(n.x, n.y), i = ap(n.ix, n.iy), o = ap(n.ox, n.oy);
      return { x: p.x, y: p.y, ix: i.x, iy: i.y, ox: o.x, oy: o.y, mode: n.mode };
    }),
  };
}

export function pagePrims(page: Page, opts: PrimOptions = {}): Prim[] {
  const out: Prim[] = [];
  for (const layer of page.layers) {
    if (!layer.visible) continue;
    for (const s of layer.children) {
      if (opts.selection && !opts.selection.has(s.id)) continue;
      shapePrims(s, opts, out);
    }
  }
  return out;
}

export function hexToRgb(hex: string): [number, number, number] {
  const m = /^#?([0-9a-f]{6}|[0-9a-f]{3})$/i.exec(hex.trim());
  if (!m) return [0, 0, 0];
  let h = m[1];
  if (h.length === 3) h = h.split('').map((c) => c + c).join('');
  const n = parseInt(h, 16);
  return [(n >> 16) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}
