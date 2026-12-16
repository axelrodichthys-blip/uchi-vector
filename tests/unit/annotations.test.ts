import { describe, expect, it } from 'vitest';
import { formatMm, nextPartNumber, NOTE_TEXT, partLabel, scaleCheck, titleBlock } from '../../src/core/annotations';
import { boundsOf, makeText } from '../../src/model/shapes';
import { newDoc } from '../../src/model/doc';
import type { GroupShape, TextShape } from '../../src/model/types';

const texts = (g: GroupShape) => g.children.filter((c): c is TextShape => c.type === 'text').map((t) => t.text);

describe('pattern notes', () => {
  it('formats lengths with one decimal', () => {
    expect(formatMm(108)).toBe('108mm');
    expect(formatMm(150.5)).toBe('150.5mm');
    expect(formatMm(61.8049)).toBe('61.8mm');
  });

  it('labels a part with its outer size, centred in it', () => {
    const [g] = partLabel({ x: 51, y: 40, w: 108, h: 150.5 }, 'パーツ1') as GroupShape[];
    expect(texts(g)).toEqual(['パーツ1', '横 108mm × 縦 150.5mm']);
    const b = boundsOf([g])!;
    expect(b.x + b.w / 2).toBeCloseTo(51 + 54, 1);
    expect(b.y + b.h / 2).toBeCloseTo(40 + 75.25, 1);
  });

  it('writes the notes in English when asked', () => {
    const [g] = partLabel({ x: 0, y: 0, w: 108, h: 61.8 }, 'Part 2', 'en') as GroupShape[];
    expect(texts(g)).toEqual(['Part 2', 'W 108mm × H 61.8mm']);
    const page = newDoc().pages[0];
    const sc = texts(scaleCheck(page, 'en')[0] as GroupShape);
    expect(sc).toEqual(['10mm', '50mm', NOTE_TEXT.en.scaleNote]);
    expect(sc.join(' ')).not.toMatch(/[ぁ-んァ-ン]/);
    expect(NOTE_TEXT.en.printNote).not.toMatch(/[ぁ-んァ-ン]/);
  });

  it('numbers parts after the highest existing label', () => {
    const doc = newDoc();
    const page = doc.pages[0];
    expect(nextPartNumber(page)).toBe(1);
    page.layers[0].children.push(makeText(0, 0, 'パーツ1'), makeText(0, 0, 'パーツ3'));
    expect(nextPartNumber(page)).toBe(4);
    page.layers[0].children.push(makeText(0, 0, 'Part 5'));
    expect(nextPartNumber(page)).toBe(6);
  });

  it('draws a true-size 10mm square and 50mm ruler inside the page', () => {
    const page = newDoc().pages[0];
    const [g] = scaleCheck(page) as GroupShape[];
    const sq = g.children.find((c) => c.type === 'rect')!;
    expect(boundsOf([sq])).toEqual(expect.objectContaining({ w: 10, h: 10 }));
    const lines = g.children.filter((c) => c.type === 'path');
    const bar = boundsOf([lines[0]])!;
    expect(bar.w).toBeCloseTo(50, 6);
    expect(lines.length).toBe(7); // ruler + 6 ticks
    const b = boundsOf([g])!;
    expect(b.x).toBeGreaterThan(0);
    expect(b.y + b.h).toBeLessThan(page.h);
    expect(b.x + b.w).toBeLessThan(page.w);
  });

  it('leaves out an empty printing note', () => {
    const page = newDoc().pages[0];
    expect(texts(titleBlock(page, 'タイトル', '')[0] as GroupShape)).toEqual(['タイトル']);
    expect(texts(titleBlock(page, 'タイトル', '注意')[0] as GroupShape)).toEqual(['タイトル', '注意']);
  });
});
