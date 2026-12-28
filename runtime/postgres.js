// PostgreSQL for `saved in postgres env.DATABASE_URL`, with no dependencies: a small client for the
// Postgres wire protocol (v3) over node:net / node:tls, with SCRAM-SHA-256, MD5 and plain password
// sign-in. Node only (like node.js); never loaded in the browser.
import net from 'node:net';
import tls from 'node:tls';
import crypto from 'node:crypto';
import { MemoryStore, Model, NotFound, Fail, latestVersion, upgradeRows, missingValues, blankFields, changedFields, sqlWhere, ODD_CASE, sqlList, listInApp, fieldKind, requestContext } from './core.js';
import { msg as messages } from './messages.js';

// ---------- SCRAM-SHA-256 (RFC 5802 / 7677) ----------
const hmac = (key, text) => crypto.createHmac('sha256', key).update(text).digest();
export function scramProof({ password, clientFirstBare, serverFirst, clientFinalNoProof }) {
  const attrs = Object.fromEntries(serverFirst.split(',').map((p) => [p[0], p.slice(2)]));
  const salted = crypto.pbkdf2Sync(password.normalize('NFKC'), Buffer.from(attrs.s, 'base64'), Number(attrs.i), 32, 'sha256');
  const clientKey = hmac(salted, 'Client Key');
  const storedKey = crypto.createHash('sha256').update(clientKey).digest();
  const authMessage = `${clientFirstBare},${serverFirst},${clientFinalNoProof}`;
  const sig = hmac(storedKey, authMessage);
  const proof = Buffer.from(clientKey.map((b, i) => b ^ sig[i])).toString('base64');
  const serverSignature = hmac(hmac(salted, 'Server Key'), authMessage).toString('base64');
  return { proof, serverSignature };
}

// ---------- messages ----------
const cstr = (s) => Buffer.concat([Buffer.from(String(s), 'utf8'), Buffer.from([0])]);
const int32 = (n) => { const b = Buffer.alloc(4); b.writeInt32BE(n); return b; };
const int16 = (n) => { const b = Buffer.alloc(2); b.writeInt16BE(n); return b; };
const msg = (type, ...parts) => { const body = Buffer.concat(parts); return Buffer.concat([Buffer.from(type), int32(body.length + 4), body]); };
const encode = (params) => params.map((v) => { if (v === null || v === undefined) return int32(-1); const b = Buffer.from(String(v), 'utf8'); return Buffer.concat([int32(b.length), b]); });
const END = Buffer.concat([msg('E', cstr(''), int32(0)), msg('S')]); // run it, and answer now

export class PgError extends Error {
  constructor(fields) { super(fields.M || 'PostgreSQL error'); this.code = fields.C; this.detail = fields.D; }
}

// ---------- connecting, for all three database drivers ----------
// How long one step of connecting may take, in milliseconds: 10 seconds, or what the address says.
export const connectLimit = (value, unit = 1000) => { const n = Number(value) * unit; return n > 0 && n <= 600000 ? n : 10000; };
// A step of connecting that must not wait forever: something may accept the connection and never answer.
export async function inTime(client, where, step) {
  const ms = client.opts.limit;
  let timer;
  const late = new Promise((_, reject) => {
    timer = setTimeout(() => {
      try { client.opening?.destroy(); } catch { /* already gone */ }
      reject(Object.assign(new Error(`${where} did not answer within ${ms / 1000} seconds. Is it running, and is the address right?`), { late: true }));
    }, ms);
  });
  try { return await Promise.race([step(), late]); } catch (e) { client.drop(); throw e; } finally { clearTimeout(timer); }
}
// Connects for a call asked at `asked`. Calls that were already waiting when the time ran out fail with it, instead
// of each waiting that long again.
export async function open(client, asked) {
  if (client.down && asked <= client.down.at) throw client.down.error;
  try { await client.connect(); client.down = null; }
  catch (e) { client.drop(); if (e.late) client.down = { at: performance.now(), error: e }; throw e; }
}

const pause = (ms) => new Promise((r) => setTimeout(r, ms));
// Errors of a database that aren't the program's fault, in the app's words.
export const conflict = () => new Fail('Another change to the same data happened at the same moment. Try again.', 409);
export const unstorable = (db) => new Fail(`A text holds a character that ${db} can't store.`, 400);
const known = (e) => (['40P01', '40001', '55P03'].includes(e?.code) ? conflict()
  : e?.code === '54000' && /index row/.test(e.message) ? new Fail('An id or a text in an index is too long for PostgreSQL.', 400)
  : ['22021', '22P05'].includes(e?.code) || (e?.code === '22P02' && /json|unicode/i.test(e.message)) ? unstorable('PostgreSQL') : e);
