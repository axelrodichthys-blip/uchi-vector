// SVG import (browser): paths, basic shapes, text and images with nested transforms.
import { apply, decompose, mul, rotate, scale, translate, type Mat } from '../model/geom';
import { defaultStyle, makeEllipse, makePath, makeRect, transformSubpaths, uid, node, KAPPA } from '../model/shapes';
import { syncTextBox } from '../model/text';
import type { PathNode, Shape, Style, SubPath, TextShape } from '../model/types';

const UNIT_MM: Record<string, number> = { mm: 1, cm: 10, in: 25.4, pt: 25.4 / 72, pc: 25.4 / 6, px: 25.4 / 96, '': 25.4 / 96 };

function lenMM(v: string | null): number | null {
  if (!v) return null;
  const m = /^\s*([\d.eE+-]+)\s*(mm|cm|in|pt|pc|px)?\s*$/.exec(v);
  if (!m) return null;
  return parseFloat(m[1]) * UNIT_MM[m[2] ?? ''];
}

export function parseTransform(s: string | null): Mat {
  let M: Mat = [1, 0, 0, 1, 0, 0];
  if (!s) return M;
  const re = /(matrix|translate|scale|rotate|skewX|skewY)\s*\(([^)]*)\)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(s))) {
    const a = m[2].split(/[\s,]+/).filter(Boolean).map(Number);
    let T: Mat = [1, 0, 0, 1, 0, 0];
    switch (m[1]) {
      case 'matrix': T = [a[0], a[1], a[2], a[3], a[4], a[5]]; break;
      case 'translate': T = translate(a[0] || 0, a[1] || 0); break;
      case 'scale': T = scale(a[0], a.length > 1 ? a[1] : a[0]); break;
      case 'rotate': T = rotate(a[0] || 0, a[1] || 0, a[2] || 0); break;
      case 'skewX': T = [1, 0, Math.tan((a[0] * Math.PI) / 180), 1, 0, 0]; break;
      case 'skewY': T = [1, Math.tan((a[0] * Math.PI) / 180), 0, 1, 0, 0]; break;
    }
    M = mul(M, T);
  }
  return M;
}

// ---------- path data ----------
function arcToCubics(x1: number, y1: number, rx: number, ry: number, phiDeg: number, fa: number, fs: number, x2: number, y2: number): number[][] {
  if (rx === 0 || ry === 0) return [[x1, y1, x2, y2, x2, y2]];
  const phi = (phiDeg * Math.PI) / 180, cos = Math.cos(phi), sin = Math.sin(phi);
  const dx = (x1 - x2) / 2, dy = (y1 - y2) / 2;
  const x1p = cos * dx + sin * dy, y1p = -sin * dx + cos * dy;
  rx = Math.abs(rx); ry = Math.abs(ry);
  const lam = (x1p * x1p) / (rx * rx) + (y1p * y1p) / (ry * ry);
  if (lam > 1) { rx *= Math.sqrt(lam); ry *= Math.sqrt(lam); }
  const sign = fa === fs ? -1 : 1;
  const num = rx * rx * ry * ry - rx * rx * y1p * y1p - ry * ry * x1p * x1p;
  const co = sign * Math.sqrt(Math.max(0, num / (rx * rx * y1p * y1p + ry * ry * x1p * x1p)));
  const cxp = (co * rx * y1p) / ry, cyp = (-co * ry * x1p) / rx;
  const cx = cos * cxp - sin * cyp + (x1 + x2) / 2, cy = sin * cxp + cos * cyp + (y1 + y2) / 2;
  const ang = (ux: number, uy: number, vx: number, vy: number) => {
    const a = Math.atan2(ux * vy - uy * vx, ux * vx + uy * vy); return a;
  };
  let t1 = ang(1, 0, (x1p - cxp) / rx, (y1p - cyp) / ry);
  let dt = ang((x1p - cxp) / rx, (y1p - cyp) / ry, (-x1p - cxp) / rx, (-y1p - cyp) / ry);
  if (!fs && dt > 0) dt -= 2 * Math.PI; else if (fs && dt < 0) dt += 2 * Math.PI;
  const segs = Math.ceil(Math.abs(dt) / (Math.PI / 2));
  const out: number[][] = [];
  const d = dt / segs, k = (4 / 3) * Math.tan(d / 4);
  for (let i = 0; i < segs; i++) {
    const a1 = t1 + i * d, a2 = a1 + d;
    const p = (a: number) => [Math.cos(a), Math.sin(a)];
    const [c1, s1] = p(a1), [c2, s2] = p(a2);
    const e1 = [c1 - k * s1, s1 + k * c1], e2 = [c2 + k * s2, s2 - k * c2], e3 = [c2, s2];
    const map = (q: number[]) => [cx + rx * (cos * q[0]) - ry * (sin * q[1]), cy + rx * (sin * q[0]) + ry * (cos * q[1])];
    out.push([...map(e1), ...map(e2), ...map(e3)]);
  }
  void t1;
  return out;
}

