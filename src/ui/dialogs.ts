// Modal dialogs: export, stitch, offset, simplify, keyboard shortcuts, about.
import type { Editor } from '../editor/editor';
import type { NoteLang, Shape } from '../model/types';
import { defaultStitch, makeStitches, type HoleKind, type StitchOptions } from '../core/leather';
import { exportDoc, type ExportOptions } from './files';
import { h, numField, select, toast } from './dom';
import { formatLen } from '../model/units';
import { boundsOf } from '../model/shapes';
import { formatMm, nextPartNumber, NOTE_TEXT, partLabel, scaleCheck, titleBlock } from '../core/annotations';

export function modal(title: string, body: HTMLElement, buttons: { label: string; primary?: boolean; onClick: () => void | boolean }[], onClose?: () => void) {
  const close = () => { wrap.remove(); document.removeEventListener('keydown', key, true); onClose?.(); };
  const key = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); close(); } };
  const btns = buttons.map((b) => h('button', { class: b.primary ? 'btn primary' : 'btn', onclick: () => { if (b.onClick() !== false) close(); } }, b.label));
  const box = h('div', { class: 'modal' }, h('div', { class: 'modal-title' }, title, h('button', { class: 'modal-x', onclick: close, title: '閉じる' }, '×')), h('div', { class: 'modal-body' }, body), h('div', { class: 'modal-foot' }, ...btns));
  const wrap = h('div', { class: 'modal-wrap', onmousedown: (e: MouseEvent) => { if (e.target === wrap) close(); } }, box);
  document.body.append(wrap);
  document.addEventListener('keydown', key, true);
  setTimeout(() => (box.querySelector('input,select,button.primary') as HTMLElement | null)?.focus(), 0);
  return close;
}

/** Promise-based confirm (window.confirm is blocked in sandboxed frames). */
export function ask(message: string, ok = 'OK'): Promise<boolean> {
  return new Promise((resolve) => {
    let answered = false;
    modal('確認', h('div', { class: 'dask' }, message), [
      { label: 'キャンセル', onClick: () => {} },
      { label: ok, primary: true, onClick: () => { answered = true; resolve(true); } },
    ], () => { if (!answered) resolve(false); });
  });
}

const row = (label: string, ...ctrl: (HTMLElement | string)[]) => h('div', { class: 'drow' }, h('span', { class: 'dlabel' }, label), h('div', { class: 'dctrl' }, ...ctrl));

export function exportDialog(ed: Editor) {
  const o: ExportOptions = { format: 'pdf', pages: ed.doc.pages.length > 1 ? 'all' : 'current', dpi: 300, textAsPaths: true, selectionOnly: false };
  const dpiRow = row('解像度', select([['150', '150 dpi'], ['300', '300 dpi'], ['600', '600 dpi']], '300', (v) => (o.dpi = +v)));
  const txtRow = row('テキスト', h('label', { class: 'chk' }, Object.assign(h('input', { type: 'checkbox', checked: true }), { onchange: (e: Event) => (o.textAsPaths = (e.target as HTMLInputElement).checked) }), ' アウトライン化する'));
  const note = h('div', { class: 'dnote' });
  const update = () => {
    dpiRow.style.display = o.format === 'png' ? '' : 'none';
    txtRow.style.display = o.format === 'svg' ? '' : 'none';
    note.textContent = {
      pdf: 'ページサイズ・寸法そのまま（1:1）のベクター PDF です。文字はアウトライン化されます。印刷時は「実際のサイズ / 100%」を選んでください。',
      svg: 'mm 単位の SVG です。Illustrator / Inkscape / カッティングマシン用ソフトで実寸のまま開けます。',
      png: '画像として書き出します（印刷用には PDF を推奨）。',
      dxf: 'レーザーカッター / カッティングプロッタ向けの DXF（mm）です。曲線は細かい折れ線に変換されます。',
    }[o.format];
  };
  const body = h('div', {},
    row('形式', select([['pdf', 'PDF（印刷・型抜き用）'], ['svg', 'SVG'], ['png', 'PNG 画像'], ['dxf', 'DXF（レーザー加工）']], o.format, (v) => { o.format = v; update(); })),
    row('ページ', select([['current', `現在のページ（${ed.page.name}）`], ['all', `すべてのページ（${ed.doc.pages.length}）`]], o.pages, (v) => (o.pages = v))),
    ed.selection.length ? row('範囲', h('label', { class: 'chk' }, Object.assign(h('input', { type: 'checkbox' }), { onchange: (e: Event) => (o.selectionOnly = (e.target as HTMLInputElement).checked) }), ' 選択中のオブジェクトのみ')) : '',
    dpiRow, txtRow, note);
  update();
  modal('書き出し', body, [{ label: 'キャンセル', onClick: () => {} }, { label: '書き出す', primary: true, onClick: () => { exportDoc(ed, o); } }]);
}

