// Page checks in a headless browser on the synthetic home. Not part of npm test (they need Chrome or Edge and Node 22+).
//   node test/ui.mjs   -> one line per check, exit 1 when one fails
import { startServer, tmpDir, until } from './helpers.mjs';
import { makeHome } from './fixtures.mjs';
import { nodeId } from '../lib/states.mjs';
import { findBrowser, openPage, sleep } from './cdp.mjs';

const browser = findBrowser();
if (!browser || typeof WebSocket !== 'function') { console.log('no browser or no WebSocket (Node 22+); skipped'); process.exit(0); }
const h = makeHome(tmpDir(), Date.now(), { twin: true, heads: true });
const s = await startServer(h);
const P = await openPage(browser);
const results = [];
const check = (name, ok, detail = '') => { results.push(ok); console.log(`${ok ? 'pass' : 'FAIL'}  ${name}${detail ? `: ${detail}` : ''}`); };
const card = (k) => `.br-c[data-id="${nodeId(h.ids[k])}"]`;

async function fresh(width = 1440, height = 900, local = {}) {
  await P.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: width < 600 });
  await P.send('Page.navigate', { url: `http://127.0.0.1:${s.port}/#brain/tree` });
  await sleep(1500);
  await P.js(`sessionStorage.clear(); localStorage.clear(); ${Object.entries(local).map(([k, v]) => `localStorage.setItem(${JSON.stringify(k)}, ${JSON.stringify(v)});`).join(' ')} location.reload()`);
  await until(() => P.js('!!document.querySelector(".br-c[data-id]")'), 10000, 100);
  await sleep(300);
}
/** The picture of the open drawer and the canvas, read in the same task as the render that made it. */
const SNAP = `(() => { const d = document.querySelector('.br-drawer'), w = document.querySelector('.br-world'); const r = d && d.getBoundingClientRect();
  return { anims: d ? d.getAnimations().filter((a) => a.playState === 'running').length : -1, box: r ? [r.left, r.top, r.width, r.height].map(Math.round).join(',') : '',
    transform: w ? w.style.transform : '', wires: document.querySelectorAll('.br-wires path').length }; })()`;
/** Forces the 20 s reload now and snaps the first frame of the new page (once `of` is a new element). */
const RELOAD = (of = '.br-drawer') => `new Promise((done) => { const old = document.querySelector('${of}');
  const obs = new MutationObserver(() => { const d = document.querySelector('${of}'); if (d && d !== old) { obs.disconnect(); done(${SNAP}); } });
  obs.observe(document.getElementById('content'), { childList: true, subtree: true });
  document.dispatchEvent(new Event('visibilitychange')); setTimeout(() => { obs.disconnect(); done(null); }, 5000); })`;

async function mouse(type, x, y, buttons = 1) {
  await P.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', buttons: type === 'mouseReleased' ? 0 : buttons, clickCount: 1 });
}
const center = (sel) => P.js(`(() => { const r = document.querySelector(${JSON.stringify(sel)}).getBoundingClientRect(); return [r.left + r.width / 2, r.top + Math.min(14, r.height / 2), r.left, r.top]; })()`);
async function drag(sel, dx, dy) {
  const [x, y] = await center(sel);
  await mouse('mousePressed', x, y);
  for (let k = 1; k <= 6; k++) await mouse('mouseMoved', x + (dx * k) / 6, y + (dy * k) / 6);
  await mouse('mouseReleased', x + dx, y + dy);
  await sleep(150);
}

