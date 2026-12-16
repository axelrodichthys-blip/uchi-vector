// Opening, saving, importing, exporting and autosave.
import type { Editor } from '../editor/editor';
import { newDoc, normalizeDoc } from '../model/doc';
import { boundsOf, cloneShape, applyMatrix } from '../model/shapes';
import { translate } from '../model/geom';
import type { Doc, Page, Shape } from '../model/types';
import { exportPdf } from '../io/pdf';
import { pageToSvg } from '../io/svg';
import { pageToDxf } from '../io/dxf';
import { readGvdesign } from '../io/gvdesign';
import { toast } from './dom';

export const NATIVE_EXT = '.uvec';

// Inside a sandboxed host (e.g. a published Claude artifact) plain downloads are blocked;
// use the host's downloads capability when it is offered.
let hostDownloads: any = null;
try {
  const c = (window as any).claude;
  if (c && typeof c.use === 'function') c.use('downloads').then((d: any) => { hostDownloads = d; }).catch(() => {});
} catch { /* not in a host */ }
const HOST_EXT = /\.(pdf|svg|png|json|txt)$/i;
export const inHost = () => !!hostDownloads;

function download(data: BlobPart, name: string, type: string) {
  if (hostDownloads) {
    if (!HOST_EXT.test(name)) { toast(`この画面では ${name.split('.').pop()?.toUpperCase()} を保存できません。PDF / SVG で書き出してください`, 5000); return; }
    hostDownloads.save({ filename: name, data: new Blob([data], { type }) }).catch((e: any) => {
      if (e?.code !== 'declined') toast('保存できませんでした: ' + (e?.message ?? e?.code ?? e), 5000);
    });
    return;
  }
  const url = URL.createObjectURL(new Blob([data], { type }));
  const a = document.createElement('a'); a.href = url; a.download = name; document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}