let lastStitch: StitchOptions = defaultStitch();

export function stitchDialog(ed: Editor, setPreview: (s: Shape[] | null) => void) {
  const targets = ed.selectedShapes().filter((s) => s.type !== 'image' && s.type !== 'dim');
  if (!targets.length) { toast('ステッチを付けるオブジェクト（外形線）を選択してください'); return; }
  const o: StitchOptions = { ...lastStitch };
  const info = h('div', { class: 'dnote' });
  const unit = () => ed.unit;
  const preview = () => {
    let count = 0; const pitches: number[] = []; const all: Shape[] = [];
    for (const t of targets) { const r = makeStitches(t, o); count += r.count; pitches.push(...r.actualPitch); all.push(...r.shapes); }
    setPreview(all);
    if (o.holes !== 'none' && pitches.length) {
      const min = Math.min(...pitches), max = Math.max(...pitches);
      info.textContent = `穴の数: ${count}　実際のピッチ: ${formatLen(min, unit(), 2)} 〜 ${formatLen(max, unit(), 2)}（角に合わせて自動調整）`;
    } else info.textContent = o.line ? 'ステッチラインのみ作成します。' : '何も作成されません（ラインか穴を選んでください）。';
  };
  const nf = (label: string, key: 'distance' | 'pitch' | 'holeSize', min = 0) => {
    const f = numField({ label: '', unit, min, onChange: (v) => { (o as any)[key] = v; preview(); }, width: '110px' });
    f.set(o[key]); return row(label, f.el);
  };
  const ang = numField({ label: '', suffix: '°', min: 0, max: 90, onChange: (v) => { o.slitAngle = v; preview(); }, width: '110px' }); ang.set(o.slitAngle);
  const chk = (label: string, key: 'line' | 'dashed' | 'alignCorners' | 'flipSide') => h('label', { class: 'chk' }, Object.assign(h('input', { type: 'checkbox', checked: o[key] }), { onchange: (e: Event) => { (o as any)[key] = (e.target as HTMLInputElement).checked; preview(); } }), ' ' + label);
  const body = h('div', {},
    nf('縁からの距離', 'distance'),
    row('', chk('外側／反対側に作る', 'flipSide')),
    nf('ピッチ（目の間隔）', 'pitch', 0.5),
    row('ステッチライン', chk('作成する', 'line'), chk('破線にする', 'dashed')),
    row('穴', select<HoleKind>([['none', 'なし'], ['slit', '菱目（斜めの切れ目）'], ['round', '丸穴'], ['dot', '点（目打ち位置）']], o.holes, (v) => { o.holes = v; preview(); })),
    nf('穴の大きさ／菱目の長さ', 'holeSize', 0.1),
    row('菱目の角度', ang.el),
    row('', chk('角に必ず穴を合わせる', 'alignCorners')),
    info);
  preview();
  modal('ステッチ（縫い線・菱目）', body, [
    { label: 'キャンセル', onClick: () => {} },
    {
      label: '作成', primary: true, onClick: () => {
        const created: Shape[] = [];
        for (const t of targets) { const r = makeStitches(t, o); ed.insert(r.shapes, false, t.id); created.push(...r.shapes); }
        lastStitch = { ...o };
        ed.select(created.map((s) => s.id)); ed.commit();
        toast('ステッチを作成しました');
      },
    },
  ], () => setPreview(null));
}

export function offsetDialog(ed: Editor) {
  if (!ed.selection.length) { toast('オフセットするオブジェクトを選択してください'); return; }
  let dist = 3, join: 'round' | 'miter' | 'square' = 'round', replace = false;
  const f = numField({ label: '', unit: () => ed.unit, onChange: (v) => (dist = v), width: '110px' }); f.set(dist);
  const body = h('div', {},
    row('距離', f.el, h('span', { class: 'dhint' }, '＋で外側（縫い代など）、−で内側')),
    row('角の形', select([['round', '丸'], ['miter', 'とがり'], ['square', '面取り']], join, (v) => (join = v))),
    row('', h('label', { class: 'chk' }, Object.assign(h('input', { type: 'checkbox' }), { onchange: (e: Event) => (replace = (e.target as HTMLInputElement).checked) }), ' 元のパスを置き換える')));
  modal('パスのオフセット', body, [{ label: 'キャンセル', onClick: () => {} }, { label: 'OK', primary: true, onClick: () => ed.offsetPath(dist, join, replace) }]);
}

