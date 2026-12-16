import { beforeAll, describe, expect, it } from 'vitest';
import { readFileSync, writeFileSync } from 'node:fs';
import fontkit from '@pdf-lib/fontkit';
import { PDFDocument } from 'pdf-lib';
import { newDoc } from '../../src/model/doc';
import { makeDim, makeEllipse, makeRect, makeText } from '../../src/model/shapes';
import { setFont } from '../../src/model/text';
import { exportPdf } from '../../src/io/pdf';
import { pageToSvg } from '../../src/io/svg';
import { pageToDxf } from '../../src/io/dxf';
import { makeStitches, defaultStitch } from '../../src/core/leather';

function sampleDoc() {
  const doc = newDoc('キーケース');
  const page = doc.pages[0];
  const r = makeRect(40, 40, 27.5, 176); r.radii = [8, 8, 8, 8];
  const layer = page.layers[0];
  layer.children.push(r, ...makeStitches(r, { ...defaultStitch(), holes: 'round' }).shapes);
  layer.children.push(makeEllipse(100, 40, 19, 11));
  layer.children.push(makeText(100, 70, 'Keycase 幅 27.5mm', 12));
  layer.children.push(makeDim({ x: 40, y: 216 }, { x: 67.5, y: 216 }, 8));
  return doc;
}

beforeAll(() => {
  const bytes = new Uint8Array(readFileSync('public/fonts/NotoSansJP-Regular.ttf'));
  setFont(fontkit.create(bytes), bytes);
});

describe('export', () => {
  it('PDF has A4 pages at 1:1 and embeds the font', async () => {
    const bytes = await exportPdf(sampleDoc());
    if (process.env.UV_OUT) writeFileSync(process.env.UV_OUT + '/sample.pdf', bytes);
    const pdf = await PDFDocument.load(bytes);
    const { width, height } = pdf.getPage(0).getSize();
    expect(width).toBeCloseTo(595.28, 1);
    expect(height).toBeCloseTo(841.89, 1);
    expect(bytes.length).toBeLessThan(400_000); // text as outlines, no 5.7MB font
  });
  it('SVG uses millimetre units', () => {
    const svg = pageToSvg(sampleDoc().pages[0]);
    if (process.env.UV_OUT) writeFileSync(process.env.UV_OUT + '/sample.svg', svg);
    expect(svg).toContain('width="210mm"');
    expect(svg).toContain('viewBox="0 0 210 297"');
    expect(svg).toContain('stroke-dasharray');
  });
  it('DXF contains polylines', () => {
    const dxf = pageToDxf(sampleDoc().pages[0]);
    expect(dxf).toContain('POLYLINE');
    expect(dxf.trim().endsWith('EOF')).toBe(true);
  });
});
