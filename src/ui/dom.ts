// Tiny DOM helpers and the unit-aware numeric field used throughout the inspector.
import type { Unit } from '../model/types';
import { formatNum, fromUnit, parseLength, parseNumber, toUnit } from '../model/units';

type Attrs = Record<string, any>;
export function h<K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Attrs = {}, ...kids: (Node | string | null | undefined | false)[]): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v);
    else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
    else if (k === 'html') el.innerHTML = v;
    else if (v === true) el.setAttribute(k, '');
    else el.setAttribute(k, String(v));
  }
  for (const c of kids) if (c !== null && c !== undefined && c !== false) el.append(c instanceof Node ? c : document.createTextNode(c));
  return el;
}

export interface NumField {
  el: HTMLElement;
  input: HTMLInputElement;
  set(v: number | null): void;
  setDisabled(d: boolean): void;
}

/**
 * Numeric field with a grey prefix label (Gravit style "X 12").
 * Accepts expressions and units: "75mm", "7cm+2", "(120-6)/2". Arrow keys step (Shift x10, Alt x0.1), wheel too.
 */
export function numField(opts: {
  label: string; title?: string; unit?: () => Unit | null; suffix?: string; step?: number; precision?: () => number;
  min?: number; max?: number; onChange: (v: number) => void; width?: string;
}): NumField {
  const input = h('input', { type: 'text', spellcheck: 'false', title: opts.title ?? '' }) as HTMLInputElement;
  const el = h('label', { class: 'num', style: opts.width ? { width: opts.width } : undefined }, h('span', { class: 'num-label' }, opts.label), input,
    opts.suffix ? h('span', { class: 'num-suffix' }, opts.suffix) : null);
  let value: number | null = null;
  const prec = () => (opts.precision ? opts.precision() : 2);
  const show = () => {
    if (value === null) { input.value = ''; input.placeholder = '—'; return; }
    const u = opts.unit?.();
    input.value = formatNum(u ? toUnit(value, u) : value, prec());
  };
  const clamp = (v: number) => Math.min(opts.max ?? Infinity, Math.max(opts.min ?? -Infinity, v));
  const commit = () => {
    const u = opts.unit?.();
    const raw = input.value.trim();
    if (!raw) { show(); return; }
    const v = u ? parseLength(raw, u) : parseNumber(raw.replace(/[°%]/g, ''));
    if (v === null) { input.classList.add('bad'); setTimeout(() => input.classList.remove('bad'), 600); show(); return; }
    const c = clamp(v);
    if (value === null || Math.abs(c - value) > 1e-9) { value = c; opts.onChange(c); }
    show();
  };
  const step = (dir: number, e: KeyboardEvent | WheelEvent) => {
    const base = opts.step ?? 1;
    const s = (e.shiftKey ? 10 : e.altKey ? 0.1 : 1) * base * dir;
    const u = opts.unit?.();
    const cur = value ?? 0;
    const next = u ? fromUnit(toUnit(cur, u) + s, u) : cur + s;
    value = clamp(next); opts.onChange(value); show();
  };
  input.addEventListener('keydown', (e) => {
    e.stopPropagation();
    if (e.key === 'Enter') { commit(); input.select(); }
    else if (e.key === 'Escape') { show(); input.blur(); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); step(1, e); }
    else if (e.key === 'ArrowDown') { e.preventDefault(); step(-1, e); }
  });
  input.addEventListener('blur', commit);
  input.addEventListener('focus', () => setTimeout(() => input.select(), 0));
  input.addEventListener('wheel', (e) => { if (document.activeElement === input) { e.preventDefault(); step(e.deltaY < 0 ? 1 : -1, e); } }, { passive: false });
  return {
    el, input,
    set(v) { value = v; if (document.activeElement !== input) show(); },
    setDisabled(d) { input.disabled = d; el.classList.toggle('disabled', d); },
  };
}

export function colorField(value: string | null, onChange: (v: string) => void, onInput?: (v: string) => void): HTMLInputElement {
  const c = h('input', { type: 'color', class: 'color' }) as HTMLInputElement;
  c.value = value ?? '#000000';
  c.addEventListener('input', () => onInput?.(c.value));
  c.addEventListener('change', () => onChange(c.value));
  return c;
}

export function select<T extends string>(options: [T, string][], value: T, onChange: (v: T) => void, title = ''): HTMLSelectElement {
  const s = h('select', { title }) as HTMLSelectElement;
  for (const [v, l] of options) s.append(h('option', { value: v }, l));
  s.value = value;
  s.addEventListener('change', () => onChange(s.value as T));
  s.addEventListener('keydown', (e) => e.stopPropagation());
  return s;
}

export function iconButton(icon: string, title: string, onClick: (e: MouseEvent) => void, cls = ''): HTMLButtonElement {
  const b = h('button', { class: `ibtn ${cls}`, title, html: icon, type: 'button' }) as HTMLButtonElement;
  b.addEventListener('click', onClick);
  return b;
}

export function toast(msg: string, ms = 2600) {
  const t = h('div', { class: 'toast' }, msg);
  document.body.append(t);
  setTimeout(() => t.classList.add('show'), 10);
  setTimeout(() => { t.classList.remove('show'); setTimeout(() => t.remove(), 300); }, ms);
}