export function simplifyDialog(ed: Editor) {
  let tol = 0.1;
  const f = numField({ label: '', unit: () => ed.unit, min: 0.001, onChange: (v) => (tol = v), width: '110px' }); f.set(tol);
  modal('パスを単純化', h('div', {}, row('許容誤差', f.el), h('div', { class: 'dnote' }, '余分なノードを減らします。値を大きくするほど単純になります。')),
    [{ label: 'キャンセル', onClick: () => {} }, { label: 'OK', primary: true, onClick: () => ed.simplify(tol) }]);
}

// ---------- notes for printed patterns ----------
const textInput = (value: string, width = '320px') => {
  const el = h('input', { type: 'text', class: 'itext', value, style: `width:${width}` }) as HTMLInputElement;
  el.addEventListener('keydown', (e) => e.stopPropagation());
  return el;
};

const LANGS: [NoteLang, string][] = [['ja', '日本語'], ['en', 'English（英語）']];
const noteLang = (ed: Editor): NoteLang => ed.doc.settings.noteLang ?? 'ja';
/** Remember the chosen language in the document, so later notes use it too. */
function setNoteLang(ed: Editor, lang: NoteLang) {
  if (noteLang(ed) !== lang) { ed.doc.settings.noteLang = lang; ed.emit('selection'); }
}
/** Replace a field's text with the other language's default, unless the user has typed their own. */
function swapDefault(input: HTMLInputElement, from: string, to: string) {
  if (input.value === from) input.value = to;
}

/** Title and printing note at the top-left of the page. */
export function titleNoteDialog(ed: Editor) {
  let lang = noteLang(ed);
  const defTitle = (l: NoteLang) => ed.doc.name && !/^無題の型紙/.test(ed.doc.name) ? ed.doc.name : NOTE_TEXT[l].title;
  const title = textInput(defTitle(lang));
  const note = textInput(NOTE_TEXT[lang].printNote, '420px');
  const langSel = select(LANGS, lang, (v) => {
    swapDefault(title, defTitle(lang), defTitle(v)); swapDefault(note, NOTE_TEXT[lang].printNote, NOTE_TEXT[v].printNote); lang = v;
  });
  const ok = () => { setNoteLang(ed, lang); ed.insert(titleBlock(ed.page, title.value, note.value)); ed.commit(); };
  modal('タイトルと印刷の注意を入れる', h('div', {}, row('言語', langSel), row('タイトル', title), row('注意書き', note),
    h('div', { class: 'dnote' }, 'ページの左上に入ります。入れた後はドラッグで移動、文字はダブルクリックで直せます。注意書きを空にするとタイトルだけになります。')),
  [{ label: 'キャンセル', onClick: () => {} }, { label: '入れる', primary: true, onClick: ok }]);
  setTimeout(() => { title.focus(); title.select(); }, 0);
}

/** 10mm square and 50mm ruler at the bottom-left of the page, in the document's note language. */
export function insertScaleCheck(ed: Editor) {
  const lang = noteLang(ed);
  ed.insert(scaleCheck(ed.page, lang)); ed.commit();
  toast(`ページの左下にスケール確認（${lang === 'en' ? '英語' : '日本語'}）を入れました`);
}

