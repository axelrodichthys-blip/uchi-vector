// Application shell: builds the layout and wires editor, tools, panels, keyboard and files together.
import { Editor, type ToolName } from './editor/editor';
import { Tools } from './editor/tools';
import { hitTest } from './editor/hit';
import { renderDoc, renderOverlay } from './editor/render';
import { shapePrims } from './io/prims';
import { primToSvg } from './io/svg';
import { loadFont, onFontLoaded, syncTextBox } from './model/text';
import { eachShape } from './model/shapes';
import type { Shape } from './model/types';
import { h, toast } from './ui/dom';
import { Inspector } from './ui/inspector';
import { LeftPanel } from './ui/panels';
import { Rulers } from './ui/rulers';
import { contextMenu, MenuBar, Toolbar, type Menu, type MenuEntry } from './ui/toolbar';
import { aboutDialog, ask, exportDialog, offsetDialog, shortcutsDialog, simplifyDialog, stitchDialog, titleNoteDialog, insertScaleCheck, partLabelDialog } from './ui/dialogs';
import { autosave, exportDoc, importFile, loadAutosave, NATIVE_EXT, openFile, pickFiles, placeImage, printDoc, saveDoc } from './ui/files';
import { I } from './ui/icons';

const CLIP_MARK = 'UCHI-VECTOR-SHAPES:';
const OPEN_ACCEPT = `${NATIVE_EXT},.gvdesign,.pdf,.svg,.json,image/*`;