try {
  await until(async () => (await s.get('/api/brain')).json, 10000);

  // 1. the drawer stays still across the 20 s reload
  await fresh();
  await P.js(`document.querySelector(${JSON.stringify(card('A1'))}).click()`);
  await sleep(700);
  const before = await P.js(SNAP);
  const after = await P.js(RELOAD());
  check('drawer: open, its opening slide is over', before.box !== '' && before.anims === 0, JSON.stringify(before));
  check('reload: the drawer does not play its slide again', !!after && after.anims === 0, JSON.stringify(after));
  check('reload: the drawer box is the same', !!after && after.box === before.box, `${before.box} -> ${after && after.box}`);
  check('reload: the canvas transform is the same', !!after && after.transform === before.transform, `${before.transform} -> ${after && after.transform}`);
  check('reload: the wires are drawn in the same frame', !!after && after.wires === before.wires && after.wires > 0, `${before.wires} -> ${after && after.wires}`);

  // 2. no You card; each project is a top-level group
  check('tree: no You card', await P.js('!document.querySelector(\'.br-root, [data-id="you"]\')'));
  check('tree: one group per project', await P.js('document.querySelectorAll(".br-pcol > .br-proj").length') >= 3);

  // 3. dragging a card moves it, is remembered, and a click without movement still opens the drawer
  await fresh();
  const sel = card('B1');
  const [, , x0, y0] = await center(sel);
  await drag(sel, 120, 60);
  const [, , x1, y1] = await center(sel);
  const k = await P.js('(() => { const m = /scale\\(([\\d.]+)\\)/.exec(document.querySelector(".br-world").style.transform); return m ? +m[1] : 1; })()');
  check('drag: the card moved with the pointer', Math.abs(x1 - x0 - 120) < 3 && Math.abs(y1 - y0 - 60) < 3, `moved ${Math.round(x1 - x0)},${Math.round(y1 - y0)} at zoom ${k}`);
  check('drag: no drawer opened by a drag', await P.js('!document.querySelector(".br-drawer")'));
  check('drag: the place is kept in localStorage', await P.js(`!!JSON.parse(localStorage.getItem('threads-pos') || '{}')[${JSON.stringify(nodeId(h.ids.B1))}]`));
  await P.js(RELOAD('.br-world'));
  const [, , x2, y2] = await center(sel);
  check('drag: the place survives a reload', Math.abs(x2 - x1) < 2 && Math.abs(y2 - y1) < 2, `${Math.round(x1)},${Math.round(y1)} -> ${Math.round(x2)},${Math.round(y2)}`);
  const pg = `.br-pcol:has(${card('A1')}) > .br-proj`;
  const [, , px0, py0] = await center(pg);
  const [, , cx0, cy0] = await center(card('A1'));
  await drag(pg, -40, 90);
  const [, , px1, py1] = await center(pg);
  const [, , cx1, cy1] = await center(card('A1'));
  check('drag: a project group moves with its sessions', Math.abs(px1 - px0 + 40) < 3 && Math.abs(py1 - py0 - 90) < 3 && Math.abs(cx1 - cx0 + 40) < 3 && Math.abs(cy1 - cy0 - 90) < 3,
    `group ${Math.round(px1 - px0)},${Math.round(py1 - py0)} card ${Math.round(cx1 - cx0)},${Math.round(cy1 - cy0)}`);
  const [cx, cy] = await center(card('A1'));
  await mouse('mousePressed', cx, cy); await mouse('mouseReleased', cx, cy);
  await sleep(300);
  check('click: a press without movement opens the drawer', await P.js('!!document.querySelector(".br-drawer")'));
  await P.js('document.querySelector(".br-close").click()');
  const t0 = await P.js('document.querySelector(".br-world").style.transform');
  const [bx, by] = await P.js('(() => { const r = document.querySelector(".br-canvas").getBoundingClientRect(); return [r.right - 300, r.bottom - 30]; })()');
  await mouse('mousePressed', bx, by);
  for (let j = 1; j <= 4; j++) await mouse('mouseMoved', bx - 10 * j, by - 5 * j);
  await mouse('mouseReleased', bx - 40, by - 20);
  check('pan: dragging the background still pans', (await P.js('document.querySelector(".br-world").style.transform')) !== t0);
  await P.js('document.querySelector(".br-reset").click()');
  await sleep(200);
  const [, , x3, y3] = await center(sel);
  check('reset layout: places cleared', await P.js("localStorage.getItem('threads-pos') === null || localStorage.getItem('threads-pos') === '{}'"));
  check('reset layout: the card is back in the automatic layout', await P.js(`!document.querySelector(${JSON.stringify(sel)}).closest('.br-sess').style.transform`), `${Math.round(x3)},${Math.round(y3)}`);

  // 4. headless sessions: who opened them
  const linked = `[data-id="${nodeId(h.ids.D2)}"]`, lone = `[data-id="${nodeId(h.ids.D3)}"]`;
  check('headless: a linked one hangs under the session that opened it', await P.js(`!!document.querySelector('.br-sess[data-sess="${nodeId(h.ids.D1)}"] ${linked}')`));
  check('headless: a linked one says who opened it', await P.js(`/opened by delta · /.test(document.querySelector('${linked}').textContent)`));
  check('headless: an unlinked one says unknown', await P.js(`/opened by: unknown/.test(document.querySelector('${lone}').textContent)`));

  // 5. the Files switch
  check('files: off by default', await P.js('!document.querySelector(".br-files")'));
  await P.js('[...document.querySelectorAll(".br-filesw")][0].click()');
  await sleep(200);
  const names = await P.js('[...document.querySelectorAll(".br-files .br-fn")].map((e) => e.textContent)');
  check('files: on shows base names under the cards', names.length > 0 && names.every((n) => !/[\\/]/.test(n)), names.slice(0, 5).join(', '));
  check('files: remembered', await P.js("localStorage.getItem('threads-files') === 'on'"));
  check('files: at most 8 and +n', await P.js('[...document.querySelectorAll(".br-files")].every((f) => f.querySelectorAll(".br-fn").length <= 8)')
    && await P.js('[...document.querySelectorAll(".br-files .br-more")].some((e) => /^\\+\\d+/.test(e.textContent))'));

  // 6. phone: no sideways scroll, no You
  await fresh(390, 844);
  check('phone: the page does not scroll sideways', await P.js('document.documentElement.scrollWidth <= innerWidth'));
  check('phone: no You card', await P.js('!document.querySelector(".br-root")'));
  await P.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 2 });
  const [tx, ty, tl0, tt0] = await center(card('B1'));
  const touch = (type, x, y) => P.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y }] });
  await touch('touchStart', tx, ty);
  for (let j = 1; j <= 5; j++) await touch('touchMove', tx + 8 * j, ty + 6 * j);
  await touch('touchEnd', tx + 40, ty + 30);
  await sleep(200);
  const [, , tl1, tt1] = await center(card('B1'));
  check('phone: a finger drags a card', Math.abs(tl1 - tl0 - 40) < 3 && Math.abs(tt1 - tt0 - 30) < 3, `moved ${Math.round(tl1 - tl0)},${Math.round(tt1 - tt0)}`);
  check('phone: no drawer opened by the finger drag', await P.js('!document.querySelector(".br-drawer")'));
  const [qx, qy] = await center(card('B2'));
  await touch('touchStart', qx, qy); await touch('touchEnd', qx, qy);
  await sleep(300);
  check('phone: a tap opens the drawer', await P.js('!!document.querySelector(".br-drawer")'));
} finally { P.close(); await s.stop(); }
const failed = results.filter((x) => !x).length;
console.log(`${results.length - failed}/${results.length} passed`);
process.exit(failed ? 1 : 0);
