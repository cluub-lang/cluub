// Starts a built app with any JavaScript runtime and checks that the main paths work:
//   node tests/smoke.mjs                 with this Node
//   node tests/smoke.mjs bun             dist/start.mjs run by Bun
//   node tests/smoke.mjs deno run -A     ... by Deno
import fs from 'node:fs';
import os from 'node:os';
import http from 'node:http';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const CLI = fileURLToPath(new URL('../cli/cluub.js', import.meta.url));
const command = process.argv.slice(2).length ? process.argv.slice(2) : [process.execPath, '--disallow-code-generation-from-strings']; // a built app makes no code from text
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cluub-smoke-'));
execFileSync(process.execPath, [CLI, 'new', 'demo', '--template', 'showcase'], { cwd: dir, stdio: 'pipe' });
const app = path.join(dir, 'demo');
execFileSync(process.execPath, [CLI, 'build'], { cwd: app, stdio: 'pipe' });
const port = 20000 + Math.floor(Math.random() * 20000), base = `http://127.0.0.1:${port}`;
const child = spawn(command[0], [...command.slice(1), path.join(app, 'dist', 'start.mjs')], { cwd: app, env: { ...process.env, PORT: String(port), CLUUB_SECRET: crypto.randomBytes(32).toString('hex'), NODE_ENV: 'production', CLUUB_URL: base }, stdio: ['ignore', 'pipe', 'pipe'] });
let out = ''; child.stdout.on('data', (d) => { out += d; }); child.stderr.on('data', (d) => { out += d; });
let failed = 0;
const check = (name, ok, more = '') => { console.log(`  ${ok ? '✓' : '✗'} ${name}${ok ? '' : ` ${more}`}`); if (!ok) failed++; };
try {
  let up = false;
  for (let i = 0; i < 100 && !up && child.exitCode === null; i++) { up = await fetch(`${base}/health`).then((r) => r.ok, () => false); if (!up) await new Promise((r) => setTimeout(r, 100)); }
  if (!up) throw new Error('the app did not start');
  const jar = {};
  const call = async (p, body) => {
    const r = await fetch(base + p, { method: body ? 'POST' : 'GET', redirect: 'manual', headers: { cookie: Object.entries(jar).map(([k, v]) => `${k}=${v}`).join('; '), ...(body ? { 'content-type': 'application/json', 'x-cluub-csrf': jar.cluub_csrf || '' } : {}) }, body: body && JSON.stringify(body) });
    for (const c of r.headers.getSetCookie()) { const m = /^([^=]+)=([^;]*)/.exec(c); jar[m[1]] = m[2]; }
    return { status: r.status, text: await r.text(), headers: r.headers };
  };
  const login = await call('/login');
  check('a page arrives drawn', login.status === 200 && login.text.includes('Create account'), String(login.status));
  const guarded = await call('/');
  check('a guarded page redirects', guarded.status === 302 && guarded.headers.get('location') === '/login', String(guarded.status));
  const joined = await call('/api/auth/register', { email: 'smoke@example.com', name: 'Smoke', password: crypto.randomBytes(12).toString('hex') });
  check('sign-up starts a session', joined.status === 200 && !!jar.cluub_session, joined.text.slice(0, 200));
  const board = await call('/');
  check('the page has its data', board.status === 200 && board.text.includes('Team board') && board.text.includes('cluub-data'), String(board.status));
  check('the browser files are served', (await call('/_cluub/boot.js')).text.includes('bootClient'));
  check('live updates connect', await new Promise((resolve) => {
    const rq = http.request(`${base}/_cluub/live`, { headers: { connection: 'Upgrade', upgrade: 'websocket', origin: base, 'sec-websocket-version': '13', 'sec-websocket-key': crypto.randomBytes(16).toString('base64') } });
    rq.on('upgrade', (r, socket) => { socket.destroy(); resolve(r.statusCode === 101); }).on('response', () => resolve(false)).on('error', () => resolve(false));
    rq.setTimeout(5000, () => rq.destroy(new Error('no answer'))); rq.end();
  }));
  check('the data is saved', fs.existsSync(path.join(app, 'storage')));
} catch (e) { check(e.message, false, `\n${out.slice(-1500)}`); }
child.kill('SIGTERM');
await new Promise((r) => { if (child.exitCode !== null) r(); child.once('exit', r); setTimeout(() => { child.kill('SIGKILL'); r(); }, 5000).unref(); });
fs.rmSync(dir, { recursive: true, force: true });
console.log(failed ? `${failed} problem(s) with ${command.join(' ')}` : `All good with ${command.join(' ')}`);
process.exit(failed ? 1 : 0);
