// DXF (R12, ASCII) export for laser cutters / cutting plotters. Units: millimetres. Curves are flattened.
import { flatten } from '../model/shapes';
import type { Page } from '../model/types';
import { pagePrims } from './prims';

export function pageToDxf(page: Page, tolerance = 0.02): string {
  const out: string[] = [];
  const g = (code: number, val: string | number) => { out.push(String(code), typeof val === 'number' ? fmt(val) : val); };
  const fmt = (n: number) => (Math.round(n * 10000) / 10000).toString();
  g(0, 'SECTION'); g(2, 'HEADER');
  g(9, '$ACADVER'); g(1, 'AC1009');
  g(9, '$INSUNITS'); g(70, 4);
  g(9, '$MEASUREMENT'); g(70, 1);
  g(0, 'ENDSEC');
  g(0, 'SECTION'); g(2, 'ENTITIES');
  const prims = pagePrims(page, { textAsPaths: true });
  for (const p of prims) {
    if (p.kind !== 'path') continue;
    if (!p.style.stroke && !p.style.fill) continue;
    for (const poly of flatten(p.subs, tolerance)) {
      if (poly.pts.length < 2) continue;
      g(0, 'POLYLINE'); g(8, '0'); g(66, 1); g(70, poly.closed ? 1 : 0);
      for (const pt of poly.pts) { g(0, 'VERTEX'); g(8, '0'); g(10, pt.x); g(20, page.h - pt.y); g(30, 0); }
      g(0, 'SEQEND'); g(8, '0');
    }
  }
  g(0, 'ENDSEC'); g(0, 'EOF');
  return out.join('\n') + '\n';
}
