// Tests for the speed features: automatic caching, preloading, server rendering, hydration, static pages.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { compile, formatAll } from '../compiler/index.js';
import { createBackendR, instantiate, createBackend, createKeeper } from '../runtime/core.js';
import { startServer } from '../runtime/node.js';
import { createFrontend, makeR, h } from '../runtime/client.js';
import { renderPage, toHtml } from '../runtime/render.js';
import { parseHtml, testDocument } from './dom.js';

const CLI = fileURLToPath(new URL('../cli/cluub.js', import.meta.url));

// Compiles one source text; throws with the messages when it has errors.
function build(src) {
  const r = compile(typeof src === 'string' ? { 'main.clb': src } : src);
  if (!r.ok) throw new Error(formatAll(r.diagnostics.filter((d) => d.severity === 'error'), r.sources));
  return r;
}
function backendOf(src) {
  const r = build(src), R = createBackendR({ env: { CLUUB_SECRET: 'x'.repeat(40) } });
  const prog = instantiate(r.server, R);
  return { R, prog, backend: createBackend(prog, R), r };
}
// A built project with a running server. files: { "app.clb": "..." }.
async function serve(files, { env = {}, ...opts } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cluub-speed-'));
  for (const [f, text] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), text); }
  fs.writeFileSync(path.join(dir, '.env'), Object.entries({ CLUUB_SECRET: 's'.repeat(40), ...env }).map(([k, v]) => `${k}=${v}`).join('\n'));
  await new Promise((resolve, reject) => execFile(process.execPath, [CLI, 'build'], { cwd: dir }, (e, out, err) => (e ? reject(new Error(out + err)) : resolve())));
  const start = () => startServer({ root: dir, dist: path.join(dir, 'dist'), port: 0, quiet: true, ...opts });
  const srv = await start();
  return { dir, srv, start, base: `http://127.0.0.1:${srv.port}`, async stop() { await srv.close(); fs.rmSync(dir, { recursive: true, force: true }); } };
}

export async function runSpeed(ok, bad) {
  // One case: fn returns true, or what went wrong. A thrown error is a failure of that case only.
  const cases = [];
  const test = (name, fn) => cases.push({ name, run: (async () => { try { const r = await fn(); return r === true ? null : typeof r === 'string' ? r : JSON.stringify(r); } catch (e) { return e.stack; } })() });
  const same = (got, want) => (JSON.stringify(got) === JSON.stringify(want) ? true : `got ${JSON.stringify(got)}\nwant ${JSON.stringify(want)}`);

  cachingTests(test, same);
  renderingTests(test, same);
  stillTests(test, same);

  for (const c of cases) { const problem = await c.run; problem === null ? ok(c.name) : bad(c.name, problem); }
}

// ---------- automatic caching ----------
const SHOP = `model Order
  item: text, required
  owner: text
  total: number = 0
  made: date = now()

model Note
  body: text

store Orders holds Order

store Notes holds Note
  allow read when item.body is user.id

client Rates at "https://rates.example"
  get today at "/today"

service Shop
  uses Orders, Notes, Rates
  action big(min: number) -> list of Order
    return Orders.where(o => o.total > min)
  action names() -> list of text
    let out = []
    for o in big(0)
      out.add(o.item)
    return out
  action one(id: text) -> any
    return Orders.find(id)
  action mine() -> list of Order
    return Orders.where(o => o.owner is user.id)
  action notes() -> list of Note
    return Notes.all()
  action stamped() -> any
    return {at: now(), n: Orders.all().count}
  action secret() -> any
    return {k: env.KEY, n: Orders.all().count}
  action rate() -> any
    let r = Rates.today()
    return Orders.all()
  action say() -> any
    log "hi"
    return Orders.all()
  action ask() -> any
    let a = ask ai "hi"
    return Orders.all()
  action loop(n: number) -> any
    if n > 0
      return loop(n - 1)
    return Orders.all()
  action draft() -> list of Order
    let all = Orders.all()
    all.add(Order(item: "draft"))
    return all
  action tidy() -> list of Order
    Orders.add(Order(item: "x"))
    return Orders.all()
  action add(item: text, total: number) -> Order
    return Orders.add(Order(item: item, total: total))
  action twice(fails: bool) -> number
    transaction
      Orders.add(Order(item: "in", total: 5))
      let seen = big(0).count
      require not fails, "undone"
      return seen

api ShopApi at "/shop"
  uses Shop
  get big at "/big" with min: number = 0
    return Shop.big(min)
  get mine at "/mine" for signed in
    return Shop.mine()
  get notes at "/notes" for signed in
    return Shop.notes()
  get names at "/names" for role "admin"
    return Shop.names()
  get tidy at "/tidy"
    return Shop.tidy()
  post add at "/" with item: text, total: number
    return Shop.add(item, total)
`;

