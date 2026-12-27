// Benchmarks of this Cluub checkout: node benchmarks/run.mjs [--only server|browser] [--json file]
// No npm packages: the load comes from node:http, the browser is an installed Chrome driven over the
// DevTools protocol (Node 22+, for its WebSocket). Not part of the published packages.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CLI = path.join(HERE, '..', 'cli', 'cluub.js');
const opt = (n) => { const i = process.argv.indexOf(`--${n}`); return i > 0 ? process.argv[i + 1] : null; };
const only = opt('only');
const median = (l) => [...l].sort((a, b) => a - b)[Math.floor(l.length / 2)];
const round = (x) => Math.round(x * 10) / 10;

// ---------- the app ----------
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cluub-bench-'));
fs.cpSync(path.join(HERE, 'app'), dir, { recursive: true, filter: (f) => path.basename(f) !== 'dist' });
execFileSync(process.execPath, [CLI, 'build'], { cwd: dir, stdio: 'pipe' });
const app = spawn(process.execPath, [CLI, 'start', '--port', '0'], { cwd: dir, env: { ...process.env, NO_COLOR: '1', CLUUB_LOG: 'off' }, stdio: ['ignore', 'pipe', 'inherit'] });
const base = await new Promise((resolve, reject) => {
  app.stdout.on('data', (d) => { const m = /http:\/\/localhost:(\d+)/.exec(String(d)); if (m) resolve(`http://127.0.0.1:${m[1]}`); });
  app.on('exit', () => reject(new Error('the app did not start')));
});
const results = { node: process.version, cpu: os.cpus()[0]?.model, date: new Date().toISOString().slice(0, 10) };

// ---------- requests per second ----------
const agent = new http.Agent({ keepAlive: true, maxSockets: 64 });
const once = (p, { method = 'GET', body = null } = {}) => new Promise((resolve, reject) => {
  const req = http.request(base + p, { method, agent, headers: { cookie: 'cluub_csrf=benchmarkbenchmark', accept: 'text/html,*/*', ...(body ? { 'content-type': 'application/json' } : {}) } }, (res) => {
    let n = 0; res.on('data', (d) => { n += d.length; }); res.on('end', () => resolve({ status: res.statusCode, bytes: n }));
  });
  req.on('error', reject); req.end(body ? JSON.stringify(body) : undefined);
});
async function load(p, ms = 2500, connections = 32) {
  const end = performance.now() + ms / 5;
  await Promise.all(Array.from({ length: connections }, async () => { while (performance.now() < end) await once(p); })); // warm-up
  const times = [], from = performance.now(), until = from + ms;
  await Promise.all(Array.from({ length: connections }, async () => {
    while (performance.now() < until) { const t = performance.now(); const r = await once(p); if (r.status !== 200) throw new Error(`${p}: ${r.status}`); times.push(performance.now() - t); }
  }));
  const secs = (performance.now() - from) / 1000;
  return { reqPerSec: Math.round(times.length / secs), p50ms: Math.round(median(times) * 100) / 100 };
}

