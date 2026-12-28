// Tests for the speed features: automatic caching, preloading, server rendering, hydration, static pages.
import http from 'node:http';
import net from 'node:net';
import { PgClient, PgPool, PgStore } from '../runtime/postgres.js';
import { MyClient, MyStore } from '../runtime/mysql.js';
import { MongoClient } from '../runtime/mongo.js';
import zlib from 'node:zlib';
import { shrinkJs, shrinkCss } from '../cli/shrink.js';
import { createObserver } from '../runtime/observe.js';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { compile, formatAll } from '../compiler/index.js';
import { createBackendR, instantiate, createBackend, createKeeper, MemoryStore, Rows, listInApp, useNumbers, Transaction, runInContext } from '../runtime/core.js';
import { numberServices } from '../compiler/numbers.js';
import { startServer } from '../runtime/node.js';
import { createFrontend, makeR, h, patchChildren } from '../runtime/client.js';
import { renderPage, serverSide, toHtml } from '../runtime/render.js';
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
async function serve(files, { env = {}, edit = null, ...opts } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cluub-speed-'));
  for (const [f, text] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), text); }
  fs.writeFileSync(path.join(dir, '.env'), Object.entries({ CLUUB_SECRET: 's'.repeat(40), ...env }).map(([k, v]) => `${k}=${v}`).join('\n'));
  await new Promise((resolve, reject) => execFile(process.execPath, [CLI, 'build'], { cwd: dir }, (e, out, err) => (e ? reject(new Error(out + err)) : resolve())));
  if (edit) for (const f of ['server.mjs', 'server.js']) fs.writeFileSync(path.join(dir, 'dist', f), edit(fs.readFileSync(path.join(dir, 'dist', f), 'utf8')));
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
  listTests(test, same);
  storeTests(test, same);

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
  test('caching: models that hold each other are followed all the way (one has `now()` as a default)', () => {
    const { prog } = backendOf('model A\n  b: B?\n  at: date = now()\n\nmodel B\n  a: A\n\nmodel Note\n  t: text\n\nstore Notes holds Note\n\nservice S\n  uses Notes\n  action one() -> any\n    let n = Notes.all().count\n    return A(b: nothing)\n  action two() -> any\n    let n = Notes.all().count\n    return B(a: {})\n');
    return same(prog.services.S.cached || null, null);
  });
  // Every action of src twice: as JavaScript, and with the ones that only calculate as WebAssembly.
  const both = (src) => {
    const r = compile({ 'services/s.clb': src });
    if (!r.ok) throw new Error(r.diagnostics.map((d) => d.message).join('\n'));
    const make = () => instantiate(r.server, createBackendR({ env: {} })).services, js = make(), fast = make(), numbers = numberServices(r.decls);
    useNumbers(fast, numbers);
    return { actions: numbers.S?.actions || {}, js: new js.S({}), fast: new fast.S({}) };
  };
  test('actions that only calculate: WebAssembly gives the same results as JavaScript, to the last bit', () => {
    let seed = 11; const rnd = (n) => (seed = (seed * 48271) % 2147483647) % n, pick = (l) => l[rnd(l.length)];
    const num = (vars, d) => (d <= 0 || !rnd(4) ? pick([...vars, ...vars, '0', '1', '2', '3', '7', '0.5', '1000003']) : !rnd(6) ? `(-${num(vars, d - 1)})` : !rnd(6) ? `other(${num(vars, d - 1)}, ${num(vars, d - 1)})` : `(${num(vars, d - 1)} ${pick(['+', '-', '*', '/', '%', '%'])} ${num(vars, d - 1)})`);
    const yes = (vars, d) => (d <= 0 || rnd(3) ? `${num(vars, d - 1)} ${pick(['<', '>', '<=', '>=', 'is', 'is not'])} ${num(vars, d - 1)}` : !rnd(3) ? `not (${yes(vars, d - 1)})` : `(${yes(vars, d - 1)}) ${pick(['and', 'or'])} (${yes(vars, d - 1)})`);
    const inputs = [0, -0, 1, -1, 2, 3, 7.5, -7.5, 1e9, 2147483647, 2147483648, -2147483648, 4294967297, 9007199254740991, 1e300, 5e-324, NaN, Infinity, -Infinity], wrong = []; let runs = 0;
    for (let i = 0; i < 60; i++) {
      const src = `service S\n  action other(a: number, b: number) -> number\n    if a > b\n      return a - b\n    else\n      return b % 5\n  action calc(a: number, b: number) -> number\n    let n = 0\n    let s = ${num(['a', 'b'], 3)}\n    let odd = ${yes(['a', 'b', 's'], 1)}\n    while n < ${1 + rnd(5)} and (${pick(['yes', 'not odd or n < 2', yes(['s', 'n'], 1)])})\n      let w = n * ${1 + rnd(9)} - 3\n      w = w ${pick(['+', '-', '*', '%'])} (${num(['n', 'w'], 2)})\n      let t = ${num(['a', 'b', 's', 'n', 'w'], 3)} + ${num(['n', 'w'], 1)} % ${num(['n', 'w'], 1)}\n      if ${yes(['a', 't', 's'], 2)}\n        s = ${num(['s', 't', 'b'], 2)}\n        odd = ${yes(['s', 't'], 1)}\n      else if odd\n        let t2 = s\n        s = t2 + n\n      n = n + 1\n    return s\n  action test(a: number, b: number) -> bool\n    while a > 1000\n      a = a / 1000\n      if a is a + 1\n        return no\n    return ${yes(['a', 'b'], 2)}\n`;
      let p; try { p = both(src); } catch (e) { return `${e.message}\n${src}`; }
      if (Object.keys(p.actions).join() !== 'calc,test') return `not both: ${Object.keys(p.actions)}\n${src}`;
      for (const name of ['calc', 'test']) for (let k = 0; k < 60; k++) { const a = pick(inputs), b = pick(inputs), x = p.js[`${name}$now`](a, b), y = p.fast[`${name}$now`](a, b); runs++; if (!Object.is(x, y)) wrong.push([name, String(a), String(b), String(x), String(y), src]); }
    }
    return wrong.length ? `${wrong.length} of ${runs}: ${wrong[0].join('\n')}` : true;
  });
  test('actions that only calculate: which ones count, calls with other values, and deep calls', async () => {
    const p = both('service S\n  action fib(n: number) -> number\n    if n < 2\n      return n\n    return fib(n - 1) + fib(n: n - 2)\n  action even(n: number) -> bool\n    if n is 0\n      return yes\n    return odd(n - 1)\n  action odd(n: number) -> bool\n    if n is 0\n      return no\n    return even(n - 1)\n'
      + '  action small(n: number) -> number\n    return n + 1\n  action words(n: number) -> number\n    let t = ""\n    while t.count < n\n      t = t + "x"\n    return t.count\n  action viaWords(n: number) -> number\n    while n > 10\n      n = n - words(3)\n    return n\n  action fails(n: number) -> number\n    while n > 10\n      n = n - 1\n    if n is 10\n      fail "ten"\n    return n\n  action maybe(n: number, by: number = 2) -> number\n    while n > 10\n      n = n - by\n    return n\n');
    let deep; try { p.fast.fib$now(1e9); deep = 'came back'; } catch (e) { deep = e instanceof RangeError; }
    const odd = [null, '7', [3]].map((v) => [p.js.fib$now(v), p.fast.fib$now(v)]).every(([a, b]) => Object.is(a, b));
    const app = await serve({ 'app.clb': 'app N\n', 'services/s.clb': 'service S\n  action fib(n: number) -> number\n    if n < 2\n      return n\n    return fib(n - 1) + fib(n - 2)\n', 'api/a.clb': 'api A at "/api"\n  uses S\n  get fib at "/fib" with n: number\n    return S.fib(n)\n' });
    try {
      const built = fs.readFileSync(path.join(app.dir, 'dist', 'server.mjs'), 'utf8');
      return same([Object.keys(p.actions), p.fast.fib$now(20), p.fast.even$now(7), await p.fast.fib(10), deep, odd, built.includes('export const numbers'), await (await fetch(`${app.base}/api/fib?n=22`)).json()], [['fib', 'even', 'odd'], 6765, false, 55, true, true, true, 17711]);
    } finally { await app.stop(); }
  });
  test('action calls: an action that never waits is called directly; one that waits, or calls one that does, is awaited', async () => {
    const src = `model Item
  n: number

store Items holds Item

service Maths
  action fib(n: number) -> number
    if n < 2
      return n
    return fib(n - 1) + fib(n - 2)
  action even(n: number) -> bool
    return n is 0 or odd(n - 1)
  action odd(n: number) -> bool
    return n is not 0 and even(n - 1)
  action half(n: number, by: number = 2) -> number
    require n > 0, "n must be positive"
    return n / by
  action nap(n: number) -> number
    sleep(1)
    return n

service Shop
  uses Items, Maths
  action total(n: number) -> number
    return Maths.half(n: n) + Maths.fib(10) + Items.all().count
  action viaNap() -> number
    return deeper() + 1
  action deeper() -> number
    return Maths.nap(1)
  action caught() -> text
    try
      let x = Maths.half(0)
    catch err
      return err.message
    return "no error"

api ShopApi at "/shop"
  uses Shop, Maths
  get total at "/total"
    return Shop.total(8)
  get even at "/even"
    return Maths.even(10)
  get nap at "/nap"
    return Shop.viaNap()
  get caught at "/caught"
    return Shop.caught()
  get bad at "/bad"
    return Maths.half(0)
`;
    const { prog, backend } = backendOf(src), direct = (s) => Object.getOwnPropertyNames(prog.services[s].prototype).filter((n) => n.endsWith('$now')).sort();
    const got = [];
    for (const p of ['total', 'even', 'nap', 'caught', 'bad']) { const a = await backend.dispatch('GET', `/shop/${p}`, null, {}); got.push(a.status === 200 ? a.body : [a.status, a.body.error.message]); }
    const outside = backend.get('Maths').fib(5); // jobs, tests and AI tools still get a promise
    return same([direct('Maths'), direct('Shop'), got, outside instanceof Promise, await outside],
      [['even$now', 'fib$now', 'half$now', 'odd$now'], ['caught$now'], [59, true, 2, 'n must be positive', [400, 'n must be positive']], true, 5]);
  });
  test('action calls: with npm packages, only actions without parameters are called directly (others may be handed a promise)', () => {
    const src = 'client Lib\n  import slug from npm "slug"\n  extern slug(x: text) -> any\n\nservice S\n  uses Lib\n  action name(x: any) -> any\n    return x.name\n  action twice(n: number) -> number\n    return n * 2\n  action two() -> number\n    return 2\n  action go() -> any\n    return name(Lib.slug("a"))\n';
    const code = build(src).server;
    const typed = build(src.replace('-> any\n\nservice', '-> text\n\nservice')).server; // checked on its way in, so never a promise
    return same([/ (name|twice)\$now\(/.test(code), / two\$now\(/.test(code), code.includes('(await this.name('), / twice\$now\(/.test(typed)], [false, true, true, true]);
  });
  test('action calls: an action that calls itself and others can still go very deep', async () => {
    const { prog, backend } = backendOf('service S\n  action one() -> number\n    return 1\n  action sum(n: number) -> number\n    if n is 0\n      return 0\n    let d = one()\n    return d + sum(n - 1)\n  action a(n: number) -> number\n    return n + b(n)\n  action b(n: number) -> number\n    if n is 0\n      return one()\n    return a(n - 1)\n');
    const names = Object.getOwnPropertyNames(prog.services.S.prototype).filter((n) => n.endsWith('$now'));
    return same([names, await backend.get('S').sum(20000), await backend.get('S').a(3)], [['one$now'], 20000, 7]);
  });
  test('page requests: the page is kept for a second, a new build is seen, a strange address is still answered, and a trace is continued', async () => {
    const app = await serve({ 'app.clb': 'app A\n', 'ui/pages/p.clb': 'page P at "/"\n  view\n    text "hi"\n', 'ui/pages/q.clb': 'page Q at "/q/{id}"\n  view\n    text "q {id}"\n' });
    const lines = [], obs = createObserver({ env: { CLUUB_LOG: 'json' }, write: (l) => lines.push(JSON.parse(l)) }), id = 'a'.repeat(32);
    for (const headers of [{ traceparent: `00-${id}-${'b'.repeat(16)}-01` }, {}, {}]) { const t = obs.start(headers); obs.finish(t, { method: 'GET', route: 'page', status: 200 }); lines.at(-1).same = obs.traceparent(t) === `00-${lines.at(-1).trace_id}-${lines.at(-1).span_id}-01`; }
    try {
      const get = async (p) => { const r = await fetch(app.base + p); return [r.status, /<p>([^<]*)/.exec(await r.text())?.[1]]; };
      const got = [await get('/'), await get('/q/1'), await get('/q/2'), (await get(`/q/${'x'.repeat(2000)}`))[0], (await get('/a%00b'))[0], (await get('/none.png'))[0]];
      const index = path.join(app.dir, 'dist', 'public', 'index.html');
      fs.writeFileSync(index, fs.readFileSync(index, 'utf8').replace('</head>', '<meta name="new"></head>'));
      await new Promise((r) => setTimeout(r, 1050));
      got.push((await (await fetch(app.base)).text()).includes('name="new"'));
      return same([got, lines.map((l) => l.same && /^[0-9a-f]{32}$/.test(l.trace_id)), lines[0].trace_id === id, new Set(lines.map((l) => l.trace_id)).size, new Set(lines.map((l) => l.span_id)).size],
        [[[200, 'hi'], [200, 'q 1'], [200, 'q 2'], 200, 200, 404, true], [true, true, true], true, 3, 3]);
    } finally { await app.stop(); }
  });
  test('defaults of parameters and properties may use built-in functions', async () => {
    const { backend } = backendOf('service S\n  action a(d: any = round(1.6)) -> any\n    return d\n\napi SApi at "/api/s"\n  uses S\n  get b at "/b" with d: any = round(2.6)\n    return d\n  get a at "/a"\n    return S.a()\n');
    const r = [];
    for (const u of ['/api/s/a', '/api/s/b']) r.push((await backend.dispatch('GET', u, null, {})).body);
    const view = 'component C\n  takes x: number = round(3.4)\n  view\n    text "x{x}"\n\npage P at "/"\n  view\n    C\n';
    const page = await renderPage(instantiate(build(view).client, makeR({ h })), { path: '/', ask: async () => null, limit: PATIENT });
    const still = (d) => /still:true/.test(build(view.replace('number = round(3.4)', d)).client);
    return same([r, page.html.includes('x3'), still('number = round(3.4)'), still('bool = hasAiKey()')], [[2, 3], true, true, false]);
  });
  test('inputs in a loop work whatever the loop variable is called', async () => {
    for (const v of ['e', 'v', 'f', 'o']) {
      const src = `page P at "/"\n  state rows = [{on: false, t: "a", d: "x"}]\n  view\n    for ${v} in rows\n      checkbox ${v}.on\n      input ${v}.t\n      select ${v}.d, options ["x", "y"]\n      text "{${v}.on} {${v}.t} {${v}.d}"\n`;
      const root = parseHtml(''), fe = createFrontend(instantiate(build(src).client, makeR({ h })), { root, doc: testDocument(), request: async () => ({ status: 200, body: null }), onNavigate: () => {} });
      fe.start('/'); await fe.settle();
      const box = root.all('input').find((i) => i.type === 'checkbox'); box.checked = true; box.onchange({ target: box }); await fe.settle();
      root.all('select')[0].onchange({ target: { value: 'y' } }); await fe.settle();
      root.all('input').filter((i) => i.type !== 'checkbox').pop().oninput({ target: { value: 'typed' } }); await fe.settle();
      if (!root.textContent.includes('true typed y')) return `for ${v}: ${root.textContent}`;
    }
    return true;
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
  'ui/themes/brand.clb': 'theme Brand\n  primary "#123456"\n',
  'ui/themes/dark.clb': 'theme Dark\n  primary "#654321"\n',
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

// All cases start at once, so on a slow machine a page can wait over a second for its turn: more than the server's own limit.
const PATIENT = 30000;

// Draws src's page on "the server", then lets the browser code take the page over in the test document.
// change(root) plays the visitor before the scripts run. api(url) answers the calls of both sides.
async function takeOver(src, { api = () => null, change = () => {}, path: at = '/' } = {}) {
  const r = build(src), prog = () => instantiate(r.client, makeR({ h })), asked = [];
  const page = await renderPage(prog(), { path: at, ask: async (u) => api(u), limit: PATIENT });
  const root = parseHtml(page.html || ''), before = root.all('*'), doc = testDocument();
  change(root);
  const seen = [];
  const fe = createFrontend(prog(), { root, doc, preloaded: { html: !!page.html, answers: page.answers }, onNavigate: () => {}, request: async (m, u) => { asked.push(`${m} ${u}`); return { status: 200, body: null, ...api(u, m) }; } });
  fe.start(at);
  seen.push(root.textContent);
  await fe.settle();
  return { page, root, before, after: root.all('*'), fe, asked, seen };
}

const shape = (n) => (n.tagName ? `<${n.tagName} ${n.getAttributeNames().filter((k) => n.getAttribute(k) !== '').sort().map((k) => `${k}=${n.getAttribute(k)}`)}>` : n.nodeValue ?? '') + (n.childNodes || []).map(shape).join('') + (n.tagName ? '/' : '');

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
      got.theme = [/<html[^>]*data-theme="([^"]*)"/.exec(home.text)?.[1], /<html[^>]*data-theme="([^"]*)"/.exec((await out.page('/', { headers: { cookie: 'cluub_theme=Dark' } })).text)?.[1], /<html[^>]*data-theme="([^"]*)"/.exec((await out.page('/', { headers: { cookie: 'cluub_theme=%22%3E%3Cscript%3E' } })).text)?.[1]];
      got.staff = []; for (const v of [ann, out, boss]) got.staff.push((await v.page('/staff')).text.includes('the staff secret'));
      const batch = await out.post('/_cluub/batch', { requests: [{ url: '/api/notes' }, { url: '/api/notes/kept' }] });
      got.batch = who(batch.text);
      return same(got, { '/': '10 01 00 10 01 00 10 01 00', '/kept': '10 01 00 10 01 00 10 01 00', '/mine': '10 01 00 10 01 00 10 01 00', shown: true, title: 'Notes: 1', headers: ['no-store', false], redirect: [302, '/login', ''], theme: ['Brand', 'Dark', 'Brand'], staff: [false, false, true], batch: [false, false] });
    } finally { await app.stop(); }
  });
  test('server rendering: a get route that changes something runs only in the browser; a page that goes elsewhere or breaks is left to the browser', async () => {
    const app = await serve(NOTES);
    try {
      const v = visitor(app.base), visit = (await v.page('/visit')).text, away = (await v.page('/away')).text, broken = (await v.page('/broken')).text, none = (await v.page('/no/such')).text;
      return same([visit.includes('Visits: 0'), dataOf(visit).answers, [away, broken].map((t) => [dataOf(t).html, t.includes('<div id="app"></div>')]), dataOf(none).html], [true, [], [[false, true], [false, true]], true]);
    } finally { await app.stop(); }
  });
  test('server rendering: `serverRender "off"` sends the empty page', async () => {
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
  test('server rendering: page code that loops, sleeps or sends visitors around never holds up or outlives a page view', async () => {
    const page = (name, load, extra = '') => `page ${name} at "/${name.toLowerCase()}"\n  uses JApi\n  state ok = false\n  state n = 0\n${extra}  when loaded\n${load}  view\n    text "waiting {ok} {n}"\n\n`;
    const app = await serve({ 'app.clb': 'app A\n', 'models/j.clb': 'model J\n  a: text\n', 'data/j.clb': 'store Js holds J\n', 'services/s.clb': 'service S\n  uses Js\n  action any() -> bool\n    return Js.all().count > 0\n', 'api/j.clb': 'api JApi at "/api/j"\n  uses S\n  get ready at "/"\n    return S.any()\n',
      'ui/pages/p.clb': page('Poll', '    while not ok\n      ok = JApi.ready()\n') + page('X', '    go to "/y"\n') + page('Y', '    go to "/x"\n') + page('X2', '    ok = JApi.ready()\n    go to "/y2"\n') + page('Y2', '    ok = JApi.ready()\n    go to "/x2"\n')
        + page('Spin', '    while true\n      n = n + 1\n') + page('Spin2', '    while true\n      count()\n', '  action count()\n    n = n + 1\n') + page('Clock', '    while true\n      sleep(20)\n      n = n + 1\n') });
    try {
      const v = visitor(app.base), slow = [], html = {};
      for (const p of ['/poll', '/x', '/x2', '/spin', '/spin2', '/clock', '/x', '/x', '/x2']) {
        const t = performance.now(); const r = v.page(p); const health = await v.get('/health');
        const page = await r; html[p] = dataOf(page.text)?.html;
        if (health.status !== 200 || page.status !== 200 || performance.now() - t > 10000) // the server's limit is 1 s; the rest is for a busy machine
          slow.push([p, health.status, page.status, Math.round(performance.now() - t)]);
      }
      delete html['/poll']; // drawn or not: it depends on whether its 50 calls take longer than 50 ms
      return same([slow, html], [[], { '/x': false, '/x2': false, '/spin': false, '/spin2': false, '/clock': true }]);
    } finally { await app.stop(); }
  });
  test('server rendering: nothing of a page runs on after its answer; its `log` is not written on the server', async () => {
    const r = build('page P at "/"\n  state n = 0\n  when loaded\n    log "private {n}"\n    while true\n      sleep(1)\n      n = n + 1\n      log "again"\n  view\n    text "n{n}"\n');
    const said = [], sleeps = [];
    const R = makeR({ h, ...serverSide({ ...makeR().B, sleep: () => sleeps.push(1) }) }), log = console.log;
    console.log = (...x) => (/private|again/.test(x.join(' ')) && !/✓|✗/.test(x[0]) ? said.push(x) : log(...x)); // other tests print meanwhile
    try { const p = await renderPage(instantiate(r.client, R), { path: '/', ask: async () => null, limit: PATIENT }); await new Promise((f) => setTimeout(f, 30)); return same([p.html.includes('n0'), said, sleeps], [true, [], []]); } finally { console.log = log; }
  });
  test('a built app makes no code from text: pages, api and .clb lines of errors work with that forbidden', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cluub-module-')), CLI = fileURLToPath(new URL('../cli/cluub.js', import.meta.url));
    const files = { 'app.clb': 'app A\n', 'services/s.clb': 'service S\n  action hi() -> text\n    return "hi there"\n  action bad() -> any\n    let x = nothing\n    return x.name.count\n', 'api/a.clb': 'api AApi at "/api/a"\n  uses S\n  get hi at "/hi"\n    return S.hi()\n  get bad at "/bad"\n    return S.bad()\n', 'ui/pages/p.clb': 'page P at "/"\n  uses AApi\n  state t = ""\n  when loaded\n    t = AApi.hi()\n  view\n    text "got {t}"\n' };
    for (const [f, t] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), t); }
    let child = null;
    try {
      await new Promise((r, j) => execFile(process.execPath, [CLI, 'build'], { cwd: dir }, (e, o) => (e ? j(new Error(o)) : r())));
      const { spawn } = await import('node:child_process');
      child = spawn(process.execPath, ['--disallow-code-generation-from-strings', CLI, 'start', '--port', '0'], { cwd: dir, env: { ...process.env, NO_COLOR: '1', CLUUB_SECRET: 'x'.repeat(40) } });
      let out = ''; for (const s of [child.stdout, child.stderr]) s.on('data', (d) => { out += d; });
      const until = async (f) => { for (let i = 0; i < 200; i++) { const v = f(); if (v) return v; await new Promise((r) => setTimeout(r, 25)); } throw new Error(`no answer: ${out}`); };
      const base = `http://127.0.0.1:${(await until(() => /localhost:(\d+)/.exec(out)))[1]}`;
      const page = await (await fetch(`${base}/`)).text(), bad = await fetch(`${base}/api/a/bad`);
      const at = await until(() => /services\/s\.clb:\d+/.exec(out));
      // Bun names the line of the `let` whose fixed value it put in, one line up.
      return same([page.includes('<p>got hi there</p>'), bad.status, at[0], fs.existsSync(path.join(dir, 'dist', 'client.js'))], [true, 500, globalThis.Bun ? 'services/s.clb:5' : 'services/s.clb:6', false]);
    } finally { child?.kill('SIGKILL'); fs.rmSync(dir, { recursive: true, force: true }); }
  });
  test('server rendering: addresses with letters outside English, and HEAD', async () => {
    const app = await serve({ 'app.clb': 'app A\n', 'ui/pages/p.clb': 'page Priv at "/priv" for signed in else go to "/café"\n  view\n    text "private"\n\npage Cafe at "/café"\n  view\n    text "Bienvenue"\n\npage One at "/thé/{name}"\n  view\n    text "Le {name}"\n' });
    try {
      const v = visitor(app.base), go = await v.page('/priv'), head = await v.page('/priv', { method: 'HEAD' }), there = await v.page(go.headers.get('location'));
      return same([go.status, go.headers.get('location'), there.text.includes('Bienvenue'), (await v.page('/th%C3%A9/no%C3%ABl%20x')).text.includes('Le noël x'), head.status, head.headers.get('location'), head.text], [302, '/caf%C3%A9', true, true, 302, '/caf%C3%A9', '']);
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
  test('hydration: values the browser shows in its own way do not count as typed; no handler runs', async () => {
    const t = await takeOver('page P at "/"\n  state due = "2026-01-02T10:00:00.000Z"\n  state name = "two\\nlines"\n  state color = ""\n  state pick = "x"\n  state n = 0\n  action changed()\n    n = n + 1\n  view\n    input due, type "date", on input changed\n    input name, on input changed\n    input color, type "color", on input changed\n    select pick, options ["x", "y", "x"], on change changed\n    text "n{n} [{due}] [{name}] [{color}] [{pick}]"\n', { api });
    return same(t.root.textContent.slice(-60), 'xyxn0 [2026-01-02T10:00:00.000Z] [two\nlines] [] [x]'.slice(-60));
  });
  test('hydration: every box of `fields` typed before the scripts ran is kept', async () => {
    const t = await takeOver('model Signup\n  name: text\n  mail: text\n  ok: bool = no\n\npage P at "/"\n  state draft = {}\n  view\n    fields draft, type Signup\n    text "[{draft.name}] [{draft.mail}] [{draft.ok}]"\n', { api, change: (root) => { const i = root.all('input'); i[0].value = 'Ann'; i[1].value = 'a@b.c'; i[2].checked = true; } });
    return same([/\[Ann\] \[a@b\.c\] \[true\]$/.test(t.root.textContent), t.root.all('input').slice(0, 2).map((i) => i.value)], [true, ['Ann', 'a@b.c']]);
  });
  test('hydration: attributes only the server drew are removed', async () => {
    const t = await takeOver('page P at "/"\n  state n = 0\n  view\n    if n is 0\n      button "Ask"\n', { api, change: (root) => { const b = root.all('button')[0]; for (const k of ['disabled', 'aria-label', 'class']) b.setAttribute(k, 'x'); } });
    return same(t.root.all('button')[0].attrs, { type: 'button' });
  });
  const SLOW = {
    'app.clb': 'app Slow\n',
    'models/m.clb': 'model Account\n  name: text\n  role: text = "user"\n', 'data/d.clb': 'store Accounts holds Account\n',
    'services/s.clb': 'service Slow\n  uses Accounts\n  action wait(ms: number, what: text) -> text\n    sleep(ms)\n    return "{what} <b>"\n  action mine(ms: number) -> text\n    sleep(ms)\n    if user is nothing\n      return "nobody"\n    return "secret of {user.id}"\n  action login(name: text)\n    let a = Accounts.add(Account(name: name))\n    sign in a\n',
    'api/a.clb': 'api SlowApi at "/api"\n  uses Slow\n  get wait at "/wait" with ms: number, what: text\n    return Slow.wait(ms, what)\n  get mine at "/mine" with ms: number\n    return Slow.mine(ms)\n  post login at "/login" with name: text\n    Slow.login(name)\n',
    'ui/pages/p.clb': 'page Home at "/"\n  uses SlowApi\n  state a = "-"\n  state b = "-"\n  state c = "-"\n  state n = 0\n  when loaded\n    a = SlowApi.wait(1, "quick")\n    b = SlowApi.wait(250, "slow")\n    c = SlowApi.wait(200, "after {b}")\n  action add()\n    n = n + 1\n  view\n    heading "Top"\n    text "[{a}] [{b}] [{c}]"\n    button "n{n}", on click add\n\npage Mine at "/mine" for signed in\n  uses SlowApi\n  state a = "-"\n  when loaded\n    a = SlowApi.mine(200)\n  view\n    text "[{a}]"\n\npage Quick at "/quick"\n  uses SlowApi\n  state a = "-"\n  when loaded\n    a = SlowApi.wait(1, "quick")\n  action wipe()\n    a = ""\n  view\n    text "[{a}]"\n    button "x", on click wipe\n',
  };
  test('pages in pieces: the page goes out while its data is on the way, the answers follow, and each visitor gets only their own', async () => {
    // `sleep` stands for a slow database, so these routes may run before the page asks for them.
    const app = await serve(SLOW, { edit: (js) => js.replace(/\{method:"GET", name:"(wait|mine)",/g, '$& safe:true,') });
    try {
      const ann = visitor(app.base); await ann.post('/api/login', { name: 'ann' });
      const read = async (at, cookie = '', method = 'GET') => { const t = performance.now(), r = await fetch(app.base + at, { method, redirect: 'manual', headers: { cookie } }); const parts = []; for await (const c of r.body || []) parts.push([performance.now() - t, Buffer.from(c).toString()]); return { r, parts, text: parts.map((x) => x[1]).join('') }; };
      const home = await read('/'), more = [...home.text.matchAll(/class="cluub-late">(.*?)<\/script>/g)].map((m) => JSON.parse(m[1]));
      const data = JSON.parse(/id="cluub-data">(.*?)<\/script>/.exec(home.text)[1]), quick = await read('/quick'), head = await read('/', '', 'HEAD'), guest = await read('/mine');
      const mine = [await ann.page('/mine'), await visitor(app.base).page('/mine')].map((r) => (r.text.match(/secret of \w+/g) || []).length);
      return same([home.parts[0][1].includes('[quick &lt;b&gt;] [-] [-]'), home.parts[0][1].includes('cluub-late'), home.parts[0][0] < home.parts.at(-1)[0] - 150, data.answers.length, data.late.length, more.map((m) => [m.answers.map((a) => a[2]), m.late.length]), home.text.includes('<b>'), / async /.test(home.text), home.r.headers.get('cache-control'), /unsafe-inline/.test(home.r.headers.get('content-security-policy')),
        quick.text.includes('[quick &lt;b&gt;]'), / async /.test(quick.text), head.text, guest.text.includes('cluub-late'), mine],
      [true, false, true, 1, 1, [[['slow <b>'], 1], [['after slow <b> <b>'], 0], [[], 0]], false, true, 'no-store', false, true, false, '', false, [1, 0]]);
    } finally { await app.stop(); }
  });
  test('pages in pieces: a build that is being written, and two parts that ask for the same thing', async () => {
    const app = await serve(SLOW, { edit: (js) => js.replace(/\{method:"GET", name:"(wait|mine)",/g, '$& safe:true,') });
    try {
      const index = path.join(app.dir, 'dist', 'public', 'index.html'), away = `${index}.away`;
      await (await fetch(`${app.base}/`)).text(); await new Promise((f) => setTimeout(f, 1050)); // the kept page is old now
      const slow = fetch(`${app.base}/`); await new Promise((f) => setTimeout(f, 15)); fs.renameSync(index, away);
      const during = [(await (await slow).text()).includes('cluub-late'), (await fetch(`${app.base}/boot-gone`)).status];
      fs.renameSync(away, index);
      let asks = 0;
      const twice = await renderPage(instantiate(build('page Out at "/o"\n  state a = ""\n  when loaded\n    a = A.x()\n  view\n    text "[{a}]"\n    slot\n\npage In at "/o/i" inside Out\n  state b = ""\n  when loaded\n    b = A.x()\n  view\n    text "[{b}]"\n'.replace(/page (\w+) at ([^\n]+)\n/g, 'page $1 at $2\n  uses A\n') + '\napi A at "/api"\n  get x at "/x"\n    return "v"\n').client, makeR({ h })), { path: '/o/i', ask: async () => { asks++; await new Promise((f) => setTimeout(f, 5)); return { status: 200, body: 'v' }; }, limit: PATIENT });
      return same([during, (await fetch(`${app.base}/`)).status, asks, twice.answers.length], [[true, 200], 200, 1, 2]);
    } finally { await app.stop(); }
  });
  test('pages in pieces: what was typed stays, in the same box, when late data draws rows above it', async () => {
    const got = [];
    for (const rows of ['    for i in items\n      text i\n', '    for i in items\n      input i, placeholder "row"\n', '    if items.count > 0\n      text "have items"\n']) for (const first of ['answers', 'scripts']) {
      const r = build(`api A at "/api"\n  get all at "/items"\n    return ["one", "two"]\npage P at "/"\n  uses A\n  state items = []\n  state draft = ""\n  state loads = 0\n  when loaded\n    loads = loads + 1\n    items = A.all()\n  view\n${rows}    input draft, placeholder "draft"\n    text "[{draft}] {loads} {items.count}"\n`);
      const prog = () => instantiate(r.client, makeR({ h })), blocks = [], asked = []; let page, use;
      await renderPage(prog(), { path: '/', earlyAfter: 5, ask: async () => { await new Promise((f) => setTimeout(f, 60)); return { status: 200, body: ['one', 'two'] }; }, early: (p) => { page = p; }, more: (m) => blocks.push(m) });
      const root = parseHtml(page.html), box = root.all('input').at(-1), give = () => { for (const m of [...blocks, null]) use(m); }; box.value = 'typed early';
      const fe = createFrontend(prog(), { root, doc: testDocument(), onNavigate: () => {}, request: async (m, u) => { asked.push(u); return { status: 200, body: [] }; }, preloaded: { html: true, answers: page.answers, late: page.waiting, more: (f) => { use = f; if (first === 'answers') give(); } } });
      fe.start('/'); await fe.settle(); await new Promise((f) => setTimeout(f, 5)); if (first === 'scripts') { give(); await fe.settle(); }
      got.push([root.all('input').at(-1) === box, box.value, root.textContent.includes('[typed early] 1 2'), asked.length].join());
    }
    return same(got, Array(6).fill('true,typed early,true,0'));
  });
  test('updates: whatever comes, goes or moves, the page ends up as if it were drawn anew', () => {
    let seed = 5; const rnd = (n) => (seed = (seed * 48271) % 2147483647) % n;
    const tree = (d) => Array.from({ length: rnd(6) }, () => (rnd(3) ? h(['p', 'div', 'span'][rnd(3)], rnd(2) ? { class: `c${rnd(3)}` } : {}, d ? tree(d - 1) : [`t${rnd(4)}`]) : h('input', { type: 'text', placeholder: `p${rnd(3)}` }, [])));
    const show = (nodes) => { const root = parseHtml(''); patchChildren(testDocument(), root, [], nodes); return root; };
    for (let i = 0; i < 1500; i++) { const a = tree(2), b = tree(2), root = show(a); patchChildren(testDocument(), root, a, b); if (shape(root) !== shape(show(b))) return `${JSON.stringify(a)}\n${JSON.stringify(b)}\n${shape(root)}`; }
    return true;
  });
  test('themes: a name this app does not have (a cookie of another app on the host) is not used', async () => {
    const app = await serve({ 'app.clb': 'app A\n  theme "Brand"\n', 'ui/themes/b.clb': 'theme Brand\n  primary "#123456"\n', 'ui/themes/d.clb': 'theme Dark\n  primary "#654321"\n', 'ui/pages/p.clb': 'page P at "/"\n  view\n    text "{currentTheme}"\n' });
    try {
      const v = visitor(app.base), got = [];
      for (const t of ['Night', 'Dark']) { const r = await v.page('/', { headers: { cookie: `cluub_theme=${t}` } }); got.push([/data-theme="(\w+)"/.exec(r.text)?.[1], r.text.includes(`<p>${t === 'Dark' ? 'Dark' : 'Brand'}</p>`), r.headers.get('cache-control')]); }
      return same(got, [['Brand', true, 'no-store'], ['Dark', true, 'no-store']]);
    } finally { await app.stop(); }
  });
  test('static pages: visited as pages of their own, so Back works after a reload; not when the browser draws everything', async () => {
    const src = 'page Home at "/"\n  state n = 0\n  action off()\n    go to "/other"\n  view\n    text "{n}"\n    link "Other", to "/other"\n    link "Busy", to "/busy"\n    button "off", on click off\n\npage Other at "/other"\n  view\n    text "other"\n\npage Busy at "/busy"\n  state n = 0\n  view\n    text "busy{n}"\n';
    const visit = async (preloaded) => {
      const left = [], root = parseHtml('');
      const fe = createFrontend(instantiate(build(src).client, makeR({ h })), { root, doc: testDocument(), request: async () => ({ status: 200, body: null }), onNavigate: () => {}, preloaded, leave: (to, replace) => left.push([to, replace]) });
      fe.start('/'); await fe.settle();
      root.all('a')[0].onclick({ preventDefault() {} }); await fe.settle();
      if (left.length) { press(root, 'off'); await fe.settle(); root.all('a')[1].onclick({ preventDefault() {} }); await fe.settle(); }
      return [left, root.textContent];
    };
    return same([await visit({ html: false, answers: [] }), await visit(null)], [[[['/other', false], ['/other', false]], 'busy0'], [[], 'other']]);
  });
  test('browser files: kept for good under the address of this build, compressed, and never kept for another build', async () => {
    const app = await serve(NOTES);
    try {
      const raw = (p, headers = {}, method = 'GET') => new Promise((resolve, reject) => { const q = http.request(app.base + p, { method, headers }, (r) => { const b = []; r.on('data', (d) => b.push(d)); r.on('end', () => resolve({ status: r.statusCode, h: r.headers, body: Buffer.concat(b) })); }); q.on('error', reject); q.end(); });
      const html = (await raw('/')).body.toString(), base = /"(\/_cluub\/v-\w{12})\/boot\.js"/.exec(html)[1], file = `${base}/runtime/client.js`;
      const plain = await raw(file), br = await raw(file, { 'accept-encoding': 'gzip, br' }), gz = await raw(file, { 'accept-encoding': 'gzip, br;q=0' }), head = await raw(file, { 'accept-encoding': 'br' }, 'HEAD');
      const other = await raw(file.replace(/v-\w+/, 'v-000000000000')), old = await raw('/_cluub/runtime/client.js');
      const got = [html.includes('"/_cluub/runtime'), [plain, br, gz, head].map((r) => [r.status, r.h['content-encoding'] || '', r.h['cache-control'].includes('immutable'), r.h.vary, Number(r.h['content-length']) === r.body.length]),
        zlib.brotliDecompressSync(br.body).equals(plain.body) && zlib.gunzipSync(gz.body).equals(plain.body), br.body.length < plain.body.length / 3,
        [other, old].map((r) => [r.status, r.h['cache-control'], r.body.equals(plain.body)]), (await raw(file, { 'if-none-match': plain.h.etag })).status, (await raw(`${base}/../../../server.js`)).status, (await raw(`${base}/gone.js`)).status, plain.body.includes('// ')];
      // A new build in the same place: the old address is not kept any more.
      const index = path.join(app.dir, 'dist', 'public', 'index.html'); fs.writeFileSync(index, fs.readFileSync(index, 'utf8').replaceAll(base, '/_cluub/v-newnewnewnew')); fs.utimesSync(index, new Date(), new Date(Date.now() + 5000));
      got.push((await raw(file)).h['cache-control']);
      const v = 'accept-encoding';
      return same(got, [false, [[200, '', true, v, true], [200, 'br', true, v, true], [200, 'gzip', true, v, true], [200, 'br', true, v, false]], true, true, [[200, 'no-cache', true], [200, 'no-cache', true]], 304, 404, 404, false, 'no-cache']);
    } finally { await app.stop(); }
  });
  test('requests: every answer says its length, and log lines are printed even when the server ends at once', async () => {
    const app = await serve(NOTES);
    try {
      const lengths = [];
      for (const p of ['/', '/api/notes', '/_cluub/me', '/nowhere/at/all']) { const r = await fetch(app.base + p); lengths.push([r.headers.get('transfer-encoding'), Number(r.headers.get('content-length')) === (await r.arrayBuffer()).byteLength]); }
      const code = `const { startServer } = await import(${JSON.stringify(new URL('../runtime/node.js', import.meta.url).href)}); const s = await startServer({ root: ${JSON.stringify(app.dir)}, dist: ${JSON.stringify(path.join(app.dir, 'dist'))}, port: 0 }); for (let i = 0; i < 3; i++) await (await fetch('http://127.0.0.1:' + s.port + '/_cluub/me?' + i)).text(); process.exit(0);`;
      const file = path.join(app.dir, 'ask.mjs'); fs.writeFileSync(file, code);
      const out = await new Promise((resolve, reject) => execFile(process.execPath, [file], { cwd: app.dir }, (e, o, err) => (e ? reject(new Error(o + err)) : resolve(o))));
      return same([lengths, out.match(/GET .*\/me 200/g)?.length], [Array(4).fill([null, true]), 3]);
    } finally { await app.stop(); }
  });
  test('browser files: files of your own whose names look like compressed copies are left alone', async () => {
    const text = JSON.stringify(Array(400).fill('text')), app = await serve({ ...NOTES, 'assets/a.json': text, 'assets/a.json.gz': 'mine', 'assets/b.json': '{"b":1}', 'assets/b.json.gz': 'other', 'assets/b.json.br': 'other' });
    try { const get = async (p) => (await fetch(`${app.base}/assets/${p}`, { headers: { 'accept-encoding': 'gzip, br' } })).text(); return same([await get('a.json') === text, await get('a.json.gz'), await get('b.json')], [true, 'mine', '{"b":1}']); } finally { await app.stop(); }
  });
  test('browser files: shrinking keeps strings, templates and regular expressions', () => {
    const src = 'const a = "// no", b = \'/* no */\'; // yes\n/* yes\n yes */\nconst c = `x // ${ { k: `}  /* in */ ${a /* out */}` }.k }  y\n  // z`;\nconst d = /[/"\'`]\\/\\/ \\s/g.test("a//b"), e = 8 / 2 / 1, f = (8) / 2;\nexport default [a, b, c, d, e, f, (() => { return /`/.source })()];\n';
    const run = (code) => new Function(code.replace('export default', 'return'))(), small = shrinkJs(src);
    return same([run(small), /yes|out/.test(small), shrinkJs(small) === small, shrinkCss('/* a */\n.a::after { content: "/* } */  ;" ; margin : 0 1px }\n\n.b  .c, .d { x: y; }')], [run(src), false, true, '.a::after{content: "/* } */  ;";margin : 0 1px}.b .c,.d{x: y;}\n']);
  });
  test('live updates: a change between drawing and connecting is not missed', async () => {
    const { connect } = await import('node:net');
    const app = await serve(NOTES);
    // Connects with ?at= and answers whether the server took the connection and announced a change. Without a
    // change to expect it listens for 300 ms; with one it waits, because a busy machine can be slow.
    const hear = (at, change = true) => new Promise((resolve) => { const s = connect(app.srv.port, '127.0.0.1', () => s.write(`GET /_cluub/live?at=${encodeURIComponent(at)} HTTP/1.1\r\nHost: 127.0.0.1:${app.srv.port}\r\nOrigin: ${app.base}\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n\r\n`)); let t = ''; const end = () => { clearTimeout(late); s.destroy(); resolve([t.includes('101'), t.includes('"changed":"*"')]); }, late = setTimeout(end, 15000);
      s.on('data', (d) => { const first = !t; t += d.toString('latin1'); if (t.includes('"changed":"*"')) end(); else if (first && !change) setTimeout(end, 300); }); });
    try {
      const v = visitor(app.base); await v.post('/api/notes/login', { name: 'a', role: 'user' });
      const at = dataOf((await v.page('/')).text).at, quiet = await hear(at, false);
      await v.post('/api/notes', { body: 'new' });
      return same([quiet, await hear(at), await hear('other-worker.0')], [[true, false], [true, true], [true, true]]);
    } finally { await app.stop(); }
  });
}

// ---------- pages without JavaScript ----------
function stillTests(test, same) {
  const KIT = 'layout Main\n  view\n    link "Home", to "/"\n    slot\n\nlayout Busy\n  view\n    Counter\n    slot\n\ncomponent Plain\n  takes name: text\n  view\n    text name\n\ncomponent Counter\n  state n = 0\n  view\n    text "{n}"\n\ncomponent Holder\n  view\n    Counter\n\ncomponent Row\n  takes pick: action\n  view\n    text "r"\n\n';
  const still = (body, more = '') => /still:true/.test(build(`${KIT}page P at "/"\n${body}${more}`).client.split('name:"P"')[1].split('create($)')[0]);
  // An app of two pages, each in its own files as `cluub build` makes them. files: what the browser asked for.
  const LONG = 'A sentence that is long enough to make this card worth leaving out of the script of the page.';
  const card = (n, pad = '    ') => `${pad}card\n${pad}  subheading "Card ${n}"\n${pad}  text "${LONG}"\n${pad}  text "${LONG}"\n`;
  const PARTS = `page Home at "/"\n  state more = no\n  state n = 0\n  view\n    button "more"\n      on click\n        more = not more\n    if more\n      text "extra"\n${[1, 2, 3].map((n) => card(n)).join('')}    box\n      text "n{n}"\n${card(4, '      ')}    link "Other", to "/other"\n\npage Other at "/other"\n  state t = ""\n  view\n    input t\n    link "Home", to "/"\n`;
  const answer = async (...x) => ({ status: 200, body: x.some((u) => String(u).endsWith('/me')) ? { user: { id: '1', role: 'user' } } : null });
  const splitVisit = async (drawn = true, { src = PARTS, path: at = '/', later = src, broken = false } = {}) => {
    const r = build(src), files = [], left = [], next = build(later).pageParts;
    const page = await renderPage(instantiate(r.client, makeR({ h })), { path: at, ask: answer, limit: PATIENT });
    const R = makeR({ h }), prog = instantiate(r.clientShell, R), root = parseHtml(drawn ? page.html : '');
    const run = (code) => new Function('R', 'shared', code)(R, prog);
    const fe = createFrontend(prog, { root, doc: testDocument(), preloaded: { html: drawn, answers: [] }, onNavigate: () => {}, request: answer,
      loadPage: async (n) => { files.push(n); return run(r.pageModules[n]); }, loadParts: async (n) => { files.push(`${n}.still`); if (broken) throw new Error('offline'); return run(next[n]); }, quiet: true, leave: (to) => left.push(to) });
    const before = root.all('div'), full = root.textContent;
    fe.start(at); await fe.settle(); await fe.settle(); // the page takes over one task after its code came
    return { r, root, fe, files, left, before, full, go: async (n) => { root.all('a')[n].onclick({ preventDefault() {} }); await fe.settle(); } };
  };
  test('static parts: they come as HTML, their code stays away, and their elements stay when the page changes', async () => {
    const v = await splitVisit(), cards = () => v.root.all('div').filter((d) => d.className === 'card');
    const first = cards(), got = [first.length, first.every((c) => v.before.includes(c)), v.root.textContent === v.full, v.r.pageModules.Home.includes(LONG), v.r.pageParts.Home.includes(LONG)];
    press(v.root, 'more'); await v.fe.settle();
    const open = cards();
    got.push(v.root.textContent.includes('moreextraCard 1'), first.slice(0, 3).every((c, i) => c === open[i]), open.map((c) => c.textContent).join() === first.map((c) => c.textContent).join());
    press(v.root, 'more'); await v.fe.settle();
    return same([got, v.root.textContent === v.full, v.files], [[4, true, true, false, true, true, true, true], true, ['Home']]);
  });
  test('static parts: going away and back needs no code for them; a page drawn by the browser loads it', async () => {
    const v = await splitVisit(), w = await splitVisit(false), full = v.full;
    await v.go(0); const other = v.root.textContent; await v.go(0);
    return same([other, v.root.textContent === full, v.files, w.root.textContent === full, w.files.sort()], ['Home', true, ['Home', 'Other'], true, ['Home', 'Home.still']]);
  });
  test('static parts: a new query or a slot in a list keeps every element and loads nothing', async () => {
    const cards = [1, 2, 3].map((n) => card(n)).join(''), other = '\npage Other at "/other"\n  view\n    text "o"\n';
    const v = await splitVisit(true, { src: `page Home at "/"\n  state q = ""\n  view\n    input q\n    link "two", to "/?page=2"\n    text "page {query.page}"\n${cards}${other}` });
    const input = v.root.all('input')[0], kept = v.root.all('div'); await v.go(0);
    const got = [v.root.all('input')[0] === input, v.root.all('div').every((d, i) => d === kept[i]), v.root.textContent.includes('page 2'), v.files];
    const w = await splitVisit(true, { path: '/in', broken: true, src: `page Outer at "/"\n  state rows = [{id: "a"}, {id: "b"}]\n  view\n    for r in rows\n      slot\n\npage In at "/in" inside Outer\n  state n = 0\n  view\n    button "inc"\n      on click\n        n = n + 1\n    text "n{n}"\n${cards}` });
    const before = w.root.all('div'); press(w.root, 'inc'); await w.fe.settle(); const after = w.root.all('div');
    return same([got, before.length, after.every((d, i) => d === before[i]), w.root.textContent.includes('n1'), w.files.includes('In.still')], [[true, true, true, ['Home']], 6, true, true, false]);
  });
  test('static parts: a guarded page keeps them too', async () => {
    const v = await splitVisit(true, { src: PARTS.replace('page Home at "/"', 'page Home at "/" for signed in else go to "/other"') }), first = v.root.all('div');
    press(v.root, 'more'); await v.fe.settle();
    return same([first.length > 4, first.every((d) => v.root.all('div').includes(d)), v.root.textContent.includes('extra'), v.files], [true, true, true, ['Home']]);
  });
  test('static parts: code of a newer build loads the page again, and code that does not arrive is reported', async () => {
    const newer = await splitVisit(false, { later: PARTS.replace('Card 1', 'Card one') }), broken = await splitVisit(false, { broken: true });
    return same([newer.left[0], newer.root.textContent.includes('Card one'), /offline/.test(broken.fe.toast?.message)], ['/', false, true]);
  });
  test('static parts: only nesting that browsers leave alone', () => {
    const long = (n, pad) => `${pad}text "${LONG}"\n`.repeat(n), has = (view) => !!build(`page P at "/"\n  state n = 0\n  view\n    text "{n}"\n${view}\npage Q at "/q"\n  view\n    text "q"\n`).pageParts.P;
    const list = '    list\n' + `      item "${LONG}"\n`.repeat(12);
    return same([list, `    heading "a"\n      subheading "b"\n${long(12, '      ')}`, `    card\n      text "a"\n        list\n          item "b"\n${long(12, '      ')}`, `    text "{n}"\n      card\n${long(12, '        ')}`].map(has), [true, false, false, false]);
  });
  test('static parts: anything that can change or listen is not one', () => {
    const parts = (inner, before = '') => { const x = '  '.repeat(before.split('\n').length - 1); return !!build(`page P at "/"\n  state n = 0\n  action save()\n    n = 1\n  view\n    text "{n}"\n${before}    ${x}card\n${`      ${x}text "${LONG}"\n`.repeat(12)}      ${x}${inner}\n\npage Q at "/q"\n  view\n    text "q"\n`).pageParts.P; };
    return same([['text "a"', 'image "/a.png", alt "a"', 'text "{n}"', 'link "a", to "/q"', 'button "a", on click save', 'text currentTheme', 'input n', 'aikey'].map((x) => parts(x)), parts('text "a"', '    if n is 0\n')], [[true, true, false, false, false, false, false, false], false]);
  });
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

// ---------- lists that are drawn again only where they changed ----------
const LISTS = `component Tag
  takes name: text
  view
    badge name

component Fold
  takes label: text
  state open = false
  view
    button "fold {label} {open}"
      on click
        open = not open

page P at "/"
  state rows = [{id: 1, n: 1, tags: ["a"]}, {id: 2, n: 2, tags: []}, {id: 3, n: 3, tags: ["b", "c"]}]
  state plain = ["x", "y", "z"]
  state picked = 0
  state next = 4
  state show = true
  state note = ""
  action add()
    rows.add({id: next, n: next, tags: ["new"]})
    next = next + 1
  action addFirst()
    rows = [{id: next, n: next, tags: []}].concat(rows)
    next = next + 1
  action drop()
    rows = rows.where(r => r.id is not rows.first.id)
  action flip()
    let out = rows.slice(0)
    out.reverse()
    rows = out
  action flipInPlace()
    rows.reverse()
  action bump()
    let r = rows.last
    if r is not nothing
      r.n = r.n + 10
  action tag()
    for r in rows
      r.tags.add("t")
  action pick()
    picked = rows.last.id
  action same()
    rows = rows.concat(rows.take(1))
  action twin()
    if rows.count > 2
      rows = [{id: next, n: 0, tags: []}, rows.last, rows.first, rows.last, {id: next + 1, n: 0, tags: []}]
      next = next + 2
  action every()
    let out = []
    for r in rows
      if r.id > 2
        out.add({id: r.id, n: r.n + 1, tags: r.tags})
      else
        out.add(r)
    rows = out
  action late()
    let out = [{id: next, n: 0, tags: []}]
    rows = out
    out.add({id: next + 1, n: 1, tags: []})
    next = next + 2
  action half()
    rows.last.n = 99
    fail "stopped"
  action words()
    plain = plain.slice(1).concat(["w{next}"])
    next = next + 1
  action hide()
    show = not show
  action empty()
    rows = []
  view
    text "before {rows.count}"
    if show
      for r in rows
        row
          text "{r.id}: {r.n} {r.id is picked}"
          for t in r.tags
            Tag name: t
        text "after {r.id}"
    list
      for r in rows
        item "li {r.n}", class "c{r.id}"
        Fold label: "{r.id}"
    for w in plain
      text w
    list
      for w in plain
        item "{w} {picked}"
    input note
    text "end"
${['add', 'addFirst', 'drop', 'flip', 'flipInPlace', 'bump', 'tag', 'pick', 'same', 'twin', 'every', 'late', 'half', 'words', 'hide', 'empty'].map((a) => `    button "do ${a}", on click ${a}\n`).join('')}`;
const press = (root, label) => root.all('button').find((b) => b.textContent === label).onclick({ preventDefault() {} });
function listTests(test, same) {
  const shape = (n) => (n.nodeType === 3 ? n.nodeValue : [n.tagName, n.attrs, ...n.childNodes.map(shape)]);
  // One frontend as built, one that keeps nothing: both must show the same after every step.
  const open = (code, at = '/') => {
    const root = parseHtml(''), fe = createFrontend(instantiate(code, makeR({ h })), { root, doc: testDocument(), request: async () => ({ status: 200, body: null }), onNavigate: () => {} });
    fe.start(at); return { root, fe };
  };
  const always = (code) => code.replace('__m = $.memo()', '__m = (site, names, rowNames, list, draw) => list().flatMap((v, i) => $.row($.rowId(v, i), draw(v, $.rowId(v, i))))');
  test('lists: after any order of changes the page is the same as when everything is drawn again', async () => {
    const code = build(LISTS).client;
    if ((code.match(/__m\(\d/g) || []).length !== 3) return `lists kept: ${(code.match(/__m\(\d/g) || []).length}, not 3 (the one with component state never is)`;
    let seed = 7; const pick = (n) => { seed = (seed * 1103515245 + 12345) % 2147483648; return Math.floor(seed / 65536) % n; };
    const names = ['add', 'addFirst', 'drop', 'flip', 'flipInPlace', 'bump', 'tag', 'pick', 'same', 'twin', 'every', 'late', 'half', 'words', 'hide'];
    const quiet = console.error; console.error = () => {};
    try {
      for (let game = 0; game < 40; game++) {
        const a = open(code), b = open(always(code)), done = [];
        for (let step = 0; step < 25; step++) {
          const name = pick(30) === 0 ? 'empty' : names[pick(names.length)], fold = pick(4) === 0 ? pick(6) : -1, wait = pick(3);
          done.push(fold >= 0 ? `fold ${fold}` : name);
          for (const x of [a, b]) {
            const folds = x.root.all('button').filter((e) => e.textContent.startsWith('fold'));
            if (fold >= 0) folds[fold]?.onclick({ preventDefault() {} }); else await press(x.root, `do ${name}`);
            if (wait) await x.fe.settle();
          }
          await a.fe.settle(); await b.fe.settle();
          const [x, y] = [shape(a.root), shape(b.root)].map((v) => JSON.stringify(v));
          // The elements must also be what the page says it drew: both sides share the code that updates them.
          const tags = (r) => JSON.stringify([r.textContent, r.all('*').map((e) => e.tagName)]), drawn = tags(parseHtml(toHtml(a.fe.tree)));
          if (tags(a.root) !== drawn) return `game ${game}, after ${done.join(', ')}, the elements are not what was drawn:\n${tags(a.root)}\n${drawn}`;
          if (x !== y) return `game ${game}, after ${done.join(', ')}:\n${x}\n${y}`;
        }
      }
      return true;
    } finally { console.error = quiet; }
  });
  // Pages from the review of 2026-12-27: each went stale (or broke) once.
  const steps = async (src, at, presses) => {
    const { root, fe } = open(build(src).client, at), out = [];
    for (const p of [null, ...presses]) { if (p?.startsWith('/')) fe.go(p); else if (p) press(root, p); await fe.settle(); out.push(root.textContent.replace(/go$/, '')); }
    return out;
  };
  test('lists: a list that holds the slot for inner pages is always drawn again', async () => same(
    await steps('page Out at "/o"\n  state tabs = ["x"]\n  view\n    for t in tabs\n      box\n        slot\n\npage In at "/o/in" inside Out\n  state n = 0\n  action up()\n    n = n + 1\n  view\n    text "n{n}"\n    button "up", on click up\n\npage In2 at "/o/two" inside Out\n  view\n    text "two"\n', '/o/in', ['up', 'up', '/o/two']),
    ['n0up', 'n1up', 'n2up', 'two']));
  test('lists: a name used for two things in one action, and changes made while drawing, are noticed', async () => {
    const P = (body, view = '', top = '', title = '') => `${top}page P at "/"\n${title}  state rows = [{n: 3}, {n: 1}, {n: 2}]\n  state z = 0\n  action act()\n    ${body.replace(/\n/g, '\n    ')}\n  view\n    for r in rows\n      text "{r.n}/"\n${view}    button "go", on click act\n`;
    const last = async (src) => (await steps(src, '/', ['go'])).pop();
    const got = [
      await last(P('for t in rows\n  t.n = 9\nlet t = []\nt.add(1)')),
      await last(P('if z is 0\n  let out = rows\n  out.add({n: 7})\nlet out = []\nout.add(1)')),
      await last(P('rows.add({n: 7})\nlet rows = []\nrows.add(1)')),
    ];
    const low = 'component Low\n  takes items: list of any\n  state mine = items.sort((a, b) => a.n - b.n)\n  view\n    text "low {mine.first.n}"\n\n';
    const kept = [P('z = 1', '    if z > 0\n      Low items: rows\n', low), P('z = 1', '', '', '  title "{rows.sort((a, b) => a.n - b.n).first.n}"\n')].map((s) => /__m\(\d/.test(build(s).client));
    return same([got, kept], [['9/9/9/', '3/1/2/7/', '3/1/2/7/'], [false, false]]);
  });
  test('lists: only the rows that changed are drawn, and elements move with their item', async () => {
    const src = 'component Row\n  takes n: number\n  view\n    text "{n}"\n\npage P at "/"\n  state rows = [{id: 1, n: 1}, {id: 2, n: 2}, {id: 3, n: 3}]\n  state note = ""\n  action first()\n    rows = [{id: 9, n: 9}].concat(rows)\n  action turn()\n    let out = rows.slice(0)\n    out.reverse()\n    rows = out\n  action drop()\n    rows = rows.where(r => r.id is not 2)\n  view\n    input note\n    for r in rows\n      Row n: r.n\n    button "first", on click first\n    button "turn", on click turn\n    button "drop", on click drop\n';
    const r = build(src); let draws = 0;
    const { root, fe } = open(r.client.replace('components.Row = (p, $, slot = [], k = "Row", slots = {}) => {', '$&\n  globalThis.__draws = (globalThis.__draws || 0) + 1;'));
    await fe.settle();
    const at = () => root.all('p'), count = async (go) => { globalThis.__draws = 0; await go(); await fe.settle(); return globalThis.__draws; };
    const [one, two, three] = at(), got = [];
    got.push(await count(() => root.all('input')[0].oninput({ target: { value: 'a' } })));
    got.push(await count(() => press(root, 'first')), at()[1] === one && at()[3] === three);
    got.push(await count(() => press(root, 'turn')), at().map((e) => e.textContent).join(''), at()[2] === one && at()[0] === three);
    got.push(await count(() => press(root, 'drop')), at().includes(two), at()[0] === three);
    delete globalThis.__draws;
    return same(got, [0, 1, true, 0, '3219', true, 0, false, true]);
  });
  test('lists: code that changes something in place is marked, and only that code', () => {
    const marked = (body, more = '') => /\$\.changing\(/.test(build(`page P at "/"\n  state rows = []\n  state n = 0\n  action go2()\n    ${body.replace(/\n/g, '\n    ')}\n${more}  view\n    for r in rows\n      text r.name\n    text "{n}"\n    button "b", on click go2\n`).client);
    const no = ['rows = []', 'n = n + 1', 'let out = []\nout.add(1)\nrows = out', 'let out = rows.slice(0)\nout[0] = 1\nrows = out', 'let out = rows.slice(0)\nout.reverse()\nrows = out', 'rows = rows.where(r => r.n > 1)', 'let out = []\nfor r in rows\n  if r.n > 1\n    out.add(r)\nrows = out'];
    const yes = ['rows.add(1)', 'rows[0] = 1', 'rows[0].n = 1', 'let out = rows\nout.add(1)', 'let out = []\nrows = out\nout.add(1)', 'let out = rows.slice(0)\nout[0].n = 1\nrows = out', 'for r in rows\n  r.n = 1', 'let out = []\nwhile n < 3\n  out.add(n)\n  rows = out', 'rows.sort()', 'let out = []\nrows = out.reverse()\nout.add(1)', 'let out = []\nlet b = out\nrows = b\nif n > 1\n  out.add(1)', 'let r = rows.first\nr.n = 2'];
    return same([no.map((x) => marked(x)), yes.map((x) => marked(x))], [no.map(() => false), yes.map(() => true)]);
  });
}

// ---------- reading stores ----------
function storeTests(test, same) {
  const ROWS = (saved = '', allow = '') => `model Row\n  label: text\n  tags: list of text\n  extra: any\n  n: number\n\nstore Rows holds Row${saved}\n${allow}\nservice S\n  uses Rows\n  action fill()\n    for i in [1, 2, 3, 4, 5, 6]\n      Rows.add(Row(label: "r{i}", tags: ["a"], extra: {deep: {n: i}}, n: i))\n`;
  // A stand-in for PostgreSQL that speaks the part of its protocol the driver uses. A statement's "work" is a line of
  // text: `echo` answers its parameter. With pooler, each request goes to the next of two connections, like PgBouncer.
  const fakePostgres = async ({ pooler = false, answerAfter = 0 } = {}) => {
    const seen = { parsed: [], waiting: 0, most: 0, log: [] }, sockets = new Set();
    const i32 = (n) => { const b = Buffer.alloc(4); b.writeInt32BE(n); return b; }, i16 = (n) => { const b = Buffer.alloc(2); b.writeInt16BE(n); return b; }, z = (s) => Buffer.from(`${s}\0`);
    const m = (type, ...parts) => { const b = Buffer.concat(parts); return Buffer.concat([Buffer.from(type), i32(b.length + 4), b]); };
    const pool = [new Map(), new Map()]; let turn = 0;
    const server = net.createServer((s) => {
      sockets.add(s); s.on('error', () => {});
      let buf = Buffer.alloc(0), started = false, own = new Map(), at = null, bad = false, bound = null, out = [];
      const fail = (code) => { bad = true; out.push(m('E', z(`C${code}`), z(`Mfake ${code}`), Buffer.from([0]))); };
      s.on('data', (d) => {
        buf = Buffer.concat([buf, d]);
        for (;;) {
          if (!started) { if (buf.length < 4 || buf.length < buf.readInt32BE(0)) return; buf = buf.subarray(buf.readInt32BE(0)); started = true; s.write(Buffer.concat([m('R', i32(0)), m('Z', Buffer.from('I'))])); continue; }
          if (buf.length < 5 || buf.length < buf.readInt32BE(1) + 1) return;
          const type = String.fromCharCode(buf[0]), body = buf.subarray(5, buf.readInt32BE(1) + 1); buf = buf.subarray(buf.readInt32BE(1) + 1);
          at ||= pooler ? pool[(turn = (turn * 48271 + 11) % 2147483647) % 2] : own;
          const str = (i) => body.toString('utf8', i, body.indexOf(0, i));
          if (type === 'Q') { seen.log.push(str(0)); const all = Buffer.concat([m('C', z(str(0))), m('Z', Buffer.from('T'))]); setTimeout(() => s.write(all), answerAfter); continue; }
          if (type === 'S') { const all = Buffer.concat([...out, m('Z', Buffer.from('I'))]); out = []; at = null; bad = false; seen.waiting++; seen.most = Math.max(seen.most, seen.waiting); setTimeout(() => { seen.waiting--; if (!s.destroyed) s.write(all); }, answerAfter); continue; }
          if (bad) continue;
          if (type === 'P') { const name = str(0), sql = str(name.length + 1); if (/^syntax/.test(sql)) fail('42601'); else if (name && at.has(name)) fail('42P05'); else { seen.parsed.push(sql); at.set(name, sql); out.push(m('1')); } }
          else if (type === 'C') { at.delete(str(1)); seen.log.push('closed'); out.push(m('3')); }
          else if (type === 'B') { const name = str(1); if (!at.has(name)) { fail('26000'); continue; } let i = 1 + name.length + 1 + 2; const n = body.readInt16BE(i); i += 2; const v = []; for (let k = 0; k < n; k++) { const l = body.readInt32BE(i); i += 4; v.push(l < 0 ? null : body.toString('utf8', i, i + l)); i += Math.max(l, 0); } bound = { sql: at.get(name), v, named: !!name }; out.push(m('2')); }
          else if (type === 'D') out.push(/^echo/.test(bound.sql) ? m('T', i16(1), z('v'), Buffer.alloc(18)) : m('n'));
          else if (type === 'E') {
            seen.log.push(`${bound.named ? 'named ' : ''}${bound.sql} ${bound.v}`);
            if (/^die/.test(bound.sql)) { s.destroy(); return; }
            if (/^refuse/.test(bound.sql)) { fail('23505'); continue; }
            if (/^echo/.test(bound.sql)) { const b = bound.v[0] === null ? null : Buffer.from(bound.v[0]); out.push(m('D', i16(1), i32(b ? b.length : -1), ...(b ? [b] : []))); }
            out.push(m('C', z('SELECT 1')));
          }
        }
      });
    });
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    return { seen, url: `postgres://u:p@127.0.0.1:${server.address().port}/db`, close: () => { for (const s of sockets) s.destroy(); server.close(); } };
  };
  test('PostgreSQL driver: statements are read once, answers find their question, errors stay with their query', async () => {
    const db = await fakePostgres({ answerAfter: 2 }), c = new PgClient(db.url);
    try {
      const ask = (sql, v) => c.query(sql, [v]).then((r) => r.rows[0]?.v ?? r.rows.length, (e) => e.code), got = [];
      for (const v of ['a', null, 'c', 'd']) got.push(await ask('echo $1', v));
      got.push(await Promise.all([ask('echo $1', 'é1'), ask('syntax', 1), ask('refuse $1', 1), ask('echo $1', '2'), ask('refuse $1', 2), ask('echo two $1', '3'), ask('syntax', 1), ask('syntax', 1), ask('refuse $1', 3), ask('echo $1', '4')]));
      got.push(db.seen.parsed.filter((s) => s === 'echo $1').length, db.seen.most > 3);
      const slow = await fakePostgres({ answerAfter: 25 }), early = new PgClient(slow.url); // a burst while it connects, that never pauses
      await Promise.all(Array.from({ length: 8 }, async () => { for (let i = 0; i < 5; i++) await early.query('echo $1', [i]); }));
      got.push(slow.seen.most); slow.close();
      // Work in a transaction uses no kept statements, waits its turn, and what comes after it waits for it.
      db.seen.log.length = 0;
      await Promise.all([ask('echo $1', 'before'), c.transaction(async (send) => { await send('echo $1', ['in']); await send('echo $1', ['side']); }).catch((e) => e.message), ask('echo $1', 'after')]);
      got.push(db.seen.log.filter((l) => /echo/.test(l)));
      for (let i = 0; i < 205; i++) await ask(`echo ${i} $1`, i);
      got.push(await ask('echo 1 $1', 'again'), await ask('echo $1', 'x'), await ask('echo $1', 'y'));
      const end = await Promise.all([ask('echo $1', 1), c.query('die').catch((e) => e.message), c.query('echo $1', ['z']).catch((e) => e.message), c.query('echo $1', ['z']).catch((e) => e.message)]);
      got.push(end.slice(1).every((x) => /closed|ECONNRESET/.test(x)), await ask('echo $1', 'back'));
      return same(got, ['a', 1, 'c', 'd', ['é1', '42601', '23505', '2', '23505', '3', '42601', '42601', '23505', '4'], 2, true, 8, ['named echo $1 before', 'echo $1 in', 'echo $1 side', 'named echo $1 after'], 'again', 'x', 'y', true, 'back']);
    } finally { db.close(); }
  });
  test('PostgreSQL driver: a query that is sent again never lands in the transaction of another request', async () => {
    const db = await fakePostgres(), pool = new PgPool(`${db.url}?pool=1`);
    try {
      for (let i = 0; i < 3; i++) await pool.query('echo $1', ['warm']);
      pool.conns[0].sock.write(Buffer.concat([Buffer.from('C'), Buffer.from([0, 0, 0, 0]), Buffer.from('S'), Buffer.from(`${pool.conns[0].statements.get('echo $1').name}\0`)]).map((b, i, all) => (i === 4 ? all.length - 1 : b))); // the database forgets it
      db.seen.log.length = 0;
      const [write] = await Promise.all([pool.query('echo $1', ['write']), pool.transaction(async (send) => { await send('insert', []); })]);
      return same([write.rows[0].v, db.seen.log.filter((l) => l !== 'closed').map((l) => l.trim())], ['write', ['echo $1 write', 'BEGIN', 'insert', 'COMMIT']]);
    } finally { db.close(); }
  });
  test('PostgreSQL driver: a lost connection fails the 16 queries on their way, and the rest go over a new one', async () => {
    const db = await fakePostgres({ answerAfter: 25 }), c = new PgClient(db.url);
    try {
      await c.query('echo $1', ['warm']);
      const all = [c.query('echo $1', ['a']), c.query('die'), ...Array.from({ length: 40 }, (_, i) => c.query('echo $1', [i]))];
      const got = (await Promise.all(all.map((p) => p.then((r) => r.rows[0].v, () => 'lost')))).slice(2);
      db.seen.most = 0;
      const again = await Promise.all(Array.from({ length: 50 }, (_, i) => c.query('echo $1', [i]).then((r) => r.rows[0].v === String(i))));
      return same([got.filter((v) => v === 'lost').length, got.slice(14).every((v, i) => v === String(i + 14)), again.every(Boolean), db.seen.most], [14, true, true, 16]);
    } finally { db.close(); }
  });
  test('transactions: when the connection is lost halfway, nothing of the rest is saved over a new one (PostgreSQL, and real databases when set)', async () => {
    const lose = async (Store, pool, first, second) => {
      const st = Object.assign(Object.create(Store.prototype), { ready: null, db: pool }), tx = new Transaction(), out = [];
      await runInContext({ tx }, async () => {
        await st.q(first, []); for (const c of pool.conns) c.sock.destroy(); await new Promise((f) => setTimeout(f, 30));
        const [part] = tx.parts.values();
        for (const f of [() => st.q(second, []), () => part.commit(), () => part.rollback()]) out.push(await f().then(() => 'ok', (e) => (/closed during a transaction/.test(e.message) ? 'refused' : e.message)));
        part.release();
      });
      return out;
    };
    const want = ['refused', 'refused', 'ok'], db = await fakePostgres(), pool = new PgPool(`${db.url}?pool=1`), got = [];
    try { got.push(await lose(PgStore, pool, 'insert 1', 'insert 2'), db.seen.log.some((l) => /insert 2|COMMIT/.test(l)), (await pool.query('echo $1', ['next'])).rows[0].v); } finally { db.close(); }
    for (const [url, Client, Store] of [[process.env.CLUUB_TEST_POSTGRES_URL, PgClient, PgStore], [process.env.CLUUB_TEST_MYSQL_URL, MyClient, MyStore]]) if (url) {
      const real = new PgPool(`${url}${url.includes('?') ? '&' : '?'}pool=1`, Client), t = `cluub_lost_${Date.now().toString(36)}`;
      await real.query(`CREATE TABLE ${t} (id INT)`);
      try { got.push(await lose(Store, real, `INSERT INTO ${t} VALUES (1)`, `INSERT INTO ${t} VALUES (2)`), (await real.query(`SELECT id FROM ${t}`)).rows.length); } finally { await real.query(`DROP TABLE ${t}`); await real.close(); }
    }
    return same(got, [want, false, 'next', ...(process.env.CLUUB_TEST_POSTGRES_URL ? [want, 0] : []), ...(process.env.CLUUB_TEST_MYSQL_URL ? [want, 0] : [])]);
  });
  test('names and parts that would silently count twice or fail at run time are compile errors', () => {
    const codes = (src) => compile({ 'main.clb': src }).diagnostics.filter((d) => /^E/.test(d.code)).map((d) => `${d.code} ${d.line}:${d.col}`).join();
    const page = (b, view = '  view\n    text "v"\n') => codes(`page P at "/"\n  about "x"\n${b}${view}`), act = (b) => codes(`service S\n  action a(n: number) -> number\n    let x = [1]\n    let y = 1\n${b}    return y\n`);
    return same([
      page('  state a = 0\n  when loaded\n    a = 1\n  when loaded\n    a = 2\n', '  view\n    text "{a}"\n'), page('  title "a"\n  title "b"\n'), page('  view\n    text "a"\n'), page('  about "y"\n'),
      page('  state a = 0\n  state a = 1\n', '  view\n    text "{a}"\n'), codes('app X\n  name "a"\n  name "b"\n'), codes('component C\n  view\n    text "a"\n  view\n    text "b"\n'),
      act('    if n > 0\n      let y = y + 1\n      return y\n'), act('    if n > 0\n      let z = y\n      let y = z\n      return y\n'), act('    if n > 0\n      for i in x\n        y = i\n      let y = 2\n      return y\n'), act('    for x in x\n      y = x\n'),
      act('    if n > 0\n      let y = 2\n      return y\n'), act('    if n > 0\n      y = 2\n    if n > 1\n      let y = 3\n      return y\n'), page('  state a = 0\n  when "A" changes\n    a = 1\n  when "A" changes\n    let a = a + 1\n    log "{a}"\n', '  view\n    text "{a}"\n'),
    ], ['E115 6:3', 'E115 4:3', 'E115 5:3', 'E115 3:3', 'E115 4:9', 'E115 3:3', 'E115 4:3', 'E111 6:11', 'E111 7:11', 'E111 8:11', 'E111 5:5', '', '', '']);
  });
  test('database drivers: a server that accepts the connection and never answers is given up on, for all that wait, and tried again later', async () => {
    const open = new Set(); let seen = 0;
    const silent = net.createServer((c) => { seen++; open.add(c); c.resume(); c.on('error', () => {}); c.on('close', () => open.delete(c)); });
    await new Promise((r) => silent.listen(0, '127.0.0.1', r));
    const at = `127.0.0.1:${silent.address().port}`, got = [];
    try {
      for (const c of [new PgClient(`postgres://u:p@${at}/db?connect_timeout=0.5`), new PgClient(`postgres://u:p@${at}/db?connect_timeout=0.5&sslmode=require`), new MyClient(`mysql://u:p@${at}/db?connect_timeout=0.5`), new MongoClient(`mongodb://${at}/db?connectTimeoutMS=500`)]) {
        const t = performance.now(), ask = () => c.query(c instanceof MongoClient ? { ping: 1 } : 'SELECT 1').then(() => 'answered', (e) => /did not answer within 0.5 seconds/.test(e.message));
        seen = 0;
        got.push(await Promise.all([ask(), ask(), ask()]), performance.now() - t < 1400, seen, await ask(), seen, c.pending);
        for (let i = 0; i < 100 && open.size; i++) await new Promise((r) => setTimeout(r, 20)); got.push(open.size); await c.close();
      }
      // The connection works again once the server answers, and a MongoDB host that is silent doesn't hide the next.
      const db = await fakePostgres(), c = new PgClient(`postgres://u:p@${at}/db?connect_timeout=0.1`);
      got.push(await c.query('echo $1', ['a']).then(() => 'answered', () => 'late')); c.opts.port = Number(new URL(db.url).port); c.opts.limit = 5000; // a busy machine may need more than the 0.1 seconds
      got.push((await c.query('echo $1', ['b'])).rows[0].v); db.close();
      const m = new MongoClient(`mongodb://${at},127.0.0.1:9/db?connectTimeoutMS=100`); got.push(await m.query({ ping: 1 }).catch((e) => /127.0.0.1:9/.test(e.message)));
      return same(got, [...Array(4).fill([[true, true, true], true, 1, true, 2, 0, 0]).flat(1), 'late', 'b', true]);
    } finally { for (const c of open) c.destroy(); silent.close(); }
  });
  test('PostgreSQL driver: behind a pooler that switches connections, every query gets its own answer once', async () => {
    const db = await fakePostgres({ pooler: true }), a = new PgClient(db.url), b = new PgClient(db.url);
    try {
      const out = await Promise.all(Array.from({ length: 60 }, async (_, i) => { const c = i % 2 ? a : b, sql = ['echo A $1', 'echo B $1', 'echo C $1'][i % 3]; const r = []; for (let k = 0; k < 4; k++) r.push((await c.query(sql, [`${i}.${k}`])).rows[0].v === `${i}.${k}`); return r.every(Boolean); }));
      return same([out.every(Boolean), db.seen.log.filter((l) => /echo/.test(l)).length, a.prepare && b.prepare], [true, 240, false]);
    } finally { db.close(); }
  });
  test('stores: kept sort orders give exactly what sorting gives, through adds, changes, removals and undone transactions', async () => {
    class M { constructor(d) { Object.assign(this, d); } toJSON() { return { ...this }; } }
    M.def = { name: 'M' };
    let seed = 7; const rnd = (n) => (seed = (seed * 48271) % 2147483647) % n;
    const word = () => [null, '', 'a', 'B', 'é', '\u{1F600}', '\uFFFD', 'ab', `w${rnd(30)}`][rnd(9)];
    const store = new MemoryStore('S', M), fields = ['n', 'text', 'on', 'mixed', 'list', 'id'], wrong = [];
    const fresh = () => ({ n: rnd(8) ? rnd(40) - 20 : rnd(2) ? null : undefined, text: word(), on: !!rnd(2), mixed: rnd(2) ? 1 : 'x', list: [rnd(3)] });
    let kept = 0, undo = null;
    for (let i = 0; i < 1500; i++) {
      const ids = [...store.items.keys()], id = ids[rnd(ids.length || 1)], what = i < 120 ? 0 : rnd(12);
      if (what < 4) await store.add(new M(fresh())); else if (what < 7) await store.update(id, fresh()); else if (what < 9) await store.remove(id);
      else if (what === 9 && !undo) undo = { items: new Rows(store.items), next: store.next }; else if (what === 9) { Object.assign(store, undo); undo = null; }
      if (i % 700 === 699) for (let j = 0; j < 250; j++) await store.update([...store.items.keys()][0], fresh()); // long unread: dropped
      const sortField = fields[rnd(6)], o = { sortField, sortBy: (x) => x[sortField], descending: !!rnd(2), skip: rnd(3) ? undefined : rnd(9), take: rnd(3) ? rnd(12) : undefined, ...(rnd(2) ? { where: (x) => x.on, query: { op: 'is' } } : {}) };
      const rows = [...store.items.values()], want = listInApp(o.where ? rows.filter(o.where) : rows, o).map((x) => x.id), got = (await store.list(o)).map((x) => x.id);
      if (store.items.orders?.get(`${o.descending ? '-' : '+'}${sortField}`)?.list) kept++;
      if (JSON.stringify(got) !== JSON.stringify(want)) wrong.push([i, o, got, want]);
    }
    return same([wrong.slice(0, 1), wrong.length, kept > 700], [[], 0, true]);
  });
  test('stores: rows that are read are copies, however they are found, and only the rows of the answer are copied', async () => {
    const { backend: be } = backendOf(`${ROWS()}  action spoil(kind: text) -> any\n    let found = []\n    if kind is "where"\n      found = Rows.where(r => r.n > 2 and r.label is "r3")\n    if kind is "list"\n      found = Rows.list(where: r => r.label is "r3", sortBy: r => r.n, take: 1)\n    if kind is "page"\n      found = Rows.list(sortBy: r => r.n, skip: 2, take: 1)\n    if kind is "all"\n      found = Rows.all().skip(2).take(1)\n    let row = found.first\n    row.tags.add("spoiled")\n    row.extra.deep.n = 99\n    row.n = 99\n    return Rows.get("3")\n  action changing() -> any\n    let seen = Rows.where(r => r.tags.add("x") > 0)\n    return [seen.count, Rows.get("3")]\n  action few() -> number\n    return Rows.list(where: r => r.n > 1, sortBy: r => r.n, take: 2).count + Rows.where(r => r.n is 5).count\n`);
    const S = be.get('S'); await S.fill();
    const row = { id: '3', label: 'r3', tags: ['a'], extra: { deep: { n: 3 } }, n: 3 }, got = [];
    for (const k of ['where', 'list', 'page', 'all']) got.push(await S.spoil(k));
    got.push(await S.changing());
    const Rows = be.get('Rows'), raw = Object.getPrototypeOf(Rows).copy ? Rows : Object.getPrototypeOf(Rows), copy = raw.copy; let copies = 0;
    raw.copy = function (x) { copies++; return copy.call(this, x); };
    got.push(await S.few(), copies);
    return same(got, [row, row, row, row, [6, row], 3, 3]);
  });
  test('built-in functions take their values by name, in any order', async () => {
    const { backend: be } = backendOf('service S\n  action go() -> any\n    let id = checkToken(purpose: "p", token: makeToken(id: "7", purpose: "p", minutes: 5))\n    return [round(digits: 1, x: 2.25), round(2.345, digits: 2), random(max: 0), text(x: 5), id]\n');
    return same(await be.get('S').go(), [2.3, 2.35, 0, '5', '7']);
  });
  test('stores: a stored row shares nothing with the values it was made from', async () => {
    const { backend: be } = backendOf(`${ROWS()}  action keep() -> any\n    let d = {k: [1]}\n    Rows.add(Row(label: "a", extra: d, n: 1))\n    d.k.add(2)\n    let e = {k: [3]}\n    let first = Rows.get("1").extra\n    Rows.update("1", {extra: e})\n    e.k.add(4)\n    return [first, Rows.get("1").extra]\n`);
    return same(await be.get('S').keep(), [{ k: [1] }, { k: [3] }]);
  });
  test('stores: a page of a store with a read rule no database can work out is full, in SQLite as in memory', async () => {
    const sqlite = await import('node:sqlite').catch(() => null);
    const { SqliteStore } = await import('../runtime/node.js'), { runInContext } = await import('../runtime/core.js');
    const src = (saved) => `${ROWS(saved, '  allow add\n  allow read when item.tags.count + item.n > 4\n')}  action page() -> any\n    return Rows.list(where: r => r.label is not "r5", sortBy: r => r.n, take: 2).map(r => r.label)\n`;
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cluub-page-')), got = [];
    try {
      for (const saved of sqlite ? ['', ' saved in sqlite "p.db"'] : ['']) {
        const R = createBackendR({}), be = createBackend(instantiate(build(src(saved)).server, R), R, saved ? { storeFactory: (name, M, file, engine, ups, spec) => new SqliteStore(name, M, file, dir, sqlite, ups, spec) } : {});
        got.push(await runInContext({ user: { id: '1', role: 'user' } }, async () => { await be.get('S').fill(); return be.get('S').page(); }));
      }
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
    return same(got, got.map(() => ['r4', 'r6']));
  });
}
