// Tests for things that go wrong: visitors who leave half-way, hostile requests, services that break off,
// several processes starting at once. Each case is a bug that was found by looking for trouble.
import net from 'node:net';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { execFile, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { startServer } from '../runtime/node.js';
import { smtpSend, buildMessage } from '../runtime/email.js';

const CLI = fileURLToPath(new URL('../cli/cluub.js', import.meta.url));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const listen = (srv) => new Promise((r) => srv.listen(0, '127.0.0.1', () => r(srv.address().port)));

// One text with everything in it, as the files of a project.
const FOLDERS = { model: 'models', store: 'data', service: 'services', api: 'api', page: 'ui/pages', component: 'ui/components' };
function split(text) {
  const out = {};
  for (const part of text.split(/\n(?=(?:model|store|service|api|page|component) )/)) {
    const [, kind, name] = /^(\w+) (\w+)/.exec(part);
    out[kind === 'app' ? 'app.clb' : `${FOLDERS[kind]}/${name.toLowerCase()}.clb`] = `${part.trim()}\n`;
  }
  return out;
}
// A built project in its own folder. files: { "app.clb": "..." }.
async function project(files, env = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cluub-faults-'));
  for (const [f, text] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), text); }
  fs.writeFileSync(path.join(dir, '.env'), Object.entries({ CLUUB_SECRET: 's'.repeat(40), CLUUB_URL: 'http://127.0.0.1', ...env }).map(([k, v]) => `${k}=${v}`).join('\n'));
  await new Promise((resolve, reject) => execFile(process.execPath, [CLI, 'build'], { cwd: dir }, (e, out, err) => (e ? reject(new Error(out + err)) : resolve())));
  return { dir, remove: () => fs.rmSync(dir, { recursive: true, force: true }) };
}
async function serve(files, env) {
  const p = await project(files, env);
  const srv = await startServer({ root: p.dir, dist: path.join(p.dir, 'dist'), port: 0, quiet: true });
  return { ...p, srv, base: `http://127.0.0.1:${srv.port}`, async stop() { await srv.close(); p.remove(); } };
}
// Sends raw text to a port. out: what came back; gone: whether the connection has ended.
function raw(port, text) {
  const s = net.connect(port, '127.0.0.1');
  const c = { s, out: '', gone: false };
  s.on('data', (d) => { c.out += d; }); s.on('error', () => {}); s.on('close', () => { c.gone = true; });
  s.write(text);
  return c;
}
async function until(fn, ms = 5000) { for (const end = Date.now() + ms; Date.now() < end; await sleep(20)) if (await fn()) return true; return false; }

export async function runFaults(ok, bad) {
  const cases = [];
  const test = (name, fn) => cases.push({ name, run: (async () => { try { const r = await fn(); return r === true ? null : typeof r === 'string' ? r : JSON.stringify(r); } catch (e) { return e.stack; } })() });
  const same = (got, want) => (JSON.stringify(got) === JSON.stringify(want) ? true : `got ${JSON.stringify(got)}\nwant ${JSON.stringify(want)}`);
  const loud = console.error;
  console.error = () => {}; // the servers report what these tests do to them
  serverTests(test, same);
  for (const c of cases) { const problem = await c.run; problem === null ? ok(c.name) : bad(c.name, problem); }
  console.error = loud;
}

const APP = `app Faults
  files "public"
  ai "ollama"

model Doc
  title: text
  doc: file

store Docs holds Doc

service M
  action sum(a: number, b: number) -> number
    return a + b

service S
  uses Docs, M
  action secret() -> text
    return "secret for {user.id}"
  action ask(q: text) -> any
    return stream ai q then save(q)
  action save(q: text, full: text)
    Docs.add(Doc(title: full))
  action titles() -> list of text
    return Docs.all().map(d => d.title)
  action tools(q: text) -> text
    return ask ai q with tools M.sum

api A at "/api"
  uses S
  get secret at "/secret" for signed in
    return S.secret()
  get code at "/code/{n}" with n: number
    fail "Custom" status n
  get hello at "/hello"
    return "hi"
  get item at "/item/{name}" with name: text
    return name
  post login at "/login" with name: text
    return name
  post ask at "/ask" with q: text
    return S.ask(q)
  post tools at "/tools" with q: text
    return S.tools(q)
  get titles at "/titles"
    return S.titles()
  oauth saml at "/saml" then go to "/日本"
    sign in {id: profile.id, role: "user"}

page Home at "/"
  view
    text "Home"
`;

