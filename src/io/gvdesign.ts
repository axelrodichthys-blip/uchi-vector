// Importer for Gravit Designer / Corel Vector native files (.gvdesign).
// The format is gzip-compressed JSON. Coordinates are in points (1/72 in); path anchors are
// base64 encoded little-endian float32 pairs, followed by key/value pairs: '#' id, 'h' in-handle, 'H' out-handle.
import { apply, inv, mul, type Mat } from '../model/geom';
import { defaultSettings, newLayer } from '../model/doc';
import { boxMatrix } from '../model/box';
import { defaultStyle, uid, transformSubpaths, KAPPA, node } from '../model/shapes';
import { syncTextBox } from '../model/text';
import type { Doc, Layer, Page, PathNode, Shape, Style, SubPath, TextShape } from '../model/types';
import { decompose, scale } from '../model/geom';

const PT = 25.4 / 72;
type J = any;

export async function gunzip(bytes: Uint8Array): Promise<Uint8Array> {
  if (bytes[0] !== 0x1f || bytes[1] !== 0x8b) return bytes;
  const ds = new DecompressionStream('gzip');
  const stream = new Blob([bytes as BlobPart]).stream().pipeThrough(ds);
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

function decodePoint(s: string): { x: number; y: number } | null {
  if (typeof s !== 'string' || s.length !== 12) return null;
  try {
    const bin = atob(s);
    if (bin.length !== 8) return null;
    const buf = new ArrayBuffer(8); const u8 = new Uint8Array(buf);
    for (let i = 0; i < 8; i++) u8[i] = bin.charCodeAt(i);
    const f = new Float32Array(buf);
    return { x: f[0], y: f[1] };
  } catch { return null; }
}

function parseColor(v: J): { hex: string; alpha: number } | null {
  if (!v) return null;
  if (typeof v === 'object' && Array.isArray(v._value)) return cmykOrRgb(v._value, v._value.length === 4 ? 'Y' : 'C');
  if (typeof v !== 'string') return null;
  if (v.startsWith('#')) return { hex: v.length === 4 ? '#' + [...v.slice(1)].map((c) => c + c).join('') : v.slice(0, 7), alpha: 1 };
  const m = /^([A-Z])#\[(.*)\]$/.exec(v);
  if (!m) return null;
  const nums = m[2].split(',').map(Number);
  return cmykOrRgb(nums, m[1]);
}
function cmykOrRgb(nums: number[], kind: string): { hex: string; alpha: number } {
  let r = 0, g = 0, b = 0, a = 1;
  if (kind === 'Y' && nums.length >= 4) {
    const [c, m, y, k] = nums;
    r = 255 * (1 - c) * (1 - k); g = 255 * (1 - m) * (1 - k); b = 255 * (1 - y) * (1 - k);
  } else { [r, g, b] = nums; if (nums.length > 3) a = nums[3]; }
  const h = (x: number) => Math.max(0, Math.min(255, Math.round(x))).toString(16).padStart(2, '0');
  return { hex: `#${h(r)}${h(g)}${h(b)}`, alpha: a };
}

interface Ctx { defaults: Map<number, J>; images: Map<string, string>; missing: Set<string> }

function styleOf(o: J, ctx: Ctx, kind: 'shape' | 'text'): Style {
  const layers = o._layers ?? ctx.defaults.get(o._sdf)?._layers;
  const st = defaultStyle({ stroke: null, fill: null });
  if (kind === 'text') { st.fill = parseColor(o._fc)?.hex ?? '#000000'; return st; }
  for (const l of layers?.$ ?? []) {
    if (l._vs === false) continue;
    const c = parseColor(l._pt);
    if (l['@'] === 'fillPaintLayer' && c) { st.fill = c.hex; st.fillOpacity = (l._op ?? 1) * c.alpha; }
    if (l['@'] === 'borderPaintLayer' && c) {
      st.stroke = c.hex; st.strokeOpacity = (l._op ?? 1) * c.alpha;
      st.strokeWidth = (l._bw ?? 1) * PT;
      if (Array.isArray(l._bds) && l._bds.length) st.dash = l._bds.map((x: number) => x * PT);
      if (l._blc) st.cap = l._blc === 'round' ? 'round' : l._blc === 'square' ? 'square' : 'butt';
      if (l._blj) st.join = l._blj === 'round' ? 'round' : l._blj === 'bevel' ? 'bevel' : 'miter';
    }
  }
  if (o.evenodd) st.fillRule = 'evenodd';
  if (typeof o._stop === 'number') st.opacity = o._stop;
  return st;
}

const trfOf = (o: J): Mat => (Array.isArray(o.trf) && o.trf.length === 6 ? (o.trf as Mat) : [1, 0, 0, 1, 0, 0]);
/** page points -> document millimetres */
const TO_MM: Mat = [PT, 0, 0, PT, 0, 0];

function pathSub(o: J): SubPath {
  const nodes: PathNode[] = [];
  for (const raw of o.pts ?? []) {
    if (!Array.isArray(raw)) continue;
    let i = 0;
    let mode: PathNode['mode'] = 'corner';
    if (raw[0] === 'TS') { mode = 'smooth'; i = 1; } else if (typeof raw[0] === 'string' && /^T[A-Z]$/.test(raw[0])) i = 1;
    const p = decodePoint(raw[i]); if (!p) continue;
    const n = node(p.x, p.y, mode);
    for (let k = i + 1; k + 1 < raw.length; k += 2) {
      const key = raw[k], val = raw[k + 1];
      if (key === 'h') { const q = decodePoint(val); if (q) { n.ix = q.x; n.iy = q.y; } }
      else if (key === 'H') { const q = decodePoint(val); if (q) { n.ox = q.x; n.oy = q.y; } }
    }
    nodes.push(n);
  }
  return { nodes, closed: !!o.closed };
}

function unitRect(radius: number, sx: number, sy: number): SubPath {
  // unit square [-1,1]^2 drawn in its final size then the caller maps it; radius is in final units
  const w = 2 * Math.abs(sx), h = 2 * Math.abs(sy);
  const r = Math.max(0, Math.min(radius, w / 2, h / 2));
  const x0 = -w / 2, y0 = -h / 2, x1 = w / 2, y1 = h / 2;
  if (r < 1e-6) return { closed: true, nodes: [node(x0, y0), node(x1, y0), node(x1, y1), node(x0, y1)] };
  const k = r * KAPPA;
  const mk = (x: number, y: number, ix: number, iy: number, ox: number, oy: number): PathNode => ({ x, y, ix, iy, ox, oy, mode: 'corner' });
  return {
    closed: true,
    nodes: [
      mk(x0 + r, y0, x0 + r - k, y0, x0 + r, y0), mk(x1 - r, y0, x1 - r, y0, x1 - r + k, y0),
      mk(x1, y0 + r, x1, y0 + r - k, x1, y0 + r), mk(x1, y1 - r, x1, y1 - r, x1, y1 - r + k),
      mk(x1 - r, y1, x1 - r + k, y1, x1 - r, y1), mk(x0 + r, y1, x0 + r, y1, x0 + r - k, y1),
      mk(x0, y1 - r, x0, y1 - r + k, x0, y1 - r), mk(x0, y0 + r, x0, y0 + r, x0, y0 + r - k),
    ],
  };
}

/** Closed polygon with optional rounded corners (radius r per vertex, local units). */
function roundedPoly(pts: { x: number; y: number; r: number }[]): SubPath {
  const nodes: PathNode[] = [];
  const N = pts.length;
  for (let i = 0; i < N; i++) {
    const p = pts[i], a = pts[(i - 1 + N) % N], b = pts[(i + 1) % N];
    if (!(p.r > 1e-9)) { nodes.push({ x: p.x, y: p.y, ix: p.x, iy: p.y, ox: p.x, oy: p.y, mode: 'corner' }); continue; }
    const ua = { x: a.x - p.x, y: a.y - p.y }, ub = { x: b.x - p.x, y: b.y - p.y };
    const la = Math.hypot(ua.x, ua.y), lb = Math.hypot(ub.x, ub.y);
    ua.x /= la; ua.y /= la; ub.x /= lb; ub.y /= lb;
    const theta = Math.acos(Math.max(-1, Math.min(1, ua.x * ub.x + ua.y * ub.y)));
    const t = Math.min(p.r / Math.tan(theta / 2), la / 2, lb / 2);
    const sweep = Math.PI - theta;
    const h = (4 / 3) * Math.tan(sweep / 4) * (t * Math.tan(theta / 2));
    const s = { x: p.x + ua.x * t, y: p.y + ua.y * t }, e = { x: p.x + ub.x * t, y: p.y + ub.y * t };
    nodes.push({ x: s.x, y: s.y, ix: s.x, iy: s.y, ox: s.x - ua.x * h, oy: s.y - ua.y * h, mode: 'corner' });
    nodes.push({ x: e.x, y: e.y, ix: e.x - ub.x * h, iy: e.y - ub.y * h, ox: e.x, oy: e.y, mode: 'corner' });
  }
  return { closed: true, nodes };
}

function convert(o: J, ctx: Ctx, out: Shape[]) {
  const t = o?.['@'];
  if (!t) return;
  const hidden = o.vis === false;
  const M = mul(TO_MM, trfOf(o));
  const push = (s: Shape) => { if (hidden) s.hidden = true; if (o.name) s.name = o.name; out.push(s); };
  switch (t) {
    case 'path': {
      const sub = pathSub(o);
      if (sub.nodes.length) push({ id: uid(), type: 'path', subpaths: transformSubpaths([sub], M), style: styleOf(o, ctx, 'shape') });
      break;
    }
    case 'compoundpath': {
      const subs: SubPath[] = [];
      for (const p of o.paths ?? []) {
        const po = typeof p === 'string' ? JSON.parse(p) : p;
        const sub = pathSub(po);
        // inner paths carry the complete transform themselves
        const inner = Array.isArray(po.trf) ? mul(TO_MM, trfOf(po)) : M;
        if (sub.nodes.length) subs.push(...transformSubpaths([sub], inner));
      }
      // holes (letters, vectorised borders) render correctly with even-odd regardless of winding
      if (subs.length) push({ id: uid(), type: 'path', subpaths: subs, style: { ...styleOf(o, ctx, 'shape'), fillRule: 'evenodd' } });
      break;
    }
    case 'polygon': {
      // star/polygon: outer points at angle oa, inner points at ia (radians), radii or/ir, optional corner radii ocr/icr
      if (typeof o.or !== 'number') break;
      const n = Math.max(3, Math.round(o.pts ?? 6));
      const cx = o.cx ?? 0, cy = o.cy ?? 0, oa = o.oa ?? 0, ia = o.ia ?? oa + Math.PI / n;
      const ir = typeof o.ir === 'number' ? o.ir : o.or * Math.cos(Math.PI / n);
      const pts: { x: number; y: number; r: number }[] = [];
      for (let i = 0; i < n; i++) {
        const a1 = oa + (i * 2 * Math.PI) / n, a2 = ia + (i * 2 * Math.PI) / n;
        pts.push({ x: cx + o.or * Math.cos(a1), y: cy + o.or * Math.sin(a1), r: o.ocr ?? 0 });
        pts.push({ x: cx + ir * Math.cos(a2), y: cy + ir * Math.sin(a2), r: o.icr ?? 0 });
      }
      // drop inner points lying on the straight edge (plain polygon) so nodes stay clean
      const clean = pts.filter((q, i) => {
        if (i % 2 === 0) return true;
        const a = pts[i - 1], b = pts[(i + 1) % pts.length];
        const cross = (b.x - a.x) * (q.y - a.y) - (b.y - a.y) * (q.x - a.x);
        return Math.abs(cross) / (Math.hypot(b.x - a.x, b.y - a.y) || 1) > 1e-6 * o.or;
      });
      push({ id: uid(), type: 'path', subpaths: transformSubpaths([roundedPoly(clean)], M), style: styleOf(o, ctx, 'shape') });
      break;
    }
    case 'ellipse': {
      // unit circle centred at the origin
      const k = KAPPA;
      const mk = (x: number, y: number, ix: number, iy: number, ox: number, oy: number): PathNode => ({ x, y, ix, iy, ox, oy, mode: 'mirror' });
      const sub: SubPath = { closed: true, nodes: [mk(0, -1, -k, -1, k, -1), mk(1, 0, 1, -k, 1, k), mk(0, 1, k, 1, -k, 1), mk(-1, 0, -1, k, -1, -k)] };
      const d = decompose(trfOf(o));
      const sh = Math.abs(d.shear) < 1e-6;
      if (sh && Math.abs(d.rot) < 1e-6) {
        const p = apply(M, { x: -1, y: -1 }), q = apply(M, { x: 1, y: 1 });
        push({ id: uid(), type: 'ellipse', x: Math.min(p.x, q.x), y: Math.min(p.y, q.y), w: Math.abs(q.x - p.x), h: Math.abs(q.y - p.y), rot: 0, style: styleOf(o, ctx, 'shape') });
      } else push({ id: uid(), type: 'path', subpaths: transformSubpaths([sub], M), style: styleOf(o, ctx, 'shape') });
      break;
    }
    case 'rectangle': {
      const tr = trfOf(o);
      const d = decompose(tr);
      const radius = typeof o.sl === 'number' ? o.sl : 0;
      if (!(o.$?.length && !o._layers && o._sdf === undefined)) {
        // the rectangle itself (frames without own style are invisible containers)
        if (Math.abs(d.shear) < 1e-6) {
          const sx = d.sx, sy = Math.abs(d.sy);
          const cx = tr[4], cy = tr[5];
          const r = { id: uid(), type: 'rect' as const, x: (cx - sx) * PT, y: (cy - sy) * PT, w: 2 * sx * PT, h: 2 * sy * PT, rot: d.rot, radii: [radius * PT, radius * PT, radius * PT, radius * PT] as [number, number, number, number], corner: 'round' as const, style: styleOf(o, ctx, 'shape') };
          if (r.style.stroke || r.style.fill) push(r);
        } else {
          const sub = unitRect(radius, 1, 1);
          push({ id: uid(), type: 'path', subpaths: transformSubpaths([sub], M), style: styleOf(o, ctx, 'shape') });
        }
      }
      if (o.$?.length) {
        const kids: Shape[] = [];
        for (const c of o.$) convert(c, ctx, kids);
        if (kids.length) out.push({ id: uid(), type: 'group', name: o.name ?? 'フレーム', children: kids, style: defaultStyle(), ...(hidden ? { hidden: true } : {}) });
      }
      break;
    }
    case 'text': {
      const runs: J[] = Array.isArray(o.ct) ? o.ct : [];
      const text = runs.map((r) => r.text ?? '').join('');
      if (!text.trim()) break;
      const tr = trfOf(o);
      const d = decompose(tr);
      const size = (runs[0]?.fontSize ?? 12) * Math.abs(d.sy || 1);
      const style = styleOf(o, ctx, 'text');
      const fc = parseColor(runs[0]?.fontColor); if (fc) style.fill = fc.hex;
      const ts: TextShape = { id: uid(), type: 'text', x: tr[4] * PT, y: tr[5] * PT, w: 1, h: 1, rot: d.rot, text, fontSize: size, align: runs[0]?.align === 'center' ? 'center' : runs[0]?.align === 'right' ? 'right' : 'left', lineHeight: 1.2, style };
      // keep the top-left corner where Gravit had it
      const tl = { x: tr[4] * PT, y: tr[5] * PT };
      syncTextBox(ts);
      const now = apply(boxMatrix(ts), { x: 0, y: 0 });
      ts.x += tl.x - now.x; ts.y += tl.y - now.y;
      push(ts);
      break;
    }
    case 'layer': case 'group': {
      const kids: Shape[] = [];
      for (const c of o.$ ?? []) convert(c, ctx, kids);
      if (kids.length) out.push({ id: uid(), type: 'group', name: o.name, children: kids, style: defaultStyle(), ...(hidden ? { hidden: true } : {}) });
      break;
    }
    case 'image': {
      // embedded image data lives in the scene dictionary (entries[].uuid -> data URL)
      const key = String(o.url ?? '').replace(/^dictionary:\/\//, '');
      let href = ctx.images.get(key) ?? (/^(data:|https?:)/.test(o.url ?? '') ? o.url : null);
      if (!href) { ctx.missing.add('画像（埋め込みデータなし）'); break; }
      if (href.startsWith('data:') && !/^data:image\/(png|jpe?g|gif|webp|svg\+xml)[;,]/.test(href)) {
        const b = href.slice(href.indexOf(',') + 1, href.indexOf(',') + 8);
        const mime = b.startsWith('iVBOR') ? 'image/png' : b.startsWith('/9j/') ? 'image/jpeg' : b.startsWith('R0lG') ? 'image/gif' : b.startsWith('UklG') ? 'image/webp' : 'image/png';
        href = 'data:' + mime + href.slice(href.indexOf(';'));
      }
      const pw = o.pw ?? o.iw ?? 1, ph = o.ph ?? o.ih ?? 1;
      const d = decompose(M);
      const w = Math.abs(d.sx) * pw, h = Math.abs(d.sy) * ph;
      const c = apply(M, { x: pw / 2, y: ph / 2 });
      // the image itself is placed by itrf (iw x ih); the frame (trf, pw x ph) crops it
      let crop: [number, number, number, number] | undefined;
      if (Array.isArray(o.itrf) && o.iw && o.ih) {
        const I = inv(trfOf({ trf: o.itrf })), F = trfOf(o);
        const R = mul(I, F); // frame space -> image pixel space
        const q = [apply(R, { x: 0, y: 0 }), apply(R, { x: pw, y: ph })];
        const u0 = Math.min(q[0].x, q[1].x) / o.iw, u1 = Math.max(q[0].x, q[1].x) / o.iw;
        const v0 = Math.min(q[0].y, q[1].y) / o.ih, v1 = Math.max(q[0].y, q[1].y) / o.ih;
        if (Math.abs(R[1]) < 1e-6 && Math.abs(R[2]) < 1e-6 && (u0 > 1e-4 || v0 > 1e-4 || u1 < 1 - 1e-4 || v1 < 1 - 1e-4) && u1 > u0 && v1 > v0) crop = [u0, v0, u1, v1];
      }
      push({ id: uid(), type: 'image', href, x: c.x - w / 2, y: c.y - h / 2, w, h, rot: d.rot, flip: d.sy < 0 ? true : undefined, crop, style: { ...defaultStyle(), fill: null, stroke: null, strokeWidth: 0 } } as Shape);
      break;
    }
    default: {
      if (Array.isArray(o.$)) { const kids: Shape[] = []; for (const c of o.$) convert(c, ctx, kids); out.push(...kids); }
    }
  }
}

export function gvdesignToDoc(json: J, name = 'Gravit 読み込み'): { doc: Doc; skipped: string[] } {
  if (!json || json['@'] !== 'scene') throw new Error('Gravit Designer / Corel Vector のファイルではありません');
  const skipped = new Set<string>();
  const ctx: Ctx = { defaults: new Map(), images: new Map(), missing: skipped };
  for (const e of json.dictionary?.entries ?? []) if (e?.uuid && typeof e.value === 'string') ctx.images.set(e.uuid, e.value);
  const scan = (o: J) => {
    if (o && typeof o === 'object') {
      if (o['@'] === 'style' && typeof o._sdf === 'number') ctx.defaults.set(o._sdf, o);
      for (const v of Object.values(o)) if (v && typeof v === 'object') scan(v);
    }
  };
  scan(json);
  const pages: Page[] = [];
  for (const pg of json.$ ?? []) {
    if (pg['@'] !== 'page') continue;
    const page: Page = { id: uid('p'), name: pg.name || `ページ ${pages.length + 1}`, w: (pg.w ?? 595.2756) * PT, h: (pg.h ?? 841.8898) * PT, layers: [], guides: { x: [], y: [] }, color: parseColor(pg.bck)?.hex ?? '#ffffff' };
    // top-level layers become layers; loose shapes go to a default layer
    const loose: Shape[] = [];
    for (const c of pg.$ ?? []) {
      if (c['@'] === 'layer') {
        const shapes: Shape[] = [];
        for (const k of c.$ ?? []) convert(k, ctx, shapes);
        const l: Layer = { ...newLayer(c.name || 'レイヤー'), children: shapes, visible: c.vis !== false };
        page.layers.push(l);
      } else convert(c, ctx, loose);
    }
    if (loose.length || !page.layers.length) page.layers.unshift({ ...newLayer('レイヤー'), children: loose });
    pages.push(page);
  }
  if (!pages.length) throw new Error('ページが見つかりません');
  const settings = defaultSettings();
  if (json.ut === 'cm' || json.ut === 'in' || json.ut === 'pt' || json.ut === 'px') settings.unit = json.ut;
  return { doc: { format: 'uchi-vector', version: 1, name, pages, settings }, skipped: [...skipped] };
}

export async function readGvdesign(bytes: Uint8Array, name?: string) {
  const raw = await gunzip(bytes);
  const json = JSON.parse(new TextDecoder().decode(raw));
  return gvdesignToDoc(json, name);
}

export { scale };