const safeName = (s: string) => s.replace(/[\\/:*?"<>|]/g, '_').trim() || 'pattern';

// ---------------- native save/open ----------------
export async function saveDoc(ed: Editor, saveAs = false) {
  const json = JSON.stringify(ed.doc);
  const w = window as any;
  try {
    if (hostDownloads) download(json, safeName(ed.doc.name) + NATIVE_EXT + '.json', 'application/json');
    else if (w.showSaveFilePicker) {
      if (!ed.fileHandle || saveAs) {
        ed.fileHandle = await w.showSaveFilePicker({ suggestedName: safeName(ed.doc.name) + NATIVE_EXT, types: [{ description: 'uchi-vector 型紙', accept: { 'application/json': [NATIVE_EXT] } }] });
      }
      const ws = await ed.fileHandle.createWritable(); await ws.write(json); await ws.close();
    } else download(json, safeName(ed.doc.name) + NATIVE_EXT, 'application/json');
    ed.dirty = false; ed.emit('doc');
    if (!hostDownloads) toast('保存しました');
  } catch (e: any) { if (e?.name !== 'AbortError') toast('保存できませんでした: ' + e.message); }
}

export function pickFiles(accept: string, multiple = false): Promise<File[]> {
  return new Promise((resolve) => {
    const inp = document.createElement('input'); inp.type = 'file'; inp.accept = accept; inp.multiple = multiple;
    inp.onchange = () => resolve([...(inp.files ?? [])]);
    inp.click();
  });
}

const fileBase = (n: string) => n.replace(/\.[^.]+$/, '');

/** Open a file as a new document (native, gvdesign, svg, pdf) */
export async function openFile(ed: Editor, file: File) {
  const name = file.name.toLowerCase();
  try {
    if (name.endsWith('.gvdesign')) {
      const { doc, skipped } = await readGvdesign(new Uint8Array(await file.arrayBuffer()), fileBase(file.name));
      ed.openDocument(doc);
      toast(`Gravit / Corel Vector ファイルを開きました（${doc.pages.length} ページ）` + (skipped.length ? `。読み込めなかった要素: ${skipped.join('、')}` : ''), 5000);
    } else if (name.endsWith('.pdf')) {
      const { pdfToPages } = await import('../io/pdfImport');
      const pages = await pdfToPages(new Uint8Array(await file.arrayBuffer()));
      const doc = newDoc(fileBase(file.name)); doc.pages = pages;
      ed.openDocument(doc);
      toast(`PDF を開きました（${pages.length} ページ）。線や文字を編集できます`, 4000);
    } else if (name.endsWith('.svg')) {
      const { svgToShapes } = await import('../io/svgImport');
      const { shapes, w, h } = svgToShapes(await file.text());
      const doc = newDoc(fileBase(file.name));
      if (w && h) { doc.pages[0].w = w; doc.pages[0].h = h; }
      doc.pages[0].layers[0].children = shapes;
      ed.openDocument(doc);
    } else if (/\.(png|jpe?g|gif|webp)$/.test(name)) {
      await placeImage(ed, file);
    } else {
      const doc = normalizeDoc(JSON.parse(await file.text()));
      ed.openDocument(doc);
      toast(`${file.name} を開きました`);
    }
  } catch (e: any) {
    console.error(e);
    toast('開けませんでした: ' + (e?.message ?? e), 5000);
  }
}

/** Import into the current page (keeps the current document) */
export async function importFile(ed: Editor, file: File) {
  const name = file.name.toLowerCase();
  try {
    let shapes: Shape[] = [];
    if (name.endsWith('.svg')) {
      const { svgToShapes } = await import('../io/svgImport');
      shapes = svgToShapes(await file.text()).shapes;
    } else if (name.endsWith('.pdf')) {
      const { pdfToPages } = await import('../io/pdfImport');
      const pages = await pdfToPages(new Uint8Array(await file.arrayBuffer()));
      if (pages.length > 1) {
        ed.doc.pages.splice(ed.pageIndex + 1, 0, ...pages.map((p) => ({ ...p, name: `${fileBase(file.name)} ${p.name}` })));
        ed.commit(); ed.setPage(ed.pageIndex + 1);
        toast(`${pages.length} ページを追加しました`); return;
      }
      shapes = pages[0]?.layers.flatMap((l) => l.children) ?? [];
    } else if (name.endsWith('.gvdesign')) {
      const { doc } = await readGvdesign(new Uint8Array(await file.arrayBuffer()));
      ed.doc.pages.splice(ed.pageIndex + 1, 0, ...doc.pages);
      ed.commit(); ed.setPage(ed.pageIndex + 1);
      toast(`${doc.pages.length} ページを追加しました`); return;
    } else if (/\.(png|jpe?g|gif|webp)$/.test(name)) { await placeImage(ed, file); return; }
    else if (name.endsWith(NATIVE_EXT) || name.endsWith('.json')) {
      const d = normalizeDoc(JSON.parse(await file.text()));
      shapes = d.pages[0].layers.flatMap((l) => l.children).map((s) => cloneShape(s));
    }
    if (!shapes.length) { toast('読み込める図形がありませんでした'); return; }
    ed.insert(shapes); ed.commit();
    toast(`${shapes.length} 個のオブジェクトを読み込みました`);
  } catch (e: any) { console.error(e); toast('読み込めませんでした: ' + (e?.message ?? e), 5000); }
}

export async function placeImage(ed: Editor, file: File) {
  const href: string = await new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result as string); r.onerror = rej; r.readAsDataURL(file); });
  const img = new Image(); img.src = href; await img.decode();
  let w = img.naturalWidth * 25.4 / 96, h = img.naturalHeight * 25.4 / 96;
  const k = Math.min(1, (ed.page.w * 0.9) / w, (ed.page.h * 0.9) / h);
  w *= k; h *= k;
  ed.insert([{ id: Math.random().toString(36).slice(2), type: 'image', href, x: (ed.page.w - w) / 2, y: (ed.page.h - h) / 2, w, h, rot: 0, style: { fill: null, fillOpacity: 1, stroke: null, strokeWidth: 0, strokeOpacity: 1, dash: [], cap: 'butt', join: 'miter', opacity: 1, fillRule: 'nonzero' } }]);
  ed.commit();
  toast('画像を配置しました。インスペクターで幅・高さを実寸に合わせるとトレースに使えます', 4500);
}

// ---------------- export ----------------
export type ExportFormat = 'pdf' | 'svg' | 'png' | 'dxf';
export interface ExportOptions { format: ExportFormat; pages: 'current' | 'all'; dpi: number; textAsPaths: boolean; selectionOnly: boolean }

function pagesFor(ed: Editor, o: ExportOptions): Page[] {
  return o.pages === 'all' ? ed.doc.pages : [ed.page];
}

export async function exportDoc(ed: Editor, o: ExportOptions) {
  const base = safeName(ed.doc.name);
  const selection = o.selectionOnly && ed.selection.length ? new Set(ed.selection) : undefined;
  const pages = pagesFor(ed, o);
  const many = pages.length > 1;
  try {
    if (o.format === 'pdf') {
      const bytes = await exportPdf(ed.doc, { pages, selection });
      download(bytes as BlobPart, `${base}.pdf`, 'application/pdf');
    } else if (o.format === 'svg') {
      pages.forEach((p, i) => download(pageToSvg(p, { textAsPaths: o.textAsPaths, selection }), `${base}${many ? `-${i + 1}` : ''}.svg`, 'image/svg+xml'));
    } else if (o.format === 'dxf') {
      pages.forEach((p, i) => download(pageToDxf(p), `${base}${many ? `-${i + 1}` : ''}.dxf`, 'application/dxf'));
    } else if (o.format === 'png') {
      for (let i = 0; i < pages.length; i++) {
        const blob = await pageToPng(pages[i], o.dpi, selection);
        download(blob, `${base}${many ? `-${i + 1}` : ''}.png`, 'image/png');
      }
    }
    toast('書き出しました');
  } catch (e: any) { console.error(e); toast('書き出しに失敗しました: ' + e.message, 5000); }
}

