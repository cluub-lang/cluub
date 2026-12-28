// Node server runtime: one tiny HTTP server that serves the api and the frontend.
// Zero dependencies: only node:http, node:fs and node:path.
import http from 'node:http';
import cluster from 'node:cluster';
import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { AsyncLocalStorage } from 'node:async_hooks';
import { createBackendR, instantiate, startModule, useNumbers, clbLocation, SESSION_DAYS, errorResponse, ME_PATH, UPLOAD_PATH, FILES_PATH, parseSize, parseLimit, parseDuration, parseCors, createLimiter, createJobs, startSchedules, tooMany, latestVersion, upgradeRows, missingValues, blankFields, sqlWhere, ODD_CASE, sqlList, listInApp, requestContext, createBackend, MemoryStore, Model, NotFound, Fail, setRequestContext, ctxFromHeaders, verifySession, checkFileKey, wholeLetters, makeR, B } from './core.js';
import { msg } from './messages.js';
import { PgStore, closePostgres as closePg } from './postgres.js';
import { MyStore, closeMysql } from './mysql.js';
import { MongoStore, closeMongo } from './mongo.js';
// Closes every database connection pool (PostgreSQL, MySQL, MongoDB).
const closePostgres = () => Promise.all([closePg(), closeMysql(), closeMongo()]);
import { createMailer } from './email.js';
import { createFileStorage } from './files.js';
import { createObserver } from './observe.js';
import nodeCrypto from 'node:crypto';
import { createSaml } from './saml.js';
import { h } from './client.js';
import { renderPage, serverSide, escapeHtml, scriptJson } from './render.js';

// Each request runs in its own context, so one user's AI key can never leak into another request.
const requestStore = new AsyncLocalStorage();
setRequestContext({ run: (ctx, fn) => requestStore.run(ctx, fn), get: () => requestStore.getStore() || null });

// A store saved in a JSON file. Without `upgrade` blocks the file is a plain list of rows; with them it is
// {"version": N, "items": [...]}, and older files are upgraded once when the server starts.
export class FileStore extends MemoryStore {
  constructor(name, M, file, root, upgrades = []) {
    super(name, M);
    this.file = path.resolve(root, file);
    this.version = latestVersion(upgrades);
    if (!fs.existsSync(this.file)) return;
    let saved;
    try { saved = JSON.parse(fs.readFileSync(this.file, 'utf8')); }
    catch (e) { throw new Error(`Could not load ${file} for store ${name}: ${e.message}. Fix the file, or move it away to start empty.`); }
    const from = Array.isArray(saved) ? 0 : Number(saved?.version) || 0;
    let rows = Array.isArray(saved) ? saved : saved?.items || [];
    if (from > this.version) throw new Error(`${file} (store ${name}) was saved at upgrade ${from}, but this program only knows upgrades up to ${this.version}. Run the newer version of the app.`);
    if (from < this.version) {
      try { rows = upgradeRows(rows, upgrades, from, M); }
      catch (e) { throw new Error(`Could not upgrade ${file} (store ${name}) from version ${from} to ${this.version}: ${e.message} Nothing was changed.`); }
      fs.copyFileSync(this.file, `${this.file}.v${from}.bak`); // keep the old file until you're happy
    }
    try { this.load(rows); }
    catch (e) { throw new Error(`Could not load ${file} for store ${name}: ${e.message}. If the model changed, add an \`upgrade\` block to the store (see "Store upgrades" in the docs), or fix the file.`); }
    if (from < this.version) this.writeFile();
  }
  get keeps() { return true; } // a failed write puts the items back
  persist() { this.writeFile(); }
  writeFile() {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = `${this.file}.tmp`;
    const items = [...this.items.values()];
    fs.writeFileSync(tmp, JSON.stringify(this.version ? { version: this.version, items } : items, null, 2));
    fs.renameSync(tmp, this.file);
  }
}

// A store saved in SQLite (`saved in sqlite "storage/app.db"`), using Node's built-in node:sqlite.
// One table per store; each row is a validated model as JSON, so changing a model needs no migration:
// rows are checked against the current model when read. Several stores can share one database file.
const sqliteDbs = new Map();
export class SqliteStore extends MemoryStore {
  constructor(name, M, file, root, sqlite, upgrades = [], spec = {}) {
    super(name, M);
    const full = path.resolve(root, file);
    let db = sqliteDbs.get(full);
    if (!db) {
      fs.mkdirSync(path.dirname(full), { recursive: true });
      db = new sqlite.DatabaseSync(full);
      db.exec('PRAGMA busy_timeout = 5000;');
      // Another process that opens the file at the same moment can make this fail at once, whatever the timeout.
      for (let i = 0; ; i++) {
        try { db.exec('PRAGMA journal_mode = WAL;'); break; }
        catch (e) { if (i >= 100 || !/lock|busy/i.test(e.message)) throw e; Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50); }
      }
      sqliteDbs.set(full, db);
    }
    const t = `"${name.replace(/"/g, '')}"`;
    db.exec(`CREATE TABLE IF NOT EXISTS ${t} (id TEXT PRIMARY KEY, data TEXT NOT NULL)`);
    this.db = db;
    this.t = t; this.full = full;
    this.upgrade(t, file, upgrades);
    this.makeIndexes(spec, file);
    this.fillMissing();
    for (const f of blankFields(this.M)) this.db.exec(`UPDATE ${this.t} SET data = json_set(data, '$.${f}', json('null')) WHERE json_extract(data, '$.${f}') = ''`);
    // Automatic ids come from a counter that never goes down, so the id of a removed item is never given again.
    db.exec('CREATE TABLE IF NOT EXISTS _cluub_counters (store TEXT PRIMARY KEY, n INTEGER NOT NULL)');
    this.q = {
      all: db.prepare(`SELECT data FROM ${t} ORDER BY rowid`),
      one: db.prepare(`SELECT data FROM ${t} WHERE id = ?`),
      insert: db.prepare(`INSERT INTO ${t} (id, data) VALUES (?, ?)`),
      update: db.prepare(`UPDATE ${t} SET data = ? WHERE id = ?`),
      remove: db.prepare(`DELETE FROM ${t} WHERE id = ?`),
      count: db.prepare(`SELECT COUNT(*) AS n FROM ${t}`),
      clear: db.prepare(`DELETE FROM ${t}`),
      maxId: db.prepare(`SELECT MAX(CAST(id AS INTEGER)) AS n FROM ${t} WHERE length(id) <= 15 AND id NOT GLOB '*[^0-9]*'`),
      begin: db.prepare('BEGIN IMMEDIATE'), commit: db.prepare('COMMIT'), rollback: db.prepare('ROLLBACK'),
      nextId: db.prepare('INSERT INTO _cluub_counters (store, n) VALUES (?, ?) ON CONFLICT(store) DO UPDATE SET n = max(n + 1, excluded.n) RETURNING n'),
      resetId: db.prepare('DELETE FROM _cluub_counters WHERE store = ?'),
    };
  }
  // Rows saved before a field was added get its default (or empty value) written in, as the app reads them.
  fillMissing() {
    const fields = this.M.def.fields.map((f) => f.name);
    if (!fields.length) return;
    const rows = this.db.prepare(`SELECT id, data FROM ${this.t} WHERE ${fields.map((f) => `json_type(data, '$.${f}') IS NULL`).join(' OR ')}`).all();
    if (!rows.length) return;
    this.db.exec('BEGIN IMMEDIATE');
    try {
      for (const r of rows) {
        const fill = missingValues(JSON.parse(r.data), this.M);
        if (!fill) continue;
        const keys = Object.keys(fill);
        // json_insert never overwrites, so a row changed meanwhile keeps its values.
        try { this.db.prepare(`UPDATE ${this.t} SET data = json_insert(data, ${keys.map((k) => `'$.${k}', json(?)`).join(', ')}) WHERE id = ?`).run(...keys.map((k) => JSON.stringify(fill[k])), r.id); }
        catch { /* e.g. a `unique on` field: the row stays as it was */ }
      }
      this.db.exec('COMMIT');
    } catch (e) { this.db.exec('ROLLBACK'); throw e; }
  }
  // `index on a, b` and `unique on email` become SQLite indexes on the JSON fields.
  makeIndexes(spec, file) {
    const ix = (fields, unique) => {
      const name = `"${this.name}__${unique ? 'u_' : ''}${fields.join('_')}"`;
      const cols = fields.map((f) => this.col(f)).join(', ');
      const where = unique ? ` WHERE ${this.col(fields[0])} IS NOT NULL AND ${this.col(fields[0])} <> ''` : '';
      try { this.db.exec(`CREATE ${unique ? 'UNIQUE ' : ''}INDEX IF NOT EXISTS ${name} ON ${this.t} (${cols})${where}`); }
      catch (e) { throw new Error(`Could not add \`unique on ${fields[0]}\` to store ${this.name} in ${file}: ${/UNIQUE/i.test(e.message) ? `some saved ${this.label()} items share the same ${fields[0]}. Fix those rows first` : e.message}.`); }
    };
    for (const fields of spec.indexes || []) ix(fields, false);
    for (const f of spec.unique || []) ix([f], true);
  }
  col(f) { return f === 'id' ? 'id' : `json_extract(data, '$.${f}')`; }
  dialect(params) {
    return { yes: '1', no: '0', col: (f) => this.col(f), has: (c, p) => `(COALESCE(instr(lower(${c}), lower(${p})) > 0, 0)${ODD_CASE.map((x) => ` OR instr(${c}, '${x}')`).join('')})`,
      param: (v) => { params.push(typeof v === 'boolean' ? (v ? 1 : 0) : v); return '?'; }, asciiLower: true };
  }
  // where: the condition runs in SQLite as far as it can (see sqlWhere), then on each returned row.
  // In a transaction: the app-wide lock, then BEGIN IMMEDIATE on this database file (once per file).
  async join(tx) {
    await tx.local();
    await tx.part(`sqlite:${this.full}`, async () => {
      this.db.exec('BEGIN IMMEDIATE');
      return { commit: async () => this.db.exec('COMMIT'), rollback: async () => this.db.exec('ROLLBACK') };
    });
  }
  async where(fn, q) {
    if (!q) return super.where(fn);
    const params = [];
    const sql = sqlWhere(q, this.M, this.dialect(params));
    return this.alone(() => this.db.prepare(`SELECT data FROM ${this.t} WHERE ${sql} ORDER BY rowid`).all(...params).map((r) => this.row(r)).filter(fn));
  }
  async list(o = {}) {
    const params = [];
    const d = { ...this.dialect(params), order: (c) => c, limit: (take, skip) => `LIMIT ${take === null ? -1 : take} OFFSET ${skip}` };
    const p = sqlList(o, this.M, d, 'rowid');
    const rows = await this.alone(() => this.db.prepare(`SELECT data FROM ${this.t} ${p.sql}`).all(...params).map((r) => this.row(r)));
    return listInApp(p.filter ? rows.filter(o.where) : rows, o, p);
  }
  taken(f, v, exceptId) {
    const params = [], d = this.dialect(params);
    const sql = `SELECT 1 AS x FROM ${this.t} WHERE ${d.col(f)} = ${d.param(v)}${exceptId !== null ? ` AND id <> ${d.param(String(exceptId))}` : ''} LIMIT 1`;
    return !!this.db.prepare(sql).get(...params);
  }
  // Each store's upgrade version lives in _cluub_versions. Older rows are upgraded in one transaction.
  upgrade(t, file, upgrades) {
    const db = this.db, target = latestVersion(upgrades);
    db.exec('CREATE TABLE IF NOT EXISTS _cluub_versions (store TEXT PRIMARY KEY, version INTEGER NOT NULL)');
    const saved = () => Number(db.prepare('SELECT version FROM _cluub_versions WHERE store = ?').get(this.name)?.version || 0);
    let from = saved();
    if (from > target) throw new Error(`Table ${this.name} in ${file} was saved at upgrade ${from}, but this program only knows upgrades up to ${target}. Run the newer version of the app.`);
    if (from === target) return;
    db.exec('BEGIN IMMEDIATE');
    from = saved(); // another process may have upgraded it while this one waited
    if (from >= target) { db.exec('ROLLBACK'); return; }
    try {
      const rows = db.prepare(`SELECT data FROM ${t} ORDER BY rowid`).all().map((r) => JSON.parse(r.data));
      const set = db.prepare(`UPDATE ${t} SET data = ? WHERE id = ?`);
      for (const row of upgradeRows(rows, upgrades, from, this.M)) set.run(JSON.stringify(new this.M(row)), String(row.id));
      db.prepare('INSERT INTO _cluub_versions (store, version) VALUES (?, ?) ON CONFLICT(store) DO UPDATE SET version = excluded.version').run(this.name, target);
      db.exec('COMMIT');
    } catch (e) {
      db.exec('ROLLBACK');
      throw new Error(`Could not upgrade table ${this.name} in ${file} from version ${from} to ${target}: ${e.message} Nothing was changed.`);
    }
  }
  row(r) {
    try { return new this.M(JSON.parse(r.data)); }
    catch (e) { throw new Error(`A ${this.label()} row in the ${this.name} table no longer fits the model: ${e.message}. If the model changed, add an \`upgrade\` block to the store, or fix the row.`); }
  }
  // Changes when another connection (another worker, or another program) commits to this database file.
  stamp() { return (this.q.version ||= this.db.prepare('PRAGMA data_version')).get().data_version; }
  // A change in one piece, also for other processes that use this file. In a transaction, that is the piece.
  change(fn) {
    return this.alone(() => {
      const own = !requestContext()?.tx;
      let out;
      if (own) this.q.begin.run();
      try { out = fn(); if (own) this.q.commit.run(); }
      catch (e) { if (own) try { this.q.rollback.run(); } catch { /* already undone */ } throw e; }
      this.changed?.();
      return out;
    });
  }
  now(id) { const r = this.q.one.get(String(id)); if (!r) throw new NotFound(msg.notFound(this.label(), id)); return this.row(r); }
  all() { return this.alone(() => this.q.all.all().map((r) => this.row(r))); }
  find(id) { return this.alone(() => { const r = this.q.one.get(String(id)); return r ? this.row(r) : null; }); }
  get(id) { return this.alone(() => this.now(id)); }
  async add(item) {
    const m = item instanceof this.M ? new this.M(item.toJSON()) : new this.M(item);
    return this.change(() => this.addNow(m));
  }
  addNow(m) {
    if (m.id === undefined || m.id === '') m.id = String(this.q.nextId.get(this.name, (this.q.maxId.get().n || 0) + 1).n);
    if (this.q.one.get(m.id)) throw new Fail(`${this.label()} "${m.id}" already exists`, 409);
    this.checkUniqueNow(m);
    try { this.q.insert.run(m.id, JSON.stringify(m)); }
    catch (e) { if (/UNIQUE/i.test(e.message)) throw new Fail(`${this.label()} with the same ${(this.unique || []).join(' or ') || 'id'} already exists`, 409); throw e; }
    return new this.M(m.toJSON());
  }
  async update(id, changes) {
    const patch = changes instanceof Model ? changes.toJSON() : (changes || {});
    return this.change(() => {
      const current = this.now(id);
      const m = new this.M({ ...current.toJSON(), ...patch, id: current.id });
      this.checkUniqueNow(m, m.id);
      try { this.q.update.run(JSON.stringify(m), m.id); }
      catch (e) { if (/UNIQUE/i.test(e.message)) throw new Fail(`${this.label()} with the same ${(this.unique || []).join(' or ')} already exists`, 409); throw e; }
      return new this.M(m.toJSON());
    });
  }
  remove(id) { return this.change(() => { this.now(id); this.q.remove.run(String(id)); return true; }); }
  count() { return this.alone(() => Number(this.q.count.get().n)); }
  clear() { return this.change(() => { this.q.clear.run(); this.q.resetId.run(this.name); }); }
}

