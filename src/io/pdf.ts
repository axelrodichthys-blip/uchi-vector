// PDF export at true 1:1 scale (mm -> pt). Vectors stay vectors; Japanese text is embedded as a font subset.
import {
  PDFDocument, PDFOperator, PDFOperatorNames, rgb, LineCapStyle, LineJoinStyle,
  appendBezierCurve, closePath, concatTransformationMatrix, fill, fillAndStroke, lineTo, moveTo,
  popGraphicsState, pushGraphicsState, setDashPattern, setFillingRgbColor, setLineCap, setLineJoin, setLineWidth,
  setStrokingRgbColor, stroke, type PDFFont, type PDFPage,
} from 'pdf-lib';
import { mul, type Mat } from '../model/geom';
import { hasIn, hasOut } from '../model/shapes';
import type { Doc, Page, SubPath } from '../model/types';
import { hexToRgb, pagePrims, type Prim, type PrimOptions } from './prims';

const K = 72 / 25.4; // pt per mm

function pathOps(subs: SubPath[]): PDFOperator[] {
  const ops: PDFOperator[] = [];
  for (const sp of subs) {
    const ns = sp.nodes; if (!ns.length) continue;
    ops.push(moveTo(ns[0].x, ns[0].y));
    const segs = sp.closed ? ns.length : ns.length - 1;
    for (let i = 0; i < segs; i++) {
      const a = ns[i], b = ns[(i + 1) % ns.length];
      if (!hasOut(a) && !hasIn(b)) ops.push(lineTo(b.x, b.y));
      else ops.push(appendBezierCurve(a.ox, a.oy, b.ix, b.iy, b.x, b.y));
    }
    if (sp.closed) ops.push(closePath());
  }
  return ops;
}

async function imageFromHref(pdf: PDFDocument, href: string) {
  const m = /^data:image\/(png|jpe?g);base64,/.exec(href);
  if (m) {
    const bytes = Uint8Array.from(atob(href.slice(m[0].length)), (c) => c.charCodeAt(0));
    return m[1] === 'png' ? pdf.embedPng(bytes) : pdf.embedJpg(bytes);
  }
  // other formats: rasterise through a canvas
  const img = new Image(); img.src = href; await img.decode();
  const c = document.createElement('canvas'); c.width = img.naturalWidth; c.height = img.naturalHeight;
  c.getContext('2d')!.drawImage(img, 0, 0);
  const data = c.toDataURL('image/png');
  return pdf.embedPng(Uint8Array.from(atob(data.split(',')[1]), (ch) => ch.charCodeAt(0)));
}

