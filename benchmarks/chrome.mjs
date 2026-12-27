import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';

// ---------- Chrome over the DevTools protocol ----------
export const CHROME = process.env.CHROME || ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser'].find((f) => fs.existsSync(f));
export async function openChrome() {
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
