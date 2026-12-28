// MySQL for `saved in mysql env.DATABASE_URL`, with no dependencies: a small client for the MySQL
// protocol (handshake v10, caching_sha2_password and mysql_native_password, prepared statements) over
// node:net / node:tls. Node only (like node.js and postgres.js); never loaded in the browser.
import net from 'node:net';
import tls from 'node:tls';
import crypto from 'node:crypto';
import { MemoryStore, Model, NotFound, Fail, latestVersion, upgradeRows, missingValues, blankFields, changedFields, ODD_CASE, sqlWhere, sqlList, listInApp, fieldKind, requestContext } from './core.js';
import { PgPool, connectLimit, inTime, open, conflict, unstorable } from './postgres.js';
import { msg as messages } from './messages.js';

export class MyError extends Error {
  constructor(code, state, message) { super(`MySQL: ${message}`); this.code = code; this.sqlState = state; }
}

// ---------- sign-in scrambles ----------
const sha = (alg, ...parts) => { const h = crypto.createHash(alg); for (const p of parts) h.update(p); return h.digest(); };
const xor = (a, b) => Buffer.from(a.map((x, i) => x ^ b[i % b.length]));
// mysql_native_password: SHA1(pw) XOR SHA1(nonce + SHA1(SHA1(pw)))
export function nativeScramble(password, nonce) {
  if (!password) return Buffer.alloc(0);
  const p1 = sha('sha1', password);
  return xor(p1, sha('sha1', nonce, sha('sha1', p1)));
}
// caching_sha2_password: SHA256(pw) XOR SHA256(SHA256(SHA256(pw)) + nonce)
export function sha2Scramble(password, nonce) {
  if (!password) return Buffer.alloc(0);
  const p1 = sha('sha256', password);
  return xor(p1, sha('sha256', sha('sha256', p1), nonce));
}

// ---------- packets ----------
const CAPS = 0x1 | 0x4 | 0x8 | 0x200 | 0x2000 | 0x8000 | 0x20000 | 0x80000 | 0x200000; // long password, long flag, with db, 4.1, transactions, secure, multi results, plugin auth, lenenc auth data
const SSL = 0x800;
const lenenc = (n) => {
  if (n < 251) return Buffer.from([n]);
  if (n < 0x10000) { const b = Buffer.alloc(3); b[0] = 0xfc; b.writeUInt16LE(n, 1); return b; }
  if (n < 0x1000000) { const b = Buffer.alloc(4); b[0] = 0xfd; b.writeUIntLE(n, 1, 3); return b; }
  const b = Buffer.alloc(9); b[0] = 0xfe; b.writeBigUInt64LE(BigInt(n), 1); return b;
};
const lenStr = (s) => { const b = Buffer.isBuffer(s) ? s : Buffer.from(String(s), 'utf8'); return Buffer.concat([lenenc(b.length), b]); };
class Reader {
  constructor(b, i = 0) { this.b = b; this.i = i; }
  u8() { return this.b[this.i++]; }
  u16() { const v = this.b.readUInt16LE(this.i); this.i += 2; return v; }
  u32() { const v = this.b.readUInt32LE(this.i); this.i += 4; return v; }
  int() {
    const f = this.u8();
    if (f < 251) return f;
    if (f === 0xfb) return null;
    if (f === 0xfc) return this.u16();
    if (f === 0xfd) { const v = this.b.readUIntLE(this.i, 3); this.i += 3; return v; }
    const v = Number(this.b.readBigUInt64LE(this.i)); this.i += 8; return v;
  }
  str() { const n = this.int(); if (n === null) return null; const s = this.b.toString('utf8', this.i, this.i + n); this.i += n; return s; }
  cstr() { const end = this.b.indexOf(0, this.i); const s = this.b.toString('utf8', this.i, end < 0 ? this.b.length : end); this.i = end < 0 ? this.b.length : end + 1; return s; }
  bytes(n) { const v = this.b.subarray(this.i, this.i + n); this.i += n; return v; }
}

