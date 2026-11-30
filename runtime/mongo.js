// MongoDB for `saved in mongo env.DATABASE_URL`, with no dependencies: a small client for the MongoDB
// wire protocol (OP_MSG with BSON) over node:net / node:tls, with SCRAM-SHA-256 sign-in. Node only (like
// node.js and postgres.js); never loaded in the browser.
import net from 'node:net';
import tls from 'node:tls';
import crypto from 'node:crypto';
import { MemoryStore, Model, NotFound, Fail, latestVersion, upgradeRows, fieldKind, listCount, listInApp, requestContext } from './core.js';
import { PgPool, scramProof } from './postgres.js';
import { msg as messages } from './messages.js';

export class MongoError extends Error {
  constructor(doc) { super(`MongoDB: ${doc.errmsg || doc.$err || 'command failed'}`); this.code = doc.code; }
}

// ---------- BSON ----------
const cname = (s) => Buffer.concat([Buffer.from(s, 'utf8'), Buffer.from([0])]);
export function bson(doc) {
  const parts = [];
  for (const [k, v] of Object.entries(doc)) {
    if (v === undefined) continue;
    const el = (type, body) => parts.push(Buffer.from([type]), cname(k), body);
    if (v === null) el(0x0a, Buffer.alloc(0));
    else if (typeof v === 'boolean') el(0x08, Buffer.from([v ? 1 : 0]));
    else if (typeof v === 'number') {
      if (Number.isInteger(v) && v >= -0x80000000 && v <= 0x7fffffff && !Object.is(v, -0)) { const b = Buffer.alloc(4); b.writeInt32LE(v); el(0x10, b); }
      else { const b = Buffer.alloc(8); b.writeDoubleLE(v); el(0x01, b); }
    } else if (typeof v === 'bigint') { const b = Buffer.alloc(8); b.writeBigInt64LE(v); el(0x12, b); }
    else if (typeof v === 'string') { const s = Buffer.from(v, 'utf8'); const n = Buffer.alloc(4); n.writeInt32LE(s.length + 1); el(0x02, Buffer.concat([n, s, Buffer.from([0])])); }
    else if (Buffer.isBuffer(v)) { const n = Buffer.alloc(5); n.writeInt32LE(v.length); el(0x05, Buffer.concat([n, v])); }
    else if (v instanceof Date) { const b = Buffer.alloc(8); b.writeBigInt64LE(BigInt(v.getTime())); el(0x09, b); }
    else if (v instanceof RegExp) el(0x0b, Buffer.concat([cname(v.source), cname([...v.flags].filter((f) => 'imsx'.includes(f)).sort().join(''))]));
    else if (Array.isArray(v)) el(0x04, bson(Object.fromEntries(v.map((x, i) => [String(i), x]))));
    else if (typeof v === 'object') el(0x03, bson(typeof v.toJSON === 'function' ? v.toJSON() : v));
    else throw new Error(`MongoDB can't store a ${typeof v}.`);
  }
  const body = Buffer.concat(parts);
  const head = Buffer.alloc(4); head.writeInt32LE(body.length + 5);
  return Buffer.concat([head, body, Buffer.from([0])]);
}
export function unbson(b, at = 0, array = false) {
  const end = at + b.readInt32LE(at);
  const out = array ? [] : {};
  let i = at + 4;
  while (i < end - 1) {
    const type = b[i++];
    const z = b.indexOf(0, i); const k = b.toString('utf8', i, z); i = z + 1;
    let v;
    switch (type) {
      case 0x01: v = b.readDoubleLE(i); i += 8; break;
      case 0x02: case 0x0d: case 0x0e: { const n = b.readInt32LE(i); v = b.toString('utf8', i + 4, i + 3 + n); i += 4 + n; break; }
      case 0x03: case 0x04: v = unbson(b, i, type === 0x04); i += b.readInt32LE(i); break;
      case 0x05: { const n = b.readInt32LE(i); v = Buffer.from(b.subarray(i + 5, i + 5 + n)); i += 5 + n; break; }
      case 0x07: v = b.toString('hex', i, i + 12); i += 12; break;
      case 0x08: v = b[i] === 1; i += 1; break;
      case 0x09: v = new Date(Number(b.readBigInt64LE(i))); i += 8; break;
      case 0x0a: case 0x06: case 0xff: case 0x7f: v = null; break;
      case 0x0b: { const z1 = b.indexOf(0, i); const z2 = b.indexOf(0, z1 + 1); v = b.toString('utf8', i, z1); i = z2 + 1; break; }
      case 0x10: v = b.readInt32LE(i); i += 4; break;
      // 64-bit numbers stay exact: a Number when safe, else a BigInt (cursor ids are random 64-bit numbers).
      case 0x11: case 0x12: { const n = type === 0x11 ? b.readBigUInt64LE(i) : b.readBigInt64LE(i); v = n >= BigInt(Number.MIN_SAFE_INTEGER) && n <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(n) : n; i += 8; break; }
      case 0x13: v = null; i += 16; break; // decimal128: not written by Cluub
      default: throw new Error(`MongoDB sent a value of BSON type ${type}, which Cluub does not read.`);
    }
    if (array) out.push(v); else out[k] = v;
  }
  return out;
}

