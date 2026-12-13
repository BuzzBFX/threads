// A headless Chrome or Edge driven through the DevTools protocol, for the pictures (shot.mjs) and the page checks
// (ui.mjs). Not part of npm test: both need a browser, and the protocol needs Node 22+ (WebSocket).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { tmpDir, until, freePort } from './helpers.mjs';

export function findBrowser() {
  const env = process.env.THREADS_BROWSER;
  if (env && fs.existsSync(env)) return env;
  const list = [];
  if (process.platform === 'win32') {
    for (const k of ['ProgramFiles', 'ProgramFiles(x86)', 'LOCALAPPDATA']) {
      const base = process.env[k];
      if (!base) continue;
      list.push(path.join(base, 'Google', 'Chrome', 'Application', 'chrome.exe'), path.join(base, 'Microsoft', 'Edge', 'Application', 'msedge.exe'));
    }
  } else if (process.platform === 'darwin') {
    for (const base of ['/Applications', path.join(os.homedir(), 'Applications')]) {
      list.push(path.join(base, 'Google Chrome.app', 'Contents', 'MacOS', 'Google Chrome'), path.join(base, 'Chromium.app', 'Contents', 'MacOS', 'Chromium'),
        path.join(base, 'Microsoft Edge.app', 'Contents', 'MacOS', 'Microsoft Edge'));
    }
  } else {
    const dirs = [...String(process.env.PATH || '').split(path.delimiter).filter(Boolean), '/usr/bin', '/usr/local/bin', '/snap/bin'];
    for (const name of ['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser', 'microsoft-edge', 'microsoft-edge-stable']) for (const dir of dirs) list.push(path.join(dir, name));
  }
  return list.find((p) => fs.existsSync(p)) || null;
}

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** -> {send(method, params), js(expression) -> value, close()} on one page of a fresh headless browser. */
export async function openPage(browser) {
  const port = await freePort();
  const child = spawn(browser, ['--headless=new', '--disable-gpu', '--hide-scrollbars', `--user-data-dir=${tmpDir()}`, `--remote-debugging-port=${port}`, 'about:blank'], { stdio: 'ignore' });
  let ws = null;
  const close = () => { try { if (ws) ws.close(); } catch { /* closed */ } child.kill(); };
  try {
    const list = await until(async () => { try { return await (await fetch(`http://127.0.0.1:${port}/json/list`)).json(); } catch { return null; } });
    const target = list && list.find((t) => t.type === 'page');
    if (!target) throw new Error('no page target');
    ws = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => { ws.addEventListener('open', resolve); ws.addEventListener('error', reject); });
  } catch (e) { close(); throw e; }
  let n = 0;
  const waiting = new Map();
  ws.addEventListener('message', (e) => { const m = JSON.parse(e.data); if (m.id && waiting.has(m.id)) { waiting.get(m.id)(m.result || {}); waiting.delete(m.id); } });
  const send = (method, params = {}) => new Promise((resolve) => { const id = ++n; waiting.set(id, resolve); ws.send(JSON.stringify({ id, method, params })); });
  const js = async (expression) => {
    const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) throw new Error(`page error: ${r.exceptionDetails.exception ? r.exceptionDetails.exception.description : r.exceptionDetails.text}`);
    return r.result ? r.result.value : undefined;
  };
  return { send, js, close };
}