function cachingTests(test, same) {
  test('effects: only actions that depend on nothing but their arguments and stores are kept', () => {
    const { prog } = backendOf(SHOP);
    const routes = Object.fromEntries(prog.apis[0].routes.map((r) => [r.name, [!!r.safe, r.reads || null]]));
    return same([prog.services.Shop.cached, routes], [{ big: ['Orders'], names: ['Orders'] },
      { big: [true, ['Orders']], mine: [true, null], notes: [true, null], names: [true, ['Orders']], tidy: [false, null], add: [false, null] }]);
  });
  test('caching: an answer is reused until a store it read changes, and callers get their own copy', async () => {
    const { backend } = backendOf(SHOP);
    const shop = backend.get('Shop'), orders = backend.get('Orders');
    await shop.add('tea', 3);
    let reads = 0;
    const where = orders.where;
    orders.where = (...a) => { reads++; return where.apply(orders, a); };
    const first = await shop.big(0); first.push('mine'); first[0].item = 'changed';
    const second = await shop.big(0); second[0].item = 'changed too';
    const third = await shop.big(0), other = await shop.big(2);
    const before = reads;
    await shop.add('jam', 4);
    const after = await shop.big(0);
    return same([third.map((o) => o.item), third[0].constructor.def.name, other.length, before, after.map((o) => o.item), reads], [['tea'], 'Order', 1, 3, ['tea', 'jam'], 4]);
  });
  test('caching: inside a transaction nothing is kept, and an undone change leaves no trace', async () => {
    const { R, backend } = backendOf(SHOP);
    const shop = backend.get('Shop');
    await shop.add('tea', 3);
    for (let i = 0; i < 3; i++) await shop.big(0);
    const undone = await shop.twice(true).then(() => 'kept', (e) => e.message);
    const a = (await shop.big(0)).length, inside = await shop.twice(false), b = (await shop.big(0)).length;
    void R;
    return same([undone, a, inside, b], ['undone', 1, 2, 2]);
  });
  test('caching: a kept route answer is only given after its guard, and answers that depend on the user are not kept', async () => {
    const { backend } = backendOf(SHOP);
    const as = (user) => (u) => backend.dispatch('GET', u, null, { user });
    const admin = as({ id: '1', role: 'admin' }), ann = as({ id: 'ann', role: 'user' }), bob = as({ id: 'bob', role: 'user' }), out = as(null);
    await backend.get('Orders').add({ item: 'a', owner: 'ann' }); await backend.get('Orders').add({ item: 'b', owner: 'bob', total: 1 });
    await backend.get('Notes').add({ body: 'ann' });
    const got = [];
    for (let i = 0; i < 3; i++) got.push([(await admin('/shop/names')).body, (await ann('/shop/names')).status, (await out('/shop/names')).status,
      (await ann('/shop/mine')).body.map((o) => o.item), (await bob('/shop/mine')).body.map((o) => o.item), (await ann('/shop/notes')).body.length, (await bob('/shop/notes')).body.length]);
    const want = [['b'], 403, 401, ['a'], ['b'], 1, 0];
    return same(got, [want, want, want]);
  });
  test('caching: `autoCache "off"` turns it off; arguments of different kinds are different questions', async () => {
    const off = backendOf(`app A\n  autoCache "off"\n\n${SHOP}`);
    const src = 'model T\n  a: text\n\nstore Ts holds T\n\nservice S\n  uses Ts\n  action kind(x: any) -> any\n    return [x, Ts.all().count]\n';
    const { backend } = backendOf(src), s = backend.get('S');
    const got = [];
    for (let i = 0; i < 3; i++) got.push([await s.kind('1'), await s.kind(1), await s.kind(true), await s.kind(null)]);
    const want = [['1', 0], [1, 0], [true, 0], [null, 0]];
    return same([off.prog.services.Shop.cached || null, off.prog.apis[0].routes.some((r) => r.reads), got], [null, false, [want, want, want]]);
  });
  test('caching: the keeper drops the oldest answers when it is full', () => {
    const k = createKeeper(4000);
    for (let i = 0; i < 40; i++) { k.set(`k${i}`, 's', i, 200); k.get('k0', 's'); }
    const huge = k.set('huge', 's', 1, 3000);
    return same([k.get('k0', 's')?.value, k.get('k1', 's'), k.get('k39', 's')?.value, k.get('k39', 'other'), k.get('k39', 's'), huge ?? null, k.get('huge', 's'), k.size < 15], [0, null, 39, null, null, null, null, true]);
  });
  test('caching: a change by another process to the same SQLite file is seen at once', async () => {
    let sqlite; try { sqlite = await import('node:sqlite'); } catch { return true; } // needs Node 22.13
    const files = { 'app.clb': 'app A\n', 'models/t.clb': 'model T\n  a: text\n', 'data/ts.clb': 'store Ts holds T saved in sqlite "storage/t.db"\n',
      'services/s.clb': 'service S\n  uses Ts\n  action all() -> list of T\n    return Ts.all()\n', 'api/a.clb': 'api TApi at "/api/t"\n  uses S\n  get all at "/"\n    return S.all()\n' };
    const app = await serve(files);
    const all = async () => (await (await fetch(`${app.base}/api/t`)).json()).length;
    const got = [await all(), await all(), await all()];
    const db = new sqlite.DatabaseSync(path.join(app.dir, 'storage/t.db'));
    db.prepare('INSERT INTO "Ts" (id, data) VALUES (?, ?)').run('9', '{"id":"9","a":"x"}');
    got.push(await all(), await all());
    db.close(); await app.stop();
    return same(got, [0, 0, 0, 1, 1]);
  });
}