function serverTests(test, same) {
  test('server: visitors who leave, bad statuses, names and addresses never stop it', async () => {
    const cert = JSON.parse(fs.readFileSync(new URL('./fixtures/saml-keycloak.json', import.meta.url))).cert;
    const app = await serve(split(APP), { SAML_IDP_SSO_URL: 'http://127.0.0.1:1/sso', SAML_IDP_CERT: cert });
    const { base } = app, port = app.srv.port;
    const get = async (p, init) => { const r = await fetch(base + p, { redirect: 'manual', ...init }); return [r.status, await r.text(), r.headers]; };
    const got = {};
    try {
      for (const p of ['/api/login', '/_cluub/batch', '/_cluub/upload']) {
        const c = raw(port, `POST ${p} HTTP/1.1\r\nHost: x\r\nContent-Type: application/json\r\nContent-Length: 100\r\n\r\n{"a"`);
        await sleep(50); c.s.destroy();
      }
      await sleep(50);
      got.left = (await get('/health'))[0];

      const live = (origin) => `GET /_cluub/live HTTP/1.1\r\nHost: x\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Key: a\r\nOrigin: ${origin}\r\n\r\n`;
      for (let i = 0; i < 40; i++) { const c = raw(port, live('http://evil')); setImmediate(() => (c.s.resetAndDestroy ? c.s.resetAndDestroy() : c.s.destroy())); }
      const refused = raw(port, live('http://evil')), taken = raw(port, live('http://x'));
      got.refused = [await until(() => refused.gone), refused.out.split('\r\n')[0], await until(() => taken.out.includes('\r\n\r\n')), taken.out.split('\r\n')[0]];
      taken.s.destroy();

      // An offer to switch to HTTP/2 is answered as if it was not there.
      const h2 = raw(port, 'GET /api/hello HTTP/1.1\r\nHost: x\r\nConnection: Upgrade, HTTP2-Settings\r\nUpgrade: h2c\r\nHTTP2-Settings: AAMAAABkAAQAoAAAAAIAAAAA\r\n\r\n');
      await until(() => h2.out.includes('"hi"')); h2.s.destroy();
      got.h2 = [h2.out.split('\r\n')[0], h2.out.includes('"hi"')];

      got.codes = [];
      for (const n of ['42', '1000', '404.5', '418', '-1']) got.codes.push((await get(`/api/code/${n}`))[0]);

      // The cut at 200 characters goes through the middle of the emoji.
      const up = await get('/_cluub/upload', { method: 'POST', headers: { 'content-type': 'text/plain', 'x-file-name': encodeURIComponent(`${'a'.repeat(199)}😀.txt`) }, body: 'hello' });
      const file = JSON.parse(up[1]);
      const down = await get(file.url);
      got.file = [up[0], file.name, down[0], down[1]];

      const batch = await get('/_cluub/batch', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ requests: [{ url: '/api/item/%E0%A4%A' }, { url: '/api/hello' }] }) });
      got.batch = [batch[0], JSON.parse(batch[1]).responses.map((r) => r.status)];

      // The cookie that remembers a started SAML sign-in is signed with the same secret, but is no session.
      const start = await get('/api/saml');
      const cookie = start[2].getSetCookie().map((x) => /^cluub_oauth=([^;]+)/.exec(x)?.[1]).find(Boolean);
      got.session = [!!cookie, (await get('/api/secret', { headers: { cookie: `cluub_session=${cookie}` } }))[0]];
      const back = await get('/api/saml/callback', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: 'SAMLResponse=x' });
      got.back = [back[0], back[2].get('location')?.startsWith('/%E6%97%A5%E6%9C%AC')];

      // Long lists of prefixes or attributes in the reply are refused before they are worked through.
      const id = / ID="([^"]+)/.exec(zlib.inflateRawSync(Buffer.from(new URL(start[2].get('location')).searchParams.get('SAMLRequest'), 'base64')).toString())[1];
      const D = 'http://www.w3.org/2000/09/xmldsig#', E = 'http://www.w3.org/2001/10/xml-exc-c14n#';
      const reply = `<p:Response xmlns:p="urn:oasis:names:tc:SAML:2.0:protocol" xmlns:a="urn:oasis:names:tc:SAML:2.0:assertion" xmlns:d="${D}" ID="r" Version="2.0" InResponseTo="${id}" Destination="http://127.0.0.1/api/saml/callback"><p:Status><p:StatusCode Value="urn:oasis:names:tc:SAML:2.0:status:Success"/></p:Status><a:Assertion ID="a"><d:Signature><d:SignedInfo><d:CanonicalizationMethod Algorithm="${E}"/><d:SignatureMethod Algorithm="http://www.w3.org/2001/04/xmldsig-more#rsa-sha256"/><d:Reference URI="#a"><d:Transforms><d:Transform Algorithm="${D}enveloped-signature"/><d:Transform Algorithm="${E}"><i:InclusiveNamespaces xmlns:i="${E}" PrefixList="${Array.from({ length: 6000 }, (_, i) => `b${i}`).join(' ')}"/></d:Transform></d:Transforms><d:DigestMethod Algorithm="http://www.w3.org/2001/04/xmlenc#sha256"/><d:DigestValue>AAAA</d:DigestValue></d:Reference></d:SignedInfo></d:Signature>${'<a/>'.repeat(20000)}</a:Assertion></p:Response>`;
      const many = `<r ${Array.from({ length: 12000 }, (_, i) => `a${i}=""`).join(' ')}/>`;
      const t = Date.now();
      for (const xml of [reply, many]) await get('/api/saml/callback', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', cookie: `cluub_oauth=${cookie}` }, body: new URLSearchParams({ SAMLResponse: Buffer.from(xml).toString('base64') }).toString() });
      got.quick = Date.now() - t < 2000;

      // Files a cache may keep for everyone carry no visitor's cookie; pages do.
      const html = await get('/');
      const asset = /\/_cluub\/v-\w+\/[\w./-]+/.exec(html[1])[0], kept = await get(asset);
      got.cookie = [!!html[2].get('set-cookie'), kept[2].get('cache-control'), kept[2].get('set-cookie')];
      got.end = (await get('/health'))[0];
    } finally { await app.stop(); }
    return same(got, {
      left: 200, refused: [true, 'HTTP/1.1 403 Forbidden', true, 'HTTP/1.1 101 Switching Protocols'], h2: ['HTTP/1.1 200 OK', true],
      codes: [500, 500, 404, 418, 500], file: [201, 'a'.repeat(199), 200, 'hello'], batch: [200, [400, 200]],
      session: [true, 401], back: [302, true], quick: true,
      cookie: [true, 'public, max-age=31536000, immutable', null], end: 200,
    });
  });

  // Bun and Deno don't share a port between processes the way Node does; the workers are tested on Node.
  if (!process.versions.bun && !globalThis.Deno) test('--workers: when all of them die at once, they are started again', async () => {
    const app = await project(split(APP));
    const free = await new Promise((r) => { const s = net.createServer().listen(0, () => { const { port } = s.address(); s.close(() => r(port)); }); });
    const main = path.join(app.dir, 'main.mjs');
    fs.writeFileSync(main, `import { runServer } from ${JSON.stringify(new URL('../runtime/node.js', import.meta.url).href)};
await runServer({ root: ${JSON.stringify(app.dir)}, dist: ${JSON.stringify(path.join(app.dir, 'dist'))}, port: ${free}, workers: 2, quiet: true });
import cluster from 'node:cluster';
if (cluster.isPrimary) { console.log('ready'); process.on('SIGUSR2', () => { for (const w of Object.values(cluster.workers)) w.process.kill('SIGKILL'); console.log('killed'); }); }`);
    const child = spawn(process.execPath, [main], { cwd: app.dir, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    for (const s of [child.stdout, child.stderr]) s.on('data', (d) => { out += d; });
    const health = () => fetch(`http://127.0.0.1:${free}/health`, { signal: AbortSignal.timeout(1000) }).then((r) => r.status === 200, () => false);
    try {
      const up = await until(() => out.includes('ready'), 10000);
      child.kill('SIGUSR2');
      const killed = await until(() => out.includes('killed'));
      await sleep(100);
      const back = await until(health, 8000);
      return same([up, killed, back, child.exitCode], [true, true, true, null]);
    } finally { child.kill('SIGTERM'); await until(() => child.exitCode !== null || child.signalCode, 3000); child.kill('SIGKILL'); app.remove(); }
  });

  test('ai: an error part-way through a reply is a failure, and a tool call that is plain text is asked again', async () => {
    let says = [];
    const ollama = http.createServer((q, r) => { q.resume(); q.on('end', () => r.end(says.length > 1 ? says.shift() : says[0])); });
    const app = await serve(split(APP), { OLLAMA_HOST: `http://127.0.0.1:${await listen(ollama)}`, CLUUB_AI: 'ollama' });
    const post = async (p) => { const r = await fetch(app.base + p, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"q":"x"}' }); return [r.status, await r.text().catch(() => 'cut off')]; };
    const line = (content) => `${JSON.stringify({ message: { content } })}\n`;
    const got = {};
    try {
      says = [`${line('Half an ')}{"error":"out of memory"}\n`]; await post('/api/ask');
      says = [`${line('Half ')}{"error":"no line end"}`]; await post('/api/ask');
      says = [`${line('Whole ')}${line('answer').trimEnd()}`]; got.whole = await post('/api/ask');
      await until(async () => (await (await fetch(`${app.base}/api/titles`)).text()) !== '[]');
      got.saved = await (await fetch(`${app.base}/api/titles`)).json();
      says = [JSON.stringify({ message: { content: '"hello"' } }), JSON.stringify({ message: { content: '{"answer": "done"}' } })];
      got.tools = await post('/api/tools');
    } finally { await app.stop(); ollama.close(); }
    return same(got, { whole: [200, 'Whole answer'], saved: ['Whole answer'], tools: [200, '"done"'] });
  });

  test('email: a mail server that hangs up is an error, and names keep their quotes', async () => {
    const m = net.createServer((c) => { c.on('error', () => {}); c.write('220 hi\r\n'); c.once('data', () => c.destroy()); });
    const port = await listen(m);
    let why = 'still waiting';
    await Promise.race([smtpSend(`smtp://127.0.0.1:${port}`, 'a@b.co', { to: 'c@d.co', subject: 'x', text: 'y' }).then(() => { why = 'sent'; }, (e) => { why = e.code; }), sleep(4000)]);
    m.close();
    const from = (f) => /^From: (.*)\r$/m.exec(buildMessage(f, { to: 'c@d.co', subject: 'x', text: 'y' }))[1];
    return same([why, from('"Shop, Inc." <a@b.co>'), from('Shop, Inc. <a@b.co>'), from('Shop <a@b.co>'), from('"A \\"B\\"" <a@b.co>'), from('Café <a@b.co>'), from('a@b.co')],
      ['email', '"Shop, Inc." <a@b.co>', '"Shop, Inc." <a@b.co>', 'Shop <a@b.co>', '"A \\"B\\"" <a@b.co>', '=?UTF-8?B?Q2Fmw6k=?= <a@b.co>', 'a@b.co']);
  });

  test('traces: the last ones leave before the server stops', async () => {
    let spans = 0;
    const collector = http.createServer((q, r) => { let b = ''; q.on('data', (d) => { b += d; }); q.on('end', () => { spans += JSON.parse(b).resourceSpans[0].scopeSpans[0].spans.length; r.end('{}'); }); });
    const app = await serve(split(APP), { OTEL_EXPORTER_OTLP_ENDPOINT: `http://127.0.0.1:${await listen(collector)}` });
    for (let i = 0; i < 5; i++) await (await fetch(`${app.base}/api/hello`)).text();
    await app.stop();
    collector.close();
    return same(spans, 5);
  });
}
