// PDF import: vector paths (with stroke/fill/dash) and text, via pdf.js. Lets old Corel Vector PDF patterns be edited.
import { apply, mul, type Mat } from '../model/geom';
import { newLayer } from '../model/doc';
import { defaultStyle, transformSubpaths, uid, node } from '../model/shapes';
import { syncTextBox, textLayout } from '../model/text';
import type { Page, PathNode, Shape, Style, SubPath, TextShape } from '../model/types';

const MM = 25.4 / 72;

let pdfjsP: Promise<typeof import('pdfjs-dist')> | null = null;
async function pdfjs() {
  if (!pdfjsP) {
    pdfjsP = (async () => {
      const lib = await import('pdfjs-dist');
      const worker = (await import('pdfjs-dist/build/pdf.worker.min.mjs?url')).default;
      lib.GlobalWorkerOptions.workerSrc = worker;
      return lib;
    })();
  }
  return pdfjsP;
}

function colorHex(c: any): string | null {
  if (typeof c === 'string') return c.startsWith('#') ? c.slice(0, 7) : c;
  if (Array.isArray(c) || ArrayBuffer.isView(c)) {
    const a = Array.from(c as ArrayLike<number>);
    return '#' + a.slice(0, 3).map((v) => Math.round(v).toString(16).padStart(2, '0')).join('');
  }
  return null;
}

function pathFromData(data: ArrayLike<number>): SubPath[] {
  const subs: SubPath[] = [];
  let cur: SubPath | null = null;
  let x = 0, y = 0;
  const ensure = () => { if (!cur) { cur = { nodes: [node(x, y)], closed: false }; subs.push(cur); } return cur as SubPath; };
  for (let i = 0; i < data.length;) {
    const op = data[i++];
    if (op === 0) { x = data[i++]; y = data[i++]; cur = { nodes: [node(x, y)], closed: false }; subs.push(cur); }
    else if (op === 1) { x = data[i++]; y = data[i++]; ensure().nodes.push(node(x, y)); }
    else if (op === 2) {
      const c1x = data[i++], c1y = data[i++], c2x = data[i++], c2y = data[i++]; x = data[i++]; y = data[i++];
      const sp = ensure(); const last = sp.nodes[sp.nodes.length - 1]; last.ox = c1x; last.oy = c1y;
      const n: PathNode = node(x, y); n.ix = c2x; n.iy = c2y; sp.nodes.push(n);
    } else if (op === 3) {
      const qx = data[i++], qy = data[i++]; const nx = data[i++], ny = data[i++];
      const sp = ensure(); const last = sp.nodes[sp.nodes.length - 1];
      last.ox = x + (2 / 3) * (qx - x); last.oy = y + (2 / 3) * (qy - y);
      const n: PathNode = node(nx, ny); n.ix = nx + (2 / 3) * (qx - nx); n.iy = ny + (2 / 3) * (qy - ny); sp.nodes.push(n);
      x = nx; y = ny;
    } else if (op === 4) {
      if (cur) {
        const c = cur as SubPath;
        const f = c.nodes[0], l = c.nodes[c.nodes.length - 1];
        if (c.nodes.length > 1 && Math.abs(f.x - l.x) < 1e-6 && Math.abs(f.y - l.y) < 1e-6) { f.ix = l.ix; f.iy = l.iy; c.nodes.pop(); }
        c.closed = true; x = f.x; y = f.y;
      }
      cur = null;
    } else break;
  }
  return subs.filter((s) => s.nodes.length > 1 || s.closed);
}

