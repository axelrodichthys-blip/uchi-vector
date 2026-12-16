// Left panel: pages list and layer tree.
import type { Editor } from '../editor/editor';
import { shapeTypeLabel } from '../model/shapes';
import type { Layer, Shape } from '../model/types';
import { h, iconButton } from './dom';
import { I } from './icons';
import { ask } from './dialogs';

export class LeftPanel {
  private pagesEl = h('div', { class: 'plist' });
  private layersEl = h('div', { class: 'ltree' });
  private collapsed = new Set<string>();
  private dragId: string | null = null;
  private dragLayerId: string | null = null;

  constructor(private ed: Editor, host: HTMLElement) {
    host.append(
      h('div', { class: 'ptabs' }, h('span', { class: 'ptab active' }, 'レイヤー')),
      h('div', { class: 'phead' }, h('span', {}, 'ページ'),
        h('span', { class: 'phead-btns' },
          iconButton(I.copy, 'ページを複製', () => ed.duplicatePage()),
          iconButton(I.plus, 'ページを追加', () => ed.addPage()),
          iconButton(I.trash, 'ページを削除', async () => { if (ed.doc.pages.length > 1 && await ask(`「${ed.page.name}」を削除しますか？`, '削除')) ed.deletePage(); }))),
      this.pagesEl,
      h('div', { class: 'phead' }, h('span', {}, 'レイヤー'),
        h('span', { class: 'phead-btns' },
          iconButton(I.plus, 'レイヤーを追加', () => ed.addLayer()),
          iconButton(I.trash, 'レイヤーを削除', () => { if (ed.page.layers.length > 1) ed.deleteLayer(ed.layer.id); }))),
      this.layersEl);
    this.layersEl.addEventListener('dragover', (e) => this.layerDragOver(e));
    this.layersEl.addEventListener('dragleave', (e) => { if (!this.layersEl.contains(e.relatedTarget as Node)) this.clearLayerMarks(); });
    this.layersEl.addEventListener('drop', (e) => this.layerDrop(e));
  }

  // ---------- dragging layers ----------
  /** Where a dragged layer would land: next to the layer whose block (its row and objects) is under the pointer. */
  private layerTarget(e: DragEvent): { id: string; above: boolean; first: HTMLElement; last: HTMLElement } | null {
    const rows = [...this.layersEl.querySelectorAll<HTMLElement>('.lrow')];
    if (!rows.length) return null;
    const over = (e.target as HTMLElement).closest<HTMLElement>('.lrow');
    // below every row: after the last (back-most) layer
    const id = over?.dataset.layer ?? rows[rows.length - 1].dataset.layer!;
    const block = rows.filter((r) => r.dataset.layer === id);
    const first = block[0], last = block[block.length - 1];
    const top = first.getBoundingClientRect().top, bottom = last.getBoundingClientRect().bottom;
    return { id, above: e.clientY < (top + bottom) / 2, first, last };
  }
  private clearLayerMarks() {
    this.layersEl.querySelectorAll('.layerdrop-above, .layerdrop-below').forEach((r) => r.classList.remove('layerdrop-above', 'layerdrop-below'));
  }
  private layerDragOver(e: DragEvent) {
    if (!this.dragLayerId) return;
    e.preventDefault();
    e.dataTransfer!.dropEffect = 'move';
    const t = this.layerTarget(e);
    this.clearLayerMarks();
    if (!t || t.id === this.dragLayerId) return;
    if (t.above) t.first.classList.add('layerdrop-above'); else t.last.classList.add('layerdrop-below');
  }
  private layerDrop(e: DragEvent) {
    if (!this.dragLayerId) return;
    e.preventDefault();
    const t = this.layerTarget(e);
    const id = this.dragLayerId;
    this.clearLayerMarks(); this.dragLayerId = null;
    if (t && t.id !== id) this.ed.moveLayer(id, t.id, t.above);
  }

  refresh() { this.renderPages(); this.renderLayers(); }

  private rename(el: HTMLElement, value: string, done: (v: string) => void) {
    const inp = h('input', { type: 'text', class: 'rename', value }) as HTMLInputElement;
    el.replaceWith(inp); inp.focus(); inp.select();
    let finished = false;
    const fin = (ok: boolean) => { if (finished) return; finished = true; if (ok && inp.value.trim()) done(inp.value.trim()); else this.refresh(); };
    inp.addEventListener('keydown', (e) => { e.stopPropagation(); if (e.key === 'Enter') fin(true); if (e.key === 'Escape') fin(false); });
    inp.addEventListener('blur', () => fin(true));
  }

