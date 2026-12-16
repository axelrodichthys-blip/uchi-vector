import { pathData } from '../model/shapes';
import { FONT_FAMILY } from '../model/text';
import type { Page, Style } from '../model/types';
import { pagePrims, type Prim, type PrimOptions } from './prims';

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const n = (x: number) => String(Math.round(x * 10000) / 10000);

export function styleAttrs(st: Style, forText = false): string {
  const a: string[] = [];
  a.push(`fill="${st.fill ?? 'none'}"`);
  if (st.fill && st.fillOpacity < 1) a.push(`fill-opacity="${st.fillOpacity}"`);
  if (st.fill && st.fillRule === 'evenodd') a.push('fill-rule="evenodd"');
  if (st.stroke && !forText) {
    a.push(`stroke="${st.stroke}"`, `stroke-width="${n(st.strokeWidth)}"`);
    if (st.strokeOpacity < 1) a.push(`stroke-opacity="${st.strokeOpacity}"`);
    if (st.dash.length) a.push(`stroke-dasharray="${st.dash.map(n).join(' ')}"`);
    if (st.cap !== 'butt') a.push(`stroke-linecap="${st.cap}"`);
    if (st.join !== 'miter') a.push(`stroke-linejoin="${st.join}"`);
  } else if (!forText) a.push('stroke="none"');
  if (st.opacity < 1) a.push(`opacity="${st.opacity}"`);
  return a.join(' ');
}

export function primToSvg(p: Prim): string {
  switch (p.kind) {
    case 'path': return `<path d="${pathData(p.subs)}" ${styleAttrs(p.style)}/>`;
    case 'image':
      if (p.crop) {
        const [u0, v0, u1, v1] = p.crop, fw = p.w / (u1 - u0), fh = p.h / (v1 - v0);
        return `<g transform="matrix(${p.M.map(n).join(' ')})"${p.opacity < 1 ? ` opacity="${p.opacity}"` : ''}><svg width="${n(p.w)}" height="${n(p.h)}" viewBox="0 0 ${n(p.w)} ${n(p.h)}" preserveAspectRatio="none" overflow="hidden"><image href="${esc(p.href)}" x="${n(-u0 * fw)}" y="${n(-v0 * fh)}" width="${n(fw)}" height="${n(fh)}" preserveAspectRatio="none"/></svg></g>`;
      }
      return `<image href="${esc(p.href)}" width="${n(p.w)}" height="${n(p.h)}" preserveAspectRatio="none" transform="matrix(${p.M.map(n).join(' ')})"${p.opacity < 1 ? ` opacity="${p.opacity}"` : ''}/>`;
    case 'text': {
      const spans = p.lines.map((l) => `<tspan x="${n(l.x)}" y="${n(l.baseline)}">${esc(l.text) || ' '}</tspan>`).join('');
      return `<text font-family="'${FONT_FAMILY}', 'Noto Sans JP', sans-serif" font-size="${n(p.size)}" ${styleAttrs({ ...p.style, fill: p.style.fill ?? '#000000' }, true)} transform="matrix(${p.M.map(n).join(' ')})" xml:space="preserve">${spans}</text>`;
    }
  }
}

/** Export one page as a standalone SVG with millimetre units (1:1 scale). */
export function pageToSvg(page: Page, opts: PrimOptions = {}): string {
  const body = pagePrims(page, opts).map(primToSvg).join('\n');
  const bg = page.color && page.color !== '#ffffff' ? `<rect width="${n(page.w)}" height="${n(page.h)}" fill="${page.color}"/>` : '';
  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="${n(page.w)}mm" height="${n(page.h)}mm" viewBox="0 0 ${n(page.w)} ${n(page.h)}">
<title>${esc(page.name)}</title>
${bg}${body}
</svg>`;
}
