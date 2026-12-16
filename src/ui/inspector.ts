// Inspector panel (right side), Gravit-style: align row, position/size/angle, appearance, fills, borders.
import type { Editor } from '../editor/editor';
import { apply, type Vec } from '../model/geom';
import { isBox, shapeTypeLabel, dimValue } from '../model/shapes';
import { syncTextBox } from '../model/text';
import type { CornerType, NoteLang, Shape, Style, Unit } from '../model/types';
import { formatLen, PAGE_PRESETS, UNIT_LABEL } from '../model/units';
import { colorField, h, iconButton, numField, select, type NumField } from './dom';
import { I } from './icons';

export interface InspectorHooks { freehandSmooth: (v: number) => void; stitch: () => void; offset: () => void; titleNote: () => void; scaleCheck: () => void; partLabel: () => void }

export class Inspector {
  private sig = '';
  private updaters: (() => void)[] = [];
  keepRatio = false;

  constructor(private ed: Editor, private host: HTMLElement, private hooks: InspectorHooks) {}

  // Each open document (tab) gets its own id, so switching tabs rebuilds the panel.
  private docIds = new WeakMap<object, number>();
  private nextDocId = 1;
  private docId(d: object) {
    let id = this.docIds.get(d);
    if (id === undefined) { id = this.nextDocId++; this.docIds.set(d, id); }
    return id;
  }

  private signature() {
    const ed = this.ed;
    const sel = ed.selectedShapes();
    return [this.docId(ed.doc), ed.pageIndex, ed.tool === 'subselect' ? 'sub' : ed.tool === 'freehand' ? 'fh' : '', ed.selectedNodes().length > 0 ? 'n' + ed.selectedNodes().length : '', ...sel.map((s) => s.id + s.type), ed.doc.pages.length, ed.unit].join('|');
  }

  refresh(force = false) {
    const sig = this.signature();
    if (!force && sig === this.sig) { this.updaters.forEach((u) => u()); return; }
    this.sig = sig;
    this.updaters = [];
    const focused = document.activeElement;
    if (focused && this.host.contains(focused) && !force) { this.updaters.forEach((u) => u()); }
    this.host.innerHTML = '';
    const sel = this.ed.selectedShapes();
    if (this.ed.tool === 'freehand') this.buildFreehand();
    if (!sel.length) this.buildDocument(); else this.buildSelection(sel);
    this.updaters.forEach((u) => u());
  }

  // ---------- helpers ----------
  private section(title: string, ...kids: (HTMLElement | null)[]) {
    const s = h('div', { class: 'isec' }, h('div', { class: 'isec-title' }, title), ...kids.filter(Boolean) as HTMLElement[]);
    this.host.append(s);
    return s;
  }
  private row(label: string, ...ctrl: (HTMLElement | null | string)[]) {
    return h('div', { class: 'irow' }, h('span', { class: 'ilabel' }, label), h('div', { class: 'ictrl' }, ...ctrl));
  }
  private len(label: string, get: () => number | null, set: (v: number) => void, opts: { min?: number; title?: string } = {}): NumField {
    const f = numField({ label, unit: () => this.ed.unit, precision: () => this.ed.doc.settings.precision, onChange: set, min: opts.min, title: opts.title });
    this.updaters.push(() => f.set(get()));
    return f;
  }
  private num(label: string, get: () => number | null, set: (v: number) => void, opts: { min?: number; max?: number; suffix?: string; step?: number } = {}): NumField {
    const f = numField({ label, suffix: opts.suffix, min: opts.min, max: opts.max, step: opts.step, precision: () => 2, onChange: set });
    this.updaters.push(() => f.set(get()));
    return f;
  }
  private get unit(): Unit { return this.ed.unit; }