/** Part name and outer size, centred in the selected part. */
export function partLabelDialog(ed: Editor) {
  const sel = ed.selectedShapes();
  const b = boundsOf(sel);
  if (!sel.length || !b) { toast('名前と寸法を入れるパーツを選択してください'); return; }
  let lang = noteLang(ed);
  const n = nextPartNumber(ed.page);
  const defName = (l: NoteLang) => `${NOTE_TEXT[l].part}${n}`;
  const name = textInput(defName(lang), '200px');
  const size = h('span', {}, NOTE_TEXT[lang].size(formatMm(b.w), formatMm(b.h)));
  const langSel = select(LANGS, lang, (v) => {
    swapDefault(name, defName(lang), defName(v)); lang = v; size.textContent = NOTE_TEXT[v].size(formatMm(b.w), formatMm(b.h));
  });
  const ok = () => { setNoteLang(ed, lang); ed.insert(partLabel(b, name.value || defName(lang), lang), true, sel[sel.length - 1].id); ed.commit(); };
  modal('パーツ名と寸法を入れる', h('div', {}, row('言語', langSel), row('パーツ名', name), row('寸法', size),
    h('div', { class: 'dnote' }, '寸法は選択中のオブジェクト全体の外寸（線の太さを除く）です。パーツの中央に入ります。')),
  [{ label: 'キャンセル', onClick: () => {} }, { label: '入れる', primary: true, onClick: ok }]);
  setTimeout(() => { name.focus(); name.select(); }, 0);
}

export const SHORTCUTS: [string, string][] = [
  ['ポインタ / サブセレクト', 'V / D'],
  ['ペン / ベジゴン', 'P / B'],
  ['直線 / フリーハンド / ナイフ', 'L / N / K'],
  ['矩形 / 楕円 / 多角形 / 星形', 'R / E / Y / S'],
  ['テキスト / 寸法線', 'T / M'],
  ['手のひら（一時: スペース）/ ズーム', 'H / Z'],
  ['元に戻す / やり直し', 'Ctrl+Z / Ctrl+Shift+Z'],
  ['複製 / グループ / 解除', 'Ctrl+D / Ctrl+G / Ctrl+Shift+G'],
  ['パスに変換', 'Ctrl+Shift+P'],
  ['同じ位置にペースト', 'Ctrl+Shift+V'],
  ['すべて選択 / 選択解除 / 反転', 'Ctrl+A / Ctrl+Shift+A / Ctrl+I'],
  ['前面へ / 背面へ（最前面・最背面は +Shift）', 'Ctrl+↑ / Ctrl+↓'],
  ['移動（ナッジ）', '矢印キー（Shift で 10 倍）'],
  ['ページ全体 / 100%（実寸）/ 選択範囲', 'Ctrl+0 / Ctrl+1 / Ctrl+2'],
  ['ズームイン / アウト', 'Ctrl++ / Ctrl+-（Ctrl+ホイール）'],
  ['グリッド / ルーラー / ガイド', 'Ctrl+Alt+G / Ctrl+Alt+R / Ctrl+,'],
  ['スナップのオン/オフ', 'Shift+F10（Ctrl 押下中は一時無効）'],
  ['アウトライン表示', 'Ctrl+E'],
  ['保存 / 開く / 新規（新しいタブ）', 'Ctrl+S / Ctrl+O / Ctrl+Alt+N'],
  ['タブを閉じる / タブ切り替え', 'Alt+W / Alt+PageUp・PageDown'],
  ['書き出し / 印刷', 'Ctrl+Shift+E / Ctrl+P'],
  ['Alt + ドラッグ', '複製しながら移動 / 中心から描画'],
  ['Shift + ドラッグ', '水平・垂直・45° に制限 / 縦横比固定'],
  ['Ctrl + クリック', 'グループ内のオブジェクトを直接選択'],
];

export function shortcutsDialog() {
  const t = h('table', { class: 'keys' }, ...SHORTCUTS.map(([a, b]) => h('tr', {}, h('td', {}, a), h('td', {}, h('kbd', {}, b)))));
  modal('キーボードショートカット', t, [{ label: '閉じる', primary: true, onClick: () => {} }]);
}

export function aboutDialog() {
  modal('uchi-vector について', h('div', { class: 'about' },
    h('p', {}, 'レザークラフトの型紙づくりのためのベクターエディタです。Corel Vector（旧 Gravit Designer）の操作感を参考に作られています。'),
    h('ul', {},
      h('li', {}, 'すべての寸法はミリ単位で正確に入力できます（「75mm」「7cm+2」のような式も可）。'),
      h('li', {}, 'PDF は実寸（1:1）で書き出されます。'),
      h('li', {}, 'Gravit / Corel Vector の .gvdesign ファイルや、過去に書き出した PDF を開いて編集できます。'),
      h('li', {}, '作業内容はブラウザに自動保存されます。大切なデータは「保存」で .uvec ファイルにしてください。')),
    h('p', { class: 'dnote' }, 'フォント: Noto Sans JP (SIL Open Font License 1.1)')),
    [{ label: '閉じる', primary: true, onClick: () => {} }]);
}