  private renderPages() {
    const ed = this.ed;
    this.pagesEl.innerHTML = '';
    ed.doc.pages.forEach((p, i) => {
      const name = h('span', { class: 'pname' }, p.name);
      const row = h('div', { class: 'prow' + (i === ed.pageIndex ? ' active' : ''), title: `${p.w} × ${p.h} mm（ダブルクリックで名前を変更）` },
        h('span', { class: 'picon', html: I.page }), name,
        h('span', { class: 'psize' }, `${+p.w.toFixed(1)}×${+p.h.toFixed(1)}`),
        h('span', { class: 'rowbtns' },
          iconButton(I.up, '上へ', (e) => { e.stopPropagation(); ed.movePage(i, -1); }),
          iconButton(I.down, '下へ', (e) => { e.stopPropagation(); ed.movePage(i, 1); })));
      row.addEventListener('click', () => { if (i !== ed.pageIndex) { ed.setPage(i); ed.fitPage(); } });
      name.addEventListener('dblclick', (e) => { e.stopPropagation(); this.rename(name, p.name, (v) => { p.name = v; ed.commit(); ed.emit('page'); }); });
      this.pagesEl.append(row);
    });
  }

  private renderLayers() {
    const ed = this.ed;
    this.layersEl.innerHTML = '';
    const layers = [...ed.page.layers].reverse();
    for (const l of layers) this.layersEl.append(this.layerRow(l), ...(this.collapsed.has(l.id) ? [] : [...l.children].reverse().flatMap((s) => this.shapeRow(s, l, 1))));
  }

  private layerRow(l: Layer) {
    const ed = this.ed;
    const name = h('span', { class: 'lname' }, l.name);
    const caret = h('span', { class: 'caret' + (this.collapsed.has(l.id) ? ' closed' : ''), html: I.caret });
    caret.addEventListener('click', (e) => { e.stopPropagation(); if (this.collapsed.has(l.id)) this.collapsed.delete(l.id); else this.collapsed.add(l.id); this.renderLayers(); });
    const row = h('div', { class: 'lrow layer' + (l.id === ed.activeLayerId ? ' active' : '') + (l.visible ? '' : ' hidden'), draggable: 'true', title: 'ドラッグで順番を変更（ダブルクリックで名前を変更）' },
      caret, h('span', { class: 'licon', html: I.layer }), name,
      h('span', { class: 'rowbtns always' },
        iconButton(l.locked ? I.lock : I.unlock, l.locked ? 'ロック解除' : 'ロック', (e) => { e.stopPropagation(); l.locked = !l.locked; ed.validateSelection(); ed.commit(); ed.emit('doc', 'selection'); }, l.locked ? 'on' : 'dim'),
        iconButton(l.visible ? I.eye : I.eyeOff, l.visible ? '非表示にする' : '表示する', (e) => { e.stopPropagation(); l.visible = !l.visible; ed.commit(); ed.emit('doc'); }, l.visible ? 'dim' : 'on')));
    row.addEventListener('click', () => { ed.activeLayerId = l.id; ed.emit('doc'); this.renderLayers(); });
    name.addEventListener('dblclick', (e) => { e.stopPropagation(); this.rename(name, l.name, (v) => { l.name = v; ed.commit(); ed.emit('doc'); }); });
    row.dataset.layer = l.id;
    row.addEventListener('dragstart', (e) => {
      if ((e.target as HTMLElement).closest('input')) { e.preventDefault(); return; }
      this.dragLayerId = l.id; this.dragId = null;
      e.dataTransfer!.effectAllowed = 'move'; e.dataTransfer!.setData('text/plain', l.id);
      requestAnimationFrame(() => row.classList.add('dragging'));
    });
    row.addEventListener('dragend', () => { this.dragLayerId = null; row.classList.remove('dragging'); this.clearLayerMarks(); });
    row.addEventListener('dragover', (e) => { if (this.dragId) { e.preventDefault(); row.classList.add('dropinto'); } });
    row.addEventListener('dragleave', () => row.classList.remove('dropinto'));
    row.addEventListener('drop', (e) => {
      e.preventDefault(); row.classList.remove('dropinto');
      if (!this.dragId) return;
      const loc = ed.find(this.dragId); if (!loc) return;
      const [s] = loc.list.splice(loc.index, 1); l.children.push(s); ed.commit(); ed.emit('doc', 'selection');
    });
    return row;
  }

