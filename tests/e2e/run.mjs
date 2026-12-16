// Smoke test: builds nothing; serves dist/ with vite preview and drives the editor in Chromium.
import { createRequire } from 'node:module';
const { chromium } = createRequire(import.meta.url)('playwright');
import { spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';

const OUT = process.env.UV_SHOTS || 'test-results';
mkdirSync(OUT, { recursive: true });
const server = spawn(process.execPath, ['node_modules/vite/bin/vite.js', 'preview', '--port', '4179', '--strictPort'], { stdio: 'pipe' });
await new Promise((r) => { server.stdout.on('data', (d) => { if (String(d).includes('4179')) r(); }); setTimeout(r, 5000); });
const browser = await chromium.launch();
const errors = [];
let ok = true;
const check = (cond, msg) => { if (!cond) { ok = false; console.error('FAIL:', msg); } else console.log('ok:', msg); };
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  await page.goto('http://localhost:4179/');
  await page.waitForSelector('.stage');
  await page.waitForTimeout(800);
  const stage = await page.$('.stage');
  const box = await stage.boundingBox();
  const at = (x, y) => ({ x: box.x + x, y: box.y + y });
  // rectangle
  await page.keyboard.press('r');
  let a = at(200, 200), b = at(420, 360);
  await page.mouse.move(a.x, a.y); await page.mouse.down(); await page.mouse.move(b.x, b.y, { steps: 8 }); await page.mouse.up();
  let n = await page.evaluate(() => window.uv.page.layers[0].children.length);
  check(n === 1, 'rectangle created by drag');
  // set width through inspector
  const w = page.locator('aside.right .num', { hasText: 'W' }).first().locator('input');
  await w.click(); await w.fill('80mm'); await w.press('Enter');
  const rw = await page.evaluate(() => window.uv.page.layers[0].children[0].w);
  check(Math.abs(rw - 80) < 1e-6, `width set to 80mm via inspector (got ${rw})`);
  const wexpr = page.locator('aside.right .num', { hasText: 'H' }).first().locator('input');
  await wexpr.click(); await wexpr.fill('(120-6)/2'); await wexpr.press('Enter'); await wexpr.press('Escape');
  const rh = await page.evaluate(() => window.uv.page.layers[0].children[0].h);
  check(Math.abs(rh - 57) < 1e-6, `height via expression (got ${rh})`);
  // ellipse + pen path
  await page.keyboard.press('e');
  a = at(600, 250); b = at(700, 330);
  await page.mouse.move(a.x, a.y); await page.mouse.down(); await page.mouse.move(b.x, b.y, { steps: 5 }); await page.mouse.up();
  await page.keyboard.press('p');
  for (const [x, y] of [[250, 450], [400, 470], [450, 560]]) { const q = at(x, y); await page.mouse.click(q.x, q.y); }
  await page.keyboard.press('Enter');
  n = await page.evaluate(() => window.uv.page.layers[0].children.length);
  check(n === 3, `3 shapes after ellipse + pen (got ${n})`);
  // undo/redo
  const nodes = () => page.evaluate(() => { const p = window.uv.page.layers[0].children.find((s) => s.type === 'path'); return p ? p.subpaths[0].nodes.length : 0; });
  const before = await nodes();
  await page.keyboard.press('Control+z');
  const after = await nodes();
  check(before === 3 && after === 2, `undo removes last pen node (${before} -> ${after})`);
  await page.keyboard.press('Control+Shift+z');
  // select rect and stitch
  await page.keyboard.press('v');
  const c = at(300, 200); await page.mouse.click(c.x, c.y);
  const sel = await page.evaluate(() => window.uv.selection.length);
  check(sel === 1, 'click selects');
  await page.screenshot({ path: `${OUT}/01-editor.png` });
  await page.evaluate(() => document.querySelector('.isec .btn.accent').click());
  await page.waitForSelector('.modal');
  await page.waitForTimeout(200);
  await page.screenshot({ path: `${OUT}/02-stitch-dialog.png` });
  await page.click('.modal .btn.primary');
  n = await page.evaluate(() => window.uv.page.layers[0].children.length);
  check(n >= 4, `stitches created (${n} shapes)`);
  // dimension
  await page.keyboard.press('m');
  a = at(200, 620); b = at(420, 620);
  await page.mouse.move(a.x, a.y); await page.mouse.down(); await page.mouse.move(b.x, b.y, { steps: 5 }); await page.mouse.up();
  // text
  await page.keyboard.press('t');
  const tp = at(600, 450); await page.mouse.click(tp.x, tp.y);
  await page.waitForSelector('.text-editor');
  await page.keyboard.type('Keycase 型紙');
  await page.keyboard.press('Escape');
  const texts = await page.evaluate(() => window.uv.page.layers[0].children.filter((s) => s.type === 'text').map((s) => s.text));
  check(texts.includes('Keycase 型紙'), 'text typed');
  await page.keyboard.press('Control+Shift+a');
  await page.screenshot({ path: `${OUT}/03-shapes.png` });
  // menus
  await page.click('.mbtn:has-text("変更")');
  await page.waitForTimeout(100);
  await page.screenshot({ path: `${OUT}/04-menu.png` });
  await page.keyboard.press('Escape');
  // export PDF
  const [dl] = await Promise.all([page.waitForEvent('download'), page.evaluate(() => { document.querySelector('.btn.export').click(); }).then(() => page.click('.modal .btn.primary'))]);
  const path = `${OUT}/export.pdf`;
  await dl.saveAs(path);
  check(true, `PDF downloaded (${dl.suggestedFilename()})`);
  // layers: drag a layer row to change the stacking order
  await page.click('button[title="レイヤーを追加"]'); await page.waitForTimeout(100);
  const layerNames = () => page.evaluate(() => window.uv.page.layers.map((l) => l.name));
  const lBefore = await layerNames();
  await page.locator('.lrow.layer', { hasText: lBefore[1] }).dragTo(page.locator('.ltree'), { targetPosition: { x: 40, y: (await page.locator(".ltree").boundingBox()).height - 2 } });
  await page.waitForTimeout(150);
  const lAfter = await layerNames();
  check(lAfter[0] === lBefore[1] && lAfter[1] === lBefore[0], `layer dragged to the back (${lBefore.join(",")} -> ${lAfter.join(",")})`);
  await page.keyboard.press('Control+z'); await page.waitForTimeout(150);
  check((await layerNames()).join() === lBefore.join(), "undo restores the layer order");
  await page.evaluate(() => { const u = window.uv; u.deleteLayer(u.page.layers[1].id); u.activeLayerId = u.page.layers[0].id; });
  await page.waitForTimeout(100);

  // tabs: copy from this tab, paste into a new tab
  await page.keyboard.press('v');
  const rc = at(300, 200); await page.mouse.click(rc.x, rc.y);
  await page.keyboard.press('Control+c');
  await page.click('.tab-new');
  let tabs = await page.evaluate(() => window.uv.tabs.length);
  check(tabs === 2, `new tab opened (${tabs})`);
  await stage.click({ position: { x: 5, y: 5 } }); await page.keyboard.press('Escape');
  await page.keyboard.press('Control+Shift+v');
  const t2 = await page.evaluate(() => window.uv.page.layers[0].children.length);
  check(t2 === 1, `pasted into the second tab (${t2} shape)`);
  await page.click('.tab >> nth=0');
  const t1 = await page.evaluate(() => window.uv.page.layers[0].children.length);
  check(t1 >= 6 && (await page.evaluate(() => window.uv.tabIndex)) === 0, `back on the first tab with its shapes (${t1})`);
  await page.screenshot({ path: `${OUT}/05-tabs.png` });
  // each tab keeps its own document settings, view and selection
  await page.keyboard.press('Escape'); await stage.click({ position: { x: 5, y: 5 } });
  const inspectorName = () => page.$eval('aside.right input.itext', (el) => el.value);
  const n1 = await inspectorName();
  await page.evaluate(() => { window.uv.switchTab(1); });
  await page.waitForTimeout(100);
  await page.fill('aside.right input.itext', 'タブ2の型紙'); await page.keyboard.press('Enter');
  await page.evaluate(() => { const u = window.uv; u.doc.settings.showRulers = false; u.doc.settings.unit = 'cm'; u.view.zoom *= 2; u.emit('doc', 'view'); });
  await page.waitForTimeout(100);
  const z2 = await page.evaluate(() => window.uv.view.zoom);
  await page.evaluate(() => window.uv.switchTab(0)); await page.waitForTimeout(100);
  const back1 = { name: await inspectorName(), rulers: await page.$eval('.canvaswrap', (el) => !el.classList.contains('norulers')), unit: await page.evaluate(() => window.uv.unit), zoom: await page.evaluate(() => window.uv.view.zoom) };
  await page.evaluate(() => window.uv.switchTab(1)); await page.waitForTimeout(100);
  const back2 = { name: await inspectorName(), rulers: await page.$eval('.canvaswrap', (el) => !el.classList.contains('norulers')), unit: await page.evaluate(() => window.uv.unit), zoom: await page.evaluate(() => window.uv.view.zoom) };
  check(back1.name === n1 && back1.rulers && back1.unit === 'mm' && back1.zoom !== z2, `tab 1 keeps its own name/rulers/unit/zoom (${JSON.stringify(back1)})`);
  check(back2.name === 'タブ2の型紙' && !back2.rulers && back2.unit === 'cm' && back2.zoom === z2, `tab 2 keeps its own name/rulers/unit/zoom (${JSON.stringify(back2)})`);
  await page.evaluate(() => window.uv.switchTab(0)); await page.waitForTimeout(100);
  // reload: autosave restore
  await page.waitForTimeout(1200);
  await page.reload(); await page.waitForTimeout(1200);
  n = await page.evaluate(() => window.uv.tabs[0] && window.uv.allTabs()[0].doc.pages[0].layers[0].children.length);
  tabs = await page.evaluate(() => window.uv.tabs.length);
  check(n >= 5 && tabs === 2, `autosave restored (${tabs} tabs, ${n} shapes in the first)`);
} catch (e) { ok = false; console.error(e); }
check(errors.length === 0, 'no page errors' + (errors.length ? ': ' + errors.join(' | ') : ''));
await browser.close();
server.kill();
process.exit(ok ? 0 : 1);
