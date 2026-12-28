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
import { leavingTests } from './leaving.js';
import { compile, formatAll } from '../compiler/index.js';
import { createBackendR, instantiate, createBackend, runInContext } from '../runtime/core.js';
import { storeFactoryFor } from '../runtime/node.js';
import { closePostgres } from '../runtime/postgres.js';
import { closeMysql } from '../runtime/mysql.js';
import { closeMongo } from '../runtime/mongo.js';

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
  await storeTests(test, same);
  leavingTests(test, same);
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

// ---------- stores: the same answers and the same care in every one ----------
// ZZ in a source text is a name of its own for each store, so tables of a shared test database never meet.
const URLS = { postgres: process.env.CLUUB_TEST_POSTGRES_URL, mysql: process.env.CLUUB_TEST_MYSQL_URL, mongo: process.env.CLUUB_TEST_MONGO_URL };
async function storeTests(test, same) {
  const sqlite = await import('node:sqlite').catch(() => null);
  const engines = ['memory', 'json', ...(sqlite ? ['sqlite'] : []), ...Object.keys(URLS).filter((e) => URLS[e])];
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cluub-faults-'));
  let made = 0;
  const drops = [];
  const open = async (src, engine, tag = ``, url = URLS[engine] || '') => {
    tag ||= `Flt${process.pid.toString(36)}${(made++).toString(36)}`;
    const saved = engine === 'memory' ? '' : engine === 'json' ? ` saved in "${tag}.json"` : engine === 'sqlite' ? ` saved in sqlite "${tag}.db"` : ` saved in ${engine} env.DB`;
    const r = compile({ 'main.clb': src.replace(/ SAVED/g, saved).replace(/ZZ/g, tag) });
    if (!r.ok) throw new Error(formatAll(r.diagnostics.filter((d) => d.severity === 'error'), r.sources));
    const R = createBackendR({ env: { DB: url, CLUUB_SECRET: 'x'.repeat(40) } });
    const prog = instantiate(r.server, R), be = createBackend(prog, R, { storeFactory: storeFactoryFor(dir, sqlite) });
    for (const n of Object.keys(prog.stores)) await be.get(n).ready;
    const store = be.get(tag), call = (name, ...args) => runInContext({}, () => be.get('S')[name](...args)).then((v) => v, (e) => `${e.status} ${e.message}`);
    if (URLS[engine]) drops.push(async () => {
      const t = `"${tag}"`;
      if (engine === 'mongo') { await store.db.query({ drop: tag }).catch(() => {}); await store.db.query({ delete: '_cluub_versions', deletes: [{ q: { _id: tag }, limit: 1 }] }); await store.db.query({ delete: '_cluub_counters', deletes: [{ q: { _id: { $in: [tag, `${tag}#id`] } }, limit: 0 }] }); return; }
      await store.db.query(`DROP TABLE IF EXISTS ${engine === 'mysql' ? `\`${tag}\`` : t}`);
      for (const x of ['_cluub_versions', '_cluub_counters']) await store.db.query(`DELETE FROM ${x} WHERE store = ${engine === 'mysql' ? '?' : '$1'}`, [tag]);
    });
    return { be, prog, store, call, tag };
  };
  const each = (name, fn, only = engines) => test(`${name} (${only.join(', ')})`, async () => {
    const out = await Promise.all(only.map(async (e) => { try { const r = await fn(e); return r === true ? null : `${e}: ${r}`; } catch (err) { return `${e}: ${err.stack}`; } }));
    return out.every((x) => x === null) || out.filter(Boolean).join('\n');
  });
  const waits = [];
  const last = (p) => { waits.push(p); return p; };

  const BANK = `model Acc
  name: text
  n: number = 0
  a: number = 0
  b: number = 0

store ZZ holds Acc SAVED
  unique on name

service S
  uses ZZ
  action spend(id: text) -> text
    transaction
      let acc = ZZ.get(id)
      require acc.n >= 100, "Not enough money"
      sleep(2)
      ZZ.update(id, {n: acc.n - 100})
      ZZ.add(Acc(name: "paid {acc.n}"))
    return "ok"
  action slow()
    transaction
      ZZ.count()
      sleep(20)
  action failing()
    transaction
      ZZ.add(Acc(name: "undone"))
      sleep(10)
      fail "undo"
`;
  each('stores: changes at the same moment are neither lost nor made twice', (engine) => last((async () => {
    const { store, call } = await open(BANK, engine);
    const x = await store.add({ name: 'x', n: 100 });
    const paid = await Promise.all([call('spend', x.id), call('spend', x.id)]);
    const good = paid.filter((p) => p === 'ok').length === 1 && paid.some((p) => /^400 Not enough money|^409 /.test(p)) && (await store.get(x.id)).n === 0;
    await Promise.all([store.update(x.id, { a: 1 }), store.update(x.id, { b: 1 })]);
    const both = await store.get(x.id);
    const slow = call('slow'), added = await Promise.all([store.add({ name: 'one' }), store.add({ name: 'two' })]); await slow;
    const failing = call('failing'); await sleep(2);
    const kept = await store.add({ name: 'kept' }); await failing;
    const all = await store.all();
    const names = all.map((r) => r.name).sort().join(',');
    return same([good || paid, both.a, both.b, new Set(added.map((r) => r.id)).size, all.some((r) => r.id === kept.id), names], [true, 1, 1, 2, true, 'kept,one,paid 100,two,x']);
  })()));

  each('stores: a server that stops lets a transaction that is under way finish', (engine) => last((async () => {
    const { store, call } = await open(BANK, engine, '', `${URLS[engine]}${URLS[engine].includes('?') ? '&' : '?'}pool=3`); // connections of its own
    const x = await store.add({ name: 'x', n: 100 });
    await store.count(); // connected
    let held = null; const { acquire } = store.db;
    const begun = new Promise((r) => { store.db.acquire = async function take() { held = await acquire.call(this); r(); return held; }; });
    const paying = call('spend', x.id); await begun;
    await store.db.close();
    const paid = await paying;
    for (let i = 0; i < 100 && held?.sock; i++) await sleep(20);
    const out = [!!held, paid, held?.sock, (await store.get(x.id)).n];
    await store.db.close();
    return same(out, [true, 'ok', null, 0]);
  })()), engines.filter((e) => URLS[e]));

  each('stores: an email saved as "" by an older version is `nothing` for the database too', (engine) => last((async () => {
    const src = (type) => `model U\n  name: text\n  mail: ${type}\n\nstore ZZ holds U SAVED\n\nservice S\n  uses ZZ\n  action without() -> list of text\n    return ZZ.where(u => u.mail is nothing).map(u => u.name)\n`;
    const old = await open(src('text'), engine);
    await old.store.add({ name: 'before', mail: '' }); await old.store.add({ name: 'has one', mail: 'a@b.co' });
    const now = await open(src('email'), engine, old.tag);
    await now.store.add({ name: 'after' });
    return same([await now.call('without'), (await now.store.all()).map((u) => u.mail)], [['before', 'after'], [null, 'a@b.co', null]]);
  })()), engines.filter((e) => !['memory', 'json'].includes(e)));

  each('stores: blocks that wait for each other in a database and in memory end, and so do the calls behind them', (engine) => last((async () => {
    const { be, store, tag } = await open(`model A\n  n: number = 0\n\nstore ZZ holds A SAVED\n\nstore LocalZZ holds A\n\nservice S\n  uses ZZ, LocalZZ\n  action one(id: text) -> text\n    transaction\n      ZZ.get(id)\n      sleep(50)\n      LocalZZ.add(A(n: 1))\n    return "ok"\n  action two(id: text) -> text\n    transaction\n      LocalZZ.add(A(n: 1))\n      sleep(50)\n      ZZ.get(id)\n    return "ok"\n`, engine);
    store.patience = 0.3;
    const { id } = await store.add({ n: 1 }), run = (n) => runInContext({}, () => be.get('S')[n](id)).then((v) => v, (e) => e.status);
    // On a busy machine they may miss each other: again, until they met.
    const all = []; let met = false;
    for (let i = 0; i < 20 && !met; i++) { const out = await Promise.all([run('one'), run('two')]); met = out.includes(409); all.push(...out); }
    return same([met, all.filter((x) => x !== 'ok' && x !== 409), await be.get(`Local${tag}`).count()], [true, [], all.filter((x) => x === 'ok').length]);
  })()), engines.filter((e) => e === 'postgres'));

  each('stores: an id that is too long for the database is refused with a message', (engine) => last((async () => {
    const { store } = await open(BANK, engine);
    const long = Array.from({ length: 700 }, () => Math.random().toString(36).slice(2)).join('');
    return same([await store.add({ id: long, name: 'x' }).then(() => 'saved', (e) => e.status)], [400]);
  })()), engines.filter((e) => ['postgres', 'mysql'].includes(e)));

  each('stores: servers that start together upgrade the items once, and fill an empty store once', (engine) => last((async () => {
    const NOTE = (extra, rest = '') => `model Note\n  title: text\n  price: number\n\nstore ZZ holds Note SAVED\n${extra}\nservice S\n  uses ZZ\n  action cheap(max: number) -> list of Note\n    return ZZ.where(p => p.price < max)\n${rest}`;
    const old = await open(NOTE(''), engine);
    for (const price of [1, 2]) await old.store.add({ title: 't', price });
    const other = (n) => URLS[engine] && `${URLS[engine]}${URLS[engine].includes('?') ? '&' : '?'}pool=${n + 1}`; // a pool of its own
    const up = NOTE('  upgrade 1\n    change price with p => p * 100\n');
    const news = await Promise.all([1, 2, 3].map((n) => open(up, engine, old.tag, other(n))));
    const prices = (await news[0].store.all()).map((r) => r.price);
    const seeded = NOTE('  seed\n    Note(title: "first", price: 1)\n    Note(title: "second", price: 2)\n');
    const empty = await open(seeded, engine), more = await Promise.all([1, 2].map((n) => open(seeded, engine, empty.tag, other(n))));
    if (URLS[engine]) await Promise.all([empty, ...more].map((o) => o.be.seedStores())); else await empty.be.seedStores();
    return same([prices, await empty.store.count()], [[100, 200], 2]);
  })()), engines.filter((e) => e !== 'memory'));

  each('stores: ids that a request brings never stop automatic ones', (engine) => last((async () => {
    const { store } = await open('model Acc\n  name: text\n\nstore ZZ holds Acc SAVED\n\nservice S\n  uses ZZ\n  action n() -> number\n    return ZZ.count()\n', engine);
    const ids = [];
    for (const id of ['Infinity', '1e300', '999999999999999999', '9007199254740993', '5\n', 'abc', '7', undefined, undefined]) {
      if (id) await store.add({ id, name: 'x' }).catch((e) => { ids.push(e.message); });
      ids.push((await store.add({ name: 'x' })).id);
    }
    return same(ids, ['1', '2', '3', '4', '5', '6', '8', '9', '10']);
  })()));

  each('stores: a condition only the app can check still counts under a read rule', (engine) => last((async () => {
    const { be, tag } = await open(`model Note
  t: text
  owner: text

store ZZ holds Note SAVED
  allow read when item.owner is user.id
  allow add

service S
  uses ZZ
  action long() -> list of text
    return ZZ.list(where: i => i.t.count > 3, take: 2).map(n => n.t)
  action longer() -> list of text
    return ZZ.where(i => i.t.count > 3).map(n => n.t)
  action has(q: text) -> list of text
    return ZZ.where(i => i.t has q).map(n => n.t)
`, engine);
    const as = (id, fn) => runInContext({ user: { id, role: 'user' } }, fn), S = be.get('S');
    for (const [t, owner] of [['a', 'ann'], ['bbbb', 'ann'], ['other', 'bob'], ['c', 'ann'], ['dddd', 'ann'], ['İstanbul', 'ann'], ['ΟΔΟΣ', 'ann']]) await as(owner, () => be.get(tag).add({ t, owner }));
    return same(await as('ann', async () => [await S.long(), await S.longer(), await S.has('istan'), await S.has('i'), await S.has('οδος')]),
      [['bbbb', 'dddd'], ['bbbb', 'dddd', 'İstanbul', 'ΟΔΟΣ'], [], ['İstanbul'], ['ΟΔΟΣ']]);
  })()));

  each('stores: an error the program caught never makes a lost transaction look saved', (engine) => last((async () => {
    const { store, call } = await open(`model Acc
  name: text

store ZZ holds Acc SAVED

service S
  uses ZZ
  action both() -> text
    transaction
      ZZ.add(Acc(name: "first"))
      try
        ZZ.add(Acc(name: json("\\"\\\\ud83d\\"")))
      catch problem
        ZZ.count()
    return "saved"
`, engine);
    const said = await call('both');
    const there = (await store.all()).some((r) => r.name === 'first');
    return (said === 'saved') === there || `answered ${said}, and the first item is ${there ? '' : 'not '}there`;
  })()));

  if (URLS.mysql) test('mysql: long texts in an indexed field, and items of a megabyte', () => last((async () => {
    const { store, call } = await open('model P\n  link: text\n  big: text\n  n: number\n\nstore ZZ holds P SAVED\n\nservice S\n  uses ZZ\n  action find(l: text) -> number\n    return ZZ.where(p => p.link is l).count\n  action sorted() -> list of number\n    return ZZ.list(sortBy: p => p.n, take: 3).map(p => p.n)\n', 'mysql');
    const long = 'x'.repeat(400);
    for (let n = 20; n; n--) await store.add({ link: n === 1 ? long : `${long}${n}`, big: 'y'.repeat(1e6), n });
    return same([await call('find', long), await call('sorted'), (await store.all()).length], [1, [1, 2, 3], 20]);
  })()));

  test('json store: a failed write changes nothing, and a transaction is written once, at its end', () => last((async () => {
    const { store, call, tag } = await open(BANK, 'json');
    const file = path.join(dir, `${tag}.json`), read = () => JSON.parse(fs.readFileSync(file, 'utf8')).map((r) => r.name);
    const x = await store.add({ name: 'x', n: 100 });
    const write = store.writeFile;
    store.writeFile = () => { throw new Error('disk full'); };
    const errors = [];
    for (const f of [() => store.add({ name: 'y' }), () => store.update(x.id, { name: 'z' }), () => store.remove(x.id), () => store.clear()]) await f().catch((e) => errors.push(e.message));
    const now = (await store.all()).map((r) => r.name);
    let writes = 0;
    store.writeFile = function count() { writes++; return write.call(this); };
    const paid = await call('spend', x.id);
    return same([errors.length, now, paid, writes, read()], [4, ['x'], 'ok', 1, ['x', 'paid 100']]);
  })()));

  // When all of them are done: the tables go, and the connections.
  Promise.resolve().then(async () => {
    await Promise.allSettled(waits);
    for (const d of drops) await d().catch(() => {});
    await Promise.all([closePostgres(), closeMysql(), closeMongo()]);
    fs.rmSync(dir, { recursive: true, force: true });
  });
}