  private shapeRow(s: Shape, l: Layer, depth: number): HTMLElement[] {
    const ed = this.ed;
    const sel = ed.selection.includes(s.id);
    const name = h('span', { class: 'lname' }, s.name || shapeTypeLabel(s));
    const isGroup = s.type === 'group';
    const caret = isGroup ? h('span', { class: 'caret' + (this.collapsed.has(s.id) ? ' closed' : ''), html: I.caret }) : h('span', { class: 'caret empty' });
    if (isGroup) caret.addEventListener('click', (e) => { e.stopPropagation(); if (this.collapsed.has(s.id)) this.collapsed.delete(s.id); else this.collapsed.add(s.id); this.renderLayers(); });
    const icon = ({ rect: I.rect, ellipse: I.ellipse, polygon: I.polygon, star: I.star, text: I.text, image: I.image, path: I.pen, dim: I.dim, group: I.group } as Record<string, string>)[s.type];
    const row = h('div', { class: 'lrow' + (sel ? ' sel' : '') + (s.hidden ? ' hidden' : ''), draggable: 'true', style: { paddingLeft: `${8 + depth * 14}px` } },
      caret, h('span', { class: 'licon', html: icon }), name,
      h('span', { class: 'rowbtns' },
        iconButton(s.locked ? I.lock : I.unlock, s.locked ? 'ロック解除' : 'ロック', (e) => { e.stopPropagation(); s.locked = !s.locked || undefined; ed.validateSelection(); ed.commit(); ed.emit('doc', 'selection'); }, s.locked ? 'on' : 'dim'),
        iconButton(s.hidden ? I.eyeOff : I.eye, s.hidden ? '表示する' : '非表示にする', (e) => { e.stopPropagation(); s.hidden = !s.hidden || undefined; ed.commit(); ed.emit('doc'); }, s.hidden ? 'on' : 'dim')));
    row.dataset.layer = l.id;
    if (s.locked || s.hidden) row.querySelector('.rowbtns')!.classList.add('always');
    row.addEventListener('click', (e) => {
      if (e.shiftKey && ed.selection.length) {
        // range select among siblings
        const list = ed.find(s.id)?.list ?? []; const ids = list.map((x) => x.id);
        const a = ids.indexOf(ed.selection[ed.selection.length - 1]), b = ids.indexOf(s.id);
        if (a >= 0 && b >= 0) { ed.select(ids.slice(Math.min(a, b), Math.max(a, b) + 1)); return; }
      }
      ed.select([s.id], e.ctrlKey || e.metaKey);
    });
    name.addEventListener('dblclick', (e) => { e.stopPropagation(); this.rename(name, s.name || '', (v) => { s.name = v; ed.commit(); ed.emit('doc'); }); });
    // drag to reorder
    row.addEventListener('dragstart', (e) => { e.stopPropagation(); this.dragId = s.id; this.dragLayerId = null; e.dataTransfer!.effectAllowed = 'move'; e.dataTransfer!.setData('text/plain', s.id); });
    row.addEventListener('dragend', () => { this.dragId = null; });
    row.addEventListener('dragover', (e) => {
      if (!this.dragId || this.dragId === s.id) return;
      e.preventDefault();
      const r = row.getBoundingClientRect();
      const above = e.clientY < r.top + r.height / 2;
      row.classList.toggle('dropabove', above); row.classList.toggle('dropbelow', !above);
    });
    row.addEventListener('dragleave', () => row.classList.remove('dropabove', 'dropbelow'));
    row.addEventListener('drop', (e) => {
      e.preventDefault();
      const above = row.classList.contains('dropabove');
      row.classList.remove('dropabove', 'dropbelow');
      const id = this.dragId; if (!id || id === s.id) return;
      const from = ed.find(id); if (!from) return;
      if (from.shape.type === 'group' && JSON.stringify(from.shape).includes(`"${s.id}"`)) return; // no dropping into itself
      const [moving] = from.list.splice(from.index, 1);
      const to = ed.find(s.id); if (!to) { from.list.splice(from.index, 0, moving); return; }
      // panel is top-first; list is bottom-first: "above" in panel = higher index
      to.list.splice(above ? to.index + 1 : to.index, 0, moving);
      ed.commit(); ed.emit('doc', 'selection');
    });
    const out: HTMLElement[] = [row];
    if (isGroup && !this.collapsed.has(s.id)) for (const c of [...s.children].reverse()) out.push(...this.shapeRow(c, l, depth + 1));
    return out;
  }
}
