import type { Doc, DocSettings, Layer, Page, Shape } from './types';
import { uid } from './shapes';

export function defaultSettings(): DocSettings {
  return {
    unit: 'mm', gridSize: 10, gridSubdiv: 10, showGrid: false, showRulers: true, showGuides: true,
    snap: true, snapGrid: true, snapGuides: true, snapObjects: true, snapPage: true,
    nudge: 0.5, precision: 2, outline: false,
  };
}

export function newLayer(name = 'レイヤー 1'): Layer {
  return { id: uid('l'), name, visible: true, locked: false, children: [] };
}

export function newPage(name = 'ページ 1', w = 210, h = 297): Page {
  return { id: uid('p'), name, w, h, layers: [newLayer()], guides: { x: [], y: [] }, color: '#ffffff' };
}

export function newDoc(name = '無題の型紙'): Doc {
  return { format: 'uchi-vector', version: 1, name, pages: [newPage()], settings: defaultSettings() };
}

export interface Located { shape: Shape; list: Shape[]; index: number; layer: Layer; parents: Shape[] }

export function locate(page: Page, id: string): Located | null {
  for (const layer of page.layers) {
    const r = locateIn(layer.children, id, layer, []);
    if (r) return r;
  }
  return null;
}
function locateIn(list: Shape[], id: string, layer: Layer, parents: Shape[]): Located | null {
  for (let i = 0; i < list.length; i++) {
    const s = list[i];
    if (s.id === id) return { shape: s, list, index: i, layer, parents };
    if (s.type === 'group') {
      const r = locateIn(s.children, id, layer, [...parents, s]);
      if (r) return r;
    }
  }
  return null;
}

/** Validate and upgrade a loaded document. Throws on unrecognised data. */
export function normalizeDoc(raw: unknown): Doc {
  const d = raw as Doc;
  if (!d || d.format !== 'uchi-vector' || !Array.isArray(d.pages)) throw new Error('uchi-vector のファイルではありません');
  d.settings = { ...defaultSettings(), ...(d.settings || {}) };
  for (const p of d.pages) {
    p.guides = p.guides || { x: [], y: [] };
    p.color = p.color || '#ffffff';
    if (!p.layers?.length) p.layers = [newLayer()];
  }
  return d;
}