// What later calls and the end of a `transaction` block get when a database gave the transaction up after an error
// (which the program may have caught).
export const givenUp = (e) => (e instanceof Fail ? e : [23505, '23505', 1213].includes(e.code) ? conflict()
  : Object.assign(new Error(`A store call in this transaction failed, so none of it can be saved: ${e.message}`), { cause: e }));

// One connection; queries run one after another. Connects (and reconnects after a failure) on demand.
export class PgClient {
  constructor(url) {
    const u = new URL(url);
    if (!/^postgres(ql)?:$/.test(u.protocol)) throw new Error('The PostgreSQL address must start with postgres:// (for example postgres://user:password@localhost:5432/app).');
    this.opts = {
      host: u.hostname || 'localhost', port: Number(u.port || 5432),
      user: decodeURIComponent(u.username || 'postgres'), password: decodeURIComponent(u.password || ''),
      database: decodeURIComponent(u.pathname.slice(1) || u.username || 'postgres'),
      ssl: u.searchParams.get('sslmode') || 'disable',
      limit: connectLimit(u.searchParams.get('connect_timeout')),
    };
    this.queue = Promise.resolve();
    this.sock = null;
    this.backlog = []; // calls not written to the connection yet, in order
    this.prepare = true; // off when something between the app and the database doesn't keep statements
  }

  // Runs fn alone on the connection: what was asked before is answered first, and nothing else is sent until it is done.
  run(fn) { return this.counted(() => this.enqueue({ alone: fn })); }
  async counted(fn) {
    this.pending = (this.pending || 0) + 1;
    try { return await fn(); } finally { this.pending--; this.onIdle?.(); }
  }
  // Calls are answered in order. `pending` counts calls queued or running.
  enqueue(call) {
    const asked = performance.now();
    this.backlog.push(call);
    this.flush();
    const next = this.queue.then(async () => {
      try {
        if (!call.sock) { if (this.ready !== this.sock || !this.sock) await open(this, asked); this.flush(); }
        if (call.alone) return await call.alone();
        if (this.sock !== call.sock) throw this.closed || new Error('The PostgreSQL connection closed.');
        return await this.collect(call.statement);
      } catch (e) { if (!(e instanceof PgError)) this.drop(); throw e; }
      finally { if (call.sock) { if (call.sock === this.sock) this.sent--; } else if (this.backlog[0] === call) this.backlog.shift(); this.flush(); }
    });
    this.queue = next.catch(() => {});
    return next;
  }
  // Writes the queries at the front of the backlog, up to one that runs alone: the database need not wait for us to
  // read an answer before it gets the next question. At most 16 are on their way: when a connection is lost, those
  // fail, as nobody knows whether they were done, and the rest go over a new connection.
  flush() {
    while (this.sock && this.ready === this.sock && this.backlog.length && !this.backlog[0].alone && this.sent < 16) {
      const call = this.backlog.shift();
      call.sock = this.sock; this.sent++;
      call.statement = this.prepared(call.sql);
      this.write(call.sql, call.values, call.statement);
    }
  }

  drop() { try { this.sock?.destroy(); } catch { /* already gone */ } this.sock = null; }
  close() { return this.queue.then(() => { if (this.sock) { this.sock.end(msg('X')); this.sock = null; } }); }

  // ----- reading -----
  // The next message if it has arrived whole, or null.
  take() {
    if (this.buf.length < 5) return null;
    const len = this.buf.readInt32BE(1);
    if (this.buf.length < len + 1) return null;
    const m = { type: String.fromCharCode(this.buf[0]), body: this.buf.subarray(5, len + 1) };
    this.buf = this.buf.subarray(len + 1);
    return m;
  }
  readMessage() {
    return new Promise((resolve, reject) => {
      const tryRead = () => {
        const m = this.take();
        if (m) return resolve(m);
        if (this.closed) return reject(this.closed);
        this.wake = tryRead;
      };
      tryRead();
    });
  }
  attach(sock) {
    sock.setKeepAlive(true, 30000); // notices a database that went away without a word
    sock.setNoDelay(true); // don't hold queries back until the ones before are acknowledged (Linux does)
    this.sock = sock; this.buf = Buffer.alloc(0); this.closed = null;
    this.statements = new Map(); // SQL -> { name, cols, uses }: what this connection has prepared
    this.sent = 0; // queries written and not answered yet
    this.forget = []; // names of statements to drop with the next write
    sock.on('data', (d) => { this.buf = this.buf.length ? Buffer.concat([this.buf, d]) : d; const w = this.wake; this.wake = null; w?.(); });
    const fail = (e) => { if (this.sock && this.sock !== sock) return; this.closed = e; this.sock = null; const w = this.wake; this.wake = null; if (w) w(); };
    sock.on('error', (e) => fail(e));
    sock.on('close', () => fail(new Error('The PostgreSQL connection closed.')));
  }
  static fields(body) {
    const out = {}; let i = 0;
    while (i < body.length && body[i] !== 0) { const k = String.fromCharCode(body[i]); const end = body.indexOf(0, i + 1); out[k] = body.toString('utf8', i + 1, end); i = end + 1; }
    return out;
  }