export class MyClient {
  constructor(url) {
    const u = new URL(url);
    if (u.protocol !== 'mysql:') throw new Error('The MySQL address must start with mysql:// (for example mysql://user:password@localhost:3306/app).');
    this.opts = {
      host: u.hostname || 'localhost', port: Number(u.port || 3306),
      user: decodeURIComponent(u.username || 'root'), password: decodeURIComponent(u.password || ''),
      database: decodeURIComponent(u.pathname.slice(1) || ''),
      ssl: u.searchParams.get('ssl-mode') || u.searchParams.get('sslmode') || 'disable',
      limit: connectLimit(u.searchParams.get('connect_timeout')),
    };
    this.queue = Promise.resolve();
    this.sock = null;
  }
  run(fn) {
    this.pending = (this.pending || 0) + 1;
    const asked = performance.now();
    const next = this.queue.then(async () => {
      if (!this.sock) await open(this, asked);
      try { return await fn(); } catch (e) { if (!(e instanceof MyError)) this.drop(); throw e; }
    });
    this.queue = next.catch(() => {});
    return next.finally(() => { this.pending--; this.onIdle?.(); });
  }
  drop() { try { this.sock?.destroy(); } catch { /* already gone */ } this.sock = null; }
  close() { return this.queue.then(() => { if (this.sock) { this.seq = -1; this.write(Buffer.from([0x01])); this.sock.end(); this.sock = null; } }); }

  // ----- reading and writing packets -----
  attach(sock) {
    this.sock = sock; this.buf = Buffer.alloc(0); this.closed = null;
    sock.setKeepAlive(true, 30000); // notices a database that went away without a word
    sock.on('data', (d) => { this.buf = Buffer.concat([this.buf, d]); const w = this.wake; this.wake = null; w?.(); });
    const fail = (e) => { if (this.sock && this.sock !== sock) return; this.closed = e; this.sock = null; const w = this.wake; this.wake = null; if (w) w(); };
    sock.on('error', (e) => fail(e));
    sock.on('close', () => fail(new Error('The MySQL connection closed.')));
  }
  read() {
    return new Promise((resolve, reject) => {
      const tryRead = () => {
        if (this.buf.length >= 4) {
          const len = this.buf.readUIntLE(0, 3);
          if (this.buf.length >= len + 4) {
            if (len === 0xffffff) return reject(new Error('MySQL sent a packet larger than 16 MB, which Cluub does not read.'));
            this.seq = this.buf[3];
            const p = this.buf.subarray(4, len + 4);
            this.buf = this.buf.subarray(len + 4);
            return resolve(p);
          }
        }
        if (this.closed) return reject(this.closed);
        this.wake = tryRead;
      };
      tryRead();
    });
  }
  write(body) {
    if (body.length >= 0xffffff) throw new Error('A MySQL statement or value is larger than 16 MB.');
    const head = Buffer.alloc(4); head.writeUIntLE(body.length, 0, 3); head[3] = (this.seq = (this.seq + 1) & 0xff);
    this.sock.write(Buffer.concat([head, body]));
  }
  command(body) { this.seq = -1; this.write(body); }
  static error(p) {
    const r = new Reader(p, 1); const code = r.u16();
    let state = '';
    if (p[3] === 0x23) { r.i++; state = r.bytes(5).toString(); }
    return new MyError(code, state, p.toString('utf8', r.i));
  }