// ---------- preloading, server rendering and hydration ----------
const NOTES = {
  'app.clb': 'app Notes\n  theme "Brand"\n',
  'models/m.clb': 'model Account\n  name: text\n  role: text = "user"\n\nmodel Note\n  ownerId: text\n  body: text\n',
  'data/d.clb': 'store Accounts holds Account\n\nstore Notes holds Note\n  allow read when item.ownerId is user.id or item.ownerId is "all"\n  allow add when user is not nothing\n',
  'services/s.clb': `service NoteService
  uses Notes, Accounts
  action login(name: text, role: text) -> text
    let a = Accounts.add(Account(name: name, role: role))
    sign in a
    return a.id
  action add(body: text) -> Note
    return Notes.add(Note(ownerId: user.id, body: body))
  action all() -> list of Note
    return Notes.all()
  action visits() -> number
    return Accounts.add(Account(name: "visit")).name.count
`,
  'api/a.clb': `api NoteApi at "/api/notes"
  uses NoteService
  post login at "/login" with name: text, role: text
    return NoteService.login(name, role)
  post add at "/" with body: text
    return NoteService.add(body)
  get all at "/"
    return NoteService.all()
  get kept at "/kept" cache "1 hour"
    return NoteService.all()
  get mine at "/mine" for signed in
    return NoteService.all()
  get staff at "/staff" for role "admin"
    return "the staff secret"
  get visit at "/visit"
    return NoteService.visits()
`,
  'ui/pages/p.clb': `page Home at "/"
  uses NoteApi
  title "Notes: {notes.count}"
  state notes = []
  when loaded
    notes = NoteApi.all()
  view
    for n in notes
      text n.body

page Kept at "/kept"
  uses NoteApi
  state notes = []
  when loaded
    notes = NoteApi.kept()
  view
    for n in notes
      text n.body

page Mine at "/mine" for signed in else go to "/login"
  uses NoteApi
  state notes = []
  when loaded
    notes = NoteApi.mine()
  view
    for n in notes
      text n.body

page Staff at "/staff" for role "admin"
  uses NoteApi
  state s = ""
  when loaded
    s = NoteApi.staff()
  view
    text "Staff: {s}"

page Login at "/login"
  view
    text "Sign in here"

page Visit at "/visit"
  uses NoteApi
  state n = 0
  when loaded
    n = NoteApi.visit()
  view
    text "Visits: {n}"

page Away at "/away"
  uses NoteApi
  when loaded
    go to "/login"
  view
    text "Leaving"

page Broken at "/broken"
  uses NoteApi
  state n = 5
  view
    text n.toUpperCase()
`,
};
// A browser for one visitor: keeps cookies, sends the CSRF token.
function visitor(base) {
  const jar = {};
  const call = async (p, { method = 'GET', body, headers = {} } = {}) => {
    const r = await fetch(base + p, { method, redirect: 'manual', headers: { cookie: Object.entries(jar).map(([k, v]) => `${k}=${v}`).join('; '), ...(body ? { 'content-type': 'application/json' } : {}), ...(jar.cluub_csrf ? { 'x-cluub-csrf': jar.cluub_csrf } : {}), ...headers }, body: body && JSON.stringify(body) });
    for (const c of r.headers.getSetCookie()) { const [, k, v] = /^([^=]+)=([^;]*)/.exec(c); jar[k] = v; }
    return { status: r.status, headers: r.headers, text: await r.text() };
  };
  return { jar, page: call, get: call, post: (p, body) => call(p, { method: 'POST', body }) };
}
const dataOf = (html) => JSON.parse(/<script type="application\/json" id="cluub-data">([^<]*)<\/script>/.exec(html)?.[1] || 'null');