export async function pageToPng(page: Page, dpi: number, selection?: Set<string>): Promise<Blob> {
  const svg = pageToSvg(page, { textAsPaths: true, selection });
  const pxW = Math.round(page.w / 25.4 * dpi), pxH = Math.round(page.h / 25.4 * dpi);
  const img = new Image();
  img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
  await img.decode();
  const c = document.createElement('canvas'); c.width = pxW; c.height = pxH;
  const ctx = c.getContext('2d')!;
  ctx.fillStyle = page.color || '#fff'; ctx.fillRect(0, 0, pxW, pxH);
  ctx.drawImage(img, 0, 0, pxW, pxH);
  return new Promise((res) => c.toBlob((b) => res(b!), 'image/png'));
}

/** Print at 1:1 via a hidden iframe (text as outlines so no font is needed). */
export function printDoc(ed: Editor, all = true) {
  const pages = all ? ed.doc.pages : [ed.page];
  const p0 = pages[0];
  const body = pages.map((p) => `<div class="pg">${pageToSvg(p, { textAsPaths: true }).replace(/^<\?xml[^>]*>/, '')}</div>`).join('');
  const html = `<!doctype html><html><head><meta charset="utf-8"><title>${ed.doc.name}</title><style>
@page { size: ${p0.w}mm ${p0.h}mm; margin: 0 }
html,body { margin:0; padding:0 }
.pg { page-break-after: always; width:${p0.w}mm; height:${p0.h}mm; overflow:hidden }
.pg:last-child { page-break-after: auto }
svg { display:block }
</style></head><body>${body}</body></html>`;
  const f = document.createElement('iframe');
  Object.assign(f.style, { position: 'fixed', right: '0', bottom: '0', width: '0', height: '0', border: '0' });
  document.body.append(f);
  const d = f.contentDocument!; d.open(); d.write(html); d.close();
  setTimeout(() => { f.contentWindow!.focus(); f.contentWindow!.print(); setTimeout(() => f.remove(), 2000); }, 300);
  toast('印刷ダイアログで「倍率 100%（実際のサイズ）」を選んでください', 5000);
}

// ---------------- autosave (IndexedDB) ----------------
function idb(): Promise<IDBDatabase> {
  return new Promise((res, rej) => {
    const r = indexedDB.open('uchi-vector', 1);
    r.onupgradeneeded = () => r.result.createObjectStore('kv');
    r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
  });
}
export interface SavedTabs { tabs: { doc: Doc; dirty: boolean }[]; active: number }
/** Save every open tab. */
export async function autosave(ed: Editor) {
  try {
    const data: SavedTabs = { tabs: ed.allTabs().map((t) => ({ doc: t.doc, dirty: t.dirty })), active: ed.tabIndex };
    const db = await idb();
    await new Promise<void>((res, rej) => { const tx = db.transaction('kv', 'readwrite'); tx.objectStore('kv').put(JSON.stringify(data), 'autosave-tabs'); tx.oncomplete = () => res(); tx.onerror = () => rej(tx.error); });
  } catch (e) { console.warn('autosave failed', e); }
}
export async function loadAutosave(): Promise<SavedTabs | null> {
  try {
    const db = await idb();
    const get = (key: string): Promise<string | undefined> => new Promise((res, rej) => { const tx = db.transaction('kv', 'readonly'); const q = tx.objectStore('kv').get(key); q.onsuccess = () => res(q.result); q.onerror = () => rej(q.error); });
    const rawTabs = await get('autosave-tabs');
    if (rawTabs) {
      const d = JSON.parse(rawTabs);
      return { tabs: (d.tabs ?? []).map((t: any) => ({ doc: normalizeDoc(t.doc), dirty: !!t.dirty })), active: d.active ?? 0 };
    }
    const raw = await get('autosave'); // single-document format of earlier versions
    return raw ? { tabs: [{ doc: normalizeDoc(JSON.parse(raw)), dirty: true }], active: 0 } : null;
  } catch { return null; }
}

export function centreOnPage(ed: Editor, shapes: Shape[]) {
  const b = boundsOf(shapes); if (!b) return;
  const dx = ed.page.w / 2 - (b.x + b.w / 2), dy = ed.page.h / 2 - (b.y + b.h / 2);
  for (const s of shapes) applyMatrix(s, translate(dx, dy));
}
