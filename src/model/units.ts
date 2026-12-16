import type { Unit } from './types';

/** millimetres per unit */
export const MM_PER: Record<Unit, number> = { mm: 1, cm: 10, in: 25.4, pt: 25.4 / 72, px: 25.4 / 96 };
export const UNIT_LABEL: Record<Unit, string> = { mm: 'mm', cm: 'cm', in: 'in', pt: 'pt', px: 'px' };

export const toUnit = (mm: number, u: Unit) => mm / MM_PER[u];
export const fromUnit = (val: number, u: Unit) => val * MM_PER[u];
export const PT_TO_MM = 25.4 / 72;

export function formatNum(n: number, precision = 2): string {
  if (!isFinite(n)) return '';
  const f = 10 ** precision;
  let r = Math.round(n * f) / f;
  if (Object.is(r, -0)) r = 0;
  return String(r);
}
export function formatLen(mm: number, u: Unit, precision = 2, withUnit = true): string {
  return formatNum(toUnit(mm, u), precision) + (withUnit ? UNIT_LABEL[u] : '');
}

const UNIT_ALIASES: Record<string, Unit> = {
  mm: 'mm', 'ミリ': 'mm', cm: 'cm', 'センチ': 'cm', in: 'in', inch: 'in', '"': 'in', pt: 'pt', px: 'px',
};

/**
 * Evaluate a length expression such as "75mm", "7cm + 2", "(120-3*2)/2", "1in".
 * Numbers without unit are in `defUnit`. Returns millimetres, or null if invalid.
 */
export function parseLength(input: string, defUnit: Unit): number | null {
  const v = evalExpr(input, defUnit);
  return v === null ? null : fromUnit(v, defUnit);
}

/** Plain numeric expression (no units) e.g. angles: "45+90" */
export function parseNumber(input: string): number | null {
  return evalExpr(input, null);
}

function evalExpr(input: string, defUnit: Unit | null): number | null {
  const s = input.replace(/[，、]/g, '.').replace(/[０-９．＋－＊／（）]/g, (c) =>
    String.fromCharCode(c.charCodeAt(0) - 0xfee0)).replace(/×/g, '*').replace(/÷/g, '/').trim().replace(/^=/, '');
  if (!s) return null;
  let i = 0;
  const peek = () => s[i];
  const ws = () => { while (i < s.length && /\s/.test(s[i])) i++; };
  const unitSuffix = (val: number): number => {
    ws();
    const rest = s.slice(i);
    const m = /^(mm|cm|inch|in|pt|px|ミリ|センチ|")/i.exec(rest);
    if (m) {
      i += m[0].length;
      const u = UNIT_ALIASES[m[0].toLowerCase()];
      if (defUnit && u) return (val * MM_PER[u]) / MM_PER[defUnit];
    }
    return val;
  };
  const factor = (): number => {
    ws();
    const c = peek();
    if (c === '-') { i++; return -factor(); }
    if (c === '+') { i++; return factor(); }
    if (c === '(') {
      i++; const val = expr(); ws();
      if (peek() !== ')') throw new Error('paren'); i++;
      return unitSuffix(val);
    }
    const m = /^(\d+\.?\d*|\.\d+)(e[+-]?\d+)?/i.exec(s.slice(i));
    if (!m) throw new Error('num');
    i += m[0].length;
    return unitSuffix(parseFloat(m[0]));
  };
  const term = (): number => {
    let val = factor();
    for (;;) {
      ws(); const c = peek();
      if (c === '*') { i++; val *= factor(); } else if (c === '/') { i++; const d = factor(); val /= d; } else return val;
    }
  };
  const expr = (): number => {
    let val = term();
    for (;;) {
      ws(); const c = peek();
      if (c === '+') { i++; val += term(); } else if (c === '-') { i++; val -= term(); } else return val;
    }
  };
  try {
    const val = expr(); ws();
    if (i !== s.length || !isFinite(val)) return null;
    return val;
  } catch { return null; }
}

export const PAGE_PRESETS: { name: string; w: number; h: number }[] = [
  { name: 'A4', w: 210, h: 297 },
  { name: 'A3', w: 297, h: 420 },
  { name: 'A5', w: 148, h: 210 },
  { name: 'B5', w: 182, h: 257 },
  { name: 'B4', w: 257, h: 364 },
  { name: 'Letter', w: 215.9, h: 279.4 },
  { name: 'Legal', w: 215.9, h: 355.6 },
  { name: 'はがき', w: 100, h: 148 },
];