export function parsePathData(d: string): SubPath[] {
  const toks = d.match(/[a-zA-Z]|[-+]?(?:\d*\.\d+|\d+\.?)(?:[eE][-+]?\d+)?/g) ?? [];
  const subs: SubPath[] = [];
  let cur: SubPath | null = null;
  let i = 0, cmd = '', x = 0, y = 0, sx = 0, sy = 0;
  let lastC: [number, number] | null = null, lastQ: [number, number] | null = null;
  const num = () => parseFloat(toks[i++]);
  const isNum = () => i < toks.length && !/^[a-zA-Z]$/.test(toks[i]);
  const start = (px: number, py: number) => { cur = { nodes: [node(px, py)], closed: false }; subs.push(cur); };
  const lineTo = (px: number, py: number) => { if (!cur) start(x, y); cur!.nodes.push(node(px, py)); };
  const cubic = (c1x: number, c1y: number, c2x: number, c2y: number, px: number, py: number) => {
    if (!cur) start(x, y);
    const last = cur!.nodes[cur!.nodes.length - 1];
    last.ox = c1x; last.oy = c1y;
    const n = node(px, py); n.ix = c2x; n.iy = c2y; cur!.nodes.push(n);
  };
  while (i < toks.length) {
    if (/^[a-zA-Z]$/.test(toks[i])) cmd = toks[i++];
    else if (!cmd) { i++; continue; }
    const rel = cmd === cmd.toLowerCase();
    const C = cmd.toUpperCase();
    const ox = rel ? x : 0, oy = rel ? y : 0;
    switch (C) {
      case 'M': { const px = num() + ox, py = num() + oy; start(px, py); x = sx = px; y = sy = py; cmd = rel ? 'l' : 'L'; lastC = lastQ = null; break; }
      case 'L': { const px = num() + ox, py = num() + oy; lineTo(px, py); x = px; y = py; lastC = lastQ = null; break; }
      case 'H': { const px = num() + ox; lineTo(px, y); x = px; lastC = lastQ = null; break; }
      case 'V': { const py = num() + oy; lineTo(x, py); y = py; lastC = lastQ = null; break; }
      case 'C': { const a = num() + ox, b = num() + oy, c = num() + ox, dd = num() + oy, px = num() + ox, py = num() + oy; cubic(a, b, c, dd, px, py); lastC = [c, dd]; lastQ = null; x = px; y = py; break; }
      case 'S': { const c = num() + ox, dd = num() + oy, px = num() + ox, py = num() + oy; const a = lastC ? 2 * x - lastC[0] : x, b = lastC ? 2 * y - lastC[1] : y; cubic(a, b, c, dd, px, py); lastC = [c, dd]; lastQ = null; x = px; y = py; break; }
      case 'Q': { const qx = num() + ox, qy = num() + oy, px = num() + ox, py = num() + oy; cubic(x + (2 / 3) * (qx - x), y + (2 / 3) * (qy - y), px + (2 / 3) * (qx - px), py + (2 / 3) * (qy - py), px, py); lastQ = [qx, qy]; lastC = null; x = px; y = py; break; }
      case 'T': { const qx: number = lastQ ? 2 * x - lastQ[0] : x, qy: number = lastQ ? 2 * y - lastQ[1] : y; const px = num() + ox, py = num() + oy; cubic(x + (2 / 3) * (qx - x), y + (2 / 3) * (qy - y), px + (2 / 3) * (qx - px), py + (2 / 3) * (qy - py), px, py); lastQ = [qx, qy]; lastC = null; x = px; y = py; break; }
      case 'A': {
        const rx = num(), ry = num(), phi = num(), fa = num(), fs = num(), px = num() + ox, py = num() + oy;
        for (const c of arcToCubics(x, y, rx, ry, phi, fa, fs, px, py)) cubic(c[0], c[1], c[2], c[3], c[4], c[5]);
        x = px; y = py; lastC = lastQ = null; break;
      }
      case 'Z': {
        if (cur) {
          const c = cur as SubPath;
          const f = c.nodes[0], l = c.nodes[c.nodes.length - 1];
          if (c.nodes.length > 1 && Math.abs(f.x - l.x) < 1e-6 && Math.abs(f.y - l.y) < 1e-6) { f.ix = l.ix; f.iy = l.iy; c.nodes.pop(); }
          c.closed = true;
        }
        x = sx; y = sy; cur = null; lastC = lastQ = null;
        // a following command without M starts at the subpath start
        if (isNum()) start(x, y);
        break;
      }
      default: i++;
    }
    if (C !== 'Z' && !isNum() && i < toks.length && !/^[a-zA-Z]$/.test(toks[i])) i++;
  }
  return subs.filter((s) => s.nodes.length > 0);
}

