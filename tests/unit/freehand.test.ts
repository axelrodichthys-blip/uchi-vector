import { describe, expect, it } from 'vitest';
import { fitFreehand, followFactor, stabilize } from '../../src/core/freehand';

// a gentle arc in mm with deterministic hand shake, as drawn at 3 px/mm
function shakyArc() {
  let seed = 11;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647 - 0.5);
  const pts = [];
  for (let i = 0; i <= 150; i++) {
    const t = i / 150;
    pts.push({ x: t * 120 + rnd() * 2, y: -Math.sin(t * Math.PI) * 25 + rnd() * 2 });
  }
  return pts;
}

describe('freehand stabiliser', () => {
  it('does nothing at 0 and follows less as the setting rises', () => {
    expect(followFactor(0)).toBe(1);
    expect(followFactor(50)).toBeLessThan(followFactor(10));
    expect(followFactor(100)).toBeGreaterThan(0);
    const raw = shakyArc();
    expect(stabilize(raw, 0)).toEqual(raw);
  });

  it('still starts and ends where the stroke was drawn', () => {
    const raw = shakyArc();
    const sub = fitFreehand(raw, 100, 3);
    const first = sub.nodes[0], last = sub.nodes[sub.nodes.length - 1];
    expect(Math.hypot(first.x - raw[0].x, first.y - raw[0].y)).toBeLessThan(0.01);
    expect(Math.hypot(last.x - raw[raw.length - 1].x, last.y - raw[raw.length - 1].y)).toBeLessThan(0.01);
  });

  it('gives smoother curves with fewer nodes as the setting rises', () => {
    const raw = shakyArc();
    const n = (v: number) => fitFreehand(raw, v, 3).nodes.length;
    expect(n(0)).toBeGreaterThan(n(40));
    expect(n(40)).toBeGreaterThan(n(100));
    expect(n(100)).toBeLessThanOrEqual(6);
  });
});