// node:sqlite ships with Node 22.13+ (and 23.4+). Loaded only by apps that use it.
export async function loadSqlite() {
  try { return await import('node:sqlite'); }
  catch { throw new Error(`SQLite stores need Node 22.13 or newer (you have ${process.version}). Upgrade Node, or use \`saved in "storage/x.json"\`.`); }
}

// Reads .env. Real environment variables win over .env, as in most tools.
// Supports `export KEY=value`, quotes, and `# comments` after unquoted values.
export function parseEnv(text) {
  const out = {};
  for (const line of text.split('\n')) {
    const m = line.match(/^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/);
    if (!m) continue;
    let v = m[2];
    const q = v.match(/^(["'])(.*?)\1\s*(?:#.*)?$/); // "value" or "value" # comment
    if (q) v = q[2];
    else v = v.replace(/\s+#.*$/, '');
    out[m[1]] = v;
  }
  return out;
}
export function loadEnv(root) {
  const file = path.join(root, '.env');
  const fromFile = fs.existsSync(file) ? parseEnv(fs.readFileSync(file, 'utf8')) : {};
  return { ...fromFile, ...process.env };
}

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.map': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.ico': 'image/x-icon', '.webp': 'image/webp', '.woff2': 'font/woff2' };
const CSP = "default-src 'self'; img-src 'self' data: https:; style-src 'self'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'";
const MAX_BODY = 1_000_000; // bytes
// Does an Accept-Encoding header allow this one? (`br;q=0` refuses it.)
const accepts = (header, encoding) => String(header || '').toLowerCase().split(',').some((x) => { const [name, ...rest] = x.trim().split(/\s*;\s*/); return name === encoding && !rest.some((p) => /^q=0(\.0*)?$/.test(p)); });
const CSRF_PATH = '/_cluub/csrf';
const BATCH_PATH = '/_cluub/batch';
const MAX_SAML_BODY = 256 * 1024; // a posted SAMLResponse (form-encoded)

// Load generated npm imports (codegen's npmModule) for tests: written under node_modules so
// bare package names resolve from the project, like dist/npm.mjs does for the server.
export async function loadNpmImports(root, code) {
  if (!code) return null;
  const file = path.join(root, 'node_modules', '.cache', 'cluub', 'npm.mjs');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, code);
  try { return (await import(`${pathToFileURL(file).href}?v=${Date.now()}`)).default; }
  catch (e) {
    const missing = e.message.match(/Cannot find (?:package|module) '([^']+)'/)?.[1];
    throw new Error(missing ? `The npm package "${missing}" is not installed. Run \`npm install ${missing}\` in the project.` : `Could not load the npm packages: ${e.message}`);
  }
}

// Stack traces of the server program name .clb files and lines: Node applies the source map that
// instantiate() embeds (Node 20+; older versions show generated lines, and messages still name the .clb line).
export function enableSourceMaps() { process.setSourceMapsEnabled?.(true); }

// dist/server.js with its source map (dist/server.js.map), under a stable name: its file URL. The map's
// .clb paths are relative to it, so stack frames and debuggers find the real files in the project, and a
// rebuild in `cluub dev` replaces the program (and its map) instead of adding one.
//
// `cluub build` also writes the programs as modules (server.mjs, client.mjs). They run as they are, so a built app
// makes no code from text; `cluub dev` writes only the text, which it can swap while the server keeps running.
async function programModule(file) {
  let at;
  try { at = fs.statSync(file).mtimeMs; } catch { return null; }
  const name = `${pathToFileURL(file).href}?v=${at}`;
  const mod = await import(name);
  return { make: mod.default, numbers: mod.numbers, name, code: fs.readFileSync(file, 'utf8') };
}
export async function loadServerProgram(dist, R) {
  enableSourceMaps();
  const mod = await programModule(path.join(dist, 'server.mjs'));
  if (mod) {
    const prog = startModule(mod.make, R, mod);
    useNumbers(prog.services, mod.numbers);
    return { code: mod.code, prog };
  }
  const file = path.join(dist, 'server.js');
  const code = fs.readFileSync(file, 'utf8');
  let map = null;
  try { map = JSON.parse(fs.readFileSync(`${file}.map`, 'utf8')); } catch { /* built without a map */ }
  return { code, prog: instantiate(code, R, { name: pathToFileURL(file).href, map }) };
}

// worker: this process is one of `cluub start --workers N` (see runServer): rate limits and live updates go
// through the primary process. leader: this process runs the schedules and the upload clean-up (one per app).
let devSecret = null, devSecretShown = false; // the temporary session secret of `cluub dev` (see below)
export async function startServer({ root, dist, port, dev = false, quiet = false, buildId = String(Date.now()), worker = false, leader = true, reload = null }) {
  const env = loadEnv(root);
  const settings = {};
  const R = createBackendR({ env, settings });
  // npm packages imported by clients: a real ES module next to server.js, resolved from the project's node_modules.
  const npmFile = path.join(dist, 'npm.mjs');
  if (fs.existsSync(npmFile)) R.npm = (await import(`${pathToFileURL(npmFile).href}?v=${buildId}`)).default;
  const { code: serverCode, prog } = await loadServerProgram(dist, R);
  Object.assign(settings, prog.app.settings);
  const sqlite = Object.values(prog.stores).some((s) => s.engine === 'sqlite') ? await loadSqlite() : null;
  // Sessions are signed with CLUUB_SECRET. Development makes one up (sessions end on restart);
  // production refuses to start without it when the app signs users in.
  R.mailer = createMailer(env, { dev, log: quiet ? () => {} : console.log });
  if (prog.app.files) R.files = createFileStorage(env, root);
  const maxUpload = parseSize(settings.maxUpload, 10 * 1024 * 1024);
  const usesOAuth = prog.apis.some((a) => a.routes.some((r) => r.method === 'OAUTH'));
  // Sign-in with an identity provider sends visitors back to CLUUB_URL; in production it must be set.
  if (usesOAuth && !dev && !env.CLUUB_URL) throw new Error('This app signs users in with an identity provider (Google, GitHub, Microsoft, Okta or SAML), so it needs its public address. Set CLUUB_URL (for example https://shop.example.com) in the environment or .env.');
  // appUrl (links in emails, such as password resets) would otherwise come from the request's Host header,
  // which the visitor chooses: in production the address must be set.
  if (!dev && !env.CLUUB_URL && /\bR\.appUrl\(/.test(serverCode)) throw new Error('This app uses appUrl (for links such as password resets), so it needs its public address: without it the links would use whatever address the visitor sent. Set CLUUB_URL (for example https://shop.example.com) in the environment or .env.');
  const privateFiles = String(settings.files || '').toLowerCase() === 'private';
  const usesAuth = privateFiles || usesOAuth || prog.apis.some((a) => a.guard || a.routes.some((r) => r.guard)) || /R\.(signIn|makeToken|checkToken)\b/.test(serverCode);
  if (usesAuth && !R.authSecret) {
    if (!dev) throw new Error('This app signs users in, so it needs a secret for sessions. Set CLUUB_SECRET (at least 32 random characters) in the environment or .env, for example with: node -e "console.log(crypto.randomBytes(32).toString(\'hex\'))"');
    // One temporary secret per process: `cluub dev` restarts the server after a backend edit, and the
    // visitors signed in at that moment stay signed in (a new secret would sign everyone out).
    R.authSecret = devSecret ||= crypto.randomUUID() + crypto.randomUUID();
    if (!quiet && !devSecretShown) { devSecretShown = true; console.log(`${c('33')}! No CLUUB_SECRET set: using a temporary one, so sign-ins end when you stop the dev server.${c('0')}`); }
  } else if (usesAuth && R.authSecret.length < 32) throw new Error('CLUUB_SECRET is too short. Use at least 32 random characters.');
  // With workers, the counters live in the primary process, so a visitor's limit holds whichever worker answers.
  const requestLimits = worker ? ipcLimiter() : createLimiter();
  if (worker) { R.limits = requestLimits; shareLiveUpdates(R); }
  const rateLimit = parseLimit(settings.rateLimit);
  // loginLimit: sign-in routes (they sign someone in or check a password) per visitor address; 10 a minute unless set.
  const loginLimit = parseLimit(settings.loginLimit) || { max: 10, ms: 60000 };
  const timeout = parseDuration(settings.timeout), cors = parseCors(settings.cors);
  // CLUUB_TRUST_PROXY: 1 (or true) for one proxy in front of the app, or the number of proxies (see clientIp).
  const trustProxy = /^(true|[1-9]\d?)$/i.test(String(env.CLUUB_TRUST_PROXY || '').trim()) ? (Number(env.CLUUB_TRUST_PROXY) || 1) : 0;
  // Logs, metrics and traces (runtime/observe.js). In JSON log mode the coloured lines below are not printed.
  const obs = createObserver({ env, app: prog.app.name, write: logLine });
  const pretty = !quiet && !obs.json;
  // Background jobs (`run ... later`): a failed try is retried after CLUUB_JOB_RETRY_MS (1 second), then
  // twice that, and so on, 3 times; the last failure is logged like a request error.
  const logJob = (level, e, where) => obs.log(level, { msg: level === 'error' ? 'job failed' : 'job retry', where, message: e.message, ...(clbLocation(e) ? { at: clbLocation(e) } : {}) })
    || (!quiet && console.error(`${c(level === 'error' ? '31' : '33')}${level === 'error' ? '✗' : '!'} ${where}: ${e.message}${level === 'error' ? ' (gave up after 3 retries)' : ' (will retry)'}${c('0')}`));
  R.jobs = createJobs({ retryMs: env.CLUUB_JOB_RETRY_MS !== undefined && Number(env.CLUUB_JOB_RETRY_MS) >= 0 ? Number(env.CLUUB_JOB_RETRY_MS) : 1000,
    onRetry: (e, job) => logJob('warn', e, `job ${job.name}`), onError: (e, where) => logJob('error', e, where) });
  // Memory and JSON-file stores live in each process: with several workers they would drift apart.
  if (worker && leader && !quiet) {
    const local = Object.entries(prog.stores).filter(([, s]) => !s.engine).map(([n, s]) => `${n} (${s.file ? 'JSON file' : 'memory'})`);
    if (local.length) console.warn(`${c('33')}! These stores keep their data inside each worker, so workers won't see each other's changes: ${local.join(', ')}. Use \`saved in sqlite\`, postgres, mysql or mongo with --workers, or run one worker.${c('0')}`);
  }
  for (const k of ['ask', 'stream']) { const f = R.ai[k]; R.ai[k] = (...a) => { obs.ai(); return f(...a); }; }
  const backend = createBackend(prog, R, {
    dev,
    fetchImpl: globalThis.fetch,
    storeFactory: storeFactoryFor(root, sqlite),
    saml: createSaml(),
    onError: (e, where) => obs.log('error', { msg: 'error', where, message: e.message, ...(clbLocation(e) ? { at: clbLocation(e) } : {}) }) || console.error(`${c('31')}✗ ${where}: ${e.message}${clbLocation(e) ? ` (at ${clbLocation(e)})` : ''}${c('0')}${dev && e.stack && !e.status ? '\n' + e.stack.split('\n').slice(1, 4).join('\n') : ''}`),
  });
  // Load file stores now, so a broken data file stops startup with a clear message
  // instead of failing every request later.
  for (const name of Object.keys(prog.stores)) backend.get(name);
  // PostgreSQL stores connect, create their tables and run upgrades before the server takes requests.
  for (const name of Object.keys(prog.stores)) {
    const s = backend.get(name);
    if (s.ready) { try { await s.ready; } catch (e) { await closePostgres(); throw new Error(`Store ${name}: ${e.message}`); } }
  }
  await backend.seedStores();

  const reloadClients = new Set();
  const publicDir = path.join(dist, 'public');

  // The api answer, or 503 when it takes longer than the app's `timeout` (the work itself can't be stopped).
  const dispatch = (...a) => {
    const work = backend.dispatch(...a);
    if (!timeout) return work;
    let timer;
    const late = new Promise((resolve) => { timer = setTimeout(() => resolve({ status: 503, timedOut: true, body: { error: { code: 'timeout', message: 'The server took too long to answer. Please try again.' } } }), timeout); timer.unref?.(); });
    return Promise.race([work, late]).finally(() => clearTimeout(timer));
  };
  const routesAt = (p) => backend.routes.filter((r) => r.re.test(p));
  const isApiPath = (p, found) => p === ME_PATH || p === UPLOAD_PATH || p === CSRF_PATH || p === BATCH_PATH || found.length > 0;
  // The route a request matched, as a pattern, so metrics and traces never hold ids or other values.
  const routeOf = (p, method, found) => (found.find((r) => r.method === method) || found[0])?.path
    || ([ME_PATH, UPLOAD_PATH, CSRF_PATH, '/health', '/ready', '/metrics'].includes(p) ? p : p.startsWith(FILES_PATH) ? `${FILES_PATH}{id}` : p.startsWith('/_cluub/') ? '/_cluub/*' : 'page');
  // Readiness (/ready): every saved store answers a lookup within 2 seconds, and the server is not shutting down.
  let draining = false;
  const saved = Object.keys(prog.stores).filter((n) => prog.stores[n].file || ['postgres', 'mysql', 'mongo'].includes(prog.stores[n].engine));
  const readiness = async () => {
    if (draining) return { ready: false, reason: 'shutting down' };
    for (const name of saved) {
      let t;
      const probe = Promise.resolve().then(() => backend.get(name).find('_cluub_ready')).then(() => null, (e) => e.message);
      const late = new Promise((r) => { t = setTimeout(() => r('no answer within 2 seconds'), 2000); t.unref?.(); });
      const problem = await Promise.race([probe, late]).finally(() => clearTimeout(t));
      if (problem) return { ready: false, reason: `store ${name}: ${problem}` };
    }
    return { ready: true };
  };
  // CLUUB_WORKER_HEADER=1: every answer names the process that gave it (for checking a cluster; off by default).
  const workerHeader = env.CLUUB_WORKER_HEADER === '1';
  const metricsToken = env.CLUUB_METRICS_TOKEN ? String(env.CLUUB_METRICS_TOKEN) : null;
  let inFlight = 0;

  // Server rendering: dist/client.js holds the whole frontend program. `cluub dev` writes a new one on every save,
  // also when the server keeps running, so it is read again when the file changes.
  const bootId = (worker && process.env.CLUUB_BOOT_ID) || nodeCrypto.randomBytes(6).toString('base64url');
  const clientFile = path.join(dist, 'client.js');
  const serverRender = String(settings.serverRender || 'on').trim().toLowerCase() !== 'off';
  let frontend = null, frontendAt = null;
  if (serverRender && !dev) {
    try {
      const mod = await programModule(path.join(dist, 'client.mjs'));
      if (mod) frontend = startModule(mod.make, makeR({ h, ...serverSide(B) }), mod);
    } catch (e) { console.error(`${c('33')}! The pages can't be drawn on the server, so the browser draws them: ${e?.message || e}${c('0')}`); }
  }
  const frontendProgram = () => {
    let at = null;
    if (frontend && !dev) return frontend;
    try { at = fs.statSync(clientFile).mtimeMs; } catch { return frontend; } // none, or being written just now
    if (at !== frontendAt) { frontend = instantiate(fs.readFileSync(clientFile, 'utf8'), makeR({ h, ...serverSide(B) }), { name: pathToFileURL(clientFile).href }); frontendAt = at; }
    return frontend;
  };
  // The empty page, and which pages have a file of their own. They are kept for a second, so that a new build is seen.
  let shell = null, shellAt = -Infinity, version = null;
  const ownFile = new Map();
  const readShell = () => {
    const now = performance.now();
    if (dev || now - shellAt > 1000) {
      // Missing for a moment while a new build is written: the last one is used until then.
      try { shell = fs.readFileSync(path.join(publicDir, 'index.html'), 'utf8'); } catch (e) { if (shell === null) throw e; return shell; }
      shellAt = now; ownFile.clear(); version = /"\/_cluub\/v-(\w+)\/boot\.js"/.exec(shell)?.[1] || null;
    }
    return shell;
  };
  const hasOwnFile = (n) => {
    if (!ownFile.has(n)) ownFile.set(n, fs.existsSync(path.join(publicDir, '_cluub', 'pages', `${n}.js`)));
    return ownFile.get(n);
  };
  // Is this the version of the files on disk right now? index.html, which names it, goes first in a new build and comes back last.
  let named = null, namedAt = 0;
  const isCurrent = (v) => {
    try {
      const file = path.join(publicDir, 'index.html'), at = fs.statSync(file).mtimeMs;
      if (at !== namedAt) { named = /"\/_cluub\/v-(\w+)\/boot\.js"/.exec(fs.readFileSync(file, 'utf8'))?.[1]; namedAt = at; }
      return named === v;
    } catch { return false; }
  };
  // The page as HTML with the data it loaded, or null to send the empty page (the browser then draws it).
  async function servePage(req, res, url, secure) {
    const front = frontendProgram();
    if (!front) return false;
    const ip = clientIp(req, trustProxy), ctx0 = ctxFromHeaders(req.headers), at = `${bootId}.${R.live.seq}`;
    // A get call of the page, made as this visitor. Only routes that change nothing and call nothing outside the
    // app (r.safe, from the compiler); the browser makes the others. Each counts toward rateLimit.
    const ask = async (u) => {
      const p = new URL(u, 'http://localhost').pathname.replace(/\/+$/, '') || '/';
      const route = backend.routes.find((r) => r.method === 'GET' && r.re.test(p));
      if (p !== ME_PATH && (!route?.safe || route.login || route.oauth)) return null;
      if (rateLimit && await requestLimits.take(ip, rateLimit)) return null;
      const r = await dispatch('GET', u, null, { ...ctx0, ip, host: req.headers.host, proto: secure ? 'https' : 'http' });
      if (r.stream || r.redirect || r.session !== undefined || r.cookies?.length || r.status >= 500 || r.status === 429) return null;
      return { status: r.status, body: r.body };
    };
    let saved = null;
    try { saved = decodeURIComponent(/(?:^|;\s*)cluub_theme=([^;]+)/.exec(String(req.headers.cookie || ''))?.[1] || ''); } catch { /* not ours */ }
    const theme = front.themes?.includes(saved) ? saved : settings.theme || null; // a cookie is shared by all apps on this host
    // Fills the empty page: as HTML, with the answers it used.
    const fill = (page) => {
      let html = readShell();
      const put = (from, to) => { html = html.replace(from, () => to); };
      if (page.html) put('<div id="app"></div>', `<div id="app">${page.html}</div>`);
      if (page.title) put(/<title>[^<]*<\/title>/, `<title>${escapeHtml(page.title)}</title>`);
      if (theme) put('<html ', `<html data-theme="${escapeHtml(theme)}" `);
      // A page without anything to run is only HTML: no scripts, no data. (`cluub dev` keeps them for hot updates.)
      if (page.still && !dev) return html.replace(/<link rel="modulepreload"[^>]*>\n?/g, '').replace(/<script type="module"[^>]*><\/script>\n?/, '');
      // The page's own files, when the build put them apart: asked for at once, not after the scripts before them.
      const own = (page.parts || []).filter(hasOwnFile);
      const base = version ? `/_cluub/v-${version}` : '/_cluub';
      if (own.length) put('</head>', `${own.map((n) => `<link rel="modulepreload" href="${base}/pages/${n}.js">\n`).join('')}</head>`);
      put('<script type="module"', `<script type="application/json" id="cluub-data">${scriptJson({ at, html: !!page.html, answers: page.answers || [], ...(page.waiting ? { late: page.waiting } : {}) })}</script>\n<script type="module"${page.waiting ? ' async' : ''}`);
      return html;
    };
    // Made for this visitor, now: never kept by the browser or a proxy. (no-store: Back asks again, after a sign-out or with another theme.)
    const headers = { 'content-type': MIME['.html'], 'cache-control': 'no-store', 'content-security-policy': CSP };
    // A page whose data takes long goes out at once as it is, with its scripts; the answers follow in the same
    // response, and the browser waits for them instead of asking again. (x-accel-buffering: nginx passes it on at once.)
    const early = req.method === 'GET' ? (page) => {
      const html = fill(page), end = html.lastIndexOf('</body>');
      res.writeHead(200, { ...headers, 'x-accel-buffering': 'no' });
      res.write(html.slice(0, end));
    } : null;
    const more = (m) => { if (!res.destroyed) res.write(`<script type="application/json" class="cluub-late">${scriptJson(m)}</script>\n<script type="application/json"></script>\n`); }; // the empty one: the one before it is complete
    const page = await renderPage(front, { path: url.pathname + url.search, ask, theme, tick: setImmediate, early, more });
    if (page.sent) { res.end('</body>\n</html>\n'); return true; }
    const to = page.redirect && encodeURI(page.redirect).replace(/%25/g, '%'); // letters outside English, as in url.pathname
    if (to && to.split('?')[0] !== url.pathname) { res.writeHead(302, { location: to, 'cache-control': 'no-store' }); res.end(); return true; }
    const html = fill(page);
    res.writeHead(200, { ...headers, 'content-length': Buffer.byteLength(html) });
    res.end(html);
    return true;
  }

  // Requests that offer to switch to HTTP/2 (curl --http2, some proxies) are answered as usual; only live updates
  // become a WebSocket. (Node 24.9+ asks this function; before that, see `upgrade` below.)
  const isLive = (req) => String(req.url || '').split('?')[0] === '/_cluub/live';
  // A request that fails in a way nothing else handles gets a 500 (or is cut off, when its answer has begun): it must
  // never stop the server. A visitor who leaves while sending gets nothing and is not an error.
  const server = http.createServer({ shouldUpgradeCallback: isLive }, (req, res) => {
    handle(req, res).catch((e) => {
      if (e?.visitorLeft) { res.destroy(); return; }
      console.error(`${c('31')}✗ ${req.method} ${String(req.url).split('?')[0]}: ${e?.stack || e}${c('0')}`);
      if (res.headersSent || res.destroyed) { res.destroy(); return; }
      send(res, 500, { error: { code: 'internal', message: 'Something went wrong on the server.' } });
    });
  });
  const handle = async (req, res) => {
    const t0 = Date.now();
    const trace = obs.start(req.headers);
    let url, pathname, cleanPath = '/', found = []; // found: the api routes at this address, looked up once
    inFlight++;
    res.on('close', () => {
      inFlight--;
      obs.finish(trace, { method: req.method, route: routeOf(cleanPath, req.method, found), status: res.statusCode });
    });
    if (workerHeader) res.setHeader('x-cluub-worker', String(process.pid));
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'same-origin');
    res.setHeader('X-Frame-Options', 'DENY');
    try { url = new URL(req.url, 'http://localhost'); pathname = decodeURIComponent(url.pathname); }
    catch { send(res, 400, { error: { code: 'bad_url', message: 'The request address is not valid.' } }); return; }
    cleanPath = url.pathname.replace(/\/+$/, '') || '/';
    found = routesAt(cleanPath);
    const secure = req.socket.encrypted || (trustProxy && req.headers['x-forwarded-proto'] === 'https');
    const api = isApiPath(cleanPath, found);

    // CORS (app setting cors): only the listed origins may call the api from their pages.
    if (api && cors) {
      const origin = String(req.headers.origin || '').toLowerCase();
      const allowed = origin && (cors.any || cors.origins.has(origin));
      res.setHeader('vary', 'Origin');
      if (allowed) {
        res.setHeader('access-control-allow-origin', cors.any ? '*' : req.headers.origin);
        if (!cors.any) res.setHeader('access-control-allow-credentials', 'true');
        res.setHeader('access-control-expose-headers', 'retry-after, x-cluub-stream, x-cluub-csrf');
      }
      if (req.method === 'OPTIONS') {
        if (!allowed) { send(res, 403, { error: { code: 'cors', message: 'This origin may not call the api.' } }); return; }
        res.writeHead(204, { 'access-control-allow-methods': 'GET, POST, PUT, PATCH, DELETE', 'access-control-allow-headers': 'content-type, x-cluub-csrf, x-cluub-ai-key, x-cluub-ai-provider, x-file-name', 'access-control-max-age': '600' });
        res.end(); return;
      }
    }
    // CSRF: every browser gets a random cluub_csrf cookie; a signed-in request that changes something must
    // repeat it in the x-cluub-csrf header, which another site's page can't read or set.
    const cookie = String(req.headers.cookie || '');
    let csrfToken = /(?:^|;\s*)cluub_csrf=([A-Za-z0-9_-]{16,128})(?:;|$)/.exec(cookie)?.[1] || null;
    // (Not with /_cluub/v-HASH/ files: a cache in front of the server may keep those for everyone.)
    if (!csrfToken && (api || req.method === 'GET') && !cleanPath.startsWith('/_cluub/v-')) {
      csrfToken = nodeCrypto.randomBytes(24).toString('base64url');
      res.setHeader('set-cookie', [`cluub_csrf=${csrfToken}; Path=/; SameSite=Lax${secure ? '; Secure' : ''}`]);
    }
    if (cleanPath === CSRF_PATH && req.method === 'GET') { res.setHeader('cache-control', 'no-store'); send(res, 200, { token: csrfToken }); return; }
    // The identity provider's SAML post can't carry the header; the signed response, InResponseTo and the
    // request cookie prove it instead (runtime/saml.js).
    const samlCallback = req.method === 'POST' && found.some((r) => r.oauth === 'callback' && r.provider === 'saml');
    if (api && !samlCallback && !['GET', 'HEAD', 'OPTIONS'].includes(req.method) && /(?:^|;\s*)cluub_session=/.test(cookie)) {
      const sent = String(req.headers['x-cluub-csrf'] || '');
      const fresh = !/(?:^|;\s*)cluub_csrf=([A-Za-z0-9_-]{16,128})(?:;|$)/.test(cookie); // none, or a broken one: a new one was just set
      if (!sent || sent !== csrfToken) {
        if (fresh) res.setHeader('x-cluub-csrf', 'retry'); // the browser now has the cookie: try once more
        send(res, 403, { error: { code: 'csrf', message: 'This request is missing its security token. Reload the page and try again.' } });
        if (pretty) logLine(`${color(403)}${req.method} ${url.pathname} 403 (CSRF token)${c('0')}`);
        return;
      }
    }

    // Batches: {"requests": [{"url": "/api/a"}, ...]} -> {"responses": [{status, body} | {again: true}]}. Only GET
    // api routes, at most 20; each counts toward rateLimit and has the app's timeout. A route that streams or
    // redirects answers {again: true}, and the page asks for it on its own; so does a sign-in route (one that
    // signs someone in or checks a password), which is never run in a batch, so loginLimit always applies.
    if (cleanPath === BATCH_PATH && req.method === 'POST') {
      const buf = await readBody(req, MAX_BODY);
      if (!buf) { tooLarge(req, res, 'Request body is larger than 1 MB.'); return; }
      let list;
      try { list = JSON.parse(buf.toString('utf8')).requests; } catch { list = null; }
      if (!Array.isArray(list) || !list.length || list.length > 20 || !list.every((x) => typeof x?.url === 'string' && x.url.startsWith('/') && !x.url.startsWith('//'))) {
        send(res, 400, { error: { code: 'bad_batch', message: 'Send {"requests": [{"url": "/api/..."}]} with 1 to 20 GET requests.' } }); return;
      }
      const ip = clientIp(req, trustProxy);
      const proto = secure ? 'https' : 'http';
      const ctx0 = ctxFromHeaders(req.headers);
      const responses = await Promise.all(list.map(async ({ url: u }) => {
        let p;
        try { p = new URL(u, 'http://localhost').pathname.replace(/\/+$/, '') || '/'; decodeURIComponent(p); } catch { return { status: 400, body: { error: { code: 'bad_url', message: 'The request address is not valid.' } } }; }
        if (!backend.routes.some((r) => r.method === 'GET' && !r.oauth && r.re.test(p)) && p !== ME_PATH) return { again: true };
        if (backend.routes.some((r) => r.method === 'GET' && r.login && r.re.test(p))) return { again: true };
        const wait = rateLimit ? await requestLimits.take(ip, rateLimit) : 0;
        if (wait) return { status: 429, body: { error: tooMany('Too many requests', wait).toJSON() } };
        const r = await dispatch('GET', u, null, { ...ctx0, ip, host: req.headers.host, proto });
        if (r.stream || r.redirect || r.session !== undefined || r.cookies?.length) return { again: true };
        if (pretty) logLine(`${color(r.status)}GET ${p} ${r.status}${c('0')} ${c('2')}(batch)${c('0')}`);
        return r.json !== undefined ? { status: r.status, json: r.json } : { status: r.status, body: r.body };
      }));
      res.setHeader('cache-control', 'no-store');
      send(res, 200, null, `{"responses":[${responses.map((r) => (r.json !== undefined ? `{"status":${r.status},"body":${r.json}}` : JSON.stringify(r))).join(',')}]}`);
      return;
    }
    // Uploads: the raw file is the body; its name travels in x-file-name.
    if (cleanPath === UPLOAD_PATH && req.method === 'POST') {
      const wait = rateLimit ? await requestLimits.take(clientIp(req, trustProxy), rateLimit) : 0;
      if (wait) { res.setHeader('retry-after', String(wait)); send(res, 429, { error: tooMany('Too many requests', wait).toJSON() }); return; }
      const bytes = await readBody(req, maxUpload);
      if (!bytes) { tooLarge(req, res, `The file is larger than ${Math.round(maxUpload / 1024 / 1024 * 10) / 10} MB.`); return; }
      let name = 'file';
      try { name = decodeURIComponent(String(req.headers['x-file-name'] || 'file')); } catch { /* keep "file" */ }
      const upload = { name, type: req.headers['content-type'], bytes: new Uint8Array(bytes) };
      const r = await dispatch('POST', UPLOAD_PATH, upload, { ...ctxFromHeaders(req.headers), ip: clientIp(req, trustProxy) });
      send(res, r.status, r.body);
      if (pretty) logLine(`${color(r.status)}POST ${UPLOAD_PATH} ${r.status}${c('0')} ${c('2')}${Date.now() - t0}ms${c('0')}`);
      return;
    }
    // Uploaded files. Only common image types are shown in the page; everything else downloads, so an
    // uploaded HTML or SVG file can never run scripts on this site.
    if (cleanPath.startsWith(FILES_PATH) && (req.method === 'GET' || req.method === 'HEAD') && prog.app.files) {
      const id = cleanPath.slice(FILES_PATH.length);
      // Private files: the address must carry a valid key, given to this visitor within the last hour.
      if (privateFiles) {
        const user = await verifySession(ctxFromHeaders(req.headers).session, R.authSecret);
        const key = url.searchParams.get('key');
        if (!key || !(await checkFileKey(R.authSecret, id, key, user?.id))) {
          send(res, 403, { error: { code: 'forbidden', message: key ? 'This file address has expired or belongs to someone else. Reload the page to get a new one.' : 'This file is private.' } });
          return;
        }
      }
      const f = /^[A-Za-z0-9_-]{32}$/.test(id) ? await R.files.get(id).catch((e) => { console.error(`${c('31')}✗ file ${id}: ${e.message}${c('0')}`); return null; }) : null;
      if (!f) { send(res, 404, { error: { code: 'not_found', message: 'No such file.' } }); return; }
      const inline = /^image\/(png|jpe?g|gif|webp|avif)$/.test(f.meta.type);
      res.writeHead(200, {
        'content-type': f.meta.type, 'content-length': f.bytes.length,
        'content-disposition': `${inline ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(wholeLetters(f.meta.name))}`,
        'content-security-policy': "default-src 'none'; sandbox", 'cache-control': privateFiles ? 'private, no-store' : 'private, max-age=3600',
      });
      res.end(req.method === 'HEAD' ? undefined : f.bytes);
      return;
    }
    if (cleanPath === ME_PATH || found.length) {
      const ip = clientIp(req, trustProxy);
      // rateLimit: api requests per visitor address. loginLimit: sign-in routes, counted on their own.
      const login = found.some((r) => (r.login || r.oauth === 'start') && r.method === req.method);
      const wait = (rateLimit ? await requestLimits.take(ip, rateLimit) : 0) || (login ? await requestLimits.take(`login:${ip}`, loginLimit) : 0);
      if (wait) {
        res.setHeader('retry-after', String(wait));
        send(res, 429, { error: tooMany(login ? 'Too many sign-in attempts' : 'Too many requests', wait).toJSON() });
        if (pretty) logLine(`${color(429)}${req.method} ${url.pathname} 429${c('0')}`);
        return;
      }
      let body = null;
      // The one exception to JSON-only bodies: the identity provider posts a SAML reply as a form
      // (HTTP-POST binding). The signed response, bound to this browser's request cookie, is the proof.
      const samlReply = req.method === 'POST' && found.some((r) => r.oauth === 'callback' && r.provider === 'saml');
      if (!['GET', 'HEAD', 'DELETE'].includes(req.method)) {
        const buf = await readBody(req, samlReply ? MAX_SAML_BODY : MAX_BODY);
        if (!buf) { tooLarge(req, res, `Request body is larger than ${samlReply ? '256 KB' : '1 MB'}.`); return; }
        const raw = buf.toString('utf8');
        if (raw && samlReply && /^application\/x-www-form-urlencoded\b/i.test(req.headers['content-type'] || '')) body = Object.fromEntries(new URLSearchParams(raw));
        else if (raw) {
          // JSON only: browsers can't send this content type cross-site without
          // permission (CORS preflight), which blocks cross-site request forgery.
          if (!/^application\/json\b/i.test(req.headers['content-type'] || '')) {
            send(res, 415, { error: { code: 'bad_content_type', message: 'Send the request body as JSON with the header Content-Type: application/json.' } }); return;
          }
          try { body = JSON.parse(raw); } catch { send(res, 400, { error: { code: 'bad_json', message: 'Request body must be valid JSON.' } }); return; }
        }
      }
      const proto = req.socket.encrypted ? 'https' : trustProxy && req.headers['x-forwarded-proto'] === 'https' ? 'https' : 'http';
      const r = await dispatch(req.method, url.pathname + url.search, body, { ...ctxFromHeaders(req.headers), ip, host: req.headers.host, proto });
      if (r.status === 429 && r.body?.error?.retryAfter) res.setHeader('retry-after', String(r.body.error.retryAfter));
      if (r.timedOut && pretty) console.error(`${c('31')}✗ ${req.method} ${url.pathname}: no answer within the app's timeout (${timeout} ms)${c('0')}`);
      const cookies = [...(res.getHeader('set-cookie') || []), ...(r.cookies || [])];
      if (r.session !== undefined) {
        const flag = req.socket.encrypted || req.headers['x-forwarded-proto'] === 'https' ? '; Secure' : '';
        cookies.push(r.session
          ? `cluub_session=${r.session}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${SESSION_DAYS * 86400}${flag}`
          : `cluub_session=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${flag}`);
      }
      if (cookies.length) res.setHeader('set-cookie', cookies);
      if (r.redirect) {
        if (r.error && pretty) logLine(`${c('33')}! ${url.pathname}: ${r.error.message}${c('0')}`);
        const location = wholeLetters(r.redirect).replace(/[^\x21-\x7e]+/g, encodeURIComponent); // a header holds plain characters only
        res.writeHead(r.status, { location, 'cache-control': 'no-store' }); res.end();
      } else if (r.text !== undefined) {
        res.writeHead(r.status, { 'content-type': r.contentType || 'text/plain; charset=utf-8', 'cache-control': 'no-store' }); res.end(r.text);
      // A cached route (`cache "30 seconds"`): the browser checks back with If-None-Match and gets 304 when unchanged.
      } else if (r.etag) {
        res.setHeader('cache-control', 'private, max-age=0'); res.setHeader('etag', r.etag);
        if (String(req.headers['if-none-match'] || '').split(',').map((x) => x.trim().replace(/^W\//, '')).includes(r.etag)) { res.writeHead(304); res.end(); }
        else send(res, r.status, null, r.json);
      } else if (r.stream) await sendStream(res, r.stream, (e) => console.error(`${c('31')}✗ ${req.method} ${url.pathname} stream: ${e.message}${c('0')}`));
      else if (r.json !== undefined) send(res, r.status, null, r.json);
      else send(res, r.status, r.body);
      if (pretty) logLine(`${color(r.status)}${req.method} ${url.pathname} ${r.status}${c('0')} ${c('2')}${Date.now() - t0}ms${c('0')}`);
      return;
    }
    // Health check for Docker, Kubernetes and load balancers. An api route at /health wins.
    if (cleanPath === '/health' && (req.method === 'GET' || req.method === 'HEAD')) {
      send(res, 200, { status: 'ok', uptime: Math.round(process.uptime()) });
      return;
    }
    // Readiness: 503 while a database is unreachable or the server is shutting down (Kubernetes readinessProbe).
    if (cleanPath === '/ready' && (req.method === 'GET' || req.method === 'HEAD')) {
      const r = await readiness();
      send(res, r.ready ? 200 : 503, r.ready ? { status: 'ready', jobs: R.jobs.size } : { status: 'not ready', reason: r.reason, jobs: R.jobs.size });
      return;
    }
    // Prometheus metrics, only with CLUUB_METRICS_TOKEN set and sent as a bearer token.
    if (cleanPath === '/metrics' && req.method === 'GET' && metricsToken) {
      const sent = String(req.headers.authorization || '').replace(/^Bearer\s+/i, '');
      const a = Buffer.from(sent), b = Buffer.from(metricsToken);
      if (a.length !== b.length || !nodeCrypto.timingSafeEqual(a, b)) { res.setHeader('www-authenticate', 'Bearer'); send(res, 401, { error: { code: 'unauthorized', message: 'Send the metrics token as Authorization: Bearer <CLUUB_METRICS_TOKEN>.' } }); return; }
      const mem = process.memoryUsage();
      res.writeHead(200, { 'content-type': 'text/plain; version=0.0.4; charset=utf-8', 'cache-control': 'no-store' });
      res.end(obs.metrics({
        cluub_process_resident_memory_bytes: ['Resident memory of the server process.', 'gauge', mem.rss],
        cluub_process_heap_used_bytes: ['JavaScript heap in use.', 'gauge', mem.heapUsed],
        cluub_http_in_flight_requests: ['Requests being answered now.', 'gauge', inFlight - 1],
        cluub_live_connections: ['Open live-update WebSockets.', 'gauge', live.size],
        cluub_jobs_queued: ['Background jobs queued, running or waiting to retry.', 'gauge', R.jobs.size],
      }));
      return;
    }
    if (dev && url.pathname === '/_cluub/reload') {
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' });
      // `cluub dev` passes its reload hub, which outlives server restarts: it tells a browser that
      // reconnects (Last-Event-ID: the build it runs) how to catch up, by a hot update or a reload.
      // A page's first connection says its build with ?since= (EventSource sends Last-Event-ID only on reconnects).
      if (reload) { reload.connect(res, req.headers['last-event-id'] || url.searchParams.get('since') || null); req.on('close', () => reload.disconnect(res)); return; }
      // Each build has an id; a browser that reconnects and sees a new id reloads.
      res.write(`data: ${buildId}\n\n`);
      reloadClients.add(res);
      req.on('close', () => reloadClients.delete(res));
      return;
    }
    // /_cluub/v-HASH/boot.js is /_cluub/boot.js. A browser may keep it while HASH is this build's; a page of another
    // build (an open tab, or another server during a deploy) gets this build's file, which it asks about again.
    const versioned = /^\/_cluub\/v-(\w+)\/(.*)$/.exec(pathname), keep = !dev && !!versioned && isCurrent(versioned[1]);
    let file = path.normalize(path.join(publicDir, versioned ? `/_cluub/${versioned[2]}` : pathname));
    if (!file.startsWith(publicDir)) { res.writeHead(403); res.end(); return; }
    let stat = null;
    try { stat = fs.statSync(file, { throwIfNoEntry: false }); } catch { /* not a name a file can have */ }
    if (!stat || stat.isDirectory()) {
      // A missing runtime or page module (/_cluub/...) or file (/logo.png) is a 404: answering with the app's
      // index.html would give a stale page a MIME error instead. Any other address is a page of the app.
      if (pathname.startsWith('/_cluub/') || MIME[path.extname(pathname).toLowerCase()]) {
        res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' });
        res.end('Not found');
        return;
      }
      file = path.join(publicDir, 'index.html');
      if (serverRender && (req.method === 'GET' || req.method === 'HEAD')) {
        try { if (await servePage(req, res, url, secure)) return; }
        catch (e) { if (res.headersSent) { res.end(); return; } console.error(`${c('33')}! Drawing ${url.pathname} on the server failed, so the browser draws it: ${e?.message || e}${c('0')}`); }
      }
    }
    // Any other static file is checked again on each use (no-cache) and answered with 304 while it is the same
    // file (ETag): after a redeploy, browsers get the new index.html and assets at once.
    if (!stat || stat.isDirectory()) stat = fs.statSync(file, { throwIfNoEntry: false });
    if (!stat) { send(res, 503, { error: { code: 'not_ready', message: 'The app is being built. Please try again.' } }); return; }
    const etag = `W/"${stat.size.toString(36)}-${Math.floor(stat.mtimeMs).toString(36)}"`;
    const headers = { 'content-type': MIME[path.extname(file)] || 'application/octet-stream', 'cache-control': dev ? 'no-store' : keep ? 'public, max-age=31536000, immutable' : 'no-cache' };
    if (!dev) headers.etag = etag;
    if (file.endsWith('.html')) headers['content-security-policy'] = CSP;
    if (!dev && String(req.headers['if-none-match'] || '').split(',').map((x) => x.trim()).includes(etag)) { res.writeHead(304, headers); res.end(); return; }
    // The smaller copies `cluub build` made. One that is older than its file is left alone.
    if (!dev) for (const [encoding, ext] of [['br', '.cluub-br'], ['gzip', '.cluub-gz']]) {
      const small = fs.statSync(file + ext, { throwIfNoEntry: false });
      if (!small || small.mtimeMs < stat.mtimeMs) continue;
      headers.vary = 'accept-encoding';
      if (accepts(req.headers['accept-encoding'], encoding)) { headers['content-encoding'] = encoding; file += ext; stat = small; break; }
    }
    headers['content-length'] = stat.size;
    res.writeHead(200, headers);
    if (req.method === 'HEAD') { res.end(); return; }
    fs.createReadStream(file).on('error', () => res.destroy()).pipe(res); // gone just now: a new build
  };

  // Live updates: browsers connect to /_cluub/live with a WebSocket and hear {"changed": "Orders"}.
  const live = new Set();
  const stopLive = R.live.subscribe((name) => { const f = wsFrame(JSON.stringify({ changed: name })); for (const s of live) s.write(f); });
  server.on('upgrade', (req, socket, head) => {
    socket.on('error', () => socket.destroy()); // a connection that breaks must never stop the server
    if (!isLive(req)) {
      // Before Node 24.9: the request was taken off the server, so it is handed back to be answered as usual. Its
      // body, if it has one, can't be read any more.
      if (Number(req.headers['content-length']) > 0 || req.headers['transfer-encoding'] || head?.length) { refuse(socket, '400 Bad Request'); return; }
      const res = new http.ServerResponse(req);
      res.shouldKeepAlive = false;
      res.assignSocket(socket);
      res.on('finish', () => { res.detachSocket(socket); socket.end(() => socket.destroy()); });
      server.emit('request', req, res);
      return;
    }
    const query = (req.url || '').split('?')[1];
    if (!acceptLive(req, socket, live, workerHeader ? `x-cluub-worker: ${process.pid}\r\n` : '')) return;
    // A page the server drew says when that was (?at=): if anything changed before it connected (workers count
    // the changes together, see shareLiveUpdates), it is told to load its data again.
    const at = new URLSearchParams(query || '').get('at');
    if (at && (at !== `${bootId}.${R.live.seq}` || R.live.pending)) socket.write(wsFrame(JSON.stringify({ changed: '*' })));
  });
  // Uploads that no saved item uses a day later are deleted: at start, then every 6 hours.
  const sweep = () => R.files.sweep?.(Date.now() - 864e5).then((n) => { if (n && pretty) console.log(`${c('2')}Deleted ${n} uploaded file${n === 1 ? '' : 's'} that nothing saved.${c('0')}`); }, (e) => console.error(`${c('31')}✗ cleaning up uploads: ${e.message}${c('0')}`));
  // With workers, only the leader cleans up and runs the schedules (`every "1 hour"` in services).
  const sweeper = prog.app.files && leader ? setInterval(sweep, 6 * 3600e3) : null;
  sweeper?.unref?.();
  if (prog.app.files && leader) setTimeout(sweep, 5000).unref?.();
  const stopSchedules = leader ? startSchedules(prog, backend, { onError: (e, where) => logJob('error', e, where) }) : () => {};
  const heartbeat = setInterval(() => { for (const s of live) { if (s.missed++ >= 2) { s.destroy(); live.delete(s); } else s.write(wsFrame('', 0x9)); } }, 30000);
  heartbeat.unref?.();

  // 0 asks the system for any free port (tests); nothing given means the app's port, else 3000.
  port = port === 0 || port === '0' ? 0 : Number(port || settings.port || 3000);
  await new Promise((resolve, reject) => {
    server.once('error', (e) => reject(e.code === 'EADDRINUSE' ? new Error(`Port ${port} is already in use. Stop the other program or run with --port ${port + 1}.`) : e));
    server.listen(port, resolve);
  });
  port = server.address().port; // the real one when 0 asked for any free port
  return {
    server, port,
    // SIGTERM: /ready turns 503, no new connections, in-flight requests get up to `wait` ms to finish.
    async shutdown(wait = 10000) {
      draining = true;
      server.close();
      stopSchedules();
      const until = Date.now() + wait;
      while (inFlight > 0 && Date.now() < until) await new Promise((r) => setTimeout(r, 50));
      // Background jobs get the rest of the time to finish (they can't be stopped part-way).
      await R.jobs.idle(Math.max(0, until - Date.now()));
      await this.close();
    },
    close() {
      for (const cl of reloadClients) cl.end();
      clearInterval(heartbeat); clearInterval(sweeper); stopLive(); stopSchedules();
      for (const s of live) s.destroy();
      server.closeAllConnections?.();
      // The last traces get up to 2 seconds to leave.
      const lastTraces = () => { let t; return Promise.race([obs.flush(), new Promise((r) => { t = setTimeout(r, 2000); })]).finally(() => clearTimeout(t)); };
      return new Promise((r) => server.close(r)).then(lastTraces).then(closePostgres);
    },
  };
}

// A streamed reply (stream ai): plain text pieces as they arrive. The first piece is read before the
// headers go out, so an error that happens right away still becomes a normal JSON error response.
async function sendStream(res, stream, onError) {
  const it = stream[Symbol.asyncIterator]();
  let first;
  try { first = await it.next(); }
  catch (e) { const er = errorResponse(e, 'stream', false); onError(e); send(res, er.status, er.body); return; }
  res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8', 'x-cluub-stream': '1', 'cache-control': 'no-cache', 'x-accel-buffering': 'no' });
  if (!first.done) res.write(first.value);
  try { for (let n = await it.next(); !n.done; n = await it.next()) res.write(n.value); }
  catch (e) { onError(e); }
  res.end();
}

// ---------- several processes (`cluub start --workers N`) ----------
// The primary process forks N workers that share the port. It keeps what must be shared: the rate-limit
// counters (rateLimit, loginLimit, aiLimit, aiBudget) and the live-update fan-out. One worker, the leader,
// runs the schedules and the upload clean-up. Memory, JSON-file and SAML replay data stay in each worker.
export function workerCount(v) {
  const s = String(v ?? '').trim().toLowerCase();
  if (s === 'auto') return Math.max(1, os.availableParallelism?.() || os.cpus().length || 1);
  const n = Number(s);
  return Number.isInteger(n) && n > 0 ? Math.min(n, 256) : 1;
}
// A limiter whose counters live in the primary: take() sends the key and limit, and waits for the answer.
function ipcLimiter() {
  const waiting = new Map();
  let next = 0;
  process.on('message', (m) => { if (m?.cluub === 'took' && waiting.has(m.id)) { waiting.get(m.id)(m.wait); waiting.delete(m.id); } });
  return {
    take(key, limit) {
      const id = ++next;
      return new Promise((resolve) => { waiting.set(id, resolve); process.send({ cluub: 'take', id, key, limit }); });
    },
    clear() {},
  };
}
// A store change or `notify` in one worker reaches the pages connected to every worker.
function shareLiveUpdates(R) {
  const local = R.live.publish.bind(R.live);
  // The primary counts the changes of all workers (R.live.seq); `pending`: own changes it hasn't counted yet.
  let seq = Number(process.env.CLUUB_LIVE_SEQ) || 0;
  const tell = (name) => { local(name); R.live.seq = seq; };
  R.live.seq = seq; R.live.pending = 0;
  R.live.publish = (name) => { tell(name); R.live.pending++; process.send({ cluub: 'live', name }); };
  process.on('message', (m) => {
    if (m?.cluub !== 'live') return;
    seq = R.live.seq = m.seq;
    if (m.own) R.live.pending--; else tell(m.name);
  });
}

// Runs the app as one process, or, with workers > 1, as a primary and that many workers. In a worker
// (forked by the primary) it starts that worker's server. Returns { port, shutdown(wait) }.
export async function runServer({ root, dist, port, workers, quiet = false, log = console.log }) {
  if (cluster.isWorker && process.env.CLUUB_CLUSTER === '1') {
    const srv = await startServer({ root, dist, port, quiet: quiet || process.env.CLUUB_LEADER !== '1', worker: true, leader: process.env.CLUUB_LEADER === '1' });
    process.on('message', (m) => { if (m?.cluub === 'shutdown') srv.shutdown(m.wait).then(() => process.exit(0), () => process.exit(1)); });
    // The primary handles SIGTERM and SIGINT and tells each worker; a worker ignores them itself.
    for (const sig of ['SIGTERM', 'SIGINT']) process.on(sig, () => {});
    process.send({ cluub: 'ready', port: srv.port });
    return Object.assign(srv, { worker: true });
  }
  const n = workerCount(workers ?? process.env.CLUUB_WORKERS);
  if (n <= 1) return startServer({ root, dist, port, quiet });
  return startCluster({ n, quiet, log });
}

function startCluster({ n, quiet, log }) {
  const limits = createLimiter();
  const slots = new Array(n).fill(null); // slot -> worker; slot 0 is the leader
  const crashes = new Array(n).fill(0);
  let stopping = false, liveSeq = 0;
  const bootId = nodeCrypto.randomBytes(6).toString('base64url');
  const say = (m) => { if (!quiet) log(m); };
  const fork = (i) => {
    const w = cluster.fork({ CLUUB_CLUSTER: '1', CLUUB_LEADER: i === 0 ? '1' : '0', CLUUB_WORKER_ID: String(i + 1), CLUUB_BOOT_ID: bootId, CLUUB_LIVE_SEQ: String(liveSeq) });
    w.slot = i; w.started = Date.now();
    slots[i] = w;
    w.on('message', (m) => {
      if (m?.cluub === 'take') w.send({ cluub: 'took', id: m.id, wait: limits.take(String(m.key), m.limit) });
      else if (m?.cluub === 'live') { liveSeq++; for (const o of slots) if (o && o.isConnected()) o.send({ cluub: 'live', name: m.name, seq: liveSeq, own: o === w }); }
      else if (m?.cluub === 'ready') w.emit('cluub-ready', m.port);
    });
    w.on('exit', (code, signal) => {
      if (slots[i] === w) slots[i] = null;
      if (stopping) return;
      // A worker that ran for a minute starts over at the shortest wait; one that keeps crashing waits longer.
      crashes[i] = Date.now() - w.started > 60000 ? 1 : crashes[i] + 1;
      const wait = Math.min(30000, 250 * 2 ** (crashes[i] - 1));
      say(`${c('31')}✗ Worker ${i + 1} stopped (${signal || `code ${code}`}); starting a new one in ${wait} ms.${c('0')}`);
      setTimeout(() => { if (!stopping) fork(i); }, wait); // keeps this process running, also when no worker is left
    });
    return w;
  };
  return new Promise((resolve, reject) => {
    let ready = 0, firstPort = null;
    // The first worker sets up the stores (tables, upgrades, seeds) before the others start.
    const start = (i) => {
      const w = fork(i);
      w.once('cluub-ready', (p) => {
        firstPort ??= p;
        ready++;
        if (i === 0) for (let j = 1; j < n; j++) start(j);
        if (ready < n) return;
        say(`${c('2')}${n} workers (process ids ${slots.map((x) => x?.process.pid).join(', ')})${c('0')}`);
        resolve({
          port: firstPort, workers: n,
          // SIGTERM: every worker drains through its own shutdown(); the primary exits when they are gone.
          async shutdown(wait = 10000) {
            stopping = true;
            const live = slots.filter((x) => x && x.isConnected());
            await Promise.all(live.map((x) => new Promise((r) => {
              x.once('exit', r);
              try { x.send({ cluub: 'shutdown', wait }); } catch { r(); }
              setTimeout(() => { x.process.kill('SIGKILL'); r(); }, wait + 5000).unref?.();
            })));
          },
        });
      });
      w.once('exit', (code) => { if (ready < n && !stopping) { stopping = true; for (const o of slots) o?.process.kill(); } if (ready < n) reject(new Error(`A worker stopped while starting (code ${code}). Run without --workers to see the error.`)); });
    };
    start(0);
  });
}

// ---------- WebSocket (RFC 6455), only what live updates need: text frames out, ping/pong, close ----------
export function wsFrame(text, opcode = 0x1) {
  const body = Buffer.from(text, 'utf8');
  const head = body.length < 126 ? Buffer.from([0x80 | opcode, body.length])
    : body.length < 65536 ? Buffer.from([0x80 | opcode, 126, body.length >> 8, body.length & 255])
      : Buffer.concat([Buffer.from([0x80 | opcode, 127]), (() => { const b = Buffer.alloc(8); b.writeBigUInt64BE(BigInt(body.length)); return b; })()]);
  return Buffer.concat([head, body]);
}
// The connection is closed on this side too, so a client that never closes doesn't keep it.
const refuse = (socket, status) => socket.end(`HTTP/1.1 ${status}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`, () => socket.destroy());
function acceptLive(req, socket, live, extra = '') {
  const key = req.headers['sec-websocket-key'];
  if (String(req.headers.upgrade || '').toLowerCase() !== 'websocket' || !key || live.size >= 10000) { refuse(socket, '400 Bad Request'); return false; }
  // Only pages of this site may listen (a browser always sends Origin with a WebSocket).
  let sameSite = false;
  try { sameSite = new URL(req.headers.origin).host === req.headers.host; } catch { /* no or bad Origin */ }
  if (!sameSite) { refuse(socket, '403 Forbidden'); return false; }
  const accept = nodeCrypto.createHash('sha1').update(`${key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest('base64');
  socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n${extra}\r\n`);
  socket.setNoDelay(true);
  socket.missed = 0;
  live.add(socket);
  let buf = Buffer.alloc(0);
  socket.on('data', (d) => {
    buf = Buffer.concat([buf, d]);
    if (buf.length > 1 << 16) { socket.destroy(); return; } // clients only send tiny control frames
    while (buf.length >= 2) {
      const op = buf[0] & 0x0f, masked = buf[1] & 0x80;
      let len = buf[1] & 0x7f, at = 2;
      if (len === 126) { if (buf.length < 4) return; len = buf.readUInt16BE(2); at = 4; }
      else if (len === 127) { socket.destroy(); return; }
      const need = at + (masked ? 4 : 0) + len;
      if (buf.length < need) return;
      const mask = masked ? buf.subarray(at, at + 4) : null;
      const payload = Buffer.from(buf.subarray(at + (masked ? 4 : 0), need));
      if (mask) for (let i = 0; i < payload.length; i++) payload[i] ^= mask[i & 3];
      buf = buf.subarray(need);
      if (op === 0x8) { socket.end(Buffer.concat([Buffer.from([0x88, payload.length]), payload])); live.delete(socket); return; }
      if (op === 0x9) socket.write(Buffer.concat([Buffer.from([0x8a, payload.length]), payload]));
      if (op === 0xa) socket.missed = 0;
    }
  });
  const gone = () => live.delete(socket);
  socket.on('close', gone); socket.on('error', gone);
  return true;
}

export function storeFactoryFor(root, sqlite) {
  return (name, M, file, engine, upgrades, spec) => (engine === 'postgres' ? new PgStore(name, M, file, upgrades, spec)
    : engine === 'mysql' ? new MyStore(name, M, file, upgrades, spec)
    : engine === 'mongo' ? new MongoStore(name, M, file, upgrades, spec)
    : engine === 'sqlite' ? new SqliteStore(name, M, file, root, sqlite, upgrades, spec)
      : file ? new FileStore(name, M, file, root, upgrades) : new MemoryStore(name, M));
}

// ---------- backups (`cluub backup` / `cluub restore`) ----------
// Every saved store as plain JSON, one file per store, so a backup can be restored into any kind of
// store (a JSON-file backup into PostgreSQL, say). Uploaded files on disk are copied alongside.
async function openStores(root, serverCode) {
  const env = loadEnv(root);
  const R = createBackendR({ env });
  const prog = instantiate(serverCode, R);
  const sqlite = Object.values(prog.stores).some((s) => s.engine === 'sqlite') ? await loadSqlite() : null;
  const backend = createBackend(prog, R, { storeFactory: storeFactoryFor(root, sqlite) });
  const saved = Object.entries(prog.stores).filter(([, s]) => s.file).map(([n]) => n);
  for (const n of saved) await backend.get(n).ready;
  return { R, prog, backend, saved, env };
}

export async function backupApp({ root, serverCode, out }) {
  const { prog, backend, saved, env } = await openStores(root, serverCode);
  try {
    fs.mkdirSync(out, { recursive: true });
    const counts = {};
    for (const name of saved) {
      const rows = (await backend.get(name).all()).map((m) => m.toJSON());
      fs.writeFileSync(path.join(out, `${name}.json`), JSON.stringify(rows, null, 2));
      counts[name] = rows.length;
    }
    let uploads = null;
    if (prog.app.files && !env.S3_BUCKET) {
      const dir = path.resolve(root, env.CLUUB_UPLOADS || 'storage/uploads');
      if (fs.existsSync(dir)) { fs.cpSync(dir, path.join(out, 'uploads'), { recursive: true }); uploads = fs.readdirSync(dir).filter((f) => !f.endsWith('.json')).length; }
    }
    fs.writeFileSync(path.join(out, 'backup.json'), JSON.stringify({ app: prog.app.name, createdAt: new Date().toISOString(), stores: counts, uploads, s3: !!(prog.app.files && env.S3_BUCKET) }, null, 2));
    return { counts, uploads, s3: !!(prog.app.files && env.S3_BUCKET) };
  } finally { await closePostgres(); }
}

export async function restoreApp({ root, serverCode, from, replace = false }) {
  if (!fs.existsSync(path.join(from, 'backup.json'))) throw new Error(`${from} is not a Cluub backup (no backup.json).`);
  const { R, prog, backend, saved, env } = await openStores(root, serverCode);
  try {
    const plan = saved.filter((n) => fs.existsSync(path.join(from, `${n}.json`)));
    // Check everything before changing anything.
    for (const name of plan) {
      const n = await backend.get(name).count();
      if (n && !replace) throw new Error(`Store ${name} already has ${n} item${n === 1 ? '' : 's'}. Restore into empty stores, or add --replace to delete what is there first.`);
    }
    const counts = {}, load = new Map();
    for (const name of plan) {
      const M = prog.models[prog.stores[name].model];
      let rows;
      try { rows = JSON.parse(fs.readFileSync(path.join(from, `${name}.json`), 'utf8')); if (!Array.isArray(rows)) throw new Error('it is not a list'); }
      catch (e) { throw new Error(`${path.join(from, `${name}.json`)} can't be read: ${e.message}. Nothing was changed.`); }
      for (const row of rows) { try { new M(row); } catch (e) { throw new Error(`${name} ${row?.id ?? ''} in the backup doesn't fit the model: ${e.message}. Nothing was changed.`); } }
      load.set(name, rows);
      counts[name] = rows.length;
    }
    const fill = async (rowsOf) => { for (const name of plan) { const store = backend.get(name); if (replace) await store.clear(); for (const row of rowsOf.get(name)) await store.add(row); } };
    // All or nothing. A single MongoDB server has no transactions: there, what was in the stores is put back.
    if (plan.some((n) => prog.stores[n].engine === 'mongo')) {
      const before = new Map();
      for (const name of plan) before.set(name, (await backend.get(name).all()).map((m) => m.toJSON()));
      try { await fill(load); } catch (e) { replace = true; await fill(before); throw new Error(`${e.message} The stores hold what they held before.`); }
    } else await R.transaction(() => fill(load));
    let uploads = 0;
    if (prog.app.files && !env.S3_BUCKET && fs.existsSync(path.join(from, 'uploads'))) {
      const dir = path.resolve(root, env.CLUUB_UPLOADS || 'storage/uploads');
      fs.mkdirSync(dir, { recursive: true });
      fs.cpSync(path.join(from, 'uploads'), dir, { recursive: true });
      uploads = fs.readdirSync(path.join(from, 'uploads')).filter((f) => !f.endsWith('.json')).length;
    }
    return { counts, uploads, skipped: saved.filter((n) => !plan.includes(n)) };
  } finally { await closePostgres(); }
}

// The visitor's address. Behind a proxy or load balancer every request comes from the proxy, so set
// CLUUB_TRUST_PROXY=1 to use the address the proxy adds to X-Forwarded-For instead: the last one, as the
// visitor can send the header with made-up addresses in front. With N proxies in a row
// (CLUUB_TRUST_PROXY=N), the Nth address from the end.
export function clientIp(req, trustProxy) {
  if (trustProxy) {
    const list = String(req.headers['x-forwarded-for'] || '').split(',').map((x) => x.trim()).filter(Boolean);
    const fwd = list[Math.max(0, list.length - trustProxy)];
    if (fwd) return fwd;
  }
  return req.socket.remoteAddress || 'unknown';
}

// Reads a request body up to `limit` bytes. Gives null when it is larger; the rest is still read and
// dropped, so the client gets to read the 413 reply instead of a reset connection.
function readBody(req, limit) {
  if (Number(req.headers['content-length']) > limit) { req.resume(); return Promise.resolve(null); }
  return new Promise((resolve, reject) => {
    const chunks = []; let size = 0, over = false;
    req.on('data', (chunk) => {
      if (over) return;
      size += chunk.length;
      if (size > limit) { over = true; chunks.length = 0; resolve(null); } else chunks.push(chunk);
    });
    req.on('end', () => { if (!over) resolve(Buffer.concat(chunks)); });
    req.on('error', (e) => reject(Object.assign(e, { visitorLeft: true })));
  });
}
function tooLarge(req, res, message) {
  send(res, 413, { error: { code: 'too_large', message } });
  // The rest of the body is read and dropped so the client sees the reply; an upload that keeps
  // going for half a minute after it is stopped.
  if (!req.complete) { const t = setTimeout(() => req.destroy(), 30000); t.unref(); req.on('end', () => clearTimeout(t)); }
}

// Request logs: the lines of one turn of the event loop go out together, since a write to a terminal, file or pipe
// makes the server wait. Lines still waiting when the process ends are written then.
let logLines = null;
const flushLog = () => { const l = logLines; logLines = null; if (l) console.log(l.join('\n')); };
let flushAtExit = false;
function logLine(line) {
  if (logLines) { logLines.push(line); return; }
  logLines = [line];
  setImmediate(flushLog);
  if (!flushAtExit) { flushAtExit = true; process.on('exit', flushLog); }
}

// json: the body as JSON text already, when there is one.
function send(res, status, body, json = JSON.stringify(body)) {
  if (status === 204) { res.writeHead(204); res.end(); return; }
  // With its length, headers and body go out in one write; without it Node sends the body in chunks.
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'content-length': Buffer.byteLength(json) });
  res.end(json);
}
// Terminal colours, off when NO_COLOR is set or output is not a terminal.
const useColor = process.stdout.isTTY && !process.env.NO_COLOR;
function c(code) { return useColor ? `\x1b[${code}m` : ''; }
function color(s) { return c(s >= 500 ? '31' : s >= 400 ? '33' : '32'); }