  // ---------- document (nothing selected) ----------
  private buildDocument() {
    const ed = this.ed, st = ed.doc.settings;
    const page = () => ed.page;
    const name = h('input', { type: 'text', class: 'itext', value: ed.doc.name, onchange: (e: Event) => { ed.doc.name = (e.target as HTMLInputElement).value; ed.commit(); ed.emit('title'); } });
    name.addEventListener('keydown', (e) => e.stopPropagation());
    this.section('ドキュメント', this.row('名前', name),
      this.row('単位', select<Unit>([['mm', 'ミリメートル (mm)'], ['cm', 'センチメートル (cm)'], ['in', 'インチ (in)'], ['pt', 'ポイント (pt)'], ['px', 'ピクセル (px)']], st.unit, (v) => { st.unit = v; ed.commit(); ed.emit('doc', 'view'); this.refresh(true); })));

    const pname = h('input', { type: 'text', class: 'itext', value: page().name, onchange: (e: Event) => { page().name = (e.target as HTMLInputElement).value; ed.commit(); ed.emit('page'); } });
    pname.addEventListener('keydown', (e) => e.stopPropagation());
    const presetVal = () => PAGE_PRESETS.find((p) => (Math.abs(p.w - page().w) < 0.05 && Math.abs(p.h - page().h) < 0.05) || (Math.abs(p.h - page().w) < 0.05 && Math.abs(p.w - page().h) < 0.05))?.name ?? 'custom';
    const preset = select<string>([...PAGE_PRESETS.map((p) => [p.name, `${p.name}（${p.w}×${p.h}mm）`] as [string, string]), ['custom', 'カスタム']], presetVal(), (v) => {
      const p = PAGE_PRESETS.find((x) => x.name === v); if (!p) return;
      const land = page().w > page().h;
      page().w = land ? p.h : p.w; page().h = land ? p.w : p.h; ed.commit(); ed.emit('doc', 'view');
    });
    this.updaters.push(() => { preset.value = presetVal(); });
    const W = this.len('W', () => page().w, (v) => { page().w = Math.max(1, v); ed.commit(); ed.emit('doc', 'view'); }, { min: 1 });
    const H = this.len('H', () => page().h, (v) => { page().h = Math.max(1, v); ed.commit(); ed.emit('doc', 'view'); }, { min: 1 });
    const orient = (land: boolean) => () => { const p = page(); if ((p.w > p.h) !== land) { [p.w, p.h] = [p.h, p.w]; ed.commit(); ed.emit('doc', 'view'); } };
    const color = colorField(page().color, (v) => { page().color = v; ed.commit(); ed.emit('doc'); });
    this.section('ページ', this.row('名前', pname), this.row('サイズ', preset), this.row('', W.el, H.el),
      this.row('向き', h('button', { class: 'btn sm', onclick: orient(false) }, '縦'), h('button', { class: 'btn sm', onclick: orient(true) }, '横')),
      this.row('背景色', color));

    const chk = (label: string, key: keyof typeof st) => {
      const c = h('input', { type: 'checkbox' }) as HTMLInputElement;
      c.checked = !!st[key];
      c.onchange = () => { (st as any)[key] = c.checked; ed.commit(); ed.emit('doc', 'view'); };
      this.updaters.push(() => { c.checked = !!st[key]; });
      return h('label', { class: 'chk' }, c, ' ' + label);
    };
    const gs = this.len('', () => st.gridSize, (v) => { st.gridSize = Math.max(0.01, v); ed.commit(); ed.emit('doc'); }, { min: 0.01 });
    const sd = this.num('分割', () => st.gridSubdiv, (v) => { st.gridSubdiv = Math.max(1, Math.round(v)); ed.commit(); ed.emit('doc'); }, { min: 1, max: 100 });
    this.section('グリッドとスナップ', this.row('', chk('グリッドを表示', 'showGrid')), this.row('間隔', gs.el, sd.el),
      this.row('', chk('スナップを使う', 'snap')),
      this.row('', chk('グリッド', 'snapGrid'), chk('ガイド', 'snapGuides')),
      this.row('', chk('オブジェクト', 'snapObjects'), chk('ページ', 'snapPage')));
    const nud = this.len('', () => st.nudge, (v) => { st.nudge = Math.max(0.001, v); ed.commit(); }, { min: 0.001 });
    const prec = this.num('', () => st.precision, (v) => { st.precision = Math.max(0, Math.min(4, Math.round(v))); ed.commit(); this.refresh(true); }, { min: 0, max: 4 });
    const scaleChk = h('input', { type: 'checkbox' }) as HTMLInputElement; scaleChk.checked = ed.scaleStroke; scaleChk.onchange = () => (ed.scaleStroke = scaleChk.checked);
    this.section('編集', this.row('矢印キー移動量', nud.el), this.row('表示桁数', prec.el),
      this.row('', h('label', { class: 'chk' }, scaleChk, ' 拡大縮小で線幅も変える')));
    const langSel = select<NoteLang>([['ja', '日本語'], ['en', 'English（英語）']], st.noteLang ?? 'ja', (v) => { st.noteLang = v; ed.commit(); });
    this.updaters.push(() => { langSel.value = st.noteLang ?? 'ja'; });
    this.section('型紙の注記',
      this.row('言語', langSel),
      this.row('', h('button', { class: 'btn sm', onclick: () => this.hooks.titleNote() }, 'タイトル・印刷の注意…'),
        h('button', { class: 'btn sm', onclick: () => this.hooks.scaleCheck() }, 'スケール確認')),
      h('div', { class: 'ihint' }, 'パーツ名と寸法は、パーツを選ぶと「レザー」欄に出ます。'));
    this.host.append(h('div', { class: 'ihint' }, 'ヒント: 数値欄には「75mm」「7cm+2」「(120-6)/2」のような式を入力できます。矢印キーで増減（Shift で 10 倍）。'));
  }