  // ----- connecting -----
  connect() { return inTime(this, `MySQL at ${this.opts.host}:${this.opts.port}`, () => this.signIn()); }
  async signIn() {
    const o = this.opts;
    let sock = await new Promise((resolve, reject) => {
      const s = this.opening = net.connect(o.port, o.host, () => resolve(s));
      s.once('error', (e) => reject(new Error(`Could not reach MySQL at ${o.host}:${o.port}: ${e.message || e.code || (e.errors || []).map((x) => x.code || x.message).join(', ') || 'connection failed'}. Is the database running?`)));
    });
    this.attach(sock);
    const hello = await this.read();
    if (hello[0] === 0xff) { this.drop(); throw MyClient.error(hello); }
    const r = new Reader(hello, 1);
    r.cstr(); r.u32();
    const part1 = r.bytes(8); r.u8();
    let caps = r.u16(); r.u8(); r.u16(); caps |= r.u16() << 16;
    const authLen = r.u8(); r.bytes(10);
    const part2 = r.bytes(Math.max(13, authLen - 8)).subarray(0, -1);
    let plugin = r.cstr() || 'mysql_native_password';
    let nonce = Buffer.concat([part1, part2]);
    let tlsOn = false;
    if (o.ssl !== 'disable') {
      if (!(caps & SSL)) { this.drop(); throw new Error(`MySQL at ${o.host} doesn't accept encrypted connections, but ssl-mode is ${o.ssl}.`); }
      const req = Buffer.alloc(32); req.writeUInt32LE(CAPS | SSL, 0); req.writeUInt32LE(0xffffff, 4); req[8] = 255;
      this.write(req);
      sock.removeAllListeners('data');
      sock = await new Promise((resolve, reject) => {
        const t = tls.connect({ socket: sock, servername: net.isIP(o.host) ? undefined : o.host, rejectUnauthorized: o.ssl === 'verify-full' || o.ssl === 'verify-ca' || o.ssl === 'verify_identity' }, () => resolve(t));
        t.once('error', reject);
      });
      const seq = this.seq; this.attach(sock); this.seq = seq; tlsOn = true;
    }
    const scramble = (pl, n) => (pl === 'caching_sha2_password' ? sha2Scramble(o.password, n) : pl === 'mysql_native_password' ? nativeScramble(o.password, n) : null);
    let auth = scramble(plugin, nonce);
    if (!auth) { plugin = 'caching_sha2_password'; auth = sha2Scramble(o.password, nonce); }
    const head = Buffer.alloc(32); head.writeUInt32LE(CAPS | (tlsOn ? SSL : 0), 0); head.writeUInt32LE(0xffffff, 4); head[8] = 255; // utf8mb4
    const nul = (s) => Buffer.concat([Buffer.from(s, 'utf8'), Buffer.from([0])]);
    this.write(Buffer.concat([head, nul(o.user), lenStr(auth), nul(o.database), nul(plugin)]));
    for (;;) {
      const p = await this.read();
      if (p[0] === 0x00) break;
      if (p[0] === 0xff) { this.drop(); throw MyClient.error(p); }
      if (p[0] === 0xfe) { // switch to another sign-in method
        const sr = new Reader(p, 1); plugin = sr.cstr(); nonce = sr.bytes(p.length - sr.i).subarray(0, 20);
        const a = scramble(plugin, nonce);
        if (!a) { this.drop(); throw new Error(`MySQL asked for sign-in method ${plugin}, which Cluub does not support. Use caching_sha2_password or mysql_native_password.`); }
        this.write(a);
      } else if (p[0] === 0x01 && p[1] === 0x03) { continue; } // fast sign-in worked; OK follows
      else if (p[0] === 0x01 && p[1] === 0x04) { // full sign-in: the password, in the clear over TLS, else RSA-encrypted
        const pw = Buffer.concat([Buffer.from(o.password, 'utf8'), Buffer.from([0])]);
        if (tlsOn) { this.write(pw); continue; }
        this.write(Buffer.from([0x02]));
        const key = await this.read();
        if (key[0] !== 0x01) { this.drop(); throw new Error('MySQL did not send its public key for the sign-in.'); }
        this.write(crypto.publicEncrypt({ key: key.subarray(1).toString(), padding: crypto.constants.RSA_PKCS1_OAEP_PADDING }, xor(pw, nonce)));
      } else { this.drop(); throw new Error('MySQL sign-in failed: unexpected answer from the server.'); }
    }
    // READ COMMITTED, like PostgreSQL: a retried automatic id sees rows other transactions committed meanwhile.
    await this.text("SET SESSION sql_mode = CONCAT(@@sql_mode, ',NO_BACKSLASH_ESCAPES'), time_zone = '+00:00', transaction_isolation = 'READ-COMMITTED'");
  }

