// SVG rendering of the document (world space) and the editing overlay (screen space).
import { apply, type Vec } from '../model/geom';
import { dimGeometry, hasIn, hasOut, outline, pathData } from '../model/shapes';
import type { Shape } from '../model/types';
import { shapePrims } from '../io/prims';
import { primToSvg } from '../io/svg';
import type { Editor } from './editor';

const n = (x: number) => (Math.round(x * 100) / 100).toString();
export const SEL = '#1a8cff';

function shapeSvg(s: Shape, outlineMode: boolean): string {
  const prims = shapePrims(s);
  if (outlineMode) {
    return prims.map((p) => {
      if (p.kind === 'path') return `<path d="${pathData(p.subs)}" fill="none" stroke="#000" stroke-width="1" vector-effect="non-scaling-stroke"/>`;
      return primToSvg(p);
    }).join('');
  }
  return prims.map(primToSvg).join('');
}

export function renderDoc(ed: Editor, host: SVGGElement, hide: Set<string> = new Set()) {
  const page = ed.page, st = ed.doc.settings;
  const z = ed.view.zoom;
  const parts: string[] = [];
  parts.push(`<rect x="0" y="0" width="${page.w}" height="${page.h}" fill="${page.color || '#fff'}" filter="url(#pageShadow)"/>`);
  if (st.showGrid) {
    const minor = st.gridSize / Math.max(1, st.gridSubdiv);
    const showMinor = minor * z >= 6;
    const tl = ed.toWorld({ x: 0, y: 0 }), br = ed.toWorld({ x: ed.viewport.w, y: ed.viewport.h });
    const x0 = Math.max(0, tl.x), y0 = Math.max(0, tl.y), x1 = Math.min(page.w, br.x), y1 = Math.min(page.h, br.y);
    if (x1 > x0 && y1 > y0) {
      let d = '', dMajor = '';
      const step = showMinor ? minor : st.gridSize;
      if (step * z >= 3) {
        const sx = Math.ceil(x0 / step), ex = Math.floor(x1 / step);
        for (let i = sx; i <= ex; i++) {
          const x = i * step; const major = Math.abs(x / st.gridSize - Math.round(x / st.gridSize)) < 1e-6;
          const seg = `M${n(x)} ${n(y0)}V${n(y1)}`; if (major) dMajor += seg; else d += seg;
        }
        const sy = Math.ceil(y0 / step), ey = Math.floor(y1 / step);
        for (let i = sy; i <= ey; i++) {
          const y = i * step; const major = Math.abs(y / st.gridSize - Math.round(y / st.gridSize)) < 1e-6;
          const seg = `M${n(x0)} ${n(y)}H${n(x1)}`; if (major) dMajor += seg; else d += seg;
        }
      }
      parts.push(`<path d="${d}" stroke="#d8e4f0" stroke-width="${1 / z}" fill="none"/><path d="${dMajor}" stroke="#b9cde3" stroke-width="${1 / z}" fill="none"/>`);
    }
  }
  for (const l of page.layers) {
    if (!l.visible) continue;
    parts.push(`<g data-layer="${l.id}">`);
    for (const s of l.children) {
      if (s.hidden || hide.has(s.id)) continue;
      parts.push(`<g data-id="${s.id}">${shapeSvg(s, st.outline)}</g>`);
    }
    parts.push('</g>');
  }
  host.innerHTML = parts.join('');
}

// ---------------- overlay ----------------

export function screenPath(ed: Editor, s: Shape): string {
  const subs = s.type === 'dim' ? [...dimGeometry(s).lines] : outline(s);
  return pathData(subs, ed.viewMatrix());
}

export interface HandleInfo { kind: 'scale' | 'rotate'; index: number; p: Vec }

/** 8 scale handles in screen space for the current selection frame: tl t tr r br b bl l */
export function frameHandles(ed: Editor): { corners: Vec[]; handles: Vec[]; centre: Vec } | null {
  const f = ed.selectionFrame(); if (!f) return null;
  const M = f.M;
  const loc: Vec[] = [
    { x: 0, y: 0 }, { x: f.w / 2, y: 0 }, { x: f.w, y: 0 }, { x: f.w, y: f.h / 2 },
    { x: f.w, y: f.h }, { x: f.w / 2, y: f.h }, { x: 0, y: f.h }, { x: 0, y: f.h / 2 },
  ];
  const handles = loc.map((p) => ed.toScreen(apply(M, p)));
  const corners = [handles[0], handles[2], handles[4], handles[6]];
  const centre = ed.toScreen(apply(M, { x: f.w / 2, y: f.h / 2 }));
  return { corners, handles, centre };
}

