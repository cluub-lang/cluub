// What the browser and the server share: helpers of the generated code, models, tokens, running a program.
// Browser-safe. runtime/core.js adds the server's part (stores, clients, jobs, the api dispatcher), which the
// browser never downloads.
import { msg, describe } from './messages.js';
import { ValidationError, Fail, CluubRuntimeError, toError } from './errors.js';
import { suggest } from '../compiler/suggest.js';

export * from './errors.js';

// ---------- helpers used by generated code ----------
// What a bound input or select holds: a number with all its digits (`__t` shows two decimals).
export const __v = (x) => (typeof x === 'number' ? String(x) : __t(x));
export const __t = (x) => {
  if (x === null || x === undefined) return '';
  if (typeof x === 'number') return Number.isInteger(x) ? String(x) : String(Math.round(x * 100) / 100);
  if (Array.isArray(x)) return x.map(__t).join(', ');
  if (typeof x === 'object') return JSON.stringify(x);
  return String(x);
};
export const plain = (x) => (x && typeof x === 'object' ? JSON.stringify(x) : x);
export const __eq = (a, b) => (a ?? null) === (b ?? null) || (typeof a === 'object' && typeof b === 'object' && a && b && plain(a) === plain(b));
export const __has = (a, b) => {
  if (a == null) return false;
  if (typeof a === 'string') return a.toLowerCase().includes(String(b).toLowerCase());
  if (Array.isArray(a)) return a.some((x) => __eq(x, b));
  return Object.prototype.hasOwnProperty.call(a, b);
};
export const __oneOf = (a, list) => (list || []).some((x) => __eq(a, x));
export const __empty = (x) => x == null || (typeof x === 'string' && x.trim() === '') || (Array.isArray(x) && !x.length) || (typeof x === 'object' && !Array.isArray(x) && !(x instanceof Model) && !Object.keys(x).length);
// `.count`, `.first` and `.last`: a record's own field with that name wins (model Stat with `count: number`).
const ownField = (x, k) => x !== null && typeof x === 'object' && !Array.isArray(x) && Object.prototype.hasOwnProperty.call(x, k);
export const __count = (x) => (x == null ? 0 : ownField(x, 'count') ? x.count : typeof x === 'string' || Array.isArray(x) ? x.length : typeof x === 'object' ? Object.keys(x).length : 0);
export const __first = (x) => (x == null ? null : ownField(x, 'first') ? x.first : x[0] ?? null);
export const __last = (x) => (x == null ? null : ownField(x, 'last') ? x.last : !x.length ? null : x[x.length - 1]);
export const __list = (x) => (x == null ? [] : Array.isArray(x) ? x : typeof x === 'string' ? [...x] : [x]);
export const __take = (list, n) => __list(list).slice(0, Math.max(0, n));
export const __skip = (list, n) => __list(list).slice(Math.max(0, n));
export const __reversed = (list) => [...__list(list)].reverse();
export const __sortBy = (list, fn) => [...__list(list)].sort((a, b) => {
  const x = fn(a), y = fn(b), p = x === null || x === undefined, q = y === null || y === undefined;
  return p || q ? p - q : x < y ? -1 : x > y ? 1 : 0; // nothing goes last, as in a store's list(sortBy: ...)
});