  // ---------- freehand tool ----------
  private buildFreehand() {
    const ed = this.ed;
    const range = h('input', { type: 'range', min: '0', max: '100', step: '1', class: 'irange', title: '手ブレ補正' }) as HTMLInputElement;
    const num = this.num('', () => ed.freehandSmooth, (v) => set(v), { min: 0, max: 100, step: 5 });
    const set = (v: number) => {
      v = Math.round(Math.max(0, Math.min(100, v)));
      ed.freehandSmooth = v; range.value = String(v); num.set(v);
      this.hooks.freehandSmooth(v);
    };
    range.value = String(ed.freehandSmooth);
    range.addEventListener('input', () => set(+range.value));
    range.addEventListener('keydown', (e) => e.stopPropagation());
    this.section('フリーハンドの手ブレ補正',
      this.row('強さ', range, num.el),
      h('div', { class: 'ihint' }, '0 で補正なし、大きいほど線がなめらかになります（ペン先が少し遅れてついてきます）。描いた直後に値を変えると、その線にも反映されます。'));
  }

  // ---------- selection ----------
  private buildSelection(sel: Shape[]) {
    const ed = this.ed;
    const first = sel[0];
    // header
    const title = sel.length > 1 ? `${sel.length} 個のオブジェクト` : (first.name || shapeTypeLabel(first));
    const nameInput = h('input', { type: 'text', class: 'itext', value: sel.length === 1 ? first.name ?? '' : '', placeholder: shapeTypeLabel(first), disabled: sel.length !== 1 });
    nameInput.addEventListener('keydown', (e) => e.stopPropagation());
    nameInput.addEventListener('change', () => { first.name = nameInput.value || undefined; ed.commit(); ed.emit('doc'); });
    this.host.append(h('div', { class: 'ihead' }, h('span', { class: 'ihead-type' }, title), sel.length === 1 ? nameInput : null));

    // align row
    const al = (icon: string, t: string, m: Parameters<Editor['align']>[0]) => iconButton(icon, t, () => ed.align(m));
    this.host.append(h('div', { class: 'ialign' },
      iconButton(I.distH, '左右に均等配置（3 つ以上）', () => ed.distribute('h')), iconButton(I.distV, '上下に均等配置（3 つ以上）', () => ed.distribute('v')),
      h('span', { class: 'sep' }),
      al(I.alignL, '左揃え', 'left'), al(I.alignC, '左右中央揃え', 'hcenter'), al(I.alignR, '右揃え', 'right'),
      h('span', { class: 'sep' }),
      al(I.alignT, '上揃え', 'top'), al(I.alignM, '上下中央揃え', 'vcenter'), al(I.alignB, '下揃え', 'bottom')));
    if (sel.length === 1) this.host.lastElementChild!.setAttribute('title', '1 つだけ選択しているときはページに揃えます');

    // node editing
    if (ed.tool === 'subselect' && ed.selectedNodes().length) this.buildNodes();

    // position & size
    const frame = () => ed.selectionFrame();
    const fx = () => { const f = frame(); if (!f) return null; if (sel.length === 1 && isBox(first)) return (ed.shape(first.id) as any).x; return apply(f.M, { x: 0, y: 0 }).x; };
    const fy = () => { const f = frame(); if (!f) return null; if (sel.length === 1 && isBox(first)) return (ed.shape(first.id) as any).y; return apply(f.M, { x: 0, y: 0 }).y; };
    const X = this.len('X', fx, (v) => ed.setFrame({ x: v }));
    const Y = this.len('Y', fy, (v) => ed.setFrame({ y: v }));
    const W = this.len('W', () => frame()?.w ?? null, (v) => ed.setFrame({ w: Math.max(v, 0.001) }, this.keepRatio), { min: 0.001 });
    const H = this.len('H', () => frame()?.h ?? null, (v) => ed.setFrame({ h: Math.max(v, 0.001) }, this.keepRatio), { min: 0.001 });
    const link = iconButton(this.keepRatio ? I.link : I.unlink, '縦横比を固定', () => { this.keepRatio = !this.keepRatio; link.innerHTML = this.keepRatio ? I.link : I.unlink; link.classList.toggle('on', this.keepRatio); }, this.keepRatio ? 'on' : '');
    const getAngle = () => (sel.length === 1 && isBox(first) ? (ed.shape(first.id) as any)?.rot ?? 0 : 0);
    const R = this.num('R', getAngle, (v) => { ed.rotateSelection(v - getAngle()); }, { suffix: '°', step: 1 });
    const editable = sel.some((s) => ed.isEditable(s.id));
    [X, Y, W, H, R].forEach((f) => f.setDisabled(!editable));
    if (first.type === 'dim' && sel.length === 1) {
      W.setDisabled(true); H.setDisabled(true);
    }
    this.section('位置とサイズ',
      this.row('位置', X.el, Y.el),
      this.row('サイズ', W.el, link, H.el),
      this.row('角度', R.el,
        iconButton(I.rotL, '左に 90° 回転', () => ed.rotateSelection(-90)), iconButton(I.rotR, '右に 90° 回転', () => ed.rotateSelection(90)),
        iconButton(I.flipH, '左右反転', () => ed.flipSelection('h')), iconButton(I.flipV, '上下反転', () => ed.flipSelection('v'))));

    // appearance (shape specific)
    const app: HTMLElement[] = [];
    const same = sel.every((s) => s.type === first.type);
    if (same && first.type === 'rect') app.push(...this.rectControls(sel as any));
    if (same && (first.type === 'polygon' || first.type === 'star')) {
      const key = first.type === 'polygon' ? 'sides' : 'points';
      const P = this.num('', () => (ed.shape(first.id) as any)?.[key], (v) => ed.updateSelected((s: any) => { s[key] = Math.max(3, Math.min(100, Math.round(v))); }), { min: 3, max: 100 });
      app.push(this.row(first.type === 'polygon' ? '角の数' : '頂点の数', P.el));
      if (first.type === 'star') {
        const In = this.num('', () => Math.round(((ed.shape(first.id) as any)?.inner ?? 0.5) * 1000) / 10, (v) => ed.updateSelected((s: any) => { s.inner = Math.max(0.01, Math.min(1, v / 100)); }), { min: 1, max: 100, suffix: '%' });
        app.push(this.row('内側の比率', In.el));
      }
    }
    if (sel.length === 1 && first.type === 'text') app.push(...this.textControls(first.id));
    if (sel.length === 1 && first.type === 'dim') app.push(...this.dimControls(first.id));
    if (sel.length === 1 && first.type === 'path') {
      const closed = h('input', { type: 'checkbox' }) as HTMLInputElement;
      closed.checked = first.subpaths.every((s) => s.closed);
      closed.onchange = () => ed.setClosed(closed.checked);
      const count = first.subpaths.reduce((n, s) => n + s.nodes.length, 0);
      app.push(this.row('パス', h('label', { class: 'chk' }, closed, ' 閉じたパス'), h('span', { class: 'imuted' }, `ノード ${count}`)));
      app.push(this.row('', h('button', { class: 'btn sm', onclick: () => ed.reversePath() }, '向きを反転'), h('button', { class: 'btn sm', onclick: () => ed.setTool('subselect') }, 'ノード編集')));
    }
    if (sel.length === 1 && first.type === 'group') app.push(this.row('', h('span', { class: 'imuted' }, `${first.children.length} 個を含むグループ（Ctrl+クリックで中を選択）`)));
    if (sel.length === 1 && isBox(first) && first.type !== 'text' && first.type !== 'image') app.push(this.row('', h('button', { class: 'btn sm', onclick: () => ed.convertToPath() }, 'パスに変換'), h('span', { class: 'imuted' }, 'ノードを編集するとき')));
    const op = this.num('', () => Math.round(((ed.shape(first.id)?.style.opacity) ?? 1) * 100), (v) => ed.updateSelected((s) => { s.style.opacity = Math.max(0, Math.min(1, v / 100)); }), { min: 0, max: 100, suffix: '%' });
    app.push(this.row('不透明度', op.el));
    this.section('外観', ...app);

    // fills & borders
    if (!(sel.length === 1 && first.type === 'image')) {
      this.fillBorder(sel);
      this.leather();
    }
  }