  // ----- connecting -----
  connect() { return inTime(this, `PostgreSQL at ${this.opts.host}:${this.opts.port}`, () => this.signIn()); }
  async signIn() {
    const o = this.opts;
    let sock = await new Promise((resolve, reject) => {
      const s = this.opening = net.connect(o.port, o.host, () => resolve(s));
      // Several addresses may be tried (IPv6 and IPv4); say what went wrong even when Node's message is empty.
      s.once('error', (e) => reject(new Error(`Could not reach PostgreSQL at ${o.host}:${o.port}: ${e.message || e.code || (e.errors || []).map((x) => x.code || x.message).join(', ') || 'connection failed'}. Is the database running?`)));
    });
    if (o.ssl !== 'disable') {
      sock.write(Buffer.concat([int32(8), int32(80877103)]));
      const answer = await new Promise((resolve) => sock.once('data', (d) => resolve(String.fromCharCode(d[0]))));
      if (answer !== 'S') { sock.destroy(); throw new Error(`PostgreSQL at ${o.host} doesn't accept encrypted connections, but sslmode is ${o.ssl}.`); }
      sock = await new Promise((resolve, reject) => {
        // sslmode=require encrypts without checking the certificate (like libpq); verify-full checks it.
        const t = tls.connect({ socket: sock, servername: net.isIP(o.host) ? undefined : o.host, rejectUnauthorized: o.ssl === 'verify-full' || o.ssl === 'verify-ca' }, () => resolve(t));
        t.once('error', reject);
      });
    }
    this.attach(sock);
    const params = Buffer.concat([cstr('user'), cstr(o.user), cstr('database'), cstr(o.database), cstr('client_encoding'), cstr('UTF8'), Buffer.from([0])]);
    sock.write(Buffer.concat([int32(params.length + 8), int32(196608), params]));
    let scram = null;
    for (;;) {
      const m = await this.readMessage();
      if (m.type === 'E') { this.drop(); throw new PgError(PgClient.fields(m.body)); }
      if (m.type === 'Z') { this.ready = sock; return; } // from now on calls may be written
      if (m.type !== 'R') continue; // ParameterStatus, BackendKeyData, notices
      const kind = m.body.readInt32BE(0);
      if (kind === 0) continue;
      if (kind === 3) sock.write(msg('p', cstr(o.password)));
      else if (kind === 5) {
        const md5 = (b) => crypto.createHash('md5').update(b).digest('hex');
        sock.write(msg('p', cstr('md5' + md5(Buffer.concat([Buffer.from(md5(o.password + o.user)), m.body.subarray(4, 8)])))));
      } else if (kind === 10) {
        if (!m.body.toString('utf8', 4).split('\0').includes('SCRAM-SHA-256')) throw new Error('PostgreSQL asked for a sign-in method Cluub does not support.');
        const nonce = crypto.randomBytes(18).toString('base64');
        scram = { clientFirstBare: `n=,r=${nonce}`, nonce };
        const first = Buffer.from(`n,,${scram.clientFirstBare}`);
        sock.write(msg('p', cstr('SCRAM-SHA-256'), int32(first.length), first));
      } else if (kind === 11) {
        const serverFirst = m.body.toString('utf8', 4);
        const r = /(?:^|,)r=([^,]+)/.exec(serverFirst)?.[1] || '';
        if (!r.startsWith(scram.nonce)) throw new Error('PostgreSQL sign-in failed (bad server nonce).');
        scram.clientFinalNoProof = `c=biws,r=${r}`;
        const { proof, serverSignature } = scramProof({ password: o.password, clientFirstBare: scram.clientFirstBare, serverFirst, clientFinalNoProof: scram.clientFinalNoProof });
        scram.serverSignature = serverSignature;
        sock.write(msg('p', Buffer.from(`${scram.clientFinalNoProof},p=${proof}`)));
      } else if (kind === 12) {
        const v = /(?:^|,)v=([^,]+)/.exec(m.body.toString('utf8', 4))?.[1];
        if (v !== scram?.serverSignature) { this.drop(); throw new Error('PostgreSQL sign-in failed: the server could not prove it knows the password.'); }
      } else throw new Error(`PostgreSQL asked for sign-in method ${kind}, which Cluub does not support. Use SCRAM-SHA-256 or md5.`);
    }
  }