// ---------- auth: passwords and signed sessions (WebCrypto, so this stays browser-safe) ----------
export const enc = new TextEncoder();
export const b64u = (bytes) => btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
export const unb64u = (s) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (ch) => ch.charCodeAt(0));
const PBKDF2_ROUNDS = 210000;
async function pbkdf2(password, salt, rounds) {
  const key = await crypto.subtle.importKey('raw', enc.encode(String(password)), 'PBKDF2', false, ['deriveBits']);
  return crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: rounds }, key, 256);
}
export async function hashPassword(password) {
  if (typeof password !== 'string' || password.length < 1) throw new ValidationError('A password is required', 'password');
  const salt = crypto.getRandomValues(new Uint8Array(16));
  return `pbkdf2-sha256$${PBKDF2_ROUNDS}$${b64u(salt)}$${b64u(await pbkdf2(password, salt, PBKDF2_ROUNDS))}`;
}
export async function checkPassword(password, stored) {
  const [kind, rounds, salt, hash] = String(stored || '').split('$');
  if (kind !== 'pbkdf2-sha256' || !hash || typeof password !== 'string') return false;
  const got = new Uint8Array(await pbkdf2(password, unb64u(salt), Number(rounds)));
  const want = unb64u(hash);
  let diff = got.length ^ want.length;
  for (let i = 0; i < Math.min(got.length, want.length); i++) diff |= got[i] ^ want[i];
  return diff === 0;
}
export async function hmac(secret, data) {
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return b64u(await crypto.subtle.sign('HMAC', key, enc.encode(data)));
}
// Constant-time comparison, so response timing reveals nothing about a signature.
export function sameText(a, b) {
  let diff = a.length ^ b.length;
  for (let i = 0; i < Math.min(a.length, b.length); i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

// ---------- link tokens (makeToken / checkToken), e.g. for password reset and email confirmation ----------
// A token names a purpose, an id and an expiry, signed with CLUUB_SECRET. `bind` (say, the current password
// hash) is part of the signature but not of the token, so changing it makes earlier tokens invalid.
export async function makeToken(secret, purpose, id, minutes = 60, bind = '') {
  if (!secret) throw new CluubRuntimeError('Tokens need CLUUB_SECRET to be set.', 500);
  if (id === null || id === undefined || id === '') throw new ValidationError('makeToken needs an id, such as account.id');
  const body = b64u(enc.encode(JSON.stringify({ p: String(purpose), id: String(id), exp: Date.now() + Number(minutes) * 60000 })));
  return `${body}.${await hmac(secret, `${body}|${bind ?? ''}`)}`;
}
const tokenBody = (token) => { try { return JSON.parse(new TextDecoder().decode(unb64u(String(token).split('.')[0]))); } catch { return null; } };
export async function checkToken(secret, token, purpose, bind = '') {
  if (!secret || typeof token !== 'string') return null;
  const [body, sig] = token.split('.');
  if (!body || !sig || !sameText(await hmac(secret, `${body}|${bind ?? ''}`), sig)) return null;
  const t = tokenBody(token);
  return t && t.p === String(purpose) && t.exp > Date.now() ? t.id : null;
}
// The id inside a token, NOT checked: only for looking up what to pass as `bind` to checkToken.
export const tokenId = (token) => (typeof token === 'string' ? tokenBody(token)?.id ?? null : null);

// ---------- uploaded files (`file` type, `upload` element) ----------
export const UPLOAD_PATH = '/_cluub/upload';
export const FILES_PATH = '/_cluub/files/';
export const FILE_ID = /^[A-Za-z0-9_-]{32}$/;
// A stored file as the app sees it: {id, name, type, size, url}. Anything else is not a file.
export function fileRef(v) {
  if (!v || typeof v !== 'object' || !FILE_ID.test(String(v.id))) return null;
  return { id: String(v.id), name: String(v.name || 'file'), type: String(v.type || 'application/octet-stream'), size: Number(v.size) || 0, url: FILES_PATH + v.id };
}

export const ME_PATH = '/_cluub/me';
// A page guard ({role: [texts] | null}) against the signed-in user: 'ok', 'signin' or 'forbidden'.
export function pageAccess(guard, user) {
  if (!guard) return 'ok';
  if (!user) return 'signin';
  return !guard.role || guard.role.includes(user.role) ? 'ok' : 'forbidden';
}

// Where the browser keeps the end user's own AI key. client.js installs the real one.
export const aiKeyStore = { get: () => null, set() {}, clear() {} };

let idCounter = 0;
export const B = {
  now: () => new Date().toISOString(),
  today: () => new Date().toISOString().slice(0, 10),
  round: (x, digits = 0) => { const f = 10 ** digits; return Math.round(Number(x) * f) / f; },
  text: (x) => __t(x),
  number: (x) => { const n = Number(x); if (!Number.isFinite(n)) throw new ValidationError(`Can't turn ${describe(x)} into a number`); return n; },
  uuid: () => (globalThis.crypto?.randomUUID?.() ?? `${Date.now().toString(36)}-${(idCounter++).toString(36)}`),
  json: (x) => JSON.stringify(x, null, 2),
  random: (min = 0, max = 1) => Math.floor(Math.random() * (max - min + 1)) + min,
  sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
  hasAiKey: () => !!aiKeyStore.get(),
  hashPassword, checkPassword, tokenId,
};

// ---------- models ----------
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function validateValue(label, f, v, models) {
  const type = f.type || { name: 'any' };
  const missing = v === null || v === undefined || (typeof v === 'string' && v.trim() === '') || (Array.isArray(v) && v.length === 0);
  if (missing) {
    if (f.required) throw new ValidationError(f.requiredMessage || msg.required(label), label);
    if (v === undefined || v === null) return null;
    // Not required and empty: skip the other rules. Blank text stays text for text-like fields;
    // a blank list (from a form or query string) becomes an empty list.
    if (['text', 'id', 'any'].includes(type.name)) return v;
    if (type.name === 'list') return [];
    return null;
  }
  switch (type.name) {
    case 'text': case 'id':
      if (typeof v === 'number') v = String(v);
      if (typeof v !== 'string') throw new ValidationError(msg.type(label, 'text', v), label);
      break;
    case 'email':
      if (typeof v !== 'string' || !EMAIL.test(v)) throw new ValidationError(f.emailMessage || msg.email(label), label);
      break;
    case 'url':
      if (typeof v !== 'string' || !/^https?:\/\/\S+$/.test(v)) throw new ValidationError(msg.url(label), label);
      break;
    case 'file':
      v = fileRef(v);
      if (!v) throw new ValidationError(`${label} must be an uploaded file`, label);
      break;
    case 'date':
      if (typeof v !== 'string' || Number.isNaN(Date.parse(v))) throw new ValidationError(msg.date(label), label);
      break;
    case 'number':
      if (typeof v === 'string' && v.trim() !== '' && Number.isFinite(Number(v))) v = Number(v);
      if (typeof v !== 'number' || !Number.isFinite(v)) throw new ValidationError(msg.type(label, 'number', v), label);
      break;
    case 'bool':
      if (v === 'true' || v === 'yes') v = true; else if (v === 'false' || v === 'no') v = false;
      if (typeof v !== 'boolean') throw new ValidationError(msg.type(label, 'bool', v), label);
      break;
    case 'list':
      if (!Array.isArray(v)) throw new ValidationError(msg.type(label, 'list', v), label);
      if (type.of) v = v.map((x, i) => validateValue(`${label}[${i + 1}]`, { type: type.of }, x, models));
      break;
    case 'any': case 'action': break;
    default: {
      const M = models?.[type.name];
      if (M && !(v instanceof M)) {
        if (typeof v !== 'object') throw new ValidationError(msg.type(label, type.name, v), label);
        v = new M(v);
      }
    }
  }
  const size = typeof v === 'string' || Array.isArray(v) ? v.length : v;
  const kind = Array.isArray(v) ? 'List' : typeof v === 'string' ? 'Text' : 'Number';
  if (f.min != null && size < f.min) throw new ValidationError(f.minMessage || msg[`min${kind}`](label, f.min), label);
  if (f.max != null && size > f.max) throw new ValidationError(f.maxMessage || msg[`max${kind}`](label, f.max), label);
  if (f.oneOf && !__oneOf(v, f.oneOf)) throw new ValidationError(f.oneOfMessage || msg.oneOf(label, f.oneOf), label);
  return v;
}

function emptyFor(type) {
  if (type.optional) return null;
  return { text: '', id: '', number: 0, bool: false, list: [] }[type.name] ?? null;
}

export class Model {
  constructor(data = {}) {
    const def = this.constructor.def;
    if (data instanceof Model) data = data.toJSON();
    if (data === null || typeof data !== 'object' || Array.isArray(data)) throw new ValidationError(`${def.name} must be created from named values, like ${def.name}(${def.fields[0]?.name || 'name'}: ...)`);
    const names = def.fields.map((f) => f.name);
    for (const k of Object.keys(data)) if (k !== 'id' && !names.includes(k)) throw new ValidationError(msg.unknownField(def.name, k, suggest(k, names)), k);
    if (data.id !== undefined && data.id !== null) this.id = String(data.id);
    for (const f of def.fields) {
      let v = data[f.name];
      // A field that is left out, has no default and is not required gets its type's empty value
      // without the min, max and one of rules: those apply to values that are given.
      if (v === undefined && !f.default && !f.required) { this[f.name] = emptyFor(f.type); continue; }
      if (v === undefined) v = f.default ? f.default() : undefined;
      this[f.name] = validateValue(f.name, f, v, def.models);
    }
  }
  toJSON() {
    const o = {};
    if (this.id !== undefined) o.id = this.id;
    // Deep for nested models and lists of them, so a stored copy never shares objects with the store.
    const plain = (v) => (v instanceof Model ? v.toJSON() : Array.isArray(v) ? v.map(plain) : v);
    for (const f of this.constructor.def.fields) o[f.name] = plain(this[f.name]);
    return o;
  }
  static sample(opts = {}) {
    const o = {};
    for (const f of this.def.fields) o[f.name] = sampleValue(f, this.def.models, within(opts, this.def.name));
    return new this(o);
  }
}

// A valid value of the given type that is exactly n characters long (for min / max samples), or null.
export function sizedSample(type, n) {
  if (type === 'text' || type === 'id') return 'x'.repeat(n);
  if (type === 'email') return n >= 6 ? `${'a'.repeat(n - 5)}@b.co` : null;
  if (type === 'url') return n >= 9 ? `https://${'a'.repeat(n - 8)}` : null;
  return null;
}

function fitSample(f, s) {
  if (f.min && s.length < f.min) s = sizedSample(f.type.name, f.min) ?? s;
  if (f.max && s.length > f.max) s = sizedSample(f.type.name, f.max) ?? s;
  return s;
}

// opts.inside: the models being made. One that holds itself (a comment with replies) ends there.
export const within = (opts, name) => ({ ...opts, inside: [...(opts.inside || []), name] });

// opts.file(f): the sample for a `file` field (generated tests pass `sampleFile(...)`); without it, nothing.
export function sampleValue(f, models = {}, opts = {}) {
  if (f.oneOf) return f.oneOf[0];
  const t = f.type;
  switch (t.name) {
    case 'text': case 'id': { let s = `Sample ${f.name}`; if (f.min && s.length < f.min) s = s.padEnd(f.min, 'x'); if (f.max && s.length > f.max) s = s.slice(0, f.max); return s; }
    case 'email': return fitSample(f, 'user@example.com');
    case 'url': return fitSample(f, 'https://example.com');
    case 'date': return '2026-01-31';
    case 'number': return f.min ?? (f.max != null ? Math.min(1, f.max) : 1);
    case 'bool': return true;
    case 'list': return opts.inside?.includes(t.of?.name) ? [] : Array.from({ length: Math.max(f.min || 0, f.required ? 1 : 0) }, (_, i) => sampleValue({ name: `${f.name}${i + 1}`, type: t.of || { name: 'text' } }, models, opts));
    case 'any': return `Sample ${f.name}`;
    case 'file': return opts.file ? opts.file(f) : null;
    default: return models[t.name] && !opts.inside?.includes(t.name) ? models[t.name].sample(opts).toJSON() : null;
  }
}

// ---------- the R object passed to generated programs ----------
export function makeR(extra = {}) {
  const R = {
    h: (tag, props, children) => ({ tag, props: props || {}, children }),
    B, __t, __v, __eq, __has, __oneOf, __empty, __count, __first, __last, __list, __sortBy, __take, __skip, __reversed,
    Model, ValidationError, Fail, toError, pieces, env: {}, models: {},
    // Runs independent calls at the same time; the first error in line order is the one thrown.
    parallel: async (fns) => { const r = await Promise.allSettled(fns.map(async (f) => f())); /* a call that throws at once is a rejection too */ const bad = r.find((x) => x.status === 'rejected'); if (bad) throw bad.reason; return r.map((x) => x.value); },
    log: (...a) => console.log('[log]', ...a.map((x) => (typeof x === 'object' ? JSON.stringify(x) : x))),
    ...extra,
  };
  return R;
}

// Generated programs get a sourceURL, so stack frames name them; clbLocation() maps a frame back to
// the nearest /*@file:line*/ statement marker written by codegen.
// opts.name: the sourceURL (default cluub-program-N.js). A stable name (the server uses the file URL of
// dist/server.js) lets a rebuilt program replace the old one everywhere it is remembered, and lets
// debugger breakpoints bind again. opts.map: a source map of `code` (compiler/sourcemap.js), embedded
// as a data URL; Node (with source maps enabled) then names .clb lines in stack traces, and debuggers
// show the .clb files and stop at breakpoints set in them.
const programs = new Map();
let programCount = 0;
const base64 = (s) => (typeof Buffer !== 'undefined' ? Buffer.from(s, 'utf8').toString('base64')
  : btoa(Array.from(new TextEncoder().encode(s), (b) => String.fromCharCode(b)).join('')));
function remember(name, code) {
  programs.delete(name);
  programs.set(name, { lines: code.split('\n'), files: new Set(Array.from(code.matchAll(/\/\*@(.+?):\d+\*\//g), (m) => m[1])) });
  if (programs.size > 20) programs.delete(programs.keys().next().value);
}
// A program from a built module (`export default function (R) { ... }`, see programModule in cli/main.js): nothing is
// made from text, which some platforms forbid. `code` is the module's text, for clbLocation(); its first two lines
// come before the program, as with new Function.
export function startModule(make, R, { name, code }) {
  remember(name, code.split('\n').slice(2).join('\n'));
  const prog = make(R);
  R.models = prog.models;
  return prog;
}
export function instantiate(code, R, { name = null, map = null } = {}) {
  name ||= `cluub-program-${++programCount}.js`;
  remember(name, code);
  let tail = `\n//# sourceURL=${name}`;
  // new Function puts two lines ("function anonymous(R" and ") {") before the code.
  if (map) tail += `\n//# sourceMappingURL=data:application/json;base64,${base64(JSON.stringify({ ...map, mappings: `;;${map.mappings}` }))}`;
  // eslint-disable-next-line no-new-func
  const prog = new Function('R', `${code}${tail}`)(R);
  R.models = prog.models;
  return prog;
}

// ---------- streams (`stream ai`) ----------
export const isStream = (v) => !!v && typeof v === 'object' && typeof v[Symbol.asyncIterator] === 'function';
export async function collect(stream) { let out = ''; for await (const piece of stream) out += piece; return out; }
// Text pieces of an api reply: a stream yields its pieces, any other value is one piece.
export async function* pieces(v) {
  v = await v;
  if (isStream(v)) { for await (const piece of v) yield String(piece); }
  else if (v !== null && v !== undefined) yield __t(v);
}

// "ui/pages/chat.clb:12" for a 1-based line and column of the generated file, from a v3 source map.
export function sourceMapLocation(map, line, col) {
  const D = {}; 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'.split('').forEach((c, i) => { D[c] = i; });
  const decode = (s) => { const out = []; let v = 0, shift = 0; for (const ch of s) { const d = D[ch]; v += (d & 31) << shift; if (d & 32) shift += 5; else { out.push(v & 1 ? -(v >>> 1) : v >>> 1); v = 0; shift = 0; } } return out; };
  let src = 0, srcLine = 0, found = null;
  const rows = String(map?.mappings || '').split(';');
  for (let i = 0; i < rows.length && i < line; i++) {
    let genCol = 0;
    for (const seg of rows[i] ? rows[i].split(',') : []) {
      const f = decode(seg);
      genCol += f[0];
      if (f.length >= 4) { src += f[1]; srcLine += f[2]; }
      if (i === line - 1 && genCol <= col - 1) found = `${map.sources[src]}:${srcLine + 1}`;
    }
  }
  return found;
}

// The place after a program's name in a frame. Node and Bun write "server.js:41:12", Deno "server.js, <anonymous>:41:12"
// for a program made from text; Bun writes a file's path where the others write its address (file://...).
function afterName(frame, name) {
  const at = frame.lastIndexOf(name);
  return at >= 0 && /^(?:, <anonymous>)?:(\d+):\d+/.exec(frame.slice(at + name.length));
}
function filePath(url) {
  url = url.split('?')[0]; // `?v=...` of a built module
  try { return decodeURIComponent(url.slice(/^file:\/\/\/[A-Za-z]:/.test(url) ? 8 : 7)); } catch { return url; }
}
// "services/order-service.clb:12" for an error thrown by generated code, or null.
// Frames come in two forms: "cluub-program-3.js:41:12" (no source map applied: walk back to the
// nearest mark) and "/home/me/shop/services/orders.clb:12:1" (Node applied the source map).
export function clbLocation(e) {
  for (const frame of String(e?.stack || '').split('\n')) {
    if (!/^\s*at /.test(frame)) continue;
    const clb = frame.match(/([^\s()]+\.clb):(\d+):\d+/);
    if (clb) {
      let where = clb[1];
      try { if (where.startsWith('file:')) where = decodeURI(where.slice(where.startsWith('file:///') ? 7 : 5)); } catch { /* keep it */ }
      where = where.replace(/\\/g, '/');
      let best = null;
      for (const { files } of programs.values()) for (const f of files) if ((where === f || where.endsWith(`/${f}`)) && f.length > (best?.length || 0)) best = f;
      if (best) return `${best}:${clb[2]}`;
    }
    for (const [name, { lines }] of programs) {
      const m = afterName(frame, name) || (name.startsWith('file:') && afterName(frame, filePath(name)));
      if (!m) continue;
      for (let i = Number(m[1]) - 3; i >= 0 && i < lines.length; i--) {
        const marks = [...lines[i].matchAll(/\/\*@(.+?:\d+)\*\//g)];
        if (marks.length) return marks[marks.length - 1][1];
      }
    }
  }
  return null;
}

// Routes and pages are tried most specific first: fewer segments, then fixed segments before `{param}`
// ones (`/users/new` before `/users/{name}`), then in the order they were declared.
const pathScore = (p) => p.split('/').map((seg) => (seg.startsWith('{') ? '1' : '0')).join('');
export function bySpecificity(a, b) { return a.path.split('/').length - b.path.split('/').length || pathScore(a.path).localeCompare(pathScore(b.path)); }

const pathRegexes = new Map(); // path -> regex: the server asks for those of every page each time it draws one
export function pathRegex(path) {
  if (!pathRegexes.has(path)) pathRegexes.set(path, makePathRegex(path));
  return pathRegexes.get(path);
}
function makePathRegex(path) {
  const src = path.replace(/[.*+?^$()|[\]\\]/g, '\\$&').replace(/\\?\{([A-Za-z_]\w*)\\?\}/g, '(?<$1>[^/]+)');
  return new RegExp(`^${src}$`);
}