function drawPrim(page: PDFPage, p: Prim, base: Mat, font: PDFFont | null, images: Map<string, any>) {
  if (p.kind === 'path') {
    const st = p.style;
    const doFill = !!st.fill, doStroke = !!st.stroke && st.strokeWidth > 0;
    if (!doFill && !doStroke) return;
    const ops: PDFOperator[] = [pushGraphicsState(), concatTransformationMatrix(...base)];
    if (doFill) { const [r, g, b] = hexToRgb(st.fill!); ops.push(setFillingRgbColor(r, g, b)); }
    if (doStroke) {
      const [r, g, b] = hexToRgb(st.stroke!);
      ops.push(setStrokingRgbColor(r, g, b), setLineWidth(st.strokeWidth));
      ops.push(setLineCap(st.cap === 'round' ? LineCapStyle.Round : st.cap === 'square' ? LineCapStyle.Projecting : LineCapStyle.Butt));
      ops.push(setLineJoin(st.join === 'round' ? LineJoinStyle.Round : st.join === 'bevel' ? LineJoinStyle.Bevel : LineJoinStyle.Miter));
      if (st.dash.length) ops.push(setDashPattern(st.dash, 0));
    }
    ops.push(...pathOps(p.subs));
    const eo = st.fillRule === 'evenodd';
    if (doFill && doStroke) ops.push(eo ? PDFOperator.of(PDFOperatorNames.FillEvenOddAndStroke) : fillAndStroke());
    else if (doFill) ops.push(eo ? PDFOperator.of(PDFOperatorNames.FillEvenOdd) : fill());
    else ops.push(stroke());
    ops.push(popGraphicsState());
    page.pushOperators(...ops);
  } else if (p.kind === 'text') {
    if (!font) return;
    const [r, g, b] = hexToRgb(p.style.fill ?? '#000000');
    for (const line of p.lines) {
      if (!line.text) continue;
      // glyph space (y up, origin at baseline) -> local -> world -> PDF
      const M = mul(base, mul(p.M, [1, 0, 0, -1, line.x, line.baseline]));
      page.pushOperators(pushGraphicsState(), concatTransformationMatrix(...M));
      page.drawText(line.text, { x: 0, y: 0, size: p.size, font, color: rgb(r, g, b), opacity: p.style.opacity });
      page.pushOperators(popGraphicsState());
    }
  } else if (p.kind === 'image') {
    const img = images.get(p.href);
    if (!img) return;
    if (p.crop) {
      // clip to the frame, then draw the whole image positioned so the crop window fills it
      const [u0, v0, u1, v1] = p.crop, fw = p.w / (u1 - u0), fh = p.h / (v1 - v0);
      const F = mul(base, p.M);
      page.pushOperators(pushGraphicsState(), concatTransformationMatrix(...F),
        moveTo(0, 0), lineTo(p.w, 0), lineTo(p.w, p.h), lineTo(0, p.h), closePath(),
        PDFOperator.of(PDFOperatorNames.ClipNonZero), PDFOperator.of(PDFOperatorNames.EndPath),
        concatTransformationMatrix(fw, 0, 0, -fh, -u0 * fw, -v0 * fh + fh));
      page.drawImage(img, { x: 0, y: 0, width: 1, height: 1, opacity: p.opacity });
      page.pushOperators(popGraphicsState());
      return;
    }
    const M = mul(base, mul(p.M, [p.w, 0, 0, -p.h, 0, p.h]));
    page.pushOperators(pushGraphicsState(), concatTransformationMatrix(...M));
    page.drawImage(img, { x: 0, y: 0, width: 1, height: 1, opacity: p.opacity });
    page.pushOperators(popGraphicsState());
  }
}

export interface PdfExportOptions extends PrimOptions { pages?: Page[] }

export async function exportPdf(doc: Doc, opts: PdfExportOptions = {}): Promise<Uint8Array> {
  const pdf = await PDFDocument.create();
  pdf.setTitle(doc.name); pdf.setCreator('uchi-vector'); pdf.setProducer('uchi-vector PDF exporter');
  const pages = opts.pages ?? doc.pages;
  const prims = pages.map((pg) => pagePrims(pg, { ...opts, textAsPaths: true }));
  // Text is written as vector outlines: exact glyph shapes, no font embedding problems, small files.
  const font: PDFFont | null = null;
  const images = new Map<string, any>();
  for (const list of prims) for (const p of list) {
    if (p.kind === 'image' && !images.has(p.href)) {
      try { images.set(p.href, await imageFromHref(pdf, p.href)); } catch (e) { console.warn('image embed failed', e); }
    }
  }
  pages.forEach((pg, i) => {
    const page = pdf.addPage([pg.w * K, pg.h * K]);
    if (pg.color && pg.color.toLowerCase() !== '#ffffff') {
      const [r, g, b] = hexToRgb(pg.color);
      page.drawRectangle({ x: 0, y: 0, width: pg.w * K, height: pg.h * K, color: rgb(r, g, b) });
    }
    // world (mm, y down) -> PDF (pt, y up)
    const base: Mat = [K, 0, 0, -K, 0, pg.h * K];
    for (const p of prims[i]) drawPrim(page, p, base, font, images);
  });
  return pdf.save();
}