// ---------- styles ----------
interface Inh { fill: string | null; stroke: string | null; strokeWidth: number; dash: number[]; opacity: number; fillRule: 'nonzero' | 'evenodd'; cap: Style['cap']; join: Style['join']; fontSize: number; display: boolean }

function colorOf(v: string | null | undefined, cur: string | null): string | null {
  if (v === undefined || v === null || v === '') return cur;
  v = v.trim();
  if (v === 'none' || v === 'transparent') return null;
  if (v === 'currentColor') return cur ?? '#000000';
  if (/^#[0-9a-f]{6}$/i.test(v)) return v.toLowerCase();
  if (/^#[0-9a-f]{3}$/i.test(v)) return '#' + [...v.slice(1)].map((c) => c + c).join('').toLowerCase();
  const m = /^rgba?\(([^)]+)\)/.exec(v);
  if (m) { const p = m[1].split(',').map((x) => parseFloat(x)); return '#' + p.slice(0, 3).map((n) => Math.round(n).toString(16).padStart(2, '0')).join(''); }
  if (v.startsWith('url(')) return '#888888';
  // named colours via canvas
  try { const c = document.createElement('canvas').getContext('2d')!; c.fillStyle = '#000'; c.fillStyle = v; return c.fillStyle as string; } catch { return '#000000'; }
}

function readStyle(el: Element, parent: Inh): Inh {
  const st: Record<string, string> = {};
  for (const a of ['fill', 'stroke', 'stroke-width', 'stroke-dasharray', 'opacity', 'fill-rule', 'stroke-linecap', 'stroke-linejoin', 'font-size', 'display', 'visibility']) {
    const v = el.getAttribute(a); if (v !== null) st[a] = v;
  }
  const inline = el.getAttribute('style');
  if (inline) for (const decl of inline.split(';')) { const [k, ...rest] = decl.split(':'); if (k && rest.length) st[k.trim()] = rest.join(':').trim(); }
  return {
    fill: 'fill' in st ? colorOf(st.fill, parent.fill) : parent.fill,
    stroke: 'stroke' in st ? colorOf(st.stroke, parent.stroke) : parent.stroke,
    strokeWidth: st['stroke-width'] ? parseFloat(st['stroke-width']) : parent.strokeWidth,
    dash: st['stroke-dasharray'] ? (st['stroke-dasharray'] === 'none' ? [] : st['stroke-dasharray'].split(/[\s,]+/).map(Number).filter((n) => !isNaN(n))) : parent.dash,
    opacity: (st.opacity ? parseFloat(st.opacity) : 1) * parent.opacity,
    fillRule: st['fill-rule'] === 'evenodd' ? 'evenodd' : st['fill-rule'] === 'nonzero' ? 'nonzero' : parent.fillRule,
    cap: (st['stroke-linecap'] as Style['cap']) ?? parent.cap,
    join: (st['stroke-linejoin'] as Style['join']) ?? parent.join,
    fontSize: st['font-size'] ? parseFloat(st['font-size']) : parent.fontSize,
    display: parent.display && st.display !== 'none' && st.visibility !== 'hidden',
  };
}

function toStyle(s: Inh, k: number): Style {
  return defaultStyle({
    fill: s.fill, stroke: s.stroke, strokeWidth: s.strokeWidth * k, dash: s.dash.map((d) => d * k),
    opacity: s.opacity, fillRule: s.fillRule, cap: s.cap, join: s.join,
  });
}

function ellipseSub(cx: number, cy: number, rx: number, ry: number): SubPath {
  const kx = rx * KAPPA, ky = ry * KAPPA;
  const mk = (x: number, y: number, ix: number, iy: number, ox: number, oy: number): PathNode => ({ x, y, ix, iy, ox, oy, mode: 'mirror' });
  return { closed: true, nodes: [mk(cx, cy - ry, cx - kx, cy - ry, cx + kx, cy - ry), mk(cx + rx, cy, cx + rx, cy - ky, cx + rx, cy + ky), mk(cx, cy + ry, cx + kx, cy + ry, cx - kx, cy + ry), mk(cx - rx, cy, cx - rx, cy + ky, cx - rx, cy - ky)] };
}

export function svgToShapes(text: string): { shapes: Shape[]; w: number | null; h: number | null } {
  const dom = new DOMParser().parseFromString(text, 'image/svg+xml');
  const root = dom.documentElement;
  if (root.nodeName.toLowerCase() !== 'svg') throw new Error('SVG ではありません');
  const vb = (root.getAttribute('viewBox') ?? '').split(/[\s,]+/).map(Number);
  const wmm = lenMM(root.getAttribute('width')), hmm = lenMM(root.getAttribute('height'));
  let k = 25.4 / 96;
  let base: Mat = [k, 0, 0, k, 0, 0];
  if (vb.length === 4 && vb[2] > 0) {
    const sx = (wmm ?? vb[2] * 25.4 / 96) / vb[2];
    const sy = (hmm ?? vb[3] * 25.4 / 96) / vb[3];
    k = sx;
    base = [sx, 0, 0, sy, -vb[0] * sx, -vb[1] * sy];
  }
  const rootInh: Inh = { fill: '#000000', stroke: null, strokeWidth: 1, dash: [], opacity: 1, fillRule: 'nonzero', cap: 'butt', join: 'miter', fontSize: 16, display: true };
  const walk = (el: Element, M: Mat, inh: Inh): Shape[] => {
    const tag = el.nodeName.replace(/^svg:/, '').toLowerCase();
    if (['defs', 'title', 'desc', 'metadata', 'style', 'clippath', 'mask', 'symbol', 'pattern', 'lineargradient', 'radialgradient', 'filter', 'marker'].includes(tag)) return [];
    const st = readStyle(el, inh);
    if (!st.display) return [];
    const T = mul(M, parseTransform(el.getAttribute('transform')));
    const scaleK = Math.sqrt(Math.abs(T[0] * T[3] - T[1] * T[2]));
    const num = (a: string) => parseFloat(el.getAttribute(a) ?? '0') || 0;
    const pathShape = (subs: SubPath[]) => subs.length ? [makePath(transformSubpaths(subs, T), toStyle(st, scaleK))] : [];
    const d = decompose(T);
    const axisAligned = Math.abs(d.shear) < 1e-9 && Math.abs(d.rot) < 1e-9 && d.sy > 0;
    switch (tag) {
      case 'svg': case 'g': case 'a': case 'switch': {
        const kids = [...el.children].flatMap((c) => walk(c, tag === 'svg' && el !== root ? mul(T, translate(num('x'), num('y'))) : T, st));
        if (tag === 'g' && kids.length > 1) return [{ id: uid(), type: 'group', children: kids, style: defaultStyle(), name: el.getAttribute('id') ?? undefined }];
        return kids;
      }
      case 'path': return pathShape(parsePathData(el.getAttribute('d') ?? ''));
      case 'rect': {
        const x = num('x'), y = num('y'), w = num('width'), h = num('height');
        let rx = parseFloat(el.getAttribute('rx') ?? ''), ry = parseFloat(el.getAttribute('ry') ?? '');
        if (isNaN(rx)) rx = isNaN(ry) ? 0 : ry; if (isNaN(ry)) ry = rx;
        if (axisAligned && Math.abs(rx - ry) < 1e-9) {
          const p = apply(T, { x, y });
          const r = makeRect(p.x, p.y, w * d.sx, h * d.sy, toStyle(st, scaleK));
          const rr = Math.min(rx * d.sx, w * d.sx / 2, h * d.sy / 2); r.radii = [rr, rr, rr, rr];
          return [r];
        }
        const sub: SubPath = { closed: true, nodes: [node(x, y), node(x + w, y), node(x + w, y + h), node(x, y + h)] };
        return pathShape([sub]);
      }
      case 'circle': case 'ellipse': {
        const cx = num('cx'), cy = num('cy');
        const rx = tag === 'circle' ? num('r') : num('rx'), ry = tag === 'circle' ? num('r') : num('ry');
        if (axisAligned) { const p = apply(T, { x: cx - rx, y: cy - ry }); return [makeEllipse(p.x, p.y, 2 * rx * d.sx, 2 * ry * d.sy, toStyle(st, scaleK))]; }
        return pathShape([ellipseSub(cx, cy, rx, ry)]);
      }
      case 'line': return pathShape([{ closed: false, nodes: [node(num('x1'), num('y1')), node(num('x2'), num('y2'))] }]).map((s) => ({ ...s, style: { ...s.style, fill: null } }));
      case 'polyline': case 'polygon': {
        const pts = (el.getAttribute('points') ?? '').trim().split(/[\s,]+/).map(Number);
        const nodes: PathNode[] = [];
        for (let i = 0; i + 1 < pts.length; i += 2) nodes.push(node(pts[i], pts[i + 1]));
        return pathShape([{ closed: tag === 'polygon', nodes }]);
      }
      case 'text': {
        const content = el.textContent?.replace(/\s+/g, ' ').trim() ?? '';
        if (!content) return [];
        const p = apply(T, { x: num('x'), y: num('y') });
        const sizeMm = st.fontSize * scaleK;
        const t: TextShape = { id: uid(), type: 'text', x: p.x, y: p.y - sizeMm * 0.88, w: 1, h: 1, rot: d.rot, text: content, fontSize: sizeMm / (25.4 / 72), align: 'left', lineHeight: 1.2, style: defaultStyle({ fill: st.fill ?? '#000000', stroke: null }) };
        syncTextBox(t);
        return [t];
      }
      case 'image': {
        const href = el.getAttribute('href') ?? el.getAttributeNS('http://www.w3.org/1999/xlink', 'href');
        if (!href) return [];
        const x = num('x'), y = num('y'), w = num('width'), h = num('height');
        const c = apply(T, { x: x + w / 2, y: y + h / 2 });
        const W = w * d.sx, H = h * Math.abs(d.sy);
        return [{ id: uid(), type: 'image', href, x: c.x - W / 2, y: c.y - H / 2, w: W, h: H, rot: d.rot, style: defaultStyle({ stroke: null }) }];
      }
      default: return [];
    }
  };
  const shapes = [...root.children].flatMap((c) => walk(c, base, readStyle(root, rootInh)));
  return { shapes, w: wmm ?? (vb.length === 4 ? vb[2] * k : null), h: hmm ?? (vb.length === 4 ? vb[3] * k : null) };
}