  private buildNodes() {
    const ed = this.ed;
    const nodes = ed.selectedNodes();
    const one = nodes.length === 1 ? nodes[0] : null;
    const node = () => one ? one.shape.subpaths[one.si].nodes[one.ni] : null;
    const setPos = (dx: number, dy: number) => { ed.moveNodes(dx, dy); ed.commit(); };
    const NX = this.len('X', () => node()?.x ?? null, (v) => { const n = node(); if (n) setPos(v - n.x, 0); });
    const NY = this.len('Y', () => node()?.y ?? null, (v) => { const n = node(); if (n) setPos(0, v - n.y); });
    NX.setDisabled(!one); NY.setDisabled(!one);
    const mode = node()?.mode;
    const mb = (icon: string, t: string, m: 'corner' | 'smooth' | 'mirror') => iconButton(icon, t, () => ed.setNodeMode(m), mode === m ? 'on' : '');
    this.section(`ノード（${nodes.length} 個選択）`, this.row('位置', NX.el, NY.el),
      this.row('種類', mb(I.nodeCorner, '角（ハンドルを独立）', 'corner'), mb(I.nodeSmooth, 'スムーズ（向きのみ連動）', 'smooth'), mb(I.nodeMirror, '対称（向きと長さを連動）', 'mirror'),
        h('button', { class: 'btn sm', onclick: () => ed.deleteSelectedNodes() }, '削除')));
  }