  // ----- queries -----
  // Reads until ReadyForQuery. Returns { rows: [{column: text}], count } of the last statement. A prepared statement
  // describes its columns only the first time, so they are kept in it.
  async collect(statement = null) {
    let cols = statement?.cols || [], rows = [], count = 0, error = null;
    for (;;) {
      const m = this.take() || await this.readMessage();
      if (m.type === 'T') {
        const n = m.body.readInt16BE(0); cols = []; let i = 2;
        for (let k = 0; k < n; k++) { const end = m.body.indexOf(0, i); cols.push(m.body.toString('utf8', i, end)); i = end + 1 + 18; }
        if (statement) statement.cols = cols;
        rows = [];
      } else if (m.type === '1') { if (statement) statement.parsed = true; }
      else if (m.type === 'n') { if (statement) statement.cols = []; }
      else if (m.type === 'D') {
        const n = m.body.readInt16BE(0); let i = 2; const row = {};
        for (let k = 0; k < n; k++) { const len = m.body.readInt32BE(i); i += 4; row[cols[k]] = len < 0 ? null : m.body.toString('utf8', i, i + len); if (len > 0) i += len; }
        rows.push(row);
      } else if (m.type === 'C') { count = Number(/\d+$/.exec(m.body.toString('utf8', 0, m.body.length - 1))?.[0] || 0); }
      else if (m.type === 'E') error = new PgError(PgClient.fields(m.body));
      else if (m.type === 'Z') { if (error) throw error; return { rows, count }; }
    }
  }
  // A statement with $1, $2 ... parameters (sent separately, so values can never change the SQL).
  // It counts as pending until it is really done, so no transaction takes the connection between two tries.
  query(sql, params = []) { return this.counted(() => this.ask(sql, params)); }
  async ask(sql, params) {
    const call = { sql, values: encode(params) };
    try { return await this.enqueue(call); }
    catch (e) {
      const { statement } = call;
      if (statement && !statement.parsed) this.statements.delete(sql); // its SQL was refused: there is nothing to use again
      // The statement didn't run: a pooler (PgBouncer) gave this call another connection to the database, which doesn't
      // know the statement or has it already (26000, 42P05), or the table has changed (0A000). Once more, without it.
      if (!statement || !['26000', '42P05', '0A000'].includes(e?.code)) throw e;
      if (e.code === '0A000' && this.statements.delete(sql)) this.forget.push(statement.name);
      if (e.code === '42P05' || (e.code === '26000' && statement.parsed)) this.prepare = false;
      return this.enqueue({ alone: () => this.send(sql, params) });
    }
  }
  // From its second use on, a statement is prepared: the database reads its SQL once per connection. Its name is made
  // from the SQL, so behind a pooler a name can never stand for another statement. Not in transactions, where a
  // refused name would undo the work so far.
  prepared(sql) {
    if (!this.prepare || this.held) return null; // held: a transaction has it
    let s = this.statements.get(sql);
    if (!s) {
      if (this.statements.size >= 200) { const [old, { name }] = this.statements.entries().next().value; this.statements.delete(old); if (name) this.forget.push(name); }
      this.statements.set(sql, (s = { name: null, cols: null, parsed: false, uses: 0 }));
    }
    if (++s.uses < 2) return null;
    return s;
  }
  write(sql, values, statement = null) {
    const parts = [];
    for (const name of this.forget.splice(0)) parts.push(msg('C', Buffer.from('S'), cstr(name)));
    const first = statement && !statement.name;
    if (first) statement.name = `cluub_${crypto.createHash('sha256').update(sql).digest('hex').slice(0, 40)}`;
    const name = cstr(statement ? statement.name : '');
    if (!statement || first) parts.push(msg('P', name, cstr(sql), int16(0)));
    parts.push(msg('B', cstr(''), name, int16(0), int16(values.length), ...values, int16(0)));
    if (!statement?.cols) parts.push(msg('D', Buffer.from('P'), cstr('')));
    parts.push(END);
    // Queries asked at the same moment leave together.
    const { sock } = this;
    if (!sock.writableCorked) { sock.cork(); process.nextTick(() => sock.uncork()); }
    sock.write(Buffer.concat(parts));
  }
  send(sql, params = []) { this.write(sql, encode(params)); return this.collect(); }
  // The one lock of a database for servers that start (see PgPool.alone), on a connection of its own. Asked for again and
  // again instead of waiting in the database: a waiting query would hold up indexes the other server builds.
  static async lock(url) {
    const c = new PgClient(url);
    // As plain text: a query with its parts sent apart keeps its snapshot to the end of the transaction, and
    // CREATE INDEX CONCURRENTLY waits for everyone's snapshots.
    const ask = (sql) => c.run(() => { c.sock.write(msg('Q', cstr(sql))); return c.collect(); });
    try {
      for (;;) {
        await ask('BEGIN');
        if ((await ask('SELECT pg_try_advisory_xact_lock(7224912002) AS got')).rows[0]?.got === 't') return () => ask('COMMIT').catch(() => {}).then(() => c.close());
        await ask('ROLLBACK');
        await pause(50 + Math.random() * 50);
      }
    } catch (e) { await c.close(); throw e; }
  }
  // Several statements in one transaction; rolls back if any fails.
  transaction(fn) {
    return this.run(async () => {
      this.sock.write(msg('Q', cstr('BEGIN'))); await this.collect();
      try { const out = await fn((sql, params) => this.send(sql, params)); this.sock.write(msg('Q', cstr('COMMIT'))); await this.collect(); return out; }
      catch (e) { if (this.sock) { this.sock.write(msg('Q', cstr('ROLLBACK'))); await this.collect().catch(() => {}); } throw e; }
    });
  }
}

