// Pictures of the four tabs (the Brain as Tree and Timeline, wide and phone) on the synthetic home, for a person to look at. Not part of npm test.
//   node test/shot.mjs   -> test/out/<name>.png
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { tmpDir, startServer, until, REPO } from './helpers.mjs';
import { makeHome } from './fixtures.mjs';
import { nodeId } from '../lib/states.mjs';
import { findBrowser, openPage, sleep } from './cdp.mjs';

const browser = findBrowser();
if (!browser) { console.log('no browser found; skipped'); process.exit(0); }
const out = path.join(REPO, 'test', 'out');
fs.mkdirSync(out, { recursive: true });
const root = tmpDir();
const h = makeHome(root, Date.now(), { twin: true, heads: true });
// one done line, so the strip shows a count
fs.writeFileSync(path.join(h.dataDir, 'seen.jsonl'), `${JSON.stringify({ at: new Date().toISOString(), id: nodeId('aaaaaaaa-0000-4000-8000-999999999999'), name: 'beta · earlier' })}\n`);
const catalog = JSON.stringify({ items: [{ name: 'resize-images', line: 'Batch-resizes a folder of images', match: 'resize-images.mjs' }, { name: 'deploy', line: 'Builds and uploads the site' }] });
const s = await startServer({ ...h, catalogText: catalog });
// name, hash, width, height, a click before the picture, localStorage set before the load. Chrome's window has a
// minimum width, so the phone pictures need the DevTools protocol.
const A1 = `.br-c[data-id="${nodeId(h.ids.A1)}"]`;
const SHOTS = [['brain', 'brain/tree', 1440, 900], ['brain-files', 'brain/tree', 1440, 900, null, { 'threads-files': 'on' }],
  ['brain-drawer', 'brain/tree', 1440, 900, A1], ['brain-timeline', 'brain/timeline', 1440, 900],
  ['details', 'details', 1440, 900], ['tools', 'tools', 1440, 900], ['team', 'team', 1440, 900],
  ['brain-phone', 'brain/tree', 390, 844], ['brain-files-phone', 'brain/tree', 390, 844, null, { 'threads-files': 'on' }],
  ['brain-timeline-phone', 'brain/timeline', 390, 844], ['brain-drawer-phone', 'brain/tree', 390, 844, A1]];
const report = (name, file, extra = '') => console.log(`${name}: ${fs.existsSync(file) ? path.relative(REPO, file) : 'failed'}${extra}`);

/** Screenshots through the DevTools protocol (Node 22+ has WebSocket): exact sizes, and the page width is measured. */
async function viaDevTools() {
  const P = await openPage(browser);
  try {
    for (const [name, hash, width, height, click, local] of SHOTS) {
      await P.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: width < 600 });
      await P.send('Page.navigate', { url: 'about:blank' });
      await P.send('Page.navigate', { url: `http://127.0.0.1:${s.port}/#${hash}` });
      await sleep(2500);
      // a fresh view for each picture: the page keeps its pan, zoom, layout and card places
      await P.js(`sessionStorage.clear(); localStorage.clear(); ${Object.entries(local || {}).map(([k, v]) => `localStorage.setItem(${JSON.stringify(k)}, ${JSON.stringify(v)});`).join(' ')} location.reload()`);
      await sleep(2500);
      if (click) {
        await P.js(`document.querySelector(${JSON.stringify(click)}).click()`);
        await sleep(800);
      }
      const w = await P.js('[innerWidth, document.documentElement.scrollWidth].join(",")');
      const file = path.join(out, `${name}.png`);
      fs.writeFileSync(file, Buffer.from((await P.send('Page.captureScreenshot', { format: 'png' })).data, 'base64'));
      const [inner, scroll] = w.split(',').map(Number);
      report(name, file, ` (${width}x${height}, page ${scroll}px wide${scroll > inner ? ': SCROLLS SIDEWAYS' : ''})`);
    }
  } finally { P.close(); }
}
/** Without WebSocket: Chrome's own --screenshot, wide pictures only. */
function viaFlag() {
  for (const [name, hash, width, height] of SHOTS.filter((x) => x[2] >= 600 && !x[4] && !x[5])) {
    const file = path.join(out, `${name}.png`);
    spawnSync(browser, ['--headless=new', '--disable-gpu', '--hide-scrollbars', `--user-data-dir=${tmpDir()}`, `--window-size=${width},${height}`, '--virtual-time-budget=5000',
      `--screenshot=${file}`, `http://127.0.0.1:${s.port}/#${hash}`], { stdio: 'ignore', timeout: 60000 });
    report(name, file);
  }
  console.log('phone pictures skipped: they need Node 22 or newer');
}
try {
  await until(async () => (await s.get('/api/tools')).json.usage === 'ready');
  await until(async () => !(await s.get('/api/details')).json.pending);
  if (typeof WebSocket === 'function') await viaDevTools(); else viaFlag();
} finally { await s.stop(); }
