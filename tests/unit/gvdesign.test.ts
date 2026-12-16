import { describe, expect, it } from 'vitest';
import { gvdesignToDoc } from '../../src/io/gvdesign';

const PNG = 'data:application/octet-stream;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==';
const scene = (kids: any[], dict: any[] = []) => ({ '@': 'scene', ut: 'mm', dictionary: { entries: dict }, $: [{ '@': 'page', w: 595.2756, h: 841.8898, name: 'P', $: kids }] });
const shapes = (j: any) => gvdesignToDoc(j).doc.pages[0].layers.flatMap((l) => l.children);

describe('gvdesign import', () => {
  it('imports a regular hexagon (default 6 points) as a closed path', () => {
    const s = shapes(scene([{ '@': 'polygon', cx: 0, cy: 0, or: 72, ir: 72 * Math.cos(Math.PI / 6), oa: 0, ia: Math.PI / 6, trf: [1, 0, 0, 1, 144, 144] }]));
    expect(s).toHaveLength(1);
    const p = s[0] as any;
    expect(p.type).toBe('path');
    expect(p.subpaths[0].closed).toBe(true);
    expect(p.subpaths[0].nodes).toHaveLength(6); // inner points on the edges are dropped
    expect(p.subpaths[0].nodes[0].x).toBeCloseTo((144 + 72) * 25.4 / 72, 6);
  });
  it('imports a 5-point star with 10 nodes', () => {
    const s = shapes(scene([{ '@': 'polygon', pts: 5, cx: 0, cy: 0, or: 100, ir: 50, oa: 0, ia: Math.PI / 5, trf: [1, 0, 0, 1, 0, 0] }]));
    expect((s[0] as any).subpaths[0].nodes).toHaveLength(10);
  });
  it('imports embedded images with an unknown MIME type and a crop frame', () => {
    const s = shapes(scene([{ '@': 'image', url: 'dictionary://A', iw: 100, ih: 50, pw: 100, ph: 50, itrf: [1, 0, 0, 1, 0, 0], trf: [0.5, 0, 0, 1, 25, 0] }], [{ uuid: 'A', value: PNG }]));
    const im = s[0] as any;
    expect(im.type).toBe('image');
    expect(im.href.startsWith('data:image/png;base64,')).toBe(true);
    // frame covers image pixels 25..75 horizontally
    expect(im.crop[0]).toBeCloseTo(0.25, 6);
    expect(im.crop[2]).toBeCloseTo(0.75, 6);
    expect(im.w).toBeCloseTo(50 * 25.4 / 72, 6);
  });
});