export function startApp(root: HTMLElement) {
  const ed = new Editor();
  (window as any).uv = ed; // handy for debugging / e2e

  // ---------------------------------------------------------------- layout
  const menubar = h('div', { class: 'menubar' }, h('div', { class: 'brand' }, h('span', { class: 'brand-mark' }), 'uchi-vector'));
  const title = h('div', { class: 'doctitle' });
  menubar.append(h('div', { class: 'menus' }), title);
  const toolbarEl = h('div', { class: 'toolbar' });
  const left = h('aside', { class: 'left' });
  const right = h('aside', { class: 'right' });
  const rulerTop = h('canvas', { class: 'ruler top' });
  const rulerLeft = h('canvas', { class: 'ruler left' });
  const corner = h('div', { class: 'ruler-corner', title: '単位（クリックで切替）' });
  const NS = 'http://www.w3.org/2000/svg';
  const docSvg = document.createElementNS(NS, 'svg'); docSvg.setAttribute('class', 'docsvg');
  docSvg.innerHTML = `<defs><filter id="pageShadow" x="-5%" y="-5%" width="110%" height="110%"><feDropShadow dx="0" dy="0.4" stdDeviation="0.8" flood-color="#000" flood-opacity="0.18"/></filter></defs><g class="world"></g><g class="preview"></g>`;
  const worldG = docSvg.querySelector('.world') as SVGGElement;
  const previewG = docSvg.querySelector('.preview') as SVGGElement;
  const overlaySvg = document.createElementNS(NS, 'svg') as SVGSVGElement; overlaySvg.setAttribute('class', 'overlay');
  const stage = h('div', { class: 'stage', tabindex: '0' });
  stage.append(docSvg, overlaySvg);
  const canvasWrap = h('div', { class: 'canvaswrap' }, corner, rulerTop, rulerLeft, stage);
  const statusL = h('span', { class: 'st-l' }), statusM = h('span', { class: 'st-m' }), statusR = h('span', { class: 'st-r' });
  const status = h('div', { class: 'statusbar' }, statusL, statusM, statusR);
  const dropHint = h('div', { class: 'drophint' }, h('div', {}, 'ここにドロップして開く', h('small', {}, '.gvdesign（Gravit / Corel Vector）・PDF・SVG・画像・.uvec')));
  const tabbar = h('div', { class: 'tabbar' });
  root.append(menubar, toolbarEl, h('div', { class: 'main' }, left, h('div', { class: 'center' }, tabbar, canvasWrap), right), status, dropHint);

  const tools = new Tools(ed, stage);
  try { const v = localStorage.getItem('uv-freehand-smooth'); if (v !== null && isFinite(+v)) ed.freehandSmooth = Math.max(0, Math.min(100, +v)); } catch { /* storage unavailable */ }
  let preview: Shape[] | null = null;
  const setPreview = (s: Shape[] | null) => { preview = s; ed.emit('doc'); };

  const actions = {
    save: () => saveDoc(ed),
    saveAs: () => saveDoc(ed, true),
    open: async () => { for (const f of await pickFiles(OPEN_ACCEPT, true)) await openFile(ed, f); },
    importF: async () => { for (const f of await pickFiles(OPEN_ACCEPT, true)) await importFile(ed, f); },
    placeImage: async () => { const [f] = await pickFiles('image/*'); if (f) await placeImage(ed, f); },
    exportDlg: () => exportDialog(ed),
    quickPdf: () => exportDoc(ed, { format: 'pdf', pages: 'all', dpi: 300, textAsPaths: true, selectionOnly: false }),
    stitch: () => stitchDialog(ed, setPreview),
    titleNote: () => titleNoteDialog(ed),
    scaleCheck: () => insertScaleCheck(ed),
    partLabel: () => partLabelDialog(ed),
    offset: () => offsetDialog(ed),
    newDoc: () => { tools.cancel(); ed.newDocument(); },
    closeTab: async (i = ed.tabIndex) => {
      const t = ed.allTabs()[i];
      if (t.dirty && !(await ask(`「${t.doc.name}」には保存していない変更があります。タブを閉じますか？`, '閉じる'))) return;
      tools.cancel(); ed.closeTab(i);
    },
  };

  const toolbar = new Toolbar(ed, toolbarEl, actions);
  const inspector = new Inspector(ed, right, { freehandSmooth: (v) => { try { localStorage.setItem('uv-freehand-smooth', String(v)); } catch { /* private mode */ } tools.refitLastFreehand(); }, stitch: actions.stitch, offset: actions.offset, titleNote: actions.titleNote, scaleCheck: actions.scaleCheck, partLabel: actions.partLabel });
  const panel = new LeftPanel(ed, left);

  // ---------------------------------------------------------------- menus
  const st = () => ed.doc.settings;
  const has = () => ed.selection.length > 0;
  const toggle = (k: 'showGrid' | 'showRulers' | 'showGuides' | 'snap' | 'outline') => () => { st()[k] = !st()[k]; ed.emit('doc', 'view'); layout(); toolbar.refresh(); };
  const menus: Menu[] = [
    { label: 'ファイル', items: [
      { label: '新規作成（新しいタブ）', key: 'Ctrl+Alt+N', action: actions.newDoc },
      { label: '開く…（新しいタブ）', key: 'Ctrl+O', action: actions.open },
      { label: '読み込み（現在のページに追加）…', key: 'Ctrl+Shift+I', action: actions.importF },
      { label: '画像を配置…', action: actions.placeImage },
      '-',
      { label: '保存', key: 'Ctrl+S', action: actions.save },
      { label: '名前を付けて保存…', key: 'Ctrl+Shift+S', action: actions.saveAs },
      '-',
      { label: '書き出し…', key: 'Ctrl+Shift+E', action: actions.exportDlg },
      { label: 'PDF をすぐ書き出す（全ページ）', action: actions.quickPdf },
      { label: '印刷…', key: 'Ctrl+P', action: () => printDoc(ed) },
      '-',
      { label: 'タブを閉じる', key: 'Alt+W', action: () => actions.closeTab() },
    ] },
    { label: '編集', items: [
      { label: '元に戻す', key: 'Ctrl+Z', action: () => ed.undo(), enabled: () => ed.history.canUndo() },
      { label: 'やり直し', key: 'Ctrl+Shift+Z', action: () => ed.redo(), enabled: () => ed.history.canRedo() },
      '-',
      { label: 'カット', key: 'Ctrl+X', action: () => ed.cut(), enabled: has },
      { label: 'コピー', key: 'Ctrl+C', action: () => ed.copy(), enabled: has },
      { label: 'ペースト', key: 'Ctrl+V', action: () => ed.paste(), enabled: () => ed.clipboard.length > 0 },
      { label: '同じ位置にペースト', key: 'Ctrl+Shift+V', action: () => ed.paste(true), enabled: () => ed.clipboard.length > 0 },
      { label: '複製', key: 'Ctrl+D', action: () => ed.duplicate(), enabled: has },
      { label: '削除', key: 'Delete', action: () => ed.deleteSelection(), enabled: has },
      '-',
      { label: 'すべて選択', key: 'Ctrl+A', action: () => ed.selectAll() },
      { label: '選択解除', key: 'Ctrl+Shift+A', action: () => ed.clearSelection() },
      { label: '選択を反転', key: 'Ctrl+I', action: () => ed.invertSelection() },
    ] },
    { label: '変更', items: [
      { label: 'グループ化', key: 'Ctrl+G', action: () => ed.group(), enabled: has },
      { label: 'グループ解除', key: 'Ctrl+Shift+G', action: () => ed.ungroup(), enabled: has },
      '-',
      { label: '最前面へ', key: 'Ctrl+Shift+↑', action: () => ed.arrange('front'), enabled: has },
      { label: '前面へ', key: 'Ctrl+↑', action: () => ed.arrange('forward'), enabled: has },
      { label: '背面へ', key: 'Ctrl+↓', action: () => ed.arrange('backward'), enabled: has },
      { label: '最背面へ', key: 'Ctrl+Shift+↓', action: () => ed.arrange('back'), enabled: has },
      '-',
      { label: '左右反転', action: () => ed.flipSelection('h'), enabled: has },
      { label: '上下反転', action: () => ed.flipSelection('v'), enabled: has },
      { label: '右に 90° 回転', action: () => ed.rotateSelection(90), enabled: has },
      { label: '左に 90° 回転', action: () => ed.rotateSelection(-90), enabled: has },
      '-',
      { label: 'パスに変換', key: 'Ctrl+Shift+P', action: () => ed.convertToPath(), enabled: has },
      { label: '合体', action: () => ed.boolean('unite'), enabled: has },
      { label: '型抜き', action: () => ed.boolean('subtract'), enabled: has },
      { label: '交差', action: () => ed.boolean('intersect'), enabled: has },
      { label: '中マド', action: () => ed.boolean('exclude'), enabled: has },
      '-',
      { label: 'パスを連結', key: 'Ctrl+J', action: () => ed.joinPaths(), enabled: has },
      { label: 'パスを分割（サブパスごと）', action: () => ed.splitPath(), enabled: has },
      { label: 'パスの向きを反転', action: () => ed.reversePath(), enabled: has },
      { label: 'パスを閉じる', action: () => ed.setClosed(true), enabled: has },
      { label: 'パスを開く', action: () => ed.setClosed(false), enabled: has },
      { label: 'パスを単純化…', action: () => simplifyDialog(ed), enabled: has },
    ] },
    { label: 'レザー', items: [
      { label: 'ステッチ・菱目…', action: actions.stitch, enabled: has },
      { label: 'オフセット（縫い代・ヘリ）…', action: actions.offset, enabled: has },
      '-',
      { label: 'タイトルと印刷の注意を入れる…', action: actions.titleNote },
      { label: 'スケール確認（10mm□・50mm）を入れる', action: actions.scaleCheck },
      { label: 'パーツ名と寸法を入れる…', action: actions.partLabel, enabled: has },
      '-',
      { label: '寸法線ツール', key: 'M', action: () => ed.setTool('dim') },
    ] },
    { label: '表示', items: [
      { label: 'ズームイン', key: 'Ctrl++', action: () => ed.zoomAt(1.25, centre()) },
      { label: 'ズームアウト', key: 'Ctrl+-', action: () => ed.zoomAt(0.8, centre()) },
      { label: '実寸（100%）', key: 'Ctrl+1', action: () => ed.setZoomPercent(100) },
      { label: 'ページ全体', key: 'Ctrl+0', action: () => ed.fitPage() },
      { label: '選択範囲', key: 'Ctrl+2', action: () => ed.fitSelection(), enabled: has },
      '-',
      { label: 'アウトライン表示', key: 'Ctrl+E', checked: () => st().outline, action: toggle('outline') },
      { label: 'グリッド', key: 'Ctrl+Alt+G', checked: () => st().showGrid, action: toggle('showGrid') },
      { label: 'ルーラー', key: 'Ctrl+Alt+R', checked: () => st().showRulers, action: toggle('showRulers') },
      { label: 'ガイド', key: 'Ctrl+,', checked: () => st().showGuides, action: toggle('showGuides') },
      { label: 'スナップ', key: 'Shift+F10', checked: () => st().snap, action: toggle('snap') },
      { label: 'ガイドをすべて削除', action: () => { ed.page.guides = { x: [], y: [] }; ed.commit(); ed.emit('overlay'); } },
    ] },
    { label: 'ヘルプ', items: [
      { label: 'キーボードショートカット', key: 'Ctrl+/', action: shortcutsDialog },
      { label: 'uchi-vector について', action: aboutDialog },
    ] },
  ];
  new MenuBar(menubar.querySelector('.menus') as HTMLElement, menus);

  // ---------------------------------------------------------------- rendering
  const centre = () => ({ x: ed.viewport.w / 2, y: ed.viewport.h / 2 });
  let cursorScreen: { x: number; y: number } | undefined;
  const rulers = new Rulers(ed, rulerTop, rulerLeft, (axis, e) => {
    const g = ed.page.guides;
    const p = ed.toWorld({ x: e.clientX - stage.getBoundingClientRect().left, y: e.clientY - stage.getBoundingClientRect().top });
    if (axis === 'x') g.x.push(p.x); else g.y.push(p.y);
    if (!st().showGuides) st().showGuides = true;
    tools.drag = { kind: 'guide', axis, index: (axis === 'x' ? g.x : g.y).length - 1 };
    const move = (ev: PointerEvent) => tools.pointerMove(ev);
    const up = (ev: PointerEvent) => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); tools.pointerUp(ev); };
    window.addEventListener('pointermove', move); window.addEventListener('pointerup', up);
    ed.emit('overlay');
  });
  corner.addEventListener('click', () => {
    const order = ['mm', 'cm', 'in', 'pt', 'px'] as const;
    st().unit = order[(order.indexOf(st().unit) + 1) % order.length]; ed.commit(); ed.emit('doc', 'view'); inspector.refresh(true);
  });

  function layout() {
    canvasWrap.classList.toggle('norulers', !st().showRulers);
    const r = stage.getBoundingClientRect();
    ed.viewport = { w: r.width, h: r.height };
    overlaySvg.setAttribute('width', String(r.width)); overlaySvg.setAttribute('height', String(r.height));
    docSvg.setAttribute('width', String(r.width)); docSvg.setAttribute('height', String(r.height));
  }

  function drawDoc() {
    const M = ed.viewMatrix();
    const tf = `matrix(${M.join(' ')})`;
    worldG.setAttribute('transform', tf);
    previewG.setAttribute('transform', tf);
    renderDoc(ed, worldG, tools.hideIds);
    previewG.innerHTML = preview ? preview.map((s) => shapePrims(s).map(primToSvg).join('')).join('') : '';
    docSvg.classList.toggle('outline', st().outline);
  }
  const drawOverlay = () => renderOverlay(ed, overlaySvg, tools.overlay(), '');

  let dragTab = -1;
  function renderTabs() {
    tabbar.innerHTML = '';
    ed.allTabs().forEach((t, i) => {
      const name = t.doc.name || '無題';
      const tab = h('div', { class: 'tab' + (i === ed.tabIndex ? ' active' : ''), title: name, draggable: 'true' },
        h('span', { class: 'tab-name' }, name), t.dirty ? h('span', { class: 'tab-dot', title: '未保存の変更あり' }, '●') : null,
        h('button', { class: 'tab-x', title: 'タブを閉じる', type: 'button' }, '×'));
      tab.addEventListener('mousedown', (e) => {
        if (e.button === 1) { e.preventDefault(); actions.closeTab(i); return; }
        if ((e.target as HTMLElement).classList.contains('tab-x')) return;
        if (e.button === 0 && i !== ed.tabIndex) { tools.cancel(); ed.switchTab(i); }
      });
      tab.querySelector('.tab-x')!.addEventListener('click', (e) => { e.stopPropagation(); actions.closeTab(i); });
      tab.addEventListener('dragstart', (e) => { dragTab = i; e.dataTransfer?.setData('text/plain', 'tab'); });
      tab.addEventListener('dragover', (e) => { if (dragTab >= 0) e.preventDefault(); });
      tab.addEventListener('drop', (e) => { if (dragTab >= 0) { e.preventDefault(); e.stopPropagation(); ed.moveTab(dragTab, i); dragTab = -1; } });
      tab.addEventListener('dragend', () => { dragTab = -1; });
      tabbar.append(tab);
    });
    tabbar.append(h('button', { class: 'tab-new', title: `新しいタブ (${'Ctrl+Alt+N'})`, type: 'button', onclick: actions.newDoc }, '+'));
  }

  function updateTitle() {
    title.textContent = `${ed.doc.name}${ed.dirty ? ' ●' : ''}`;
    document.title = `${ed.doc.name}${ed.dirty ? ' ●' : ''} — uchi-vector`;
  }
  function updateStatus() {
    statusL.textContent = ed.status;
    const sel = ed.selectedShapes();
    const b = ed.selectionBounds();
    const u = st().unit;
    const f = (v: number) => (Math.round(v / ({ mm: 1, cm: 10, in: 25.4, pt: 25.4 / 72, px: 25.4 / 96 }[u]) * 100) / 100).toString();
    statusM.textContent = sel.length && b ? `${sel.length} 個選択　W ${f(b.w)} × H ${f(b.h)} ${u}` : toolHint(ed.tool);
    statusR.textContent = `${ed.page.name}（${ed.pageIndex + 1}/${ed.doc.pages.length}）　${Math.round(ed.zoomPercent)}%`;
  }

  let saveTimer = 0;
  ed.on((what) => {
    const all = what.has('doc') || what.has('page');
    if (what.has('tabs')) layout(); // rulers may be shown in one tab and hidden in another
    if (all || what.has('view')) { drawDoc(); tools.repositionTextEditor(); }
    drawOverlay();
    if (all || what.has('view') || what.has('rulers')) { if (st().showRulers) rulers.draw(cursorScreen); }
    if (all || what.has('selection') || what.has('tool')) inspector.refresh();
    if (all || what.has('selection')) panel.refresh();
    if (all || what.has('tool') || what.has('history') || what.has('view') || what.has('selection')) toolbar.refresh();
    if (what.has('tool')) stage.style.cursor = tools.cursorFor({ x: -100, y: -100 });
    updateTitle(); updateStatus();
    if (what.has('tabs') || what.has('history') || what.has('page')) renderTabs();
    if (what.has('history') || what.has('tabs')) { clearTimeout(saveTimer); saveTimer = window.setTimeout(() => autosave(ed), 800); }
  });

  // ---------------------------------------------------------------- pointer
  stage.addEventListener('pointerdown', (e) => {
    if ((e.target as HTMLElement).classList?.contains('text-editor')) return;
    if (e.button === 2) return;
    stage.focus({ preventScroll: true });
    stage.setPointerCapture(e.pointerId);
    tools.pointerDown(e);
    stage.style.cursor = tools.cursorFor({ x: e.offsetX, y: e.offsetY });
    ed.emit('overlay');
  });
  stage.addEventListener('pointermove', (e) => {
    const r = stage.getBoundingClientRect();
    cursorScreen = { x: e.clientX - r.left, y: e.clientY - r.top };
    tools.pointerMove(e);
    if (!tools.drag) stage.style.cursor = tools.cursorFor(cursorScreen);
    if (st().showRulers) rulers.draw(cursorScreen);
  });
  stage.addEventListener('pointerup', (e) => { if (stage.hasPointerCapture(e.pointerId)) stage.releasePointerCapture(e.pointerId); tools.pointerUp(e); stage.style.cursor = tools.cursorFor({ x: e.offsetX, y: e.offsetY }); });
  stage.addEventListener('pointerleave', () => { if (!tools.drag && ed.hoverId) { ed.hoverId = null; ed.emit('overlay'); } });
  stage.addEventListener('dblclick', (e) => { if (!(e.target as HTMLElement).classList?.contains('text-editor')) tools.dblClick(e); });
  stage.addEventListener('wheel', (e) => {
    if ((e.target as HTMLElement).classList?.contains('text-editor')) return;
    e.preventDefault();
    const r = stage.getBoundingClientRect();
    const sp = { x: e.clientX - r.left, y: e.clientY - r.top };
    if (e.ctrlKey || e.metaKey || e.altKey) {
      const k = e.deltaMode === 1 ? 0.05 : 0.0025;
      ed.zoomAt(Math.exp(-e.deltaY * k), sp);
    } else {
      const k = e.deltaMode === 1 ? 16 : 1;
      if (e.shiftKey && !e.deltaX) ed.view.panX -= e.deltaY * k; else { ed.view.panX -= e.deltaX * k; ed.view.panY -= e.deltaY * k; }
      ed.emit('view');
    }
  }, { passive: false });
  stage.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    if (ed.tool === 'pen' || ed.tool === 'bezigon') { tools.finishPen(); return; }
    const r = stage.getBoundingClientRect();
    const p = ed.toWorld({ x: e.clientX - r.left, y: e.clientY - r.top });
    if (!ed.selection.length) {
      // select what is under the cursor first
      const hit = hitTest(ed, p, {});
      if (hit) ed.select([hit.top.id]);
    }
    contextMenu(e.clientX, e.clientY, contextItems());
  });

  function contextItems(): MenuEntry[] {
    const n = ed.selection.length;
    if (!n) return [
      { label: 'ペースト', key: 'Ctrl+V', action: () => ed.paste(), enabled: () => ed.clipboard.length > 0 },
      { label: 'すべて選択', key: 'Ctrl+A', action: () => ed.selectAll() },
      '-',
      { label: 'ページ全体を表示', key: 'Ctrl+0', action: () => ed.fitPage() },
      { label: 'グリッド', checked: () => st().showGrid, action: toggle('showGrid') },
      { label: 'スナップ', checked: () => st().snap, action: toggle('snap') },
    ];
    const one = ed.selectedShapes()[0];
    return [
      { label: 'カット', key: 'Ctrl+X', action: () => ed.cut() },
      { label: 'コピー', key: 'Ctrl+C', action: () => ed.copy() },
      { label: '複製', key: 'Ctrl+D', action: () => ed.duplicate() },
      { label: '削除', key: 'Delete', action: () => ed.deleteSelection() },
      '-',
      ...(n > 1 ? [{ label: 'グループ化', key: 'Ctrl+G', action: () => ed.group() } as MenuEntry] : []),
      ...(one?.type === 'group' ? [{ label: 'グループ解除', key: 'Ctrl+Shift+G', action: () => ed.ungroup() } as MenuEntry] : []),
      { label: 'パスに変換', key: 'Ctrl+Shift+P', action: () => ed.convertToPath() },
      ...(n > 1 ? [{ label: '合体', action: () => ed.boolean('unite') }, { label: '型抜き', action: () => ed.boolean('subtract') }] as MenuEntry[] : []),
      '-',
      { label: '前面へ', key: 'Ctrl+↑', action: () => ed.arrange('forward') },
      { label: '背面へ', key: 'Ctrl+↓', action: () => ed.arrange('backward') },
      ...(ed.page.layers.length > 1 ? ['-' as MenuEntry, ...ed.page.layers.map((l) => ({ label: `レイヤー「${l.name}」へ移動`, action: () => ed.moveToLayer(l.id) }))] : []),
      '-',
      { label: 'ステッチ・菱目…', action: actions.stitch },
      { label: 'オフセット…', action: actions.offset },
      { label: 'ロック', action: () => { ed.updateSelected((s) => { s.locked = true; }); ed.clearSelection(); } },
    ];
  }

  // ---------------------------------------------------------------- keyboard
  const TOOL_KEYS: Record<string, ToolName> = { v: 'pointer', d: 'subselect', p: 'pen', b: 'bezigon', l: 'line', n: 'freehand', k: 'knife', r: 'rect', e: 'ellipse', y: 'polygon', s: 'star', t: 'text', m: 'dim', h: 'hand', z: 'zoom' };
  const isTyping = (t: EventTarget | null) => !!t && t instanceof HTMLElement && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable);
  let spaceDown = false;

  document.addEventListener('keydown', (e) => {
    if (isTyping(e.target) || document.querySelector('.modal-wrap')) return;
    const mod = e.ctrlKey || e.metaKey;
    const k = e.key.toLowerCase();
    const run = (fn: () => void) => { e.preventDefault(); fn(); };
    if (e.key === ' ' && !spaceDown) { spaceDown = true; tools.tempHand = true; stage.style.cursor = 'grab'; e.preventDefault(); return; }
    if (mod) {
      if (k === 'z' && !e.shiftKey) return run(() => ed.undo());
      if ((k === 'z' && e.shiftKey) || k === 'y') return run(() => ed.redo());
      if (k === 's') return run(e.shiftKey ? actions.saveAs : actions.save);
      if (k === 'o') return run(actions.open);
      if (k === 'i' && e.shiftKey) return run(actions.importF);
      if (k === 'i') return run(() => ed.invertSelection());
      if (k === 'e' && e.shiftKey) return run(actions.exportDlg);
      if (k === 'e') return run(toggle('outline'));
      if (k === 'p' && e.shiftKey) return run(() => ed.convertToPath());
      if (k === 'p') return run(() => printDoc(ed));
      if (k === 'n' && (e.altKey || e.shiftKey)) return run(actions.newDoc);
      if (k === 'a' && e.shiftKey) return run(() => ed.clearSelection());
      if (k === 'a') return run(() => ed.selectAll());
      if (k === 'd') return run(() => ed.duplicate());
      if (k === 'g' && e.altKey) return run(toggle('showGrid'));
      if (k === 'r' && e.altKey) return run(toggle('showRulers'));
      if (k === 'g' && e.shiftKey) return run(() => ed.ungroup());
      if (k === 'g') return run(() => ed.group());
      if (k === 'j') return run(() => ed.joinPaths());
      if (k === 'v' && e.shiftKey) return run(() => ed.paste(true));
      if (k === ',') return run(toggle('showGuides'));
      if (k === '/') return run(shortcutsDialog);
      if (k === '0') return run(() => ed.fitPage());
      if (k === '1') return run(() => ed.setZoomPercent(100));
      if (k === '2') return run(() => ed.fitSelection());
      if (k === '=' || k === '+' || k === ';') return run(() => ed.zoomAt(1.25, centre()));
      if (k === '-') return run(() => ed.zoomAt(0.8, centre()));
      if (e.key === 'ArrowUp') return run(() => ed.arrange(e.shiftKey ? 'front' : 'forward'));
      if (e.key === 'ArrowDown') return run(() => ed.arrange(e.shiftKey ? 'back' : 'backward'));
      return; // let copy/cut/paste through to the clipboard events
    }
    if (e.key === 'F10' && e.shiftKey) return run(toggle('snap'));
    if (e.altKey && k === 'w') return run(() => actions.closeTab());
    if (e.altKey && (e.key === 'PageDown' || e.key === 'PageUp')) return run(() => { tools.cancel(); const n = ed.tabs.length; ed.switchTab((ed.tabIndex + (e.key === 'PageDown' ? 1 : n - 1)) % n); });
    if (e.key === 'Escape') return run(() => { if (!tools.cancel()) { if (ed.tool !== 'pointer' && ed.tool !== 'subselect') ed.setTool('pointer'); else if (ed.nodeSel.size) { ed.nodeSel.clear(); ed.emit('selection'); } else ed.clearSelection(); } ed.emit('overlay'); });
    if (e.key === 'Enter') {
      if (tools.pen) return run(() => tools.finishPen());
      const s = ed.selectedShapes()[0];
      if (s?.type === 'text' && ed.selection.length === 1) return run(() => tools.openTextEditor(s));
      if (s?.type === 'path' && ed.tool === 'pointer') return run(() => ed.setTool('subselect'));
      return;
    }
    if (e.key === 'Delete' || e.key === 'Backspace') return run(() => ed.deleteSelection());
    if (e.key.startsWith('Arrow')) {
      const n = ed.doc.settings.nudge * (e.shiftKey ? 10 : 1);
      const d = { ArrowLeft: [-n, 0], ArrowRight: [n, 0], ArrowUp: [0, -n], ArrowDown: [0, n] }[e.key]!;
      return run(() => ed.nudge(d[0], d[1]));
    }
    if (e.altKey) return;
    if (TOOL_KEYS[k] && !e.repeat) {
      if (tools.pen && k !== 'p' && k !== 'b') tools.finishPen();
      return run(() => ed.setTool(TOOL_KEYS[k]));
    }
  });
  document.addEventListener('keyup', (e) => {
    if (e.key === ' ') { spaceDown = false; tools.tempHand = false; stage.style.cursor = tools.cursorFor(cursorScreen ?? { x: -100, y: -100 }); }
  });

  // ---------------------------------------------------------------- clipboard
  document.addEventListener('copy', (e) => {
    if (isTyping(e.target) || !ed.selection.length) return;
    ed.copy(); e.preventDefault();
    e.clipboardData?.setData('text/plain', CLIP_MARK + JSON.stringify(ed.clipboard));
  });
  document.addEventListener('cut', (e) => {
    if (isTyping(e.target) || !ed.selection.length) return;
    ed.copy(); e.preventDefault();
    e.clipboardData?.setData('text/plain', CLIP_MARK + JSON.stringify(ed.clipboard));
    ed.deleteSelection();
  });
  document.addEventListener('paste', async (e) => {
    if (isTyping(e.target) || document.querySelector('.modal-wrap')) return;
    e.preventDefault();
    const dt = e.clipboardData;
    const text = dt?.getData('text/plain') ?? '';
    if (text.startsWith(CLIP_MARK)) {
      try { ed.clipboard = JSON.parse(text.slice(CLIP_MARK.length)); } catch { /* ignore */ }
      ed.paste(); return;
    }
    const file = [...(dt?.files ?? [])].find((f) => f.type.startsWith('image/'));
    if (file) { await placeImage(ed, file); return; }
    const svgText = text.trim().startsWith('<svg') || text.trim().startsWith('<?xml') ? text : dt?.getData('image/svg+xml');
    if (svgText) {
      const { svgToShapes } = await import('./io/svgImport');
      const { shapes } = svgToShapes(svgText);
      if (shapes.length) { ed.insert(shapes); ed.commit(); return; }
    }
    if (ed.clipboard.length) ed.paste();
  });

  // ---------------------------------------------------------------- drag & drop files
  let dragDepth = 0;
  window.addEventListener('dragenter', (e) => { if (e.dataTransfer?.types.includes('Files')) { dragDepth++; dropHint.classList.add('show'); } });
  window.addEventListener('dragleave', () => { if (--dragDepth <= 0) { dragDepth = 0; dropHint.classList.remove('show'); } });
  window.addEventListener('dragover', (e) => { if (e.dataTransfer?.types.includes('Files')) e.preventDefault(); });
  window.addEventListener('drop', async (e) => {
    if (!e.dataTransfer?.files.length) return;
    e.preventDefault(); dragDepth = 0; dropHint.classList.remove('show');
    const files = [...e.dataTransfer.files];
    // documents (pattern files, PDF, SVG) open in their own tab; images are placed on the current page
    for (const f of files) {
      if (/\.(uvec|gvdesign|json|pdf|svg)$/i.test(f.name)) await openFile(ed, f);
      else await importFile(ed, f);
    }
  });

  window.addEventListener('beforeunload', (e) => { autosave(ed); if (ed.allTabs().some((t) => t.dirty)) e.preventDefault(); });

  // ---------------------------------------------------------------- start
  new ResizeObserver(() => { layout(); ed.emit('view'); }).observe(stage);
  layout();
  loadFont().then(() => ed.emit('doc')).catch(() => toast('フォントを読み込めませんでした（文字の幅が多少ずれる場合があります）'));
  onFontLoaded(() => {
    // re-measure text boxes now that real metrics are available
    for (const pg of ed.doc.pages) for (const l of pg.layers) eachShape(l.children, (s) => { if (s.type === 'text') syncTextBox(s); });
    ed.emit('doc');
  });
  loadAutosave().then((saved) => {
    const tabs = (saved?.tabs ?? []).filter((t) => t.doc.pages.some((p) => p.layers.some((l) => l.children.length)) || t.dirty);
    if (tabs.length) {
      tabs.forEach((t) => { ed.openDocument(t.doc); ed.dirty = t.dirty; });
      ed.switchTab(Math.min(saved!.active, tabs.length - 1));
      toast(tabs.length > 1 ? `前回の作業内容（${tabs.length} タブ）を復元しました` : '前回の作業内容を復元しました', 3000);
    }
    ed.fitPage();
    renderTabs();
  }).catch(() => ed.fitPage());
  ed.emit('doc', 'tool', 'selection');
  return ed;
}

function toolHint(t: ToolName): string {
  return ({
    pointer: 'クリックで選択、ドラッグで移動。Alt+ドラッグで複製、角の外側をドラッグで回転',
    subselect: 'ノードをドラッグで編集。ダブルクリックでノード追加・種類の切替',
    pen: 'クリックで直線、ドラッグで曲線。最初の点をクリックで閉じる。Enter で終了',
    bezigon: 'クリックで滑らかな曲線、Alt+クリックで角。Enter で終了',
    line: 'ドラッグで直線（Shift で 45° 単位）',
    freehand: 'ドラッグで自由に描画',
    knife: 'ドラッグで横切ったパスを切断',
    rect: 'ドラッグで矩形（Shift で正方形、Alt で中心から）。クリックで 30mm 角',
    ellipse: 'ドラッグで楕円（Shift で正円、Alt で中心から）',
    polygon: 'ドラッグで多角形',
    star: 'ドラッグで星形',
    text: 'クリックで文字を入力',
    dim: '2 点をドラッグで寸法線。ハンドルで位置を調整',
    hand: 'ドラッグで表示を移動',
    zoom: 'クリックで拡大、Alt+クリックで縮小、ドラッグで範囲を拡大',
  } as Record<ToolName, string>)[t];
}

export { I };