// ---------- the connection ----------
export class MongoClient {
  constructor(url) {
    if (/^mongodb\+srv:/.test(url)) throw new Error('mongodb+srv:// addresses are not supported yet; use mongodb://host:27017/db with the host names.');
    const u = new URL(url);
    if (u.protocol !== 'mongodb:') throw new Error('The MongoDB address must start with mongodb:// (for example mongodb://user:password@localhost:27017/app?authSource=admin).');
    const db = decodeURIComponent(u.pathname.slice(1) || '') || 'cluub';
    this.opts = {
      host: u.hostname.split(',')[0] || 'localhost', port: Number(u.port || 27017),
      user: decodeURIComponent(u.username || ''), password: decodeURIComponent(u.password || ''),
      db, authSource: u.searchParams.get('authSource') || decodeURIComponent(u.pathname.slice(1) || '') || 'admin',
      tls: u.searchParams.get('tls') === 'true' || u.searchParams.get('ssl') === 'true',
      insecure: u.searchParams.get('tlsInsecure') === 'true' || u.searchParams.get('tlsAllowInvalidCertificates') === 'true',
    };
    this.db = db;
    this.queue = Promise.resolve();
    this.sock = null;
    this.reqId = 0;
  }
  run(fn) {
    this.pending = (this.pending || 0) + 1;
    const next = this.queue.then(async () => {
      if (!this.sock) await this.connect();
      try { return await fn(); } catch (e) { if (!(e instanceof MongoError)) this.drop(); throw e; }
    });
    this.queue = next.catch(() => {});
    return next.finally(() => { this.pending--; this.onIdle?.(); });
  }
  drop() { try { this.sock?.destroy(); } catch { /* already gone */ } this.sock = null; }
  close() { return this.queue.then(() => { if (this.sock) { this.sock.end(); this.sock = null; } }); }
  attach(sock) {
    this.sock = sock; this.buf = Buffer.alloc(0); this.closed = null;
    sock.on('data', (d) => { this.buf = Buffer.concat([this.buf, d]); const w = this.wake; this.wake = null; w?.(); });
    const fail = (e) => { this.closed = e; this.sock = null; const w = this.wake; this.wake = null; if (w) w(); };
    sock.on('error', (e) => fail(e));
    sock.on('close', () => fail(new Error('The MongoDB connection closed.')));
  }
  readReply() {
    return new Promise((resolve, reject) => {
      const tryRead = () => {
        if (this.buf.length >= 4) {
          const len = this.buf.readInt32LE(0);
          if (this.buf.length >= len) {
            const m = this.buf.subarray(0, len); this.buf = this.buf.subarray(len);
            if (m.readInt32LE(12) !== 2013) return reject(new Error('MongoDB sent an answer Cluub does not understand.'));
            if (m[20] !== 0) return reject(new Error('MongoDB sent an answer Cluub does not understand.'));
            return resolve(unbson(m, 21));
          }
        }
        if (this.closed) return reject(this.closed);
        this.wake = tryRead;
      };
      tryRead();
    });
  }
  // One command (OP_MSG, a single body section); fails with MongoError when ok is not 1.
  async send(cmd, db = this.db) {
    const body = bson({ ...cmd, $db: db });
    const head = Buffer.alloc(21); head.writeInt32LE(21 + body.length, 0); head.writeInt32LE(++this.reqId, 4); head.writeInt32LE(0, 8); head.writeInt32LE(2013, 12); head.writeUInt32LE(0, 16); head[20] = 0;
    this.sock.write(Buffer.concat([head, body]));
    const r = await this.readReply();
    if (r.ok !== 1) throw new MongoError(r);
    if (r.writeErrors?.length) throw new MongoError(r.writeErrors[0]);
    return r;
  }
  query(cmd) { return this.run(() => this.send(cmd)); }
  async connect() {
    const o = this.opts;
    let sock = await new Promise((resolve, reject) => {
      const s = net.connect(o.port, o.host, () => resolve(s));
      s.once('error', (e) => reject(new Error(`Could not reach MongoDB at ${o.host}:${o.port}: ${e.message || e.code || (e.errors || []).map((x) => x.code || x.message).join(', ') || 'connection failed'}. Is the database running?`)));
    });
    if (o.tls) {
      sock = await new Promise((resolve, reject) => {
        const t = tls.connect({ socket: sock, servername: net.isIP(o.host) ? undefined : o.host, rejectUnauthorized: !o.insecure }, () => resolve(t));
        t.once('error', reject);
      });
    }
    this.attach(sock);
    await this.send({ hello: 1, client: { driver: { name: 'cluub', version: '0.1' }, os: { type: process.platform } } }, 'admin');
    if (!o.user) return;
    // SCRAM-SHA-256 (RFC 7677), the same exchange as PostgreSQL's.
    const nonce = crypto.randomBytes(24).toString('base64');
    const clientFirstBare = `n=${o.user.replace(/=/g, '=3D').replace(/,/g, '=2C')},r=${nonce}`;
    const start = await this.send({ saslStart: 1, mechanism: 'SCRAM-SHA-256', payload: Buffer.from(`n,,${clientFirstBare}`), autoAuthorize: 1, options: { skipEmptyExchange: true } }, o.authSource);
    const serverFirst = start.payload.toString();
    const r = /(?:^|,)r=([^,]+)/.exec(serverFirst)?.[1] || '';
    if (!r.startsWith(nonce)) throw new Error('MongoDB sign-in failed (bad server nonce).');
    const clientFinalNoProof = `c=biws,r=${r}`;
    const { proof, serverSignature } = scramProof({ password: o.password, clientFirstBare, serverFirst, clientFinalNoProof });
    let step = await this.send({ saslContinue: 1, conversationId: start.conversationId, payload: Buffer.from(`${clientFinalNoProof},p=${proof}`) }, o.authSource);
    const v = /(?:^|,)v=([^,]+)/.exec(step.payload.toString())?.[1];
    if (v !== serverSignature) { this.drop(); throw new Error('MongoDB sign-in failed: the server could not prove it knows the password.'); }
    while (!step.done) step = await this.send({ saslContinue: 1, conversationId: start.conversationId, payload: Buffer.alloc(0) }, o.authSource);
  }
}