  // ----- results -----
  // Column definitions: [{ name, type }]. Reads up to and including the EOF packet.
  async columns(n) {
    const cols = [];
    for (let k = 0; k < n; k++) {
      const r = new Reader(await this.read());
      r.str(); r.str(); r.str(); r.str(); const name = r.str(); r.str(); r.int(); r.u16(); r.u32(); const type = r.u8();
      cols.push({ name, type });
    }
    await this.read(); // EOF
    return cols;
  }
  ok(p) { const r = new Reader(p, 1); return { rows: [], count: r.int(), insertId: r.int() }; }
  // Text protocol (no parameters): every value is text or null.
  async text(sql) {
    this.command(Buffer.concat([Buffer.from([0x03]), Buffer.from(sql, 'utf8')]));
    const first = await this.read();
    if (first[0] === 0xff) throw MyClient.error(first);
    if (first[0] === 0x00) return this.ok(first);
    const cols = await this.columns(new Reader(first).int());
    const rows = [];
    for (;;) {
      const p = await this.read();
      if (p[0] === 0xfe && p.length < 9) return { rows, count: rows.length };
      if (p[0] === 0xff) throw MyClient.error(p);
      const r = new Reader(p); const row = {};
      for (const c of cols) row[c.name] = r.str();
      rows.push(row);
    }
  }
  // Prepared statement: `?` placeholders, values sent separately (they can never change the SQL).
  async prepared(sql, params) {
    this.command(Buffer.concat([Buffer.from([0x16]), Buffer.from(sql, 'utf8')]));
    const pr = await this.read();
    if (pr[0] === 0xff) throw MyClient.error(pr);
    const r = new Reader(pr, 1); const id = r.u32(); const nCols = r.u16(), nParams = r.u16();
    if (nParams) await this.columns(nParams);
    if (nCols) await this.columns(nCols);
    try {
      if (nParams !== params.length) throw new Error(`MySQL statement expects ${nParams} values but got ${params.length}.`);
      const nulls = Buffer.alloc((params.length + 7) >> 3), types = [], vals = [];
      params.forEach((v, i) => {
        if (v === null || v === undefined) { nulls[i >> 3] |= 1 << (i & 7); types.push(0x06, 0); }
        else if (typeof v === 'boolean') { types.push(0x01, 0); vals.push(Buffer.from([v ? 1 : 0])); }
        else if (typeof v === 'number') { types.push(0x05, 0); const b = Buffer.alloc(8); b.writeDoubleLE(v); vals.push(b); }
        else { types.push(0xfd, 0); vals.push(lenStr(String(v))); }
      });
      const head = Buffer.alloc(10); head[0] = 0x17; head.writeUInt32LE(id, 1); head[5] = 0; head.writeUInt32LE(1, 6);
      this.command(Buffer.concat([head, ...(params.length ? [nulls, Buffer.from([1]), Buffer.from(types), ...vals] : [])]));
      const first = await this.read();
      if (first[0] === 0xff) throw MyClient.error(first);
      if (first[0] === 0x00) return this.ok(first);
      const cols = await this.columns(new Reader(first).int());
      const rows = [];
      for (;;) {
        const p = await this.read();
        if (p[0] === 0xfe && p.length < 9) return { rows, count: rows.length };
        if (p[0] === 0xff) throw MyClient.error(p);
        const rr = new Reader(p, 1 + ((cols.length + 9) >> 3)); const row = {};
        cols.forEach((c, k) => {
          const bit = k + 2;
          if (p[1 + (bit >> 3)] & (1 << (bit & 7))) { row[c.name] = null; return; }
          switch (c.type) {
            case 0x01: row[c.name] = rr.b.readInt8(rr.i); rr.i += 1; break;
            case 0x02: case 0x0d: row[c.name] = rr.b.readInt16LE(rr.i); rr.i += 2; break;
            case 0x03: case 0x09: row[c.name] = rr.b.readInt32LE(rr.i); rr.i += 4; break;
            case 0x08: row[c.name] = Number(rr.b.readBigInt64LE(rr.i)); rr.i += 8; break;
            case 0x04: row[c.name] = rr.b.readFloatLE(rr.i); rr.i += 4; break;
            case 0x05: row[c.name] = rr.b.readDoubleLE(rr.i); rr.i += 8; break;
            case 0x07: case 0x0a: case 0x0b: case 0x0c: { const n = rr.u8(); rr.i += n; row[c.name] = null; break; } // dates: not selected by stores
            default: row[c.name] = rr.str();
          }
        });
        rows.push(row);
      }
    } finally {
      const close = Buffer.alloc(5); close[0] = 0x19; close.writeUInt32LE(id, 1);
      if (this.sock) this.command(close); // no answer
    }
  }
  send(sql, params = []) { return params.length ? this.prepared(sql, params) : this.text(sql); }
  query(sql, params = []) { return this.run(() => this.send(sql, params)); }
  // The one lock of a database for servers that start (see PgPool.alone), on a connection of its own.
  static async lock(url) {
    const c = new MyClient(url), name = `cluub:${crypto.createHash('sha1').update(c.opts.database).digest('hex')}`; // names are shared by all databases of the server
    try {
      while (Number((await c.query('SELECT GET_LOCK(?, 5) AS got', [name])).rows[0]?.got) !== 1);
      return () => c.query('SELECT RELEASE_LOCK(?) AS gone', [name]).catch(() => {}).then(() => c.close());
    } catch (e) { await c.close(); throw e; }
  }
  transaction(fn) {
    return this.run(async () => {
      await this.text('START TRANSACTION');
      try { const out = await fn((sql, params) => this.send(sql, params)); await this.text('COMMIT'); return out; }
      catch (e) { if (this.sock) await this.text('ROLLBACK').catch(() => {}); throw e; }
    });
  }
}