// ---------- the pool ----------
// Up to `?pool=N` connections per address (default 5). Ordinary queries go to the least busy connection;
// a transaction takes one connection for itself until it commits or rolls back.
export class PgPool {
  // Client: the connection class (PgClient here; runtime/mysql.js reuses the pool with its own client).
  constructor(url, Client = PgClient) {
    this.Client = Client;
    let u = null;
    try { u = new URL(url); } catch { /* several hosts (mongodb://a:27017,b:27017/db): handled by the client */ }
    if (u) {
      this.max = Math.min(100, Math.max(1, Number(u.searchParams.get('pool')) || 5));
      u.searchParams.delete('pool');
      this.url = u.toString();
    } else {
      this.max = Math.min(100, Math.max(1, Number(/[?&]pool=(\d+)/.exec(url)?.[1]) || 5));
      this.url = url.replace(/([?&])pool=[^&]*&?/, '$1').replace(/[?&]$/, '');
    }
    this.conns = [];
    this.waiting = [];
  }
  add() { const c = new this.Client(this.url); c.onIdle = () => this.wake(); this.conns.push(c); return c; }
  wake() { const w = this.waiting.shift(); w?.(); }
  free() { return this.conns.filter((c) => !c.held); }
  shared() {
    const free = this.free();
    const idle = free.find((c) => !c.pending);
    if (idle) return idle;
    if (this.conns.length < this.max) return this.add();
    if (free.length) return free.reduce((a, b) => (a.pending <= b.pending ? a : b));
    return null;
  }
  async query(sql, params) {
    let c;
    while (!(c = this.shared())) await new Promise((r) => this.waiting.push(r));
    return c.query(sql, params);
  }
  async acquire() {
    for (;;) {
      const c = this.free().find((x) => !x.pending) || (this.conns.length < this.max ? this.add() : null);
      if (c) { c.held = true; return c; }
      await new Promise((r) => this.waiting.push(r));
    }
  }
  release(c) { c.held = false; if (!this.conns.includes(c)) c.close().catch(() => {}); this.wake(); }
  // Runs fn while no other server process sets up its stores in this database: tables, indexes, upgrades and seeds are
  // made once, however many start together. The stores of this process share the turn. first: runs once per turn.
  async alone(fn, first = null) {
    this.inside = (this.inside || 0) + 1;
    this.turn ||= (async () => {
      const unlock = await this.Client.lock(this.url);
      try { await first?.(); } catch (e) { await unlock(); throw e; }
      return unlock;
    })();
    const { turn } = this;
    try { await turn; return await fn(); }
    finally { if (!--this.inside) { this.turn = null; await turn.then((unlock) => unlock(), () => {}); } }
  }
  // For upgrades at startup: BEGIN ... COMMIT on one connection.
  async transaction(fn) { const c = await this.acquire(); try { return await c.transaction(fn); } finally { this.release(c); } }
  // A connection that a transaction is using closes when that is done: cut off, all of it would be undone.
  close() {
    const old = this.conns; this.conns = []; // who still asks gets a new one
    for (const w of this.waiting.splice(0)) w();
    return Promise.all(old.filter((c) => !c.held).map((c) => c.close().catch(() => {})));
  }
}

