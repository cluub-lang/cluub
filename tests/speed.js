// Tests for the speed features: automatic caching, preloading, server rendering, hydration, static pages.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { compile, formatAll } from '../compiler/index.js';
import { createBackendR, instantiate, createBackend, createKeeper } from '../runtime/core.js';
import { startServer } from '../runtime/node.js';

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