// ---------- queries ----------
// A where query tree (from the compiler) as a MongoDB filter, like sqlWhere: { filter, exact }. Parts it
// can't express keep every document; the store still checks the condition on each one.
const fits = (kind, v) => (kind === 'text' ? typeof v === 'string' : kind === 'number' ? typeof v === 'number' && Number.isFinite(v) : typeof v === 'boolean');
const NONE = { _id: { $in: [] } };
const path = (f) => (f === 'id' ? '_id' : `data.${f}`);
export function mongoWhere(q, M) {
  const ANY = { filter: {}, exact: false };
  const build = (q) => {
    if (!q) return ANY;
    if (q.and) { const [a, b] = q.and.map(build); return { filter: { $and: [a.filter, b.filter] }, exact: a.exact && b.exact }; }
    if (q.or) { const [a, b] = q.or.map(build); return a === ANY || b === ANY ? ANY : { filter: { $or: [a.filter, b.filter] }, exact: a.exact && b.exact }; }
    if (q.not) { const a = build(q.not); return a.exact ? { filter: { $nor: [a.filter] }, exact: true } : ANY; }
    const kind = q.field === 'id' ? 'text' : fieldKind(M, q.field);
    if (!kind) return ANY;
    const p = path(q.field);
    if (q.op === 'truthy') return kind === 'bool' ? { filter: { [p]: true }, exact: true } : ANY;
    let v;
    try { v = q.value(); } catch { return ANY; }
    if (q.op === 'is') {
      if (v === null || v === undefined) return { filter: { [p]: null }, exact: true };
      return { filter: fits(kind, v) ? { [p]: v } : NONE, exact: true };
    }
    const ops = { '<': '$lt', '>': '$gt', '<=': '$lte', '>=': '$gte' };
    if (ops[q.op]) return kind === 'number' && fits('number', v) ? { filter: { $or: [{ [p]: { [ops[q.op]]: v } }, { [p]: null }] }, exact: false } : ANY;
    if (q.op === 'has') return kind === 'text' && typeof v === 'string' ? { filter: { [p]: { $regex: v.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), $options: 'i' } }, exact: false } : ANY;
    if (q.op === 'oneOf') {
      if (!Array.isArray(v) || v.some((x) => x === null || x === undefined)) return ANY;
      const ok = v.filter((x) => fits(kind, x));
      return { filter: ok.length ? { [p]: { $in: ok } } : NONE, exact: true };
    }
    return ANY;
  };
  const r = build(q);
  return { filter: r.filter, exact: r === ANY ? !q : r.exact };
}