// Draws src's page on "the server", then lets the browser code take the page over in the test document.
// change(root) plays the visitor before the scripts run. api(url) answers the calls of both sides.
async function takeOver(src, { api = () => null, change = () => {}, path: at = '/' } = {}) {
  const r = build(src), prog = () => instantiate(r.client, makeR({ h })), asked = [];
  const page = await renderPage(prog(), { path: at, ask: async (u) => api(u) });
  const root = parseHtml(page.html || ''), before = root.all('*'), doc = testDocument();
  change(root);
  const seen = [];
  const fe = createFrontend(prog(), { root, doc, preloaded: { html: !!page.html, answers: page.answers }, onNavigate: () => {}, request: async (m, u) => { asked.push(`${m} ${u}`); return { status: 200, body: null, ...api(u, m) }; } });
  fe.start(at);
  seen.push(root.textContent);
  await fe.settle();
  return { page, root, before, after: root.all('*'), fe, asked, seen };
}

function renderingTests(test, same) {
  test('server rendering: a page arrives with its data, title and theme, and nobody sees data of others', async () => {
    const app = await serve(NOTES);
    try {
      const ann = visitor(app.base), bob = visitor(app.base), out = visitor(app.base), boss = visitor(app.base);
      await ann.post('/api/notes/login', { name: 'ann', role: 'user' }); await bob.post('/api/notes/login', { name: 'bob', role: 'user' }); await boss.post('/api/notes/login', { name: 'boss', role: 'admin' });
      await ann.post('/api/notes', { body: 'note of ann' }); await bob.post('/api/notes', { body: 'note of bob' });
      const who = (t) => [t.includes('note of ann'), t.includes('note of bob')], got = {};
      for (const p of ['/', '/kept', '/mine']) {
        // Several rounds, so answers kept by one visitor's visit would show up in another's.
        const rounds = [];
        for (let i = 0; i < 3; i++) for (const v of [ann, bob, out]) rounds.push(who((await v.page(p)).text).map(Number).join(''));
        got[p] = rounds.join(' ');
      }
      const home = await ann.page('/'), gone = await out.page('/mine');
      got.shown = /<main[^>]*>.*note of ann.*<\/main>/s.test(home.text);
      got.title = /<title>(.*?)<\/title>/.exec(home.text)[1];
      got.headers = [home.headers.get('cache-control'), /unsafe-inline/.test(/script-src[^;]*/.exec(home.headers.get('content-security-policy'))?.[0] || '')];
      got.redirect = [gone.status, gone.headers.get('location'), gone.text];
      got.theme = [/<html[^>]*data-theme="([^"]*)"/.exec(home.text)?.[1], /<html[^>]*data-theme="([^"]*)"/.exec((await out.page('/', { headers: { cookie: 'cluub_theme=Dark%20One' } })).text)?.[1], /<html[^>]*data-theme="([^"]*)"/.exec((await out.page('/', { headers: { cookie: 'cluub_theme=%22%3E%3Cscript%3E' } })).text)?.[1]];
      got.staff = []; for (const v of [ann, out, boss]) got.staff.push((await v.page('/staff')).text.includes('the staff secret'));
      const batch = await out.post('/_cluub/batch', { requests: [{ url: '/api/notes' }, { url: '/api/notes/kept' }] });
      got.batch = who(batch.text);
      return same(got, { '/': '10 01 00 10 01 00 10 01 00', '/kept': '10 01 00 10 01 00 10 01 00', '/mine': '10 01 00 10 01 00 10 01 00', shown: true, title: 'Notes: 1', headers: ['no-store', false], redirect: [302, '/login', ''], theme: ['Brand', 'Dark One', 'Brand'], staff: [false, false, true], batch: [false, false] });
    } finally { await app.stop(); }
  });
  test('server rendering: a get route that changes something runs only in the browser; a page that goes elsewhere or breaks is left to the browser', async () => {
    const app = await serve(NOTES);
    try {
      const v = visitor(app.base), visit = (await v.page('/visit')).text, away = (await v.page('/away')).text, broken = (await v.page('/broken')).text, none = (await v.page('/no/such')).text;
      return same([visit.includes('Visits: 0'), dataOf(visit).answers, [away, broken].map((t) => [dataOf(t).html, t.includes('<div id="app"></div>')]), dataOf(none).html], [true, [], [[false, true], [false, true]], true]);
    } finally { await app.stop(); }
  });
  test('server rendering: `serverRender "off"` and a build without the frontend program send the empty page', async () => {
    const off = await serve({ ...NOTES, 'app.clb': 'app Notes\n  serverRender "off"\n' });
    try { const t = (await visitor(off.base).page('/')).text; return same([t.includes('<div id="app"></div>'), dataOf(t)], [true, null]); } finally { await off.stop(); }
  });
  test('server rendering: the calls a page makes count toward rateLimit', async () => {
    const app = await serve({ ...NOTES, 'app.clb': 'app Notes\n  rateLimit "3 per minute"\n' });
    try {
      const v = visitor(app.base), got = [];
      for (let i = 0; i < 5; i++) got.push(dataOf((await v.page('/')).text).answers.length);
      return same([got, (await v.get('/api/notes')).status], [[1, 1, 1, 0, 0], 429]);
    } finally { await app.stop(); }
  });
  test('server rendering: text, attributes and the sent data are escaped', async () => {
    const evil = '</script><script>alert(1)</script>"\'<img src=x onerror=alert(1)>&amp;';
    const app = await serve({ 'app.clb': 'app A\n', 'models/t.clb': 'model T\n  a: text\n', 'data/t.clb': 'store Ts holds T\n',
      'services/s.clb': 'service S\n  uses Ts\n  action add(a: text) -> T\n    return Ts.add(T(a: a))\n  action all() -> list of T\n    return Ts.all()\n',
      'api/a.clb': 'api TApi at "/api/t"\n  uses S\n  post add at "/" with a: text\n    return S.add(a)\n  get all at "/"\n    return S.all()\n',
      'ui/pages/p.clb': 'page P at "/"\n  uses TApi\n  title "T {first}"\n  state ts = []\n  state first = ""\n  when loaded\n    ts = TApi.all()\n    first = ts.first.a\n  view\n    input first, placeholder "{first}"\n    input first, multiline\n    for t in ts\n      text t.a\n      link "x", to "{t.a}"\n' });
    try {
      const v = visitor(app.base); await v.post('/api/t', { a: evil });
      const t = (await v.page('/')).text, root = parseHtml(/<div id="app">(.*)<\/div>\s*<script/s.exec(t)[1]);
      return same([(t.match(/<script/g) || []).length, /<img/.test(t), dataOf(t).answers[0][2][0].a === evil, root.all('input')[0].value === evil, root.all('textarea')[0].value === evil, root.textContent.includes(evil)], [2, false, true, true, true, true]);
    } finally { await app.stop(); }
  });
  test('server rendering: no javascript: address and no event attribute reaches the page', () => {
    const urls = ['javascript:alert(1)', ' JavaScript:alert(1)', 'java\nscript:alert(1)', '\u0001javascript:alert(1)', 'java\tscript\n:alert(1)'];
    const html = toHtml([...urls.map((href) => h('a', { href, onclick: () => {} }, ['x'])), h('a', { href: '/fine?a=1&b=2' }, ['ok'])]);
    return same(html, `${'<a href="#">x</a>'.repeat(5)}<a href="/fine?a=1&amp;b=2">ok</a>`);
  });
  const LIST = 'api A at "/api/a"\n  get all at "/"\n    return ["one", "two"]\n  post hit at "/hit"\n    return 1\n\npage P at "/"\n  uses A\n  state items = []\n  state loads = 0\n  state draft = ""\n  state ticked = false\n  state pick = "b"\n  state long = "a\\nb"\n  action more()\n    items = items.concat(["three"])\n  when loaded\n    loads = loads + 1\n    items = A.all()\n  view\n    text "Loads: {loads} draft: {draft} {ticked} {pick}"\n    input draft\n    checkbox ticked\n    select pick, options ["a", "b", "c"]\n    input long, multiline\n    if items.count is 0\n      text "Nothing yet"\n    for i in items\n      text i\n    button "More", on click more\n';
  const api = (u) => (u === '/api/a' ? { status: 200, body: ['one', 'two'] } : { status: 200, body: 1 });
  test('hydration: the browser keeps every element, loads once, asks for nothing twice and never shows the empty state', async () => {
    const t = await takeOver(LIST, { api });
    const kept = t.before.length > 8 && t.before.every((el, i) => el === t.after[i]) && t.before.length === t.after.length;
    const first = [kept, t.asked, t.seen[0].includes('Nothing yet'), t.root.textContent.includes('Loads: 1'), t.root.all('select')[0].value, t.root.all('textarea')[0].value];
    t.root.all('button').find((b) => b.textContent === 'More').onclick({ preventDefault() {} }); await t.fe.settle();
    return same([...first, t.root.textContent.includes('three'), t.root.all('input')[0] === t.before.find((e) => e.tagName === 'INPUT')], [true, [], false, true, 'b', 'a\nb', true, true]);
  });
  test('hydration: what was typed, ticked or chosen before the scripts ran is kept and reaches the state', async () => {
    const t = await takeOver(LIST, { api, change: (root) => { root.all('input')[0].value = 'typed early'; root.all('input').find((i) => i.type === 'checkbox').checked = true; root.all('select')[0].value = 'c'; } });
    return same([/Loads: 1 draft: typed early true c/.test(t.root.textContent), t.root.all('input')[0].value, t.root.all('select')[0].value], [true, 'typed early', 'c']);
  });
  test('hydration: a page that draws differently in the browser is put right, not doubled', async () => {
    let n = 0;
    const t = await takeOver(LIST, { api, change: (root) => { const m = root.all('main')[0]; m.insertBefore(m.all('button')[0], m.firstChild); n = m.childNodes.length; } });
    return same([t.root.textContent.match(/More/g).length, t.root.textContent.match(/one/g).length, t.root.all('main')[0].childNodes.length === n], [1, 1, true]);
  });
  test('hydration: a call the server left out is made by the browser', async () => {
    const t = await takeOver(LIST, { api: (u, m) => (m ? { status: 200, body: ['late'] } : null) });
    return same([t.asked, t.page.html.includes('Nothing yet'), t.root.textContent.includes('late')], [['GET /api/a'], true, true]);
  });
  test('live updates: a change between drawing and connecting is not missed', async () => {
    const { connect } = await import('node:net');
    const app = await serve(NOTES);
    // Answers what the server sends in the first 300 ms after connecting with ?at=.
    const hear = (at) => new Promise((resolve) => { const s = connect(app.srv.port, '127.0.0.1', () => s.write(`GET /_cluub/live?at=${encodeURIComponent(at)} HTTP/1.1\r\nHost: 127.0.0.1:${app.srv.port}\r\nOrigin: ${app.base}\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n\r\n`)); let t = ''; s.on('data', (d) => { t += d.toString('latin1'); }); setTimeout(() => { s.destroy(); resolve([t.includes('101'), t.includes('"changed":"*"')]); }, 300); });
    try {
      const v = visitor(app.base); await v.post('/api/notes/login', { name: 'a', role: 'user' });
      const at = dataOf((await v.page('/')).text).at, quiet = await hear(at);
      await v.post('/api/notes', { body: 'new' });
      return same([quiet, await hear(at), await hear('other-worker.0')], [[true, false], [true, true], [true, true]]);
    } finally { await app.stop(); }
  });
}