// Errors that aren't the program's fault, in the app's words.
const known = (e) => ([1213, 1205].includes(e?.code) ? conflict() : [3140, 3141].includes(e?.code) ? unstorable('MySQL')
  : e?.code === 1406 && /'id'/.test(e.message) ? new Fail('An id can have at most 191 characters.', 400) : e);

// ---------- the store ----------
// One table per store (id, data as JSON, seq for insertion order) and upgrade versions in _cluub_versions.
// Text compares and sorts by code point with no padding (utf8mb4_0900_bin: "a" and "a " differ), as in the app.
const pools = new Map();
export function myPool(url) {
  if (!pools.has(url)) pools.set(url, new PgPool(url, MyClient));
  return pools.get(url);
}
export async function closeMysql() { await Promise.all([...pools.values()].map((c) => c.close().catch(() => {}))); pools.clear(); }

export class MyStore extends MemoryStore {
  constructor(name, M, url, upgrades = [], spec = {}) {
    super(name, M);
    if (!url) throw new Error(`Store ${name} is saved in MySQL, but its address is empty. Set DATABASE_URL (for example mysql://user:password@localhost:3306/app).`);
    this.db = myPool(String(url));
    this.t = `\`${name.replace(/`/g, '')}\``;
    this.spec = spec;
    this.ready = this.db.alone(() => this.setup(upgrades), async () => {
      await this.db.query('CREATE TABLE IF NOT EXISTS _cluub_versions (store VARCHAR(191) NOT NULL PRIMARY KEY, version INT NOT NULL) DEFAULT CHARSET utf8mb4 COLLATE utf8mb4_0900_bin');
      // Automatic ids come from a counter that never goes down, so the id of a removed item is never given again.
      await this.db.query('CREATE TABLE IF NOT EXISTS _cluub_counters (store VARCHAR(191) NOT NULL PRIMARY KEY, n BIGINT NOT NULL) DEFAULT CHARSET utf8mb4 COLLATE utf8mb4_0900_bin');
    });
    this.ready.catch(() => {});
  }
  setupAlone(fn) { return this.db.alone(fn); }
  async setup(upgrades) {
    const t = this.t, target = latestVersion(upgrades);
    await this.db.query(`CREATE TABLE IF NOT EXISTS ${t} (id VARCHAR(191) NOT NULL PRIMARY KEY, data JSON NOT NULL, seq BIGINT NOT NULL AUTO_INCREMENT UNIQUE) DEFAULT CHARSET utf8mb4 COLLATE utf8mb4_0900_bin`);
    const from = Number((await this.db.query('SELECT version FROM _cluub_versions WHERE store = ?', [this.name])).rows[0]?.version || 0);
    if (from > target) throw new Error(`Table ${this.name} was saved at upgrade ${from}, but this program only knows upgrades up to ${target}. Run the newer version of the app.`);
    if (from !== target) await this.upgrade(upgrades, from, target);
    await this.makeIndexes();
    await this.fillMissing();
    for (const f of blankFields(this.M)) await this.db.query(`UPDATE ${this.t} SET data = JSON_SET(data, '$.${f}', CAST('null' AS JSON)) WHERE JSON_UNQUOTE(JSON_EXTRACT(data, '$.${f}')) = ''`);
  }
  // Rows saved before a field was added get its default (or empty value) written in, as the app reads them.
  async fillMissing() {
    const fields = this.M.def.fields.map((f) => f.name);
    if (!fields.length) return;
    const rows = (await this.db.query(`SELECT id, data FROM ${this.t} WHERE NOT JSON_CONTAINS_PATH(data, 'all', ${fields.map((f) => `'$.${f}'`).join(', ')})`)).rows;
    for (const r of rows) {
      const fill = missingValues(typeof r.data === 'string' ? JSON.parse(r.data) : r.data, this.M);
      if (!fill) continue;
      const keys = Object.keys(fill);
      // JSON_INSERT never overwrites, so a row changed meanwhile keeps its values.
      await this.db.query(`UPDATE ${this.t} SET data = JSON_INSERT(data, ${keys.map((k) => `'$.${k}', CAST(? AS JSON)`).join(', ')}) WHERE id = ?`, [...keys.map((k) => JSON.stringify(fill[k])), r.id])
        .catch(() => {}); // e.g. a `unique on` field: the row stays as it was
    }
  }
  async upgrade(upgrades, from, target) {
    const t = this.t;
    try {
      await this.db.transaction(async (q) => {
        const rows = (await q(`SELECT data FROM ${t} ORDER BY seq FOR UPDATE`)).rows.map((r) => JSON.parse(r.data));
        for (const row of upgradeRows(rows, upgrades, from, this.M)) await q(`UPDATE ${t} SET data = ? WHERE id = ?`, [JSON.stringify(new this.M(row)), String(row.id)]);
        await q('INSERT INTO _cluub_versions (store, version) VALUES (?, ?) ON DUPLICATE KEY UPDATE version = VALUES(version)', [this.name, target]);
      });
    } catch (e) { throw new Error(`Could not upgrade table ${this.name} from version ${from} to ${target}: ${e.message} Nothing was changed.`); }
  }
  // A field of the JSON data; a JSON null reads as NULL (JSON_UNQUOTE alone would give the text "null").
  raw(f) { const x = `JSON_EXTRACT(data, '$.${f}')`; return `IF(JSON_TYPE(${x}) = 'NULL', NULL, JSON_UNQUOTE(${x}))`; }
  col(f, kind) {
    if (f === 'id') return 'id';
    const v = this.raw(f);
    return kind === 'number' ? `CAST(${v} AS DOUBLE)` : kind === 'bool' ? `(${v} = 'true')` : `(${v} COLLATE utf8mb4_0900_bin)`;
  }
  // What an `index on` indexes: MySQL can't index long text, so text fields keep their first 255 characters.
  // A query on an indexed field adds `key = value` (see narrow), which uses the index; the full comparison still decides.
  key(f, kind) { return kind === 'number' ? this.col(f, kind) : kind === 'bool' ? `CAST(${this.raw(f)} AS CHAR(5))` : `CAST(LEFT(${this.raw(f)}, 255) AS CHAR(255) CHARSET utf8mb4)`; }
  // Functional indexes (MySQL 8.0.13+). `unique on` hashes the whole value, so long texts are compared exactly;
  // empty text and nothing may repeat, as in the other databases.
  async makeIndexes() {
    const named = (name) => (name.length > 64 ? `${name.slice(0, 51)}_${crypto.createHash('sha1').update(name).digest('hex').slice(0, 12)}` : name);
    const exists = async (name) => (await this.db.query('SELECT 1 AS x FROM information_schema.statistics WHERE table_schema = DATABASE() AND table_name = ? AND index_name = ? LIMIT 1', [this.name, name])).rows.length > 0;
    const ix = async (fields, unique) => {
      const plain = `${this.name}__${unique ? 'u_' : ''}${fields.join('_')}`;
      // Indexes on text made before 0.1.0-beta.15 refused texts over 255 characters: they get another name now, and go.
      const text = !unique && fields.some((f) => !['number', 'bool'].includes(fieldKind(this.M, f)));
      const name = named(text ? `${plain}__255` : plain);
      if (text && await exists(named(plain))) await this.db.query(`DROP INDEX \`${named(plain).replace(/`/g, '')}\` ON ${this.t}`).catch((e) => { if (e.code !== 1091) throw e; }); // 1091: already gone
      if (await exists(name)) return;
      const cols = unique ? `(SHA2(NULLIF(${this.raw(fields[0])}, ''), 256))` : fields.map((f) => `(${this.key(f, fieldKind(this.M, f))})`).join(', ');
      try { await this.db.query(`CREATE ${unique ? 'UNIQUE ' : ''}INDEX \`${name.replace(/`/g, '')}\` ON ${this.t} (${cols})`); }
      catch (e) {
        if (e.code === 1061) return; // another server process made it meanwhile
        throw new Error(`Could not add \`${unique ? 'unique' : 'index'} on ${fields.join(', ')}\` to table ${this.name}: ${e.code === 1062 ? `some saved ${this.label()} items share the same ${fields[0]}. Fix those rows first` : e.message}.`);
      }
    };
    for (const fields of this.spec.indexes || []) await ix(fields, false);
    for (const f of this.spec.unique || []) await ix([f], true);
    this.indexed = new Set((this.spec.indexes || []).map((x) => x[0]));
  }
  dialect(params) {
    const param = (v, kind) => { params.push(kind === 'number' ? Number(v) : kind === 'bool' ? !!v : String(v)); return '?'; };
    return { yes: 'TRUE', no: 'FALSE', col: (f, kind) => this.col(f, kind), has: (c, p) => `(COALESCE(LOCATE(LOWER(${p}), LOWER(${c})) > 0, FALSE)${ODD_CASE.map((x) => ` OR LOCATE('${x}', ${c}) > 0`).join('')})`, param, asciiLower: true,
      // `field is value` on the first field of an `index on`: a plain comparison MySQL can look up in the index.
      narrow: (f, kind, v) => (this.indexed?.has(f) && f !== 'id' && kind !== 'bool'
        ? `${this.key(f, kind)} = ${kind === 'number' ? param(v, kind) : `LEFT(${param(v, kind)}, 255)`}` : null) };
  }
  async where(fn, query) {
    if (!query) return super.where(fn);
    const params = [];
    const sql = sqlWhere(query, this.M, this.dialect(params));
    return (await this.rows(`WHERE ${sql} ORDER BY seq`, params)).map((r) => this.row(r)).filter(fn);
  }
  // SELECT data. Items of a megabyte don't fit where MySQL sorts (1038): then it gets more room, for this query only.
  async rows(rest, params = []) {
    const read = async (hint) => (await this.q(`SELECT ${hint}data FROM ${this.t} ${rest}`, params)).rows;
    try { return await read(''); }
    catch (e) { if (e.code !== 1038) throw e; return read('/*+ SET_VAR(sort_buffer_size = 268435456) */ '); }
  }
  async list(o = {}) {
    const params = [];
    const d = { ...this.dialect(params), order: (c) => c, limit: (take, skip) => `LIMIT ${take === null ? '18446744073709551615' : take} OFFSET ${skip}` };
    const p = sqlList(o, this.M, d, 'seq');
    const rows = (await this.rows(p.sql, params)).map((r) => this.row(r));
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
    const part = await tx.part(`mysql:${this.db.url}`, async () => {
      const c = await this.db.acquire();
      try { await c.query('START TRANSACTION'); } catch (e) { this.db.release(c); throw e; }
      // A new connection would know nothing of this transaction: once it is lost, all of it has failed.
      const sock = c.sock;
      let failed = null; // a deadlock ends the whole transaction; MySQL would save what comes after it by itself
      const query = async (...a) => {
        if (!c.sock || c.sock !== sock) throw new Error('The MySQL connection closed during a transaction.');
        if (failed) throw failed;
        try { return await c.query(...a); } catch (e) { const why = known(e); if (e.code === 1213) failed = why; throw why; }
      };
      return { query, commit: () => query('COMMIT'), rollback: async () => { if (c.sock && c.sock === sock) await c.query('ROLLBACK'); }, release: () => this.db.release(c) };
    });
    return part.query(sql, params);
  }
  row(r) {
    try { return new this.M(typeof r.data === 'string' ? JSON.parse(r.data) : r.data); }
    catch (e) { throw new Error(`A ${this.label()} row in the ${this.name} table no longer fits the model: ${e.message}. If the model changed, add an \`upgrade\` block to the store, or fix the row.`); }
  }
  async all() { return (await this.rows('ORDER BY seq')).map((r) => this.row(r)); }
  // In a transaction, an item it reads by id stays as it is until the end: others who want it wait.
  async find(id) { const r = (await this.q(`SELECT data FROM ${this.t} WHERE id = ?${requestContext()?.tx ? ' FOR UPDATE' : ''}`, [String(id)])).rows[0]; return r ? this.row(r) : null; }
  async get(id) { const x = await this.find(id); if (!x) throw new NotFound(messages.notFound(this.label(), id)); return x; }
  async add(item) {
    const m = item instanceof this.M ? new this.M(item.toJSON()) : new this.M(item);
    const auto = m.id === undefined || m.id === '';
    await this.checkUnique(m);
    // An automatic id is one more than both the store's counter and the highest number saved (ids given by
    // hand count too), and the counter keeps it: a removed item's id is never given again.
    for (let attempt = 0; ; attempt++) {
      if (auto) {
        const top = Number((await this.q(`SELECT COALESCE(MAX(CAST(id AS UNSIGNED)), 0) AS n FROM ${this.t} WHERE id REGEXP '^[0-9]{1,15}\\\\z'`)).rows[0].n);
        const r = await this.q('INSERT INTO _cluub_counters (store, n) VALUES (?, LAST_INSERT_ID(? + 1)) ON DUPLICATE KEY UPDATE n = LAST_INSERT_ID(GREATEST(n + 1, VALUES(n)))', [this.name, top]);
        m.id = String(r.insertId);
      }
      try {
        await this.q(`INSERT INTO ${this.t} (id, data) VALUES (?, ?)`, [m.id, JSON.stringify(m)]);
        this.changed?.();
        return new this.M(m.toJSON());
      } catch (e) {
        if (e.code !== 1062) throw e;
        // A `unique on` index caught a value saved at the same moment; otherwise the id is taken.
        if (!/PRIMARY/.test(e.message)) throw this.duplicate();
        if (!auto || attempt >= 20) throw new Fail(`${this.label()} "${m.id}" already exists`, 409);
      }
    }
  }
  async update(id, changes) {
    const current = await this.get(id);
    const patch = changes instanceof Model ? changes.toJSON() : (changes || {});
    const m = new this.M({ ...current.toJSON(), ...patch, id: current.id });
    await this.checkUnique(m, m.id);
    const fields = Object.entries(changedFields(m, patch));
    try { if (fields.length) await this.q(`UPDATE ${this.t} SET data = JSON_SET(data, ${fields.map(([f]) => `'$.${f}', CAST(? AS JSON)`).join(', ')}) WHERE id = ?`, [...fields.map(([, v]) => JSON.stringify(v)), m.id]); }
    catch (e) { throw e.code === 1062 ? this.duplicate() : e; }
    this.changed?.();
    return new this.M(m.toJSON());
  }
  duplicate() { return new Fail(`${this.label()} with the same ${(this.spec.unique || []).join(' or ')} already exists`, 409); }
  async remove(id) { await this.get(id); await this.q(`DELETE FROM ${this.t} WHERE id = ?`, [String(id)]); this.changed?.(); return true; }
  async count() { return Number((await this.q(`SELECT COUNT(*) AS n FROM ${this.t}`)).rows[0].n); }
  async clear() { await this.q(`DELETE FROM ${this.t}`); await this.q('DELETE FROM _cluub_counters WHERE store = ?', [this.name]); this.changed?.(); }
}
