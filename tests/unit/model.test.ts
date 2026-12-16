import { describe, expect, it } from 'vitest';
import { parseLength, parseNumber, formatLen } from '../../src/model/units';
import {
  applyMatrix, makeDim, makeEllipse, makeRect, outline, pathData, shapeBounds, toPath, dimLabel, flatten, polyLength,
} from '../../src/model/shapes';
import { rotate, scale, translate } from '../../src/model/geom';
import { offsetClosed, offsetOpen } from '../../src/core/offset';
import { makeStitches, defaultStitch, stations } from '../../src/core/leather';
import { booleanOp, knifeCut } from '../../src/core/paperbridge';
import type { PathShape, RectShape } from '../../src/model/types';

describe('units', () => {
  it('parses lengths with units and math', () => {
    expect(parseLength('75mm', 'mm')).toBe(75);
    expect(parseLength('7cm', 'mm')).toBe(70);
    expect(parseLength('7 cm + 2', 'mm')).toBe(72);
    expect(parseLength('(120-3*2)/2', 'mm')).toBe(57);
    expect(parseLength('1in', 'mm')).toBeCloseTo(25.4);
    expect(parseLength('2.5', 'cm')).toBe(25);
    expect(parseLength('１０．５', 'mm')).toBe(10.5);
    expect(parseLength('abc', 'mm')).toBeNull();
    expect(parseLength('', 'mm')).toBeNull();
    expect(parseNumber('45+90')).toBe(135);
    expect(formatLen(32.5, 'mm')).toBe('32.5mm');
    expect(formatLen(70, 'cm', 1)).toBe('7cm');
  });
});

describe('shapes', () => {
  it('rect bounds and rounded outline', () => {
    const r = makeRect(10, 20, 27.5, 176);
    r.radii = [5, 5, 5, 5];
    const b = shapeBounds(r)!;
    expect(b.x).toBeCloseTo(10); expect(b.w).toBeCloseTo(27.5); expect(b.h).toBeCloseTo(176);
    expect(outline(r)[0].nodes.length).toBe(8);
    expect(pathData(outline(r))).toMatch(/^M10 25C10 22\.2386 12\.2386 20 15 20L32\.5 20C/);
  });
  it('rotation keeps the shape live, non-uniform scale on rotated rect converts to path', () => {
    const r = makeRect(0, 0, 40, 20);
    const r2 = applyMatrix(r, rotate(90, 20, 10)) as RectShape;
    expect(r2.type).toBe('rect');
    expect(r2.rot).toBeCloseTo(90);
    const b = shapeBounds(r2)!;
    expect(b.w).toBeCloseTo(20); expect(b.h).toBeCloseTo(40);
    const r3 = applyMatrix(makeRect(0, 0, 40, 20), rotate(30));
    const r4 = applyMatrix(r3, scale(2, 1));
    expect(r4.type).toBe('path');
  });
  it('scale changes size but keeps corner radius', () => {
    const r = makeRect(0, 0, 40, 20); r.radii = [3, 3, 3, 3];
    applyMatrix(r, scale(2, 1));
    expect(r.w).toBeCloseTo(80); expect(r.radii[0]).toBe(3);
    applyMatrix(r, translate(5, 5));
    expect(r.x).toBeCloseTo(5);
  });
  it('ellipse converts to path with 4 nodes', () => {
    const p = toPath(makeEllipse(0, 0, 19, 11)) as PathShape;
    expect(p.subpaths[0].nodes.length).toBe(4);
    const L = polyLength(flatten(p.subpaths, 0.001)[0]);
    // Ramanujan approximation of the ellipse perimeter
    const a = 9.5, b = 5.5; const h = ((a - b) / (a + b)) ** 2;
    expect(L).toBeCloseTo(Math.PI * (a + b) * (1 + (3 * h) / (10 + Math.sqrt(4 - 3 * h))), 1);
  });
  it('dimension label', () => {
    const d = makeDim({ x: 0, y: 0 }, { x: 75, y: 0 });
    expect(dimLabel(d)).toBe('75mm');
    d.text = '幅 {d}';
    expect(dimLabel(d)).toBe('幅 75mm');
  });
});

describe('offset & stitches', () => {
  it('insets a rectangle by 3mm', () => {
    const r = makeRect(0, 0, 100, 50);
    const o = offsetClosed(outline(r), -3);
    expect(o.length).toBe(1);
    const b = shapeBounds({ id: 'x', type: 'path', subpaths: o, style: r.style })!;
    expect(b.x).toBeCloseTo(3, 3); expect(b.w).toBeCloseTo(94, 3); expect(b.h).toBeCloseTo(44, 3);
  });
  it('offsets an open line to one side', () => {
    const o = offsetOpen([{ closed: false, nodes: [{ x: 0, y: 0, ix: 0, iy: 0, ox: 0, oy: 0, mode: 'corner' }, { x: 10, y: 0, ix: 10, iy: 0, ox: 10, oy: 0, mode: 'corner' }] }], 2);
    expect(o[0].nodes[0].y).toBeCloseTo(2);
  });
  it('places holes on corners with even spacing', () => {
    const pts = [{ x: 0, y: 0 }, { x: 40, y: 0 }, { x: 40, y: 20 }, { x: 0, y: 20 }];
    const st = stations(pts, true, 4, true, 30);
    expect(st.length).toBe(30); // 10+5+10+5
    for (const c of pts) expect(st.some((s) => Math.hypot(s.p.x - c.x, s.p.y - c.y) < 1e-9)).toBe(true);
  });
  it('makes stitch line and holes for a key case', () => {
    const r = makeRect(0, 0, 27.5, 176); r.radii = [8, 8, 8, 8];
    const res = makeStitches(r, { ...defaultStitch(), holes: 'slit' });
    expect(res.shapes.length).toBe(2);
    expect(res.count).toBeGreaterThan(80);
    for (const p of res.actualPitch) expect(Math.abs(p - 4)).toBeLessThan(0.6);
  });
});

describe('path ops', () => {
  it('unites two rects', () => {
    const a = makeRect(0, 0, 10, 10), b = makeRect(5, 0, 10, 10);
    const u = booleanOp('unite', [outline(a), outline(b)]);
    const bb = shapeBounds({ id: 'u', type: 'path', subpaths: u, style: a.style })!;
    expect(bb.w).toBeCloseTo(15);
  });
  it('knife splits a rect into two closed pieces', () => {
    const r = makeRect(0, 0, 20, 10);
    const res = knifeCut(outline(r), { x: 10, y: -5 }, { x: 10, y: 15 });
    expect(res).not.toBeNull();
    expect(res!.length).toBe(2);
    for (const piece of res!) {
      expect(piece[0].closed).toBe(true);
      const bb = shapeBounds({ id: 'k', type: 'path', subpaths: piece, style: r.style })!;
      expect(bb.w).toBeCloseTo(10);
    }
  });
});