  private rectControls(sel: Shape[]): HTMLElement[] {
    const ed = this.ed; const first = sel[0] as any;
    const get = () => ed.shape(first.id) as any;
    const uniform = () => { const r = get()?.radii ?? [0, 0, 0, 0]; return r.every((x: number) => Math.abs(x - r[0]) < 1e-9); };
    const out: HTMLElement[] = [];
    const ct = select<CornerType>([['round', '角丸'], ['inverse', '逆角丸（内丸）'], ['chamfer', '面取り'], ['inset', '切り欠き']], first.corner ?? 'round', (v) => ed.updateSelected((s: any) => { s.corner = v; }), '角の種類');
    const all = this.len('', () => (uniform() ? get()?.radii[0] : null), (v) => ed.updateSelected((s: any) => { s.radii = [v, v, v, v]; }), { min: 0, title: 'すべての角' });
    out.push(this.row('角', all.el, ct));
    const labels = ['左上', '右上', '右下', '左下'];
    const fields = [0, 1, 2, 3].map((i) => this.len(labels[i][0] + labels[i][1], () => get()?.radii[i] ?? 0, (v) => ed.updateSelected((s: any) => { s.radii = [...s.radii]; s.radii[i] = Math.max(0, v); }), { min: 0, title: labels[i] }));
    out.push(this.row('個別', fields[0].el, fields[1].el), this.row('', fields[3].el, fields[2].el));
    return out;
  }