// ---------- Chrome over the DevTools protocol ----------
const CHROME = process.env.CHROME || ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser'].find((f) => fs.existsSync(f));
async function openChrome() {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'cluub-chrome-'));
  const proc = spawn(CHROME, ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${profile}`, '--no-first-run', '--no-default-browser-check', '--disable-extensions', '--disable-background-networking', ...(process.env.CI ? ['--no-sandbox'] : []), 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'] });
  const url = await new Promise((resolve, reject) => { let t = ''; proc.stderr.on('data', (d) => { t += d; const m = /ws:\/\/\S+/.exec(t); if (m) resolve(m[0]); }); proc.on('exit', () => reject(new Error('Chrome did not start'))); });
  const ws = new WebSocket(url);
  await new Promise((r) => { ws.onopen = r; });
  let id = 0; const waiting = new Map(), listeners = new Set();
  ws.onmessage = (e) => { const m = JSON.parse(e.data); if (m.id) { const w = waiting.get(m.id); waiting.delete(m.id); m.error ? w.reject(new Error(m.error.message)) : w.resolve(m.result); } else for (const l of listeners) l(m); };
  const send = (method, params = {}, sessionId) => new Promise((resolve, reject) => { waiting.set(++id, { resolve, reject }); ws.send(JSON.stringify({ id, method, params, sessionId })); });
  return {
    async page() {
      const { browserContextId } = await send('Target.createBrowserContext');
      const { targetId } = await send('Target.createTarget', { url: 'about:blank', browserContextId });
      const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
      const cmd = (m, p) => send(m, p, sessionId);
      const bytes = { js: 0, all: 0, requests: 0 }, types = new Map();
      const on = (m) => {
        if (m.sessionId !== sessionId) return;
        if (m.method === 'Network.responseReceived') { types.set(m.params.requestId, m.params.type); bytes.requests++; }
        if (m.method === 'Network.loadingFinished') { bytes.all += m.params.encodedDataLength; if (types.get(m.params.requestId) === 'Script') bytes.js += m.params.encodedDataLength; }
      };
      listeners.add(on);
      await cmd('Page.enable'); await cmd('Runtime.enable'); await cmd('Network.enable');
      const evaluate = async (expression) => { const r = await cmd('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }); if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text); return r.result.value; };
      return { cmd, evaluate, bytes, close: async () => { listeners.delete(on); await send('Target.closeTarget', { targetId }); await send('Target.disposeBrowserContext', { browserContextId }); } };
    },
    async close() { await send('Browser.close').catch(() => {}); await new Promise((r) => { proc.on('exit', r); setTimeout(r, 2000); }); fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5 }); },
  };
}

// First view: times from the start of the navigation, on a link with 40 ms of latency and 10 Mbit/s.
// `ready` is when the wanted content is on the page; `interactive` is when the page's scripts have run.
async function firstView(chrome, p, ready, runs = 7) {
  const got = [];
  for (let i = 0; i < runs; i++) {
    const page = await chrome.page();
    await page.cmd('Network.emulateNetworkConditions', { offline: false, latency: 40, downloadThroughput: 1.25e6, uploadThroughput: 1.25e6 });
    await page.cmd('Page.addScriptToEvaluateOnNewDocument', { source: `(() => { const see = () => { if (!window.__ready && (${ready})) window.__ready = performance.now(); if (!window.__done) requestAnimationFrame(see); }; see(); })()` });
    await page.cmd('Page.navigate', { url: base + p });
    const r = await page.evaluate(`new Promise((resolve) => { const t0 = performance.now(); const poll = () => {
      const paint = performance.getEntriesByName('first-contentful-paint')[0];
      if (window.__ready && paint && document.readyState === 'complete' && performance.now() - window.__ready > 150) { window.__done = true;
        const js = performance.getEntriesByType('resource').filter((e) => e.initiatorType === 'script' || /\\.m?js(\\?|$)/.test(e.name));
        resolve({ paint: paint.startTime, ready: window.__ready, scripts: Math.max(0, ...js.map((e) => e.responseEnd)) }); }
      else if (performance.now() - t0 > 10000) resolve(null); else setTimeout(poll, 10); }; poll(); })`);
    if (!r) throw new Error(`${p} never became ready`);
    got.push({ ...r, js: page.bytes.js, requests: page.bytes.requests });
    await page.close();
  }
  const m = (k) => round(median(got.map((g) => g[k])));
  return { firstPaintMs: m('paint'), contentMs: m('ready'), interactiveMs: round(median(got.map((g) => Math.max(g.scripts, g.scripts ? g.ready : 0) || g.ready))), jsKB: round(m('js') / 1024), requests: m('requests') };
}

// List operations: script time plus style and layout, measured in the page, median of 7.
async function table(chrome) {
  const page = await chrome.page();
  await page.cmd('Page.navigate', { url: `${base}/table` });
  return page.evaluate(`(async () => {
    const wait = (f) => new Promise((r) => { const p = () => (f() ? r() : setTimeout(p, 5)); p(); });
    const button = (t) => [...document.querySelectorAll('button')].find((b) => b.textContent === t);
    await wait(() => button('Create')); await new Promise((r) => setTimeout(r, 300));
    const rows = () => document.querySelectorAll('li').length;
    const tick = () => new Promise((r) => { const c = new MessageChannel(); c.port1.onmessage = r; c.port2.postMessage(0); });
    const time = async (act) => { await new Promise((r) => requestAnimationFrame(() => setTimeout(r, 0))); const t = performance.now(); act(); await tick(); await tick(); document.body.offsetHeight; return performance.now() - t; };
    const med = (l) => Math.round(l.sort((a, b) => a - b)[l.length >> 1] * 10) / 10;
    const run = async (before, act, n = 7) => { const l = []; for (let i = 0; i < n; i++) { await before(); l.push(await time(act)); } return med(l); };
    const click = (t) => async () => { button(t).click(); await tick(); await tick(); };
    const fresh = async () => { await click('Clear')(); await click('Create')(); if (rows() !== 1000) throw new Error('rows: ' + rows()); };
    const out = {};
    for (let i = 0; i < 4; i++) { await fresh(); await click('Swap')(); await click('Update')(); }
    out.create1000 = await run(click('Clear'), () => button('Create').click());
    out.replace1000 = await run(fresh, () => button('Create').click());
    out.updateEvery10th = await run(fresh, () => button('Update').click());
    let n = 0;
    out.selectRow = await run(fresh, () => document.querySelectorAll('li a')[++n].click());
    out.swapRows = await run(fresh, () => button('Swap').click());
    out.removeRow = await run(fresh, () => document.querySelectorAll('li button')[4].click());
    out.append1000 = await run(fresh, () => button('Append').click());
    out.clear = await run(fresh, () => button('Clear').click());
    await fresh();
    out.typeBesideRows = await run(async () => {}, () => { const i = document.querySelector('input'); i.value += 'x'; i.dispatchEvent(new Event('input', { bubbles: true })); });
    return out;
  })()`).finally(() => page.close());
}

let chrome = null;
try {
  await once('/api/rows/fill', { method: 'POST', body: { count: 5000 } });
  if (only !== 'browser') {
    results.server = {};
    for (const [name, p] of [['sorted top 20 of 5,000 rows', '/api/rows/top?group=g3'], ['100 rows as JSON', '/api/rows/hundred'], ['page with data', '/'], ['static page', '/about']]) results.server[name] = await load(p);
  }
  if (only !== 'server') {
    if (!CHROME || typeof WebSocket === 'undefined') throw new Error('The browser part needs Chrome (set CHROME=/path/to/chrome) and Node 22 or newer. Use --only server without them.');
    chrome = await openChrome();
    results.firstView = {
      'page with data': await firstView(chrome, '/', "document.querySelectorAll('li').length === 100"),
      'static page': await firstView(chrome, '/about', "document.querySelector('h1')?.textContent === 'About'"),
    };
    results.table = await table(chrome);
  }
} finally {
  await chrome?.close();
  app.kill('SIGTERM');
  agent.destroy();
  fs.rmSync(dir, { recursive: true, force: true });
}
if (results.server) console.table(results.server);
if (results.firstView) console.table(results.firstView);
if (results.table) console.table(Object.fromEntries(Object.entries(results.table).map(([k, v]) => [k, { ms: v }])));
const file = opt('json');
if (file) fs.writeFileSync(file, `${JSON.stringify(results, null, 2)}\n`);
process.exit(0);
