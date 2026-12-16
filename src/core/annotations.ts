// Ready-made notes for printed patterns: a title block, a scale check and part labels.
import type { NoteLang, Page, Shape, TextShape } from '../model/types';
import type { Box } from '../model/geom';
import { defaultStyle, makeGroup, makeLine, makeRect, makeText } from '../model/shapes';

const DARK = '#333333';
const GREY = '#555555';

/** Wording of the notes in each language. */
export const NOTE_TEXT: Record<NoteLang, { title: string; printNote: string; scaleNote: string; part: string; size: (w: string, h: string) => string }> = {
  ja: {
    title: '型紙',
    printNote: '実寸データです。印刷時は「実際のサイズ／倍率100%」を選んでください',
    scaleNote: '印刷後、□が10mm・線が50mmになって\nいるか定規で確認してください',
    part: 'パーツ',
    size: (w, h) => `横 ${w} × 縦 ${h}`,
  },
  en: {
    title: 'Pattern',
    printNote: 'Actual-size data. Print at "Actual size" / 100% scale (do not fit to page).',
    scaleNote: 'After printing, check with a ruler that\nthe square is 10mm and the line is 50mm.',
    part: 'Part ',
    size: (w, h) => `W ${w} × H ${h}`,
  },
};
export const DEFAULT_PRINT_NOTE = NOTE_TEXT.ja.printNote;
export const SCALE_NOTE = NOTE_TEXT.ja.scaleNote;

function text(x: number, y: number, s: string, pt: number, color: string, align: TextShape['align'] = 'left') {
  const t = makeText(x, y, s, pt, defaultStyle({ fill: color, stroke: null }));
  t.align = align;
  if (align === 'center') t.x = x - t.w / 2;
  else if (align === 'right') t.x = x - t.w;
  return t;
}

/** Lengths like 108, 150.5 or 61.8 (one decimal, trailing .0 dropped). */
export function formatMm(v: number) {
  return `${Math.round(v * 10) / 10}mm`;
}

/** Title in 14pt with a smaller printing note under it, at the top-left of the page. */
export function titleBlock(page: Page, title: string, note: string, margin = 12): Shape[] {
  const kids: Shape[] = [];
  const t = text(margin, margin, title, 14, DARK);
  kids.push(t);
  if (note.trim()) kids.push(text(margin, t.y + t.h + 0.6, note, 9, GREY));
  const g = makeGroup(kids); g.name = title.split('\n')[0] || 'タイトル';
  return [g];
}

/** A 10mm square and a 50mm ruler with a note, at the bottom-left of the page. */
export function scaleCheck(page: Page, lang: NoteLang = 'ja', margin = 12): Shape[] {
  const ox = margin, oy = page.h - margin - 16;
  const line = () => defaultStyle();
  const kids: Shape[] = [];
  kids.push(makeRect(ox, oy, 10, 10, line()));
  kids.push(text(ox + 5, oy + 11.2, '10mm', 8, GREY, 'center'));
  const bx = ox + 22, by = oy + 4;
  kids.push(makeLine({ x: bx, y: by }, { x: bx + 50, y: by }, line()));
  for (let i = 0; i <= 5; i++) kids.push(makeLine({ x: bx + i * 10, y: by - 2 }, { x: bx + i * 10, y: by + 2 }, line()));
  kids.push(text(bx + 25, by + 3, '50mm', 8, GREY, 'center'));
  kids.push(text(bx + 58, oy - 0.5, NOTE_TEXT[lang].scaleNote, 8, GREY));
  const g = makeGroup(kids); g.name = lang === 'en' ? 'Scale check' : 'スケール確認';
  return [g];
}

/** Next free number for “パーツN” / “Part N” labels on the page. */
export function nextPartNumber(page: Page) {
  let max = 0;
  const walk = (list: Shape[]) => list.forEach((s) => {
    if (s.type === 'group') walk(s.children);
    else if (s.type === 'text') { const m = /^(?:パーツ|part)\s*(\d+)$/i.exec(s.text.trim()); if (m) max = Math.max(max, +m[1]); }
  });
  page.layers.forEach((l) => walk(l.children));
  return max + 1;
}

/** Part name and its outer size (W × H), centred in the part. */
export function partLabel(bounds: Box, name: string, lang: NoteLang = 'ja'): Shape[] {
  const cx = bounds.x + bounds.w / 2, cy = bounds.y + bounds.h / 2;
  const nameT = text(cx, 0, name, 14, DARK, 'center');
  const sizeT = text(cx, 0, NOTE_TEXT[lang].size(formatMm(bounds.w), formatMm(bounds.h)), 9.5, GREY, 'center');
  const total = nameT.h + 0.8 + sizeT.h;
  nameT.y = cy - total / 2;
  sizeT.y = nameT.y + nameT.h + 0.8;
  const g = makeGroup([nameT, sizeT]); g.name = name;
  return [g];
}