  private textControls(id: string): HTMLElement[] {
    const ed = this.ed;
    const get = () => ed.shape(id) as any;
    const ta = h('textarea', { class: 'itextarea', rows: 3 }) as HTMLTextAreaElement;
    ta.value = get().text;
    ta.addEventListener('keydown', (e) => e.stopPropagation());
    ta.addEventListener('input', () => { const s = get(); s.text = ta.value; syncTextBox(s); ed.emit('doc'); });
    ta.addEventListener('change', () => ed.commit());
    this.updaters.push(() => { if (document.activeElement !== ta) ta.value = get()?.text ?? ''; });
    const size = this.num('', () => get()?.fontSize, (v) => ed.updateSelected((s: any) => { s.fontSize = Math.max(0.5, v); }), { min: 0.5, suffix: 'pt' });
    const lh = this.num('', () => get()?.lineHeight, (v) => ed.updateSelected((s: any) => { s.lineHeight = Math.max(0.5, v); }), { min: 0.5, step: 0.1 });
    const align = select<'left' | 'center' | 'right'>([['left', '左揃え'], ['center', '中央'], ['right', '右揃え']], get().align, (v) => ed.updateSelected((s: any) => { s.align = v; }));
    const toPath = h('button', { class: 'btn sm', onclick: () => ed.convertToPath() }, 'アウトライン化');
    return [this.row('内容', ta), this.row('サイズ', size.el, h('span', { class: 'imuted' }, `= ${formatLen(get().fontSize * 25.4 / 72, this.unit, 2)}`)), this.row('行間', lh.el, align), this.row('', toPath)];
  }

  private dimControls(id: string): HTMLElement[] {
    const ed = this.ed;
    const get = () => ed.shape(id) as any;
    const txt = h('input', { type: 'text', class: 'itext', placeholder: '自動（測定値）', value: get().text }) as HTMLInputElement;
    txt.addEventListener('keydown', (e) => e.stopPropagation());
    txt.addEventListener('change', () => ed.updateSelected((s: any) => { s.text = txt.value; }));
    const L = this.len('', () => (get() ? dimValue(get()) : null), (v) => ed.updateSelected((s: any) => {
      const dx = s.x2 - s.x1, dy = s.y2 - s.y1, l = Math.hypot(dx, dy) || 1;
      s.x2 = s.x1 + (dx / l) * v; s.y2 = s.y1 + (dy / l) * v;
    }), { min: 0 });
    const off = this.len('', () => get()?.offset, (v) => ed.updateSelected((s: any) => { s.offset = v; }));
    const size = this.num('', () => get()?.fontSize, (v) => ed.updateSelected((s: any) => { s.fontSize = Math.max(1, v); }), { min: 1, suffix: 'pt' });
    const prec = this.num('', () => get()?.precision, (v) => ed.updateSelected((s: any) => { s.precision = Math.max(0, Math.min(3, Math.round(v))); }), { min: 0, max: 3 });
    const boxed = h('input', { type: 'checkbox' }) as HTMLInputElement; boxed.checked = get().boxed;
    boxed.onchange = () => ed.updateSelected((s: any) => { s.boxed = boxed.checked; });
    return [
      this.row('長さ', L.el), this.row('ラベル', txt), h('div', { class: 'ihint' }, '{d} と書くと測定値に置き換わります（例: 幅 {d}）'),
      this.row('文字', size.el, h('span', { class: 'imuted' }, '小数'), prec.el),
      this.row('線の位置', off.el, h('label', { class: 'chk' }, boxed, ' 枠で囲む')),
    ];
  }