// ---------- the store ----------
// A store saved in PostgreSQL: one table per store (id, data as JSONB, seq for insertion order), and
// upgrade versions in _cluub_versions, like SQLite. Stores with the same address share one connection.

const clients = new Map();
export function pgClient(url) {
  if (!clients.has(url)) clients.set(url, new PgPool(url));
  return clients.get(url);
}
export async function closePostgres() { await Promise.all([...clients.values()].map((c) => c.close().catch(() => {}))); clients.clear(); }

export class PgStore extends MemoryStore {
  constructor(name, M, url, upgrades = [], spec = {}) {
    super(name, M);
    if (!url) throw new Error(`Store ${name} is saved in PostgreSQL, but its address is empty. Set DATABASE_URL (for example postgres://user:password@localhost:5432/app).`);
    this.db = pgClient(String(url));
    this.t = `"${name.replace(/"/g, '')}"`;
    this.spec = spec;
    this.ready = this.db.alone(() => this.setup(upgrades), async () => {
      await this.db.query('CREATE TABLE IF NOT EXISTS _cluub_versions (store TEXT PRIMARY KEY, version INTEGER NOT NULL)');
      // Automatic ids come from a counter that never goes down, so the id of a removed item is never given again.
      await this.db.query('CREATE TABLE IF NOT EXISTS _cluub_counters (store TEXT PRIMARY KEY, n BIGINT NOT NULL)');
    });
    this.ready.catch(() => {}); // reported by startServer, or by the first call
  }
  setupAlone(fn) { return this.db.alone(fn); }
  async setup(upgrades) {
    const t = this.t, target = latestVersion(upgrades);
    await this.db.query(`CREATE TABLE IF NOT EXISTS ${t} (id TEXT PRIMARY KEY, data JSONB NOT NULL, seq BIGSERIAL)`);
    const from = Number((await this.db.query('SELECT version FROM _cluub_versions WHERE store = $1', [this.name])).rows[0]?.version || 0);
    if (from > target) throw new Error(`Table ${this.name} was saved at upgrade ${from}, but this program only knows upgrades up to ${target}. Run the newer version of the app.`);
    if (from !== target) await this.upgrade(upgrades, from, target);
    await this.makeIndexes(); // after the upgrade, which may be what makes the rows fit them
    await this.fillMissing();
    for (const f of blankFields(this.M)) await this.db.query(`UPDATE ${this.t} SET data = jsonb_set(data, '{${f}}', 'null') WHERE data->>'${f}' = ''`);
  }
  // Rows saved before a field was added get its default (or empty value) written in, as the app reads them.
  async fillMissing() {
    const fields = this.M.def.fields.map((f) => f.name);
    if (!fields.length) return;
    const rows = (await this.db.query(`SELECT id, data FROM ${this.t} WHERE NOT (data ?& ARRAY[${fields.map((f) => `'${f}'`).join(', ')}]::text[])`)).rows;
    for (const r of rows) {
      const fill = missingValues(JSON.parse(r.data), this.M);
      // jsonb || keeps the row's own values, so a row changed meanwhile is not overwritten.
      if (fill) await this.db.query(`UPDATE ${this.t} SET data = $1::jsonb || data WHERE id = $2`, [JSON.stringify(fill), r.id]).catch(() => {}); // e.g. a `unique on` field: the row stays as it was
    }
  }
  async upgrade(upgrades, from, target) {
    const t = this.t;
    try {
      await this.db.transaction(async (q) => {
        const rows = (await q(`SELECT data FROM ${t} ORDER BY seq FOR UPDATE`)).rows.map((r) => JSON.parse(r.data));
        for (const row of upgradeRows(rows, upgrades, from, this.M)) await q(`UPDATE ${t} SET data = $1 WHERE id = $2`, [JSON.stringify(new this.M(row)), String(row.id)]);
        await q('INSERT INTO _cluub_versions (store, version) VALUES ($1, $2) ON CONFLICT (store) DO UPDATE SET version = EXCLUDED.version', [this.name, target]);
      });
    } catch (e) { throw new Error(`Could not upgrade table ${this.name} from version ${from} to ${target}: ${e.message} Nothing was changed.`); }
  }
  // Index names are at most 63 characters in PostgreSQL, so long ones get a short hash.
  async makeIndexes() {
    const ix = async (fields, unique) => {
      let name = `${this.name}__${unique ? 'u_' : ''}${fields.join('_')}`;
      if (name.length > 63) name = `${name.slice(0, 50)}_${crypto.createHash('sha1').update(name).digest('hex').slice(0, 12)}`;
      const cols = fields.map((f) => `(${this.col(f, fieldKind(this.M, f))})`).join(', ');
      const first = this.col(fields[0], fieldKind(this.M, fields[0]));
      // An automatic index (from the queries in the code) is built CONCURRENTLY, so a big table keeps taking writes.
      const auto = !unique && fields.length === 1 && (this.spec.autoIndexes || []).includes(fields[0]);
      try { await this.db.query(`CREATE ${unique ? 'UNIQUE ' : ''}INDEX ${auto ? 'CONCURRENTLY ' : ''}IF NOT EXISTS "${name}" ON ${this.t} (${cols})${unique ? ` WHERE ${first} IS NOT NULL AND ${first}::text <> ''` : ''}`); }
      catch (e) { throw new Error(`Could not add \`${unique ? 'unique' : 'index'} on ${fields.join(', ')}\` to table ${this.name}: ${e.code === '23505' ? `some saved ${this.label()} items share the same ${fields[0]}. Fix those rows first` : e.message}.`); }
    };
    for (const fields of this.spec.indexes || []) await ix(fields, false);
    for (const f of this.spec.unique || []) await ix([f], true);
  }
  col(f, kind) { return f === 'id' ? 'id' : kind === 'number' ? `(data->>'${f}')::numeric` : kind === 'bool' ? `(data->>'${f}')::boolean` : `(data->>'${f}')`; }
  dialect(params) {
    return { yes: 'TRUE', no: 'FALSE', col: (f, kind) => this.col(f, kind), has: (c, p) => `(COALESCE(strpos(lower(${c}), lower(${p})) > 0, FALSE)${ODD_CASE.map((x) => ` OR strpos(${c}, '${x}') > 0`).join('')})`,
      param: (v, kind) => { params.push(String(v)); return `$${params.length}::${kind === 'number' ? 'numeric' : kind === 'bool' ? 'boolean' : 'text'}`; },
      asciiLower: true }; // lower() folds only ASCII letters in a database with LC_CTYPE C
  }
  // where: the condition runs in PostgreSQL as far as it can (see sqlWhere), then on each returned row.
  async where(fn, query) {
    if (!query) return super.where(fn);
    await this.ready;
    const params = [];
    const sql = sqlWhere(query, this.M, this.dialect(params));
    return (await this.q(`SELECT data FROM ${this.t} WHERE ${sql} ORDER BY seq`, params)).rows.map((r) => this.row(r)).filter(fn);
  }
  // list: ORDER BY / LIMIT in PostgreSQL when that gives the same answer (text sorts by code point, as in the app).
  async list(o = {}) {
    await this.ready;
    const params = [];
    const d = { ...this.dialect(params), order: (c, kind) => (kind === 'text' ? `${c} COLLATE "C"` : c), limit: (take, skip) => `LIMIT ${take === null ? 'ALL' : take} OFFSET ${skip}` };
    const p = sqlList(o, this.M, d, 'seq');
    const rows = (await this.q(`SELECT data FROM ${this.t} ${p.sql}`, params)).rows.map((r) => this.row(r));
    return listInApp(p.filter ? rows.filter(o.where) : rows, o, p);
  }
  async taken(f, v, exceptId) {
    const params = [], d = this.dialect(params), kind = fieldKind(this.M, f);
    const sql = `SELECT 1 AS x FROM ${this.t} WHERE ${d.col(f, kind)} = ${d.param(v, kind)}${exceptId !== null ? ` AND id <> ${d.param(String(exceptId), 'text')}` : ''} LIMIT 1`;
    return (await this.q(sql, params)).rows.length > 0;
  }
  // Inside a `transaction` block every query of this database runs on the transaction's own connection.
  async q(sql, params) {
    await this.ready;
    const tx = requestContext()?.tx;
    if (!tx) return this.db.query(sql, params).catch((e) => { throw known(e); });
    const part = await tx.part(`pg:${this.db.url}`, async () => {
      const c = await this.db.acquire();
      // Two blocks can wait for each other in two stores, say this one and a file: no database sees that, so a wait ends.
      try { await Promise.all([c.query('BEGIN'), c.query(`SET LOCAL lock_timeout = '${this.patience ?? 10}s'`)]); }
      catch (e) { await c.query('ROLLBACK').catch(() => {}); this.db.release(c); throw e; }
      // A new connection would know nothing of this transaction: once it is lost, all of it has failed.
      const sock = c.sock;
      let failed = null; // after any error PostgreSQL undoes the transaction, and says so only in the answer to COMMIT
      const query = async (...a) => {
        if (!c.sock || c.sock !== sock) throw new Error('The PostgreSQL connection closed during a transaction.');
        if (failed) throw failed;
        try { return await c.query(...a); } catch (e) { const why = known(e); failed ||= givenUp(why); throw why; }
      };
      return { query, commit: () => query('COMMIT'), rollback: async () => { if (c.sock && c.sock === sock) await c.query('ROLLBACK'); }, release: () => this.db.release(c) };
    });
    return part.query(sql, params);
  }
  row(r) {
    try { return new this.M(JSON.parse(r.data)); }
    catch (e) { throw new Error(`A ${this.label()} row in the ${this.name} table no longer fits the model: ${e.message}. If the model changed, add an \`upgrade\` block to the store, or fix the row.`); }
  }
  async all() { return (await this.q(`SELECT data FROM ${this.t} ORDER BY seq`)).rows.map((r) => this.row(r)); }
  // In a transaction, an item it reads by id stays as it is until the end: others who want it wait.
  async find(id) { const r = (await this.q(`SELECT data FROM ${this.t} WHERE id = $1${requestContext()?.tx ? ' FOR UPDATE' : ''}`, [String(id)])).rows[0]; return r ? this.row(r) : null; }
  async get(id) { const x = await this.find(id); if (!x) throw new NotFound(messages.notFound(this.label(), id)); return x; }
  async add(item) {
    const m = item instanceof this.M ? new this.M(item.toJSON()) : new this.M(item);
    const auto = m.id === undefined || m.id === '';
    await this.checkUnique(m);
    // An automatic id is one more than both the store's counter and the highest number saved (ids given
    // by hand count too), and the counter keeps it: a removed item's id is never given again. Should an
    // id given by hand at the same moment take it, the next number is tried.
    for (let attempt = 0; ; attempt++) {
      if (auto) {
        const top = (await this.q(`SELECT COALESCE(MAX(CAST(id AS BIGINT)), 0) AS n FROM ${this.t} WHERE id ~ '^[0-9]{1,15}$'`)).rows[0].n;
        m.id = String((await this.q('INSERT INTO _cluub_counters (store, n) VALUES ($1, $2::bigint + 1) ON CONFLICT (store) DO UPDATE SET n = GREATEST(_cluub_counters.n + 1, EXCLUDED.n) RETURNING n', [this.name, String(top)])).rows[0].n);
      }
      let r;
      try { r = await this.q(`INSERT INTO ${this.t} (id, data) VALUES ($1, $2) ON CONFLICT (id) DO NOTHING`, [m.id, JSON.stringify(m)]); }
      catch (e) { if (e.code === '23505') throw new Fail(`${this.label()} with the same ${(this.spec.unique || []).join(' or ')} already exists`, 409); throw e; }
      if (r.count) { this.changed?.(); return new this.M(m.toJSON()); }
      if (!auto || attempt >= 20) throw new Fail(`${this.label()} "${m.id}" already exists`, 409);
    }
  }
  async update(id, changes) {
    const current = await this.get(id);
    const patch = changes instanceof Model ? changes.toJSON() : (changes || {});
    const m = new this.M({ ...current.toJSON(), ...patch, id: current.id });
    await this.checkUnique(m, m.id);
    let saved;
    try { saved = (await this.q(`UPDATE ${this.t} SET data = data || $1::jsonb WHERE id = $2 RETURNING data`, [JSON.stringify(changedFields(m, patch)), m.id])).rows[0]; }
    catch (e) { if (e.code === '23505') throw new Fail(`${this.label()} with the same ${(this.spec.unique || []).join(' or ')} already exists`, 409); throw e; }
    if (!saved) throw new NotFound(messages.notFound(this.label(), id)); // removed at the same moment
    this.changed?.();
    return this.row(saved);
  }
  async remove(id) { await this.get(id); await this.q(`DELETE FROM ${this.t} WHERE id = $1`, [String(id)]); this.changed?.(); return true; }
  async count() { return Number((await this.q(`SELECT COUNT(*) AS n FROM ${this.t}`)).rows[0].n); }
  async clear() { await this.q(`DELETE FROM ${this.t}`); await this.q('DELETE FROM _cluub_counters WHERE store = $1', [this.name]); this.changed?.(); }
}