// ---------- pages without JavaScript ----------
function stillTests(test, same) {
  const KIT = 'layout Main\n  view\n    link "Home", to "/"\n    slot\n\nlayout Busy\n  view\n    Counter\n    slot\n\ncomponent Plain\n  takes name: text\n  view\n    text name\n\ncomponent Counter\n  state n = 0\n  view\n    text "{n}"\n\ncomponent Holder\n  view\n    Counter\n\ncomponent Row\n  takes pick: action\n  view\n    text "r"\n\n';
  const still = (body, more = '') => /still:true/.test(build(`${KIT}page P at "/"\n${body}${more}`).client.split('name:"P"')[1].split('create($)')[0]);
  test('static pages: a page counts as static only when nothing on it, around it or inside it needs a script', () => {
    const view = (l) => `  view\n    ${l}\n`;
    const yes = [view('text "a"'), `  layout Main\n${view('Plain name: "x"')}`, view('for i in [1, 2]\n      if i > 1\n        link "{i}", to "/{i}"'), view('image "/a.png", alt "a"')];
    const no = [`  state n = 1\n${view('text "{n}"')}`, `  layout Busy\n${view('text "a"')}`, view('Holder'), view('Counter'), view('for i in [1, 2]\n      if i > 1\n        button "b"\n          on click\n            go to "/"'), view('if hasAiKey()\n      text "a"'), view('aikey'), view('tabs\n      tab "a"\n        text "b"'), `  when loaded\n    go to "/x"\n${view('text "a"')}`, view('box\n      text "a"\n      on click\n        go to "/"')];
    return same([yes.map((x) => still(x)), no.map((x) => still(x))], [yes.map(() => true), no.map(() => false)]);
  });
  test('static pages: sent without scripts or data; other pages, also inside a busy outer page, keep theirs', async () => {
    const app = await serve({ 'app.clb': 'app A\n', 'ui/pages/p.clb': 'page About at "/about"\n  title "About us"\n  view\n    heading "About"\n    link "Home", to "/"\n\npage Home at "/"\n  state n = 1\n  view\n    button "n {n}"\n      on click\n        n = n + 1\n    slot\n\npage Quiet at "/quiet" inside Home\n  view\n    text "inside"\n\npage Members at "/members" for signed in\n  view\n    text "for members only"\n' });
    try {
      const v = visitor(app.base), get = async (p) => (await v.page(p)).text, scripts = (t) => [/<script|modulepreload/.test(t), /cluub-data/.test(t)];
      const about = await get('/about'), members = await get('/members');
      const runtime = await Promise.all(['base.js', 'client.js', 'core.js', 'ai.js'].map(async (f) => (await v.get(`/_cluub/runtime/${f}`)).status === 200 && !(await v.get(`/_cluub/runtime/${f}`)).text.startsWith('<!doctype')));
      return same([scripts(about), about.includes('<h1>About</h1>'), about.includes('<title>About us</title>'), scripts(await get('/')), scripts(await get('/quiet')), scripts(members), members.includes('for members only'), runtime], [[false, false], true, true, [true, true], [true, true], [true, true], false, [true, true, false, false]]);
    } finally { await app.stop(); }
  });
}