  private fillBorder(sel: Shape[]) {
    const ed = this.ed;
    const first = sel.find((s) => s.type !== 'group') ?? sel[0];
    const st = () => (ed.shape(first.id) ?? first).style;
    const apply = (fn: (s: Style) => void, commit = true) => ed.updateSelected((s) => {
      const rec = (x: Shape) => { if (x.type === 'group') x.children.forEach(rec); else fn(x.style); };
      rec(s);
    }, commit);

    // fill
    const fon = h('input', { type: 'checkbox' }) as HTMLInputElement;
    const fcol = colorField(st().fill ?? '#ffffff', (v) => apply((s) => { s.fill = v; }), (v) => apply((s) => { s.fill = v; }, false));
    const fop = this.num('', () => Math.round(st().fillOpacity * 100), (v) => apply((s) => { s.fillOpacity = Math.max(0, Math.min(1, v / 100)); }), { min: 0, max: 100, suffix: '%' });
    fon.onchange = () => apply((s) => { s.fill = fon.checked ? (fcol.value || '#ffffff') : null; });
    const evenodd = select<'nonzero' | 'evenodd'>([['nonzero', '塗り: ノンゼロ'], ['evenodd', '塗り: 偶奇（穴あき）']], st().fillRule, (v) => apply((s) => { s.fillRule = v; }));
    this.updaters.push(() => { fon.checked = !!st().fill; if (st().fill) fcol.value = st().fill!; });
    this.section('塗り', this.row('', fon, fcol, fop.el), this.row('', evenodd));

    // border
    const bon = h('input', { type: 'checkbox' }) as HTMLInputElement;
    const bcol = colorField(st().stroke ?? '#000000', (v) => apply((s) => { s.stroke = v; }), (v) => apply((s) => { s.stroke = v; }, false));
    // stroke width is shown in pt (as in Gravit / Corel Vector) whatever the document unit; stored in mm
    const PT = 25.4 / 72;
    const bw = this.num('', () => Math.round((st().strokeWidth / PT) * 1000) / 1000, (v) => apply((s) => { s.strokeWidth = Math.max(0, v) * PT; }), { min: 0, step: 0.25, suffix: 'pt' });
    bw.input.title = '線幅（pt）';
    bon.onchange = () => apply((s) => { s.stroke = bon.checked ? (bcol.value || '#000000') : null; });
    this.updaters.push(() => { bon.checked = !!st().stroke; if (st().stroke) bcol.value = st().stroke!; });
    const presets: [string, string][] = [['', '実線'], ['1 1', '点線 1-1'], ['2 1', '破線 2-1'], ['3 2', '破線 3-2'], ['4 2', '破線 4-2'], ['5 3', '破線 5-3'], ['6 2 1 2', '一点鎖線'], ['custom', 'カスタム…']];
    const dashStr = () => st().dash.map((d) => Math.round(d * 1000) / 1000).join(' ');
    const custom = h('input', { type: 'text', class: 'itext', placeholder: '例: 3 2（mm）', value: dashStr() }) as HTMLInputElement;
    custom.addEventListener('keydown', (e) => { e.stopPropagation(); if (e.key === 'Enter') custom.blur(); });
    custom.addEventListener('change', () => apply((s) => { s.dash = custom.value.split(/[\s,]+/).map(Number).filter((n) => n > 0); }));
    const dsel = select<string>(presets, presets.some((p) => p[0] === dashStr()) ? dashStr() : 'custom', (v) => {
      if (v === 'custom') { custom.focus(); return; }
      apply((s) => { s.dash = v ? v.split(' ').map(Number) : []; });
    });
    this.updaters.push(() => { const d = dashStr(); dsel.value = presets.some((p) => p[0] === d) ? d : 'custom'; if (document.activeElement !== custom) custom.value = d; });
    const cap = select<Style['cap']>([['butt', '端: なし'], ['round', '端: 丸'], ['square', '端: 四角']], st().cap, (v) => apply((s) => { s.cap = v; }));
    const join = select<Style['join']>([['miter', '角: とがり'], ['round', '角: 丸'], ['bevel', '角: 面取り']], st().join, (v) => apply((s) => { s.join = v; }));
    this.section('線', this.row('', bon, bcol, bw.el), this.row('破線', dsel, custom), this.row('', cap, join));
  }

  private leather() {
    this.section('レザー',
      this.row('', h('button', { class: 'btn sm accent', onclick: () => this.hooks.stitch() }, h('span', { html: I.stitch }), ' ステッチ・菱目…'),
        h('button', { class: 'btn sm', onclick: () => this.hooks.offset() }, h('span', { html: I.offset }), ' オフセット…')),
      this.row('', h('button', { class: 'btn sm', onclick: () => this.hooks.partLabel() }, 'パーツ名と寸法…')));
  }
}

export type { Vec };
export { UNIT_LABEL };