export function renderOverlay(ed: Editor, host: SVGSVGElement, extra: string, snapLines: string) {
  const parts: string[] = [];
  const st = ed.doc.settings;
  // guides
  if (st.showGuides) {
    for (const x of ed.page.guides.x) { const sx = ed.toScreen({ x, y: 0 }).x; parts.push(`<line class="guide" data-guide="x" x1="${n(sx)}" x2="${n(sx)}" y1="0" y2="${ed.viewport.h}"/>`); }
    for (const y of ed.page.guides.y) { const sy = ed.toScreen({ x: 0, y }).y; parts.push(`<line class="guide" data-guide="y" y1="${n(sy)}" y2="${n(sy)}" x1="0" x2="${ed.viewport.w}"/>`); }
  }
  // hover
  if (ed.hoverId && !ed.selection.includes(ed.hoverId)) {
    const s = ed.shape(ed.hoverId);
    if (s) parts.push(`<path d="${screenPath(ed, s)}" fill="none" stroke="${SEL}" stroke-width="1.5" opacity="0.8"/>`);
  }
  const sel = ed.selectedShapes();
  const subMode = ed.tool === 'subselect';
  for (const s of sel) parts.push(`<path d="${screenPath(ed, s)}" fill="none" stroke="${SEL}" stroke-width="1"/>`);
  if (subMode) {
    for (const s of sel) if (s.type === 'path') parts.push(nodesSvg(ed, s));
  } else if (sel.length && ['pointer', 'rect', 'ellipse', 'polygon', 'star', 'text', 'line', 'dim'].includes(ed.tool)) {
    const fh = frameHandles(ed);
    if (fh) {
      const c = fh.corners;
      parts.push(`<path d="M${c.map((p) => `${n(p.x)} ${n(p.y)}`).join('L')}Z" fill="none" stroke="${SEL}" stroke-width="1" stroke-dasharray="${sel.length > 1 ? '4 3' : ''}"/>`);
      fh.handles.forEach((h, i) => {
        parts.push(`<rect class="handle" data-handle="${i}" x="${n(h.x - 4)}" y="${n(h.y - 4)}" width="8" height="8"/>`);
      });
      parts.push(`<circle cx="${n(fh.centre.x)}" cy="${n(fh.centre.y)}" r="2.5" fill="none" stroke="${SEL}" stroke-width="1"/>`);
    }
    if (sel.length === 1 && sel[0].type === 'dim') {
      const d = sel[0]; const g = dimGeometry(d);
      const pts = [{ x: d.x1, y: d.y1 }, { x: d.x2, y: d.y2 }, g.label.centre];
      pts.forEach((p) => { const q = ed.toScreen(p); parts.push(`<circle class="dimhandle" cx="${n(q.x)}" cy="${n(q.y)}" r="4.5"/>`); });
    }
  }
  parts.push(snapLines, extra);
  host.innerHTML = parts.join('');
}

function nodesSvg(ed: Editor, s: Shape & { type: 'path' }): string {
  const set = ed.nodeSel.get(s.id) ?? new Set<string>();
  const out: string[] = [];
  s.subpaths.forEach((sp, si) => {
    sp.nodes.forEach((nd, ni) => {
      const selected = set.has(`${si}:${ni}`);
      const prevSel = set.has(`${si}:${(ni - 1 + sp.nodes.length) % sp.nodes.length}`) || set.has(`${si}:${(ni + 1) % sp.nodes.length}`);
      const p = ed.toScreen(nd);
      if (selected || prevSel || set.size === 0 && sp.nodes.length < 3) {
        if (hasIn(nd) && (sp.closed || ni > 0)) { const h = ed.toScreen({ x: nd.ix, y: nd.iy }); out.push(`<line class="hline" x1="${n(p.x)}" y1="${n(p.y)}" x2="${n(h.x)}" y2="${n(h.y)}"/><circle class="hnode" data-h="${s.id}|${si}|${ni}|in" cx="${n(h.x)}" cy="${n(h.y)}" r="3.5"/>`); }
        if (hasOut(nd) && (sp.closed || ni < sp.nodes.length - 1)) { const h = ed.toScreen({ x: nd.ox, y: nd.oy }); out.push(`<line class="hline" x1="${n(p.x)}" y1="${n(p.y)}" x2="${n(h.x)}" y2="${n(h.y)}"/><circle class="hnode" data-h="${s.id}|${si}|${ni}|out" cx="${n(h.x)}" cy="${n(h.y)}" r="3.5"/>`); }
      }
      const cls = selected ? 'node sel' : 'node';
      const shape = nd.mode === 'corner' ? `<rect class="${cls}" x="${n(p.x - 3.5)}" y="${n(p.y - 3.5)}" width="7" height="7"/>` : `<circle class="${cls}" cx="${n(p.x)}" cy="${n(p.y)}" r="4"/>`;
      out.push(shape);
    });
  });
  return out.join('');
}

export function snapSvg(ed: Editor, guides: { axis: 'x' | 'y'; value: number; from: number; to: number }[], marker: Vec | null): string {
  const out: string[] = [];
  for (const g of guides) {
    if (g.axis === 'x') { const a = ed.toScreen({ x: g.value, y: g.from }), b = ed.toScreen({ x: g.value, y: g.to }); out.push(`<line class="snapline" x1="${n(a.x)}" y1="${n(a.y)}" x2="${n(b.x)}" y2="${n(b.y)}"/>`); }
    else { const a = ed.toScreen({ x: g.from, y: g.value }), b = ed.toScreen({ x: g.to, y: g.value }); out.push(`<line class="snapline" x1="${n(a.x)}" y1="${n(a.y)}" x2="${n(b.x)}" y2="${n(b.y)}"/>`); }
  }
  if (marker) { const p = ed.toScreen(marker); out.push(`<path class="snapmark" d="M${n(p.x - 5)} ${n(p.y - 5)}L${n(p.x + 5)} ${n(p.y + 5)}M${n(p.x + 5)} ${n(p.y - 5)}L${n(p.x - 5)} ${n(p.y + 5)}"/>`); }
  return out.join('');
}