export async function pdfToPages(bytes: Uint8Array, opts: { text?: boolean } = {}): Promise<Page[]> {
  const lib = await pdfjs();
  const OPS = lib.OPS as any;
  const doc = await lib.getDocument({ data: bytes.slice() } as any).promise;
  const pages: Page[] = [];
  for (let pn = 1; pn <= doc.numPages; pn++) {
    const page = await doc.getPage(pn);
    const vp = page.getViewport({ scale: 1 });
    const base: Mat = mul([MM, 0, 0, MM, 0, 0], vp.transform as Mat);
    const ops = await page.getOperatorList();
    const shapes: Shape[] = [];
    type GS = { ctm: Mat; lw: number; dash: number[]; cap: Style['cap']; join: Style['join']; stroke: string | null; fill: string | null };
    let gs: GS = { ctm: [1, 0, 0, 1, 0, 0], lw: 1, dash: [], cap: 'butt', join: 'miter', stroke: '#000000', fill: '#000000' };
    const stack: GS[] = [];
    for (let i = 0; i < ops.fnArray.length; i++) {
      const fn = ops.fnArray[i], args = ops.argsArray[i] as any[];
      switch (fn) {
        case OPS.save: stack.push({ ...gs, dash: [...gs.dash] }); break;
        case OPS.restore: gs = stack.pop() ?? gs; break;
        case OPS.transform: gs.ctm = mul(gs.ctm, args as Mat); break;
        case OPS.setLineWidth: gs.lw = args[0]; break;
        case OPS.setDash: gs.dash = Array.from(args[0] ?? []); break;
        case OPS.setLineCap: gs.cap = (['butt', 'round', 'square'] as const)[args[0]] ?? 'butt'; break;
        case OPS.setLineJoin: gs.join = (['miter', 'round', 'bevel'] as const)[args[0]] ?? 'miter'; break;
        case OPS.setStrokeRGBColor: gs.stroke = colorHex(args[0]) ?? gs.stroke; break;
        case OPS.setFillRGBColor: gs.fill = colorHex(args[0]) ?? gs.fill; break;
        case OPS.setStrokeGray: gs.stroke = colorHex(args[0]) ?? '#000000'; break;
        case OPS.setFillGray: gs.fill = colorHex(args[0]) ?? '#000000'; break;
        case OPS.setGState: {
          for (const [k, v] of (args[0] ?? []) as [string, any][]) {
            if (k === 'LW') gs.lw = v; else if (k === 'D') gs.dash = Array.from(v?.[0] ?? []);
          }
          break;
        }
        case OPS.constructPath: {
          const paint = args[0];
          const data = Array.isArray(args[1]) ? args[1][0] : args[1];
          if (!data || paint === OPS.endPath) break;
          const doStroke = [OPS.stroke, OPS.closeStroke, OPS.fillStroke, OPS.eoFillStroke, OPS.closeFillStroke, OPS.closeEOFillStroke].includes(paint);
          const doFill = [OPS.fill, OPS.eoFill, OPS.fillStroke, OPS.eoFillStroke, OPS.closeFillStroke, OPS.closeEOFillStroke].includes(paint);
          if (!doStroke && !doFill) break;
          let subs = pathFromData(data);
          if (paint === OPS.closeStroke || paint === OPS.closeFillStroke || paint === OPS.closeEOFillStroke) subs = subs.map((s) => ({ ...s, closed: true }));
          if (!subs.length) break;
          const M = mul(base, gs.ctm);
          const k = Math.sqrt(Math.abs(M[0] * M[3] - M[1] * M[2]));
          const style = defaultStyle({
            fill: doFill ? gs.fill : null, stroke: doStroke ? gs.stroke : null,
            strokeWidth: Math.max(gs.lw * k, 0.05), dash: gs.dash.map((d) => d * k), cap: gs.cap, join: gs.join,
            fillRule: paint === OPS.eoFill || paint === OPS.eoFillStroke || paint === OPS.closeEOFillStroke ? 'evenodd' : 'nonzero',
          });
          shapes.push({ id: uid(), type: 'path', subpaths: transformSubpaths(subs, M), style });
          break;
        }
      }
    }
    if (opts.text !== false) {
      const tc = await page.getTextContent();
      for (const it of tc.items as any[]) {
        const str: string = it.str; if (!str || !str.trim()) continue;
        const t = it.transform as Mat;
        const sizePt = Math.hypot(t[2], t[3]);
        const p = apply(base, { x: t[4], y: t[5] });
        const ang = -(Math.atan2(t[1], t[0]) * 180) / Math.PI;
        const ts: TextShape = { id: uid(), type: 'text', x: p.x, y: p.y, w: 1, h: 1, rot: 0, text: str, fontSize: sizePt, align: 'left', lineHeight: 1.2, style: defaultStyle({ fill: '#000000', stroke: null }) };
        syncTextBox(ts);
        ts.y = p.y - textLayout(ts).lines[0].baseline;
        if (Math.abs(ang) > 0.01) {
          // rotate about the baseline origin
          ts.rot = ang;
          const c = { x: ts.x + ts.w / 2, y: ts.y + ts.h / 2 };
          const r = (ang * Math.PI) / 180;
          const dx = c.x - p.x, dy = c.y - p.y;
          const nc = { x: p.x + dx * Math.cos(r) - dy * Math.sin(r), y: p.y + dx * Math.sin(r) + dy * Math.cos(r) };
          ts.x = nc.x - ts.w / 2; ts.y = nc.y - ts.h / 2;
        }
        shapes.push(ts);
      }
    }
    const pg: Page = { id: uid('p'), name: `ページ ${pn}`, w: vp.width * MM, h: vp.height * MM, layers: [{ ...newLayer('PDF'), children: shapes }], guides: { x: [], y: [] }, color: '#ffffff' };
    pages.push(pg);
  }
  return pages;
}