// ---------- the store ----------
// One collection per store: { _id: id, seq: insertion order, data: the item }; upgrade versions in
// _cluub_versions and insertion counters in _cluub_counters.
const pools = new Map();
export function mongoPool(url) {
  if (!pools.has(url)) pools.set(url, new PgPool(url, MongoClient));
  return pools.get(url);
}
export async function closeMongo() { await Promise.all([...pools.values()].map((c) => c.close().catch(() => {}))); pools.clear(); }

export class MongoStore extends MemoryStore {
  constructor(name, M, url, upgrades = [], spec = {}) {
    super(name, M);
    if (!url) throw new Error(`Store ${name} is saved in MongoDB, but its address is empty. Set DATABASE_URL (for example mongodb://user:password@localhost:27017/app?authSource=admin).`);
    this.db = mongoPool(String(url));
    this.c = name;
    this.spec = spec;
    this.ready = this.setup(upgrades);
    this.ready.catch(() => {});
  }
  async cmd(c) {
    await this.ready;
    if (requestContext()?.tx) throw new Fail('MongoDB stores can not be used inside a `transaction` block yet.', 500);
    return this.db.query(c);
  }
  // All documents of a find or aggregate, following the cursor.
  async docs(first) {
    const out = [...first.cursor.firstBatch];
    let id = first.cursor.id;
    while (id) {
      const more = await this.db.query({ getMore: BigInt(id), collection: this.c, batchSize: 1000 });
      out.push(...more.cursor.nextBatch); id = more.cursor.id;
    }
    return out;
  }
  async setup(upgrades) {
    const target = latestVersion(upgrades);
    await this.makeIndexes();
    const v = (await this.db.query({ find: '_cluub_versions', filter: { _id: this.name }, limit: 1 })).cursor.firstBatch[0];
    const from = Number(v?.version || 0);
    if (from > target) throw new Error(`Collection ${this.name} was saved at upgrade ${from}, but this program only knows upgrades up to ${target}. Run the newer version of the app.`);
    if (from === target) return;
    try {
      const rows = (await this.docs(await this.db.query({ find: this.c, filter: {}, sort: { seq: 1 } }))).map((d) => d.data);
      const up = upgradeRows(rows, upgrades, from, this.M).map((row) => new this.M(row));
      for (const m of up) await this.db.query({ update: this.c, updates: [{ q: { _id: String(m.id) }, u: { $set: { data: m.toJSON() } } }] });
      await this.db.query({ update: '_cluub_versions', updates: [{ q: { _id: this.name }, u: { $set: { version: target } }, upsert: true }] });
    } catch (e) { throw new Error(`Could not upgrade collection ${this.name} from version ${from} to ${target}: ${e.message}`); }
  }
  async makeIndexes() {
    const indexes = [];
    for (const fields of this.spec.indexes || []) indexes.push({ key: Object.fromEntries(fields.map((f) => [path(f), 1])), name: `${this.name}__${fields.join('_')}` });
    for (const f of this.spec.unique || []) {
      if (f === 'id') continue;
      const kind = fieldKind(this.M, f);
      indexes.push({ key: { [path(f)]: 1 }, name: `${this.name}__u_${f}`, unique: true, partialFilterExpression: { [path(f)]: kind === 'text' ? { $gt: '' } : { $type: kind === 'bool' ? 'bool' : 'number' } } });
    }
    if (!indexes.length) return;
    try { await this.db.query({ createIndexes: this.c, indexes }); }
    catch (e) { throw new Error(`Could not add the indexes of collection ${this.name}: ${e.code === 11000 ? `some saved ${this.label()} items share the same value of a \`unique on\` field. Fix those first` : e.message}.`); }
  }
  row(d) {
    try { return new this.M(d.data); }
    catch (e) { throw new Error(`A ${this.label()} item in the ${this.name} collection no longer fits the model: ${e.message}. If the model changed, add an \`upgrade\` block to the store, or fix the item.`); }
  }
  async all() { return (await this.docs(await this.cmd({ find: this.c, filter: {}, sort: { seq: 1 } }))).map((d) => this.row(d)); }
  async where(fn, query) {
    if (!query) return super.where(fn);
    const { filter } = mongoWhere(query, this.M);
    return (await this.docs(await this.cmd({ find: this.c, filter, sort: { seq: 1 } }))).map((d) => this.row(d)).filter(fn);
  }
  // list: $match, then a sort that puts nothing last, then $skip / $limit, when that gives the app's answer.
  async list(o = {}) {
    const w = o.where ? (o.query ? mongoWhere(o.query, this.M) : { filter: {}, exact: false }) : { filter: {}, exact: true };
    const kind = o.sortField ? (o.sortField === 'id' ? 'text' : fieldKind(this.M, o.sortField)) : null;
    const sortHere = !o.sortBy || !!kind;
    const skip = listCount(o.skip, 'skip'), take = listCount(o.take, 'take');
    const pipeline = [{ $match: w.filter }];
    if (o.sortBy && kind) {
      const p = path(o.sortField);
      pipeline.push({ $addFields: { _nothing: { $cond: [{ $eq: [{ $ifNull: [`$${p}`, null] }, null] }, 1, 0] } } }, { $sort: { _nothing: 1, [p]: o.descending ? -1 : 1, seq: 1 } });
    } else pipeline.push({ $sort: { seq: 1 } });
    const sliceHere = w.exact && sortHere;
    if (sliceHere && skip) pipeline.push({ $skip: skip });
    if (sliceHere && take !== null) { if (take === 0) return []; pipeline.push({ $limit: take }); }
    const rows = (await this.docs(await this.cmd({ aggregate: this.c, pipeline, cursor: {} }))).map((d) => this.row(d));
    return listInApp(w.exact ? rows : rows.filter(o.where), o, { sort: !sortHere, slice: !sliceHere });
  }
  async taken(f, v, exceptId) {
    const filter = { [path(f)]: v };
    if (exceptId !== null) filter._id = { $ne: String(exceptId) };
    return (await this.cmd({ find: this.c, filter, limit: 1, projection: { _id: 1 } })).cursor.firstBatch.length > 0;
  }
  async find(id) { const d = (await this.cmd({ find: this.c, filter: { _id: String(id) }, limit: 1 })).cursor.firstBatch[0]; return d ? this.row(d) : null; }
  async get(id) { const x = await this.find(id); if (!x) throw new NotFound(messages.notFound(this.label(), id)); return x; }
  async add(item) {
    const m = item instanceof this.M ? new this.M(item.toJSON()) : new this.M(item);
    const auto = m.id === undefined || m.id === '';
    await this.checkUnique(m);
    const seq = (await this.cmd({ findAndModify: '_cluub_counters', query: { _id: this.name }, update: { $inc: { seq: 1 } }, upsert: true, new: true })).value.seq;
    for (let attempt = 0; ; attempt++) {
      if (auto) {
        const top = (await this.cmd({ aggregate: this.c, pipeline: [{ $match: { _id: { $regex: '^[0-9]{1,18}$' } } }, { $group: { _id: null, n: { $max: { $toLong: '$_id' } } } }], cursor: {} })).cursor.firstBatch[0];
        m.id = String((top?.n || 0) + 1);
      }
      try { await this.cmd({ insert: this.c, documents: [{ _id: m.id, seq, data: m.toJSON() }] }); this.changed?.(); return new this.M(m.toJSON()); }
      catch (e) {
        if (e.code !== 11000) throw e;
        if (!/_id_/.test(e.message)) throw new Fail(`${this.label()} with the same ${(this.spec.unique || []).join(' or ')} already exists`, 409);
        if (!auto || attempt >= 20) throw new Fail(`${this.label()} "${m.id}" already exists`, 409);
      }
    }
  }
  async update(id, changes) {
    const current = await this.get(id);
    const patch = changes instanceof Model ? changes.toJSON() : (changes || {});
    const m = new this.M({ ...current.toJSON(), ...patch, id: current.id });
    await this.checkUnique(m, m.id);
    try { await this.cmd({ update: this.c, updates: [{ q: { _id: m.id }, u: { $set: { data: m.toJSON() } } }] }); }
    catch (e) { if (e.code === 11000) throw new Fail(`${this.label()} with the same ${(this.spec.unique || []).join(' or ')} already exists`, 409); throw e; }
    this.changed?.();
    return new this.M(m.toJSON());
  }
  async remove(id) { await this.get(id); await this.cmd({ delete: this.c, deletes: [{ q: { _id: String(id) }, limit: 1 }] }); this.changed?.(); return true; }
  async count() { return Number((await this.cmd({ count: this.c, query: {} })).n); }
  async clear() { await this.cmd({ delete: this.c, deletes: [{ q: {}, limit: 0 }] }); this.changed?.(); }
}
