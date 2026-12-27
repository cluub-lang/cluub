// Cluub core runtime: helpers, models, stores, dependency container and the
// api dispatcher. Browser-safe: no Node imports, so the playground uses it too.
import { msg, describe } from './messages.js';
import { ValidationError, Fail, NotFound, NetworkError, CluubRuntimeError, toError } from './errors.js';
import { createAI, USER_KEY_PROVIDERS } from './ai.js';
import { suggest } from '../compiler/diagnostics.js';

export * from './errors.js';

// ---------- helpers used by generated code ----------
export const __t = (x) => {
  if (x === null || x === undefined) return '';
  if (typeof x === 'number') return Number.isInteger(x) ? String(x) : String(Math.round(x * 100) / 100);
  if (Array.isArray(x)) return x.map(__t).join(', ');
  if (typeof x === 'object') return JSON.stringify(x);
  return String(x);
};
const plain = (x) => (x && typeof x === 'object' ? JSON.stringify(x) : x);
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
export const __sortBy = (list, fn) => [...__list(list)].sort((a, b) => { const x = fn(a), y = fn(b); return x < y ? -1 : x > y ? 1 : 0; });

// Per-request context (for example the end user's own AI key). Node replaces this
// with AsyncLocalStorage so concurrent requests never see each other's data.
let currentCtx = null;
let ctxProvider = {
  run: (ctx, fn) => { const prev = currentCtx; currentCtx = ctx; return Promise.resolve().then(fn).finally(() => { currentCtx = prev; }); },
  get: () => currentCtx,
};
export function setRequestContext(provider) { ctxProvider = provider; }
export const runInContext = (ctx, fn) => ctxProvider.run(ctx, fn);
export const requestContext = () => ctxProvider.get();

// Reads the end user's own AI key from request headers. Keys are never logged or stored.
// Also reads the signed session cookie (verified later, in dispatch).
export function ctxFromHeaders(headers = {}) {
  const session = /(?:^|;\s*)cluub_session=([^;]+)/.exec(headers.cookie || '')?.[1] || null;
  const oauth = /(?:^|;\s*)cluub_oauth=([^;]+)/.exec(headers.cookie || '')?.[1] || null;
  const key = headers['x-cluub-ai-key'];
  const provider = String(headers['x-cluub-ai-provider'] || '').toLowerCase();
  if (!key || typeof key !== 'string' || key.length > 400 || !USER_KEY_PROVIDERS.includes(provider)) return { aiKey: null, session, oauth };
  return { aiKey: { provider, key: key.trim() }, session, oauth };
}

// ---------- auth: passwords and signed sessions (WebCrypto, so this stays browser-safe) ----------
const enc = new TextEncoder();
const b64u = (bytes) => btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const unb64u = (s) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (ch) => ch.charCodeAt(0));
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
async function hmac(secret, data) {
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return b64u(await crypto.subtle.sign('HMAC', key, enc.encode(data)));
}
// Constant-time comparison, so response timing reveals nothing about a signature.
function sameText(a, b) {
  let diff = a.length ^ b.length;
  for (let i = 0; i < Math.min(a.length, b.length); i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}
export const SESSION_DAYS = 7;
// ---------- sign-in with Google / GitHub (OAuth 2 authorization code flow with PKCE) ----------
// Each provider: its addresses (some depend on settings in env) and how to read a profile.
const oauthSetup = (msg) => new CluubRuntimeError(msg, 503, { code: 'oauth_setup' });
const msTenant = (env) => env.MICROSOFT_TENANT || 'common';
// Okta: OKTA_ISSUER is an authorization server such as https://dev-123.okta.com/oauth2/default, or the org itself.
const oktaBase = (env) => {
  const issuer = String(env.OKTA_ISSUER || '').replace(/\/+$/, '');
  if (!/^https:\/\/[^/]+/.test(issuer)) throw oauthSetup('Sign-in with Okta needs OKTA_ISSUER, for example https://dev-123.okta.com/oauth2/default.');
  return issuer.includes('/oauth2/') || issuer.endsWith('/oauth2') ? `${issuer}/v1` : `${issuer}/oauth2/v1`;
};
const oidcProfile = (provider, u, trustEmail) => ({ provider, id: String(u.sub), email: u.email && trustEmail(u) ? String(u.email) : null, name: u.name || u.preferred_username || null, picture: u.picture || null });
export const OAUTH = {
  google: { name: 'Google', env: 'GOOGLE', auth: () => 'https://accounts.google.com/o/oauth2/v2/auth', token: () => 'https://oauth2.googleapis.com/token', scope: 'openid email profile',
    profile: async (get) => oidcProfile('google', await get('https://openidconnect.googleapis.com/v1/userinfo'), (u) => u.email_verified === true) },
  github: { name: 'GitHub', env: 'GITHUB', auth: () => 'https://github.com/login/oauth/authorize', token: () => 'https://github.com/login/oauth/access_token', scope: 'read:user user:email',
    profile: async (get) => {
      const u = await get('https://api.github.com/user');
      const emails = await get('https://api.github.com/user/emails').catch(() => []);
      const e = Array.isArray(emails) ? emails.find((x) => x.primary && x.verified) || emails.find((x) => x.verified) : null;
      return { provider: 'github', id: u.id ? String(u.id) : '', email: e ? String(e.email) : null, name: u.name || u.login || null, picture: u.avatar_url || null };
    } },
  // Microsoft: MICROSOFT_TENANT is your directory (tenant id or domain); "common" (the default) allows any
  // Microsoft account. Emails are only passed on for a specific tenant, whose admins control the addresses.
  microsoft: { name: 'Microsoft', env: 'MICROSOFT', scope: 'openid email profile',
    auth: (env) => `https://login.microsoftonline.com/${encodeURIComponent(msTenant(env))}/oauth2/v2.0/authorize`,
    token: (env) => `https://login.microsoftonline.com/${encodeURIComponent(msTenant(env))}/oauth2/v2.0/token`,
    profile: async (get, env) => oidcProfile('microsoft', await get('https://graph.microsoft.com/oidc/userinfo'), () => !['common', 'organizations', 'consumers'].includes(msTenant(env))) },
  okta: { name: 'Okta', env: 'OKTA', scope: 'openid email profile',
    auth: (env) => `${oktaBase(env)}/authorize`, token: (env) => `${oktaBase(env)}/token`,
    profile: async (get, env) => oidcProfile('okta', await get(`${oktaBase(env)}/userinfo`), (u) => u.email_verified === true) },
};
const randomText = () => b64u(crypto.getRandomValues(new Uint8Array(32)));
function oauthKeys(provider, env) {
  const p = OAUTH[provider], id = env[`${p.env}_CLIENT_ID`], secret = env[`${p.env}_CLIENT_SECRET`];
  if (!id || !secret) throw oauthSetup(`Sign-in with ${p.name} isn't set up yet. Set ${p.env}_CLIENT_ID and ${p.env}_CLIENT_SECRET in .env (from the ${p.name} developer console).`);
  return { id, secret };
}
// Where to send the visitor, and a signed cookie holding the state and PKCE verifier for the callback.
export async function oauthStart(provider, { env, secret, redirectUri }) {
  const p = OAUTH[provider], { id } = oauthKeys(provider, env);
  const state = randomText(), verifier = randomText();
  const body = b64u(enc.encode(JSON.stringify({ p: provider, s: state, v: verifier, exp: Date.now() + 10 * 60000 })));
  const challenge = b64u(await crypto.subtle.digest('SHA-256', enc.encode(verifier)));
  const q = new URLSearchParams({ client_id: id, redirect_uri: redirectUri, response_type: 'code', scope: p.scope, state, code_challenge: challenge, code_challenge_method: 'S256' });
  return { location: `${p.auth(env)}?${q}`, cookie: `${body}.${await hmac(secret, body)}` };
}
// Checks the provider's answer against the cookie, trades the code for a token and reads the profile:
// { provider, id, email (verified only, else null), name, picture }.
export async function oauthFinish(provider, { env, secret, redirectUri, query, cookie, fetchImpl }) {
  const p = OAUTH[provider];
  const expired = () => new CluubRuntimeError('This sign-in expired or was started in another browser. Please try again.', 400, { code: 'oauth_state' });
  if (query.get('error')) throw new CluubRuntimeError(`Sign-in with ${p.name} was cancelled.`, 400, { code: 'oauth_cancelled' });
  const [body, sig] = String(cookie || '').split('.');
  if (!body || !sig || !sameText(await hmac(secret, body), sig)) throw expired();
  let saved = null;
  try { saved = JSON.parse(new TextDecoder().decode(unb64u(body))); } catch { /* treated as expired */ }
  if (!saved || saved.p !== provider || !(saved.exp > Date.now()) || !sameText(String(query.get('state') || ''), String(saved.s))) throw expired();
  const code = query.get('code');
  if (!code) throw expired();
  const keys = oauthKeys(provider, env);
  const failed = (why) => new CluubRuntimeError(`${p.name} did not confirm the sign-in${why ? ` (${why})` : ''}.`, 502, { code: 'oauth' });
  const tokenRes = await fetchImpl(p.token(env), { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
    body: new URLSearchParams({ client_id: keys.id, client_secret: keys.secret, code, redirect_uri: redirectUri, grant_type: 'authorization_code', code_verifier: saved.v }).toString() });
  const tok = await tokenRes.json().catch(() => ({}));
  if (!tokenRes.ok || !tok.access_token) throw failed(typeof tok.error === 'string' ? tok.error : '');
  const headers = { authorization: `Bearer ${tok.access_token}`, accept: 'application/json', 'user-agent': 'cluub' };
  const getJson = async (url) => { const r = await fetchImpl(url, { headers }); if (!r.ok) throw failed(`profile ${r.status}`); return r.json(); };
  const profile = await p.profile(getJson, env);
  if (!profile.id || profile.id === 'undefined') throw failed('no account id');
  return profile;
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

export async function signSession(user, secret) {
  const body = b64u(enc.encode(JSON.stringify({ id: user.id, role: user.role, exp: Date.now() + SESSION_DAYS * 86400000 })));
  return `${body}.${await hmac(secret, body)}`;
}
export async function verifySession(token, secret) {
  if (!token || !secret) return null;
  const [body, sig] = String(token).split('.');
  if (!body || !sig || !sameText(await hmac(secret, body), sig)) return null;
  try {
    const s = JSON.parse(new TextDecoder().decode(unb64u(body)));
    return s.exp > Date.now() && s.id ? { id: String(s.id), role: String(s.role || 'user') } : null;
  } catch { return null; }
}
// ---------- limits: "20 per hour" (app settings rateLimit, aiLimit, aiBudget) ----------
const PER = { second: 1e3, minute: 6e4, hour: 36e5, day: 864e5 };
export function parseLimit(v) {
  const m = /^\s*(\d+)\s*(?:per|\/)\s*(second|minute|hour|day)s?\s*$/i.exec(String(v ?? ''));
  return m && Number(m[1]) > 0 ? { max: Number(m[1]), ms: PER[m[2].toLowerCase()] } : null;
}
// Fixed-window counters kept in memory (one server process). take() returns 0 when allowed,
// otherwise the seconds until the window resets. With `cluub start --workers N` the server swaps in a
// limiter whose take() returns a promise (the counters live in the primary process), so callers await it.
export function createLimiter(now = () => Date.now()) {
  const hits = new Map();
  let swept = -Infinity;
  return {
    take(key, limit) {
      const t = now();
      // Above 50,000 visitors, expired counters are swept at most once a second (not on every call), and
      // the table never holds more than 200,000: the oldest counters go first.
      if (hits.size > 50000 && t - swept >= 1000) {
        swept = t;
        for (const [k, h] of hits) if (t >= h.reset) hits.delete(k);
        for (const k of hits.keys()) { if (hits.size <= 200000) break; hits.delete(k); }
      }
      let h = hits.get(key);
      if (!h || t >= h.reset) { h = { n: 0, reset: t + limit.ms }; hits.set(key, h); }
      if (h.n >= limit.max) return Math.max(1, Math.ceil((h.reset - t) / 1000));
      h.n++;
      return 0;
    },
    clear() { hits.clear(); },
    get size() { return hits.size; },
  };
}
// "30 seconds", "2 minutes", "500 ms" (app setting timeout) -> milliseconds, or null.
export function parseDuration(v) {
  const m = /^\s*(\d+(?:\.\d+)?)\s*(ms|milliseconds?|s|seconds?|minutes?)\s*$/i.exec(String(v ?? ''));
  if (!m) return null;
  const n = Number(m[1]) * (/^m(s|illi)/i.test(m[2]) ? 1 : /^s/i.test(m[2]) ? 1000 : 60000);
  return n > 0 ? Math.round(n) : null;
}
// "https://admin.example.com, https://app.example.com" or "*" (app setting cors) -> {any, origins}, or null.
export function parseCors(v) {
  const list = String(v ?? '').split(',').map((x) => x.trim()).filter(Boolean);
  if (!list.length) return null;
  if (list.includes('*')) return { any: true, origins: new Set() };
  const origins = list.filter((o) => /^https?:\/\/[^/\s?#]+$/i.test(o)).map((o) => o.toLowerCase());
  return origins.length ? { any: false, origins: new Set(origins) } : null;
}
const waitText = (s) => s < 90 ? `${s} second${s === 1 ? '' : 's'}` : s < 5400 ? `${Math.round(s / 60)} minutes` : `${Math.round(s / 3600)} hours`;
export const tooMany = (what, wait) => new CluubRuntimeError(`${what}. Try again in ${waitText(wait)}.`, 429, { code: 'rate_limited', retryAfter: wait });

// ---------- uploaded files (`file` type, `upload` element) ----------
export const UPLOAD_PATH = '/_cluub/upload';
export const FILES_PATH = '/_cluub/files/';
const FILE_ID = /^[A-Za-z0-9_-]{32}$/;
// A stored file as the app sees it: {id, name, type, size, url}. Anything else is not a file.
export function fileRef(v) {
  if (!v || typeof v !== 'object' || !FILE_ID.test(String(v.id))) return null;
  return { id: String(v.id), name: String(v.name || 'file'), type: String(v.type || 'application/octet-stream'), size: Number(v.size) || 0, url: FILES_PATH + v.id };
}
export const newFileId = () => b64u(crypto.getRandomValues(new Uint8Array(24)));
export const cleanFileName = (n) => String(n || 'file').replace(/[\u0000-\u001f\u007f/\\]/g, '').replace(/^\.+/, '').slice(0, 200) || 'file';
export const cleanFileType = (t) => (/^[\w.+-]+\/[\w.+-]+$/.test(String(t || '')) ? String(t).toLowerCase() : 'application/octet-stream');
export function parseSize(v, fallback) {
  const m = /^\s*(\d+(?:\.\d+)?)\s*(KB|MB|GB)\s*$/i.exec(String(v ?? ''));
  return m ? Math.round(Number(m[1]) * { kb: 1024, mb: 1024 ** 2, gb: 1024 ** 3 }[m[2].toLowerCase()]) : fallback;
}
// Files kept in memory (tests). node.js swaps in disk or S3 storage with the same three methods.
export function memoryFiles() {
  const files = new Map();
  return {
    async put(id, bytes, meta) { files.set(id, { bytes, meta }); },
    async get(id) { return files.get(id) || null; },
    async remove(id) { files.delete(id); },
    async keep(id) { const f = files.get(id); if (f) f.meta = { ...f.meta, kept: true }; },
    async sweep(before) { let n = 0; for (const [id, f] of files) if (f.meta.uploaded && !f.meta.kept && f.meta.uploaded < before) { files.delete(id); n++; } return n; },
  };
}
// Every file value inside v (a saved item, an api answer): {id, url} objects with a file id.
export function fileValues(v, out = [], depth = 0) {
  if (!v || typeof v !== 'object' || depth > 20) return out;
  if (Array.isArray(v)) { for (const x of v) fileValues(x, out, depth + 1); return out; }
  if (FILE_ID.test(String(v.id)) && typeof v.url === 'string' && v.url.startsWith(FILES_PATH + v.id)) out.push(v);
  else for (const x of Object.values(v)) fileValues(x, out, depth + 1);
  return out;
}
// Private files (app setting `files "private"`): an address handed out by the server carries a key that
// works for one hour, and only for the signed-in user it was given to (or for visitors, when nobody was).
export const FILE_KEY_MINUTES = 60;
export async function signFiles(body, secret, userId) {
  for (const f of fileValues(body)) {
    const base = FILES_PATH + f.id;
    f.url = `${base}?key=${await makeToken(secret, 'file', f.id, FILE_KEY_MINUTES, userId || '')}`;
  }
  return body;
}
export async function checkFileKey(secret, id, key, userId) { return (await checkToken(secret, key, 'file', userId || '')) === id; }
// Stores an upload ({name, type, bytes}) and returns its file value.
export async function saveUpload(R, upload, maxBytes) {
  const bytes = upload?.bytes;
  if (!(bytes instanceof Uint8Array)) throw new ValidationError('Send the file itself as the request body', 'file');
  if (!bytes.length) throw new ValidationError('The file is empty', 'file');
  if (bytes.length > maxBytes) throw new CluubRuntimeError(`The file is larger than ${Math.round(maxBytes / 1024 / 1024 * 10) / 10} MB.`, 413, { code: 'too_large' });
  // uploaded: when; files that no saved item uses a day later are deleted (see sweep).
  const meta = { name: cleanFileName(upload.name), type: cleanFileType(upload.type), size: bytes.length, uploaded: Date.now() };
  const id = newFileId();
  await R.files.put(id, bytes, meta);
  return fileRef({ id, ...meta });
}
// A file that a store saved is kept: the sweep for unused uploads leaves it alone.
async function keepFiles(R, item) {
  for (const f of fileValues(typeof item?.toJSON === 'function' ? item.toJSON() : item)) await R.files.keep?.(f.id);
}

export const ME_PATH = '/_cluub/me';
// A page guard ({role: [texts] | null}) against the signed-in user: 'ok', 'signin' or 'forbidden'.
export function pageAccess(guard, user) {
  if (!guard) return 'ok';
  if (!user) return 'signin';
  return !guard.role || guard.role.includes(user.role) ? 'ok' : 'forbidden';
}
// `for signed in` / `for role "admin"` on an api or a route. guard: { role: () => text | list | null }
function checkGuard(guard, user) {
  if (!guard) return;
  if (!user) throw new CluubRuntimeError('Please sign in first.', 401, { code: 'unauthorized' });
  const role = guard.role?.();
  if (role !== null && role !== undefined && ![role].flat().map(String).includes(user.role)) throw new Fail("You don't have permission to do this.", 403);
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
  return { text: '', email: '', url: '', date: '', id: '', number: 0, bool: false, list: [] }[type.name] ?? null;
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
  static sample() {
    const o = {};
    for (const f of this.def.fields) o[f.name] = sampleValue(f, this.def.models);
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
    case 'list': return Array.from({ length: Math.max(f.min || 0, f.required ? 1 : 0) }, (_, i) => sampleValue({ name: `${f.name}${i + 1}`, type: t.of || { name: 'text' } }, models, opts));
    case 'any': return `Sample ${f.name}`;
    case 'file': return opts.file ? opts.file(f) : null;
    default: return models[t.name] ? models[t.name].sample(opts).toJSON() : null;
  }
}

// ---------- stores (data layer) ----------
// ---------- queries for database stores ----------
// Turns a where query tree (from the compiler) into SQL. Each part is either exact (same answer as the
// Cluub condition) or a looser pre-filter; `not` is only used around exact parts. The stores still run
// the condition itself on every row SQL returns, so results are always the same as in memory.
const TEXTY = ['text', 'id', 'email', 'url', 'date'];
export function fieldKind(M, name) {
  if (name === 'id') return 'text';
  const t = M.def.fields.find((f) => f.name === name)?.type?.name;
  return TEXTY.includes(t) ? 'text' : t === 'number' ? 'number' : t === 'bool' ? 'bool' : null;
}
const fits = (kind, v) => (kind === 'text' ? typeof v === 'string' : kind === 'number' ? typeof v === 'number' && Number.isFinite(v) : typeof v === 'boolean');
// dialect: { col(field, kind) -> sql, param(value, kind) -> placeholder, yes, no }
export function sqlWhere(q, M, d) { return sqlWhereParts(q, M, d).sql; }
// { sql, exact }: exact when SQL gives the same rows as the condition itself.
export function sqlWhereParts(q, M, d) {
  const ANY = { sql: d.yes, exact: false };
  const tryParts = (x) => (x ? sqlWhereParts(x, M, { ...d, param: () => '?', narrow: null }) : ANY);
  const build = (q) => {
    if (!q) return ANY;
    if (q.and) { const [a, b] = q.and.map(build); return { sql: `(${a.sql} AND ${b.sql})`, exact: a.exact && b.exact }; }
    // `or` and `not` first try their parts without parameters, so a part they then drop adds none.
    if (q.or) {
      const dry = q.or.map(tryParts);
      if (dry.some((x) => x.exact && x.sql === d.yes)) return { sql: d.yes, exact: true };
      if (dry.some((x) => x.sql === d.yes)) return ANY;
      const [a, b] = q.or.map(build);
      return { sql: `(${a.sql} OR ${b.sql})`, exact: a.exact && b.exact };
    }
    if (q.not) { if (!tryParts(q.not).exact) return ANY; const a = build(q.not); return { sql: `(NOT ${a.sql})`, exact: true }; }
    // A part that doesn't use the row (in permissions, like `user.role is "admin"`): true or false for every row.
    if (q.op === 'const') { let v; try { v = q.value(); } catch { return ANY; } return typeof v === 'boolean' ? { sql: v ? d.yes : d.no, exact: true } : ANY; }
    const kind = fieldKind(M, q.field);
    if (!kind) return ANY;
    const col = d.col(q.field, kind);
    if (q.op === 'truthy') return kind === 'bool' ? { sql: `COALESCE(${col} = ${d.param(true, 'bool')}, ${d.no})`, exact: true } : ANY;
    let v;
    try { v = q.value(); } catch { return ANY; }
    if (q.op === 'is') {
      if (v === null || v === undefined) return { sql: `(${col} IS NULL)`, exact: true };
      if (!fits(kind, v)) return { sql: d.no, exact: true };
      // A database may add a plain comparison it can answer from an index (MySQL's `index on`).
      const pre = d.narrow?.(q.field, kind, v);
      return { sql: pre ? `(${pre} AND COALESCE(${col} = ${d.param(v, kind)}, ${d.no}))` : `COALESCE(${col} = ${d.param(v, kind)}, ${d.no})`, exact: true };
    }
    if (['<', '>', '<=', '>='].includes(q.op)) return kind === 'number' && fits('number', v) ? { sql: `(${col} ${q.op} ${d.param(v, kind)} OR ${col} IS NULL)`, exact: false } : ANY;
    // A database whose lower() may only fold ASCII letters (d.asciiLower) gets no pre-filter for other text.
    if (q.op === 'has') return kind === 'text' && typeof v === 'string' && !(d.asciiLower && /[^\x00-\x7f]/.test(v)) ? { sql: d.has(col, d.param(v, 'text')), exact: false } : ANY;
    if (q.op === 'oneOf') {
      if (!Array.isArray(v) || v.some((x) => x === null || x === undefined)) return ANY;
      const ok = v.filter((x) => fits(kind, x));
      return ok.length ? { sql: `COALESCE(${col} IN (${ok.map((x) => d.param(x, kind)).join(', ')}), ${d.no})`, exact: true } : { sql: d.no, exact: true };
    }
    return ANY;
  };
  const r = build(q);
  return { sql: r.sql, exact: r === ANY ? !q : r.exact };
}

// ---------- list: where, sortBy, descending, skip, take ----------
// Checks skip / take: whole numbers from 0.
export function listCount(v, name) {
  if (v === undefined || v === null) return null;
  if (typeof v !== 'number' || !Number.isInteger(v) || v < 0) throw new Fail(`\`${name}\` must be a whole number from 0, not ${JSON.stringify(v)}`);
  return v;
}
// Text compares by code point (as the databases sort it), not by UTF-16 code unit.
function compareKeys(a, b) {
  if (typeof a === 'string' && typeof b === 'string') {
    for (let i = 0, n = Math.min(a.length, b.length); i < n; i++) {
      if (a.charCodeAt(i) !== b.charCodeAt(i)) return a.codePointAt(i) < b.codePointAt(i) ? -1 : 1;
    }
    return a.length === b.length ? 0 : a.length < b.length ? -1 : 1;
  }
  return a < b ? -1 : a > b ? 1 : 0;
}
// In the app: sort (stable, so ties keep the order items were added; nothing comes last) then skip / take.
export function listInApp(rows, o, { sort = true, slice = true } = {}) {
  let out = rows;
  if (sort && o.sortBy) {
    const key = (x) => { const v = o.sortBy(x); return v === undefined ? null : v; };
    const keyed = out.map((x) => [key(x), x]);
    keyed.sort(([a], [b]) => {
      if (a === null || b === null) return a === b ? 0 : a === null ? 1 : -1;
      const c = compareKeys(a, b);
      return o.descending ? -c : c;
    });
    out = keyed.map(([, x]) => x);
  }
  if (slice) {
    const skip = listCount(o.skip, 'skip') || 0, take = listCount(o.take, 'take');
    out = out.slice(skip, take === null ? undefined : skip + take);
  }
  return out;
}
// For database stores: WHERE, ORDER BY and LIMIT / OFFSET as far as SQL can give the same answer.
// d also has order(col, kind) for how a column sorts, and limit(take, skip) for the paging clause.
export function sqlList(o, M, d, seq) {
  const w = o.where ? (o.query ? sqlWhereParts(o.query, M, d) : { sql: d.yes, exact: false }) : { sql: d.yes, exact: true };
  const kind = o.sortField ? fieldKind(M, o.sortField) : null;
  const sortInSql = !o.sortBy || !!kind;
  let order = seq;
  if (o.sortBy && kind) { const c = d.order(d.col(o.sortField, kind), kind); order = `(${c} IS NULL), ${c}${o.descending ? ' DESC' : ''}, ${seq}`; }
  const skip = listCount(o.skip, 'skip'), take = listCount(o.take, 'take');
  const sliceInSql = w.exact && sortInSql;
  const limit = sliceInSql && (skip || take !== null) ? ` ${d.limit(take, skip || 0)}` : '';
  return { sql: `WHERE ${w.sql} ORDER BY ${order}${limit}`, sort: !sortInSql, slice: !sliceInSql, filter: !w.exact };
}
const uniqueValue = (v) => v !== null && v !== undefined && v !== '';

// A copy of a value with nothing shared: models stay models, actions (functions) stay as they are.
function snapshot(v) {
  if (v instanceof Model) return new v.constructor(structuredClone(v.toJSON()));
  if (Array.isArray(v)) return v.map(snapshot);
  if (typeof v === 'function' || v === null || typeof v !== 'object') return v;
  if (Object.getPrototypeOf(v) === Object.prototype || Object.getPrototypeOf(v) === null) return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, snapshot(x)]));
  try { return structuredClone(v); } catch { return v; }
}

// Rows saved before a field was added don't have it; reading them gives the field its default (or its type's
// empty value). Database stores write those values into such rows when they open, so the database answers
// queries the way the app reads the rows. Gives { field: value } for the fields the row lacks, or null.
export function missingValues(row, M) {
  const missing = M.def.fields.filter((f) => !Object.prototype.hasOwnProperty.call(row, f.name));
  if (!missing.length) return null;
  let full;
  try { full = new M(row).toJSON(); } catch { return null; } // a row that doesn't fit the model is reported when it is read
  return Object.fromEntries(missing.map((f) => [f.name, full[f.name] === undefined ? null : full[f.name]]));
}

// ---------- store upgrades (`upgrade N` blocks) ----------
export const latestVersion = (ups) => Math.max(0, ...(ups || []).map((u) => u.version));
// Applies every upgrade above `from` to plain saved rows, in order, then checks each row against the
// model. Returns the upgraded rows; throws naming the first row that still doesn't fit.
export function upgradeRows(rows, ups, from, M) {
  const todo = (ups || []).filter((u) => u.version > from).sort((a, b) => a.version - b.version);
  const out = rows.map((r) => ({ ...r }));
  for (const u of todo) for (const row of out) for (const s of u.steps) {
    if (s.op === 'rename') { if (s.from in row) { if (row[s.to] === undefined || row[s.to] === null) row[s.to] = row[s.from]; delete row[s.from]; } }
    else if (s.op === 'remove') delete row[s.field];
    else if (s.op === 'fill') { if (row[s.field] === undefined || row[s.field] === null || row[s.field] === '') row[s.field] = s.value(); }
    else if (s.op === 'change') { if (row[s.field] !== undefined && row[s.field] !== null) row[s.field] = s.fn(row[s.field]); }
  }
  for (const row of out) {
    try { new M(row); } catch (e) {
      const extra = /has no field "([^"]+)"/.exec(e.message)?.[1], missing = e.field && /required/.test(e.message) ? e.field : null;
      const fix = extra ? `\`remove ${extra}\` (or \`rename ${extra} to ...\`)` : missing ? `\`fill ${missing} with ...\`` : `a step that fixes it, such as \`change ${e.field || 'field'} with x => ...\``;
      throw new Error(`${M.def.name} "${row.id}" doesn't fit the model after upgrading: ${e.message}. Add ${fix} to a new upgrade block.`);
    }
  }
  return out;
}

// ---------- automatic caching ----------
// Answers kept by key, each with the stamp of the stores it was made from: a different stamp means one of them
// changed since. The oldest go first once everything kept together weighs more than `max`.
export function createKeeper(max) {
  const kept = new Map();
  let total = 0;
  const drop = (key) => { const k = kept.get(key); if (k) { total -= k.weight; kept.delete(key); } };
  return {
    get(key, stamp) {
      const k = kept.get(key);
      if (!k) return null;
      if (k.stamp !== stamp) { drop(key); return null; }
      kept.delete(key); kept.set(key, k); // asked for last, dropped last
      return k;
    },
    set(key, stamp, value, weight) {
      drop(key);
      weight += key.length + 100;
      if (weight > max / 4) return;
      kept.set(key, { stamp, value, weight });
      total += weight;
      while (total > max) drop(kept.keys().next().value);
    },
    clear() { kept.clear(); total = 0; },
    get size() { return kept.size; },
  };
}
// Arguments as a key, or null when one of them is not a plain value (then nothing is kept).
function argsKey(args) {
  let key = '';
  for (const a of args) {
    if (a === undefined) key += '|u';
    else if (a === null || typeof a === 'boolean' || typeof a === 'string' || Number.isFinite(a)) key += `|${JSON.stringify(a)}`;
    else return null;
  }
  return key.length > 2000 ? null : key;
}
// Roughly how many characters a value takes in memory.
function weigh(v) {
  if (typeof v === 'string') return v.length + 16;
  if (v === null || typeof v !== 'object') return 8;
  let n = 48;
  for (const x of Array.isArray(v) ? v : Object.values(v)) n += weigh(x);
  return n;
}

// ---------- live updates ----------
// `seq` counts the changes, so a cached route answer (`cache "30 seconds"`) knows when it is out of date.
export function createBus() {
  const subs = new Set();
  return {
    seq: 0,
    subscribe(cb) { subs.add(cb); return () => subs.delete(cb); },
    publish(name) { this.seq++; for (const cb of subs) { try { cb(name); } catch { /* a listener's problem stays its own */ } } },
  };
}

// ---------- background jobs (`run Service.action(args) later`) ----------
// A job is a service action call that runs after the current request has been answered, as the same
// signed-in user. A job that fails is tried again up to `retries` times, waiting retryMs, then twice
// that, and so on; the last failure goes to onError. `manual` (tests): jobs wait for drain().
export function createJobs({ onError = null, onRetry = null, retryMs = 1000, retries = 3, manual = false } = {}) {
  const queue = [];
  let running = 0, waiting = 0;
  const idle = new Set();
  const settle = () => { if (!queue.length && !running && !waiting) for (const r of [...idle]) { idle.delete(r); r(); } };
  const attempt = async (job) => {
    running++;
    let failed = null;
    // A fresh context per try: the user who queued the job, no transaction, no session change.
    try { await ctxProvider.run({ user: job.ctx.user ?? null, ip: job.ctx.ip, aiKey: job.ctx.aiKey, host: job.ctx.host, proto: job.ctx.proto, job: job.name }, () => job.run()); }
    catch (e) { failed = e; } finally { running--; }
    if (failed) {
      job.tries++;
      if (job.tries <= retries) {
        onRetry?.(failed, job);
        if (manual) return attempt(job);
        waiting++;
        const t = setTimeout(() => { waiting--; attempt(job); }, retryMs * 2 ** (job.tries - 1));
        t.unref?.();
      } else onError?.(failed, `job ${job.name}`, job);
    }
    if (!manual) pump();
    settle();
  };
  let scheduled = false;
  const pump = () => {
    // A few at a time, so a burst of jobs can't crowd out the requests.
    while (queue.length && running < 4) attempt(queue.shift());
  };
  return {
    add(job) {
      queue.push({ tries: 0, ...job });
      if (manual || scheduled) return;
      scheduled = true;
      setTimeout(() => { scheduled = false; pump(); }, 0);
    },
    get size() { return queue.length + running + waiting; },
    // Tests (`wait for jobs`): run everything queued, including the jobs those jobs queue, and retries.
    async drain() { while (queue.length) await attempt(queue.shift()); },
    // Shutdown: resolves once nothing is queued, running or waiting for a retry, or after `ms`.
    idle(ms = Infinity) {
      if (!this.size) return Promise.resolve(true);
      return new Promise((resolve) => {
        const done = () => { clearTimeout(t); resolve(true); };
        const t = Number.isFinite(ms) ? setTimeout(() => { idle.delete(done); resolve(false); }, ms) : null;
        idle.add(done);
      });
    },
    clear() { queue.length = 0; },
  };
}

// ---------- scheduled tasks (`every "1 hour"` in a service) ----------
// "30 seconds", "15 minutes", "1 hour", "2 days" -> {ms}; "day at 06:00", "monday at 09:30" -> {at, day}
// (UTC; day null for every day, 0-6 from Sunday). Anything else -> null. The compiler checks the same text.
const DAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
export function parseSchedule(text) {
  const t = String(text ?? '').trim().toLowerCase();
  let m = /^(\d+)\s*(seconds?|minutes?|hours?|days?)$/.exec(t) || /^(an?|one)?\s*(second|minute|hour|day)$/.exec(t);
  if (m) {
    const n = /^\d+$/.test(m[1] || '') ? Number(m[1]) : 1;
    const ms = n * { s: 1e3, m: 6e4, h: 36e5, d: 864e5 }[m[2][0]];
    return n > 0 && ms >= 1000 ? { ms } : null;
  }
  m = /^(day|\w+day) at ([01]?\d|2[0-3]):([0-5]\d)$/.exec(t);
  if (m && (m[1] === 'day' || DAYS.includes(m[1]))) return { at: Number(m[2]) * 60 + Number(m[3]), day: m[1] === 'day' ? null : DAYS.indexOf(m[1]) };
  return null;
}
// The next time a schedule is due after `from` (milliseconds).
export function nextRun(s, from) {
  if (s.ms) return from + s.ms;
  const d = new Date(from);
  const base = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()) + s.at * 6e4;
  for (let i = 0; i <= 7; i++) {
    const t = base + i * 864e5;
    if (t > from && (s.day === null || new Date(t).getUTCDay() === s.day)) return t;
  }
  return from + 864e5;
}
// Starts every service's schedules; returns stop(). A run that is still going when the next one is due
// is skipped. Each run has no signed-in user.
export function startSchedules(prog, backend, { onError, now = () => Date.now() } = {}) {
  const slots = [];
  let stopped = false;
  for (const [name, S] of Object.entries(prog.services)) for (const sc of S.schedules || []) {
    const when = parseSchedule(sc.every);
    if (!when) continue;
    let busy = false;
    const slot = { t: null };
    slots.push(slot);
    // due: when the next run is. Timers can't wait more than ~24.8 days (2^31 ms) and may fire a little
    // early, so a timer that fires before `due` just waits again, and the next run is planned from `due` on.
    const plan = (due = nextRun(when, now())) => {
      if (stopped) return;
      const wait = Math.min(due - now(), 2 ** 31 - 1);
      slot.t = setTimeout(async () => {
        if (now() < due - 1000 && due - now() > 0) { plan(due); return; }
        if (!busy) {
          busy = true;
          try { await ctxProvider.run({ user: null }, () => backend.get(name)[sc.method]()); }
          catch (e) { onError?.(e, `${name} every "${sc.every}"`); }
          finally { busy = false; }
        }
        plan(nextRun(when, Math.max(now(), due + 1)));
      }, Math.max(0, wait));
      slot.t.unref?.();
    };
    plan();
  }
  return () => { stopped = true; for (const sl of slots) clearTimeout(sl.t); };
}

// A short, stable tag for a JSON answer (ETag of cached routes). FNV-1a, 32 bits, plus the length.
export function etagOf(text) {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) { h ^= text.charCodeAt(i); h = Math.imul(h, 0x01000193); }
  return `"${(h >>> 0).toString(36)}-${text.length.toString(36)}"`;
}

// ---------- transactions (`transaction` blocks) ----------
// Stores kept in this process (memory, JSON files, SQLite) share one app-wide lock: a transaction takes
// it at its first store call and keeps it to the end, and store calls outside it wait meanwhile.
// PostgreSQL transactions use their own connection instead (see postgres.js).
class Gate {
  constructor() { this.held = null; }
  async wait() { while (this.held) await this.held.done; }
  async take() {
    // Check and claim with no `await` in between, or every waiter gets in at once.
    while (this.held) await this.held.done;
    let release;
    this.held = { done: new Promise((r) => { release = r; }) };
    return () => { this.held = null; release(); };
  }
}
export const localGate = new Gate();
export class Transaction {
  constructor() { this.parts = new Map(); this.after = new Set(); this.jobs = []; this.touched = new Set(); }
  // One part per resource (the local lock, a SQLite file, a PostgreSQL connection), begun on first use.
  async part(key, begin) {
    if (!this.parts.has(key)) this.parts.set(key, await begin());
    return this.parts.get(key);
  }
  // The local part: the lock, plus a copy of each in-process store before its first change.
  local() {
    return this.part('local', async () => {
      const release = await localGate.take();
      const saved = new Map();
      return {
        release, saved,
        rollback: async () => { for (const [store, s] of saved) { store.items = s.items; store.next = s.next; await store.persist(); } },
      };
    });
  }
}

// ---------- store permissions (`allow read when ...`) ----------
// What a signed-out user's id and role are in a permission: equal to nothing, not even an empty field.
export const NOBODY = Symbol('nobody');
// Wraps a store whose spec has `allow`. Inside a request or a test, every method checks the rules for the
// signed-in user (deny by default): reads leave out items the user may not read (get / find act as if
// they don't exist), and writes that aren't allowed fail with 403. Code with no request (seeds,
// upgrades, backups, `transaction` blocks started outside a request) uses the store directly.
export function guardStore(raw, spec) {
  const allow = spec.allow, rq = spec.readQuery || null;
  const on = () => { const ctx = requestContext(); return !!ctx && !ctx.system; };
  const can = (op, item) => { const f = allow[op]; if (f === true) return true; if (!f) return false; try { return f(item) === true; } catch { return false; } };
  const deny = (op) => new Fail(`You don't have permission to ${op === 'add' ? 'add to' : op} ${raw.name}.`, 403);
  const both = (a, b) => (a && b ? { and: [a, b] } : a || b);
  const readable = (x) => can('read', x);
  const visible = async (id) => { const x = await raw.find(id); return x && readable(x) ? x : null; };
  const w = Object.create(raw);
  Object.assign(w, {
    all: () => (on() ? raw.where(readable, rq) : raw.all()),
    find: (id) => (on() ? visible(id) : raw.find(id)),
    async get(id) {
      if (!on()) return raw.get(id);
      const x = await visible(id);
      if (!x) throw new NotFound(msg.notFound(raw.label(), id));
      return x;
    },
    where: (fn, q) => (on() ? raw.where((x) => readable(x) && fn(x), both(rq, q)) : raw.where(fn, q)),
    // The read rule is checked again on what comes back, whatever the database answered.
    list: async (o = {}) => (on() ? (await raw.list({ ...o, where: o.where ? (x) => readable(x) && o.where(x) : readable, query: both(rq, o.query) })).filter(readable) : raw.list(o)),
    count: async () => (on() ? (await raw.where(readable, rq)).length : raw.count()),
    async add(item) {
      if (on() && !can('add', item instanceof raw.M ? item : new raw.M(item instanceof Model ? item.toJSON() : item))) throw deny('add');
      return raw.add(item);
    },
    // update: the rule must hold for the item as it is and as it would be after the change.
    async update(id, changes) {
      if (!on()) return raw.update(id, changes);
      const cur = await w.get(id);
      if (!can('update', cur)) throw deny('update');
      const patch = changes instanceof Model ? changes.toJSON() : (changes || {});
      if (!can('update', new raw.M({ ...cur.toJSON(), ...patch, id: cur.id }))) throw deny('update');
      return raw.update(id, changes);
    },
    async remove(id) {
      if (!on()) return raw.remove(id);
      if (!can('remove', await w.get(id))) throw deny('remove');
      return raw.remove(id);
    },
    // clear: only when the user may read and remove every item.
    async clear() {
      if (on() && (!allow.remove || (await raw.all()).some((x) => !readable(x) || !can('remove', x)))) throw deny('clear');
      return raw.clear();
    },
  });
  return w;
}

export class MemoryStore {
  constructor(name, M) { this.name = name; this.M = M; this.items = new Map(); this.next = 1; }
  copy(item) { return new this.M(structuredClone(item.toJSON())); } // `any` fields may hold objects too
  label() { return this.M.def.name; }
  // Waits while another request's transaction holds the store, or joins this request's transaction.
  async enter(write = false) {
    const tx = requestContext()?.tx;
    if (!tx) return localGate.wait();
    const part = await tx.local();
    if (write && this.items && !part.saved.has(this)) part.saved.set(this, { items: new Map(this.items), next: this.next });
  }
  async all() { await this.enter(); return [...this.items.values()].map((x) => this.copy(x)); }
  async find(id) { await this.enter(); const x = this.items.get(String(id)); return x ? this.copy(x) : null; }
  async get(id) { await this.enter(); const x = this.items.get(String(id)); if (!x) throw new NotFound(msg.notFound(this.label(), id)); return this.copy(x); }
  async add(item) {
    await this.enter(true);
    const m = item instanceof this.M ? new this.M(item.toJSON()) : new this.M(item);
    if (m.id === undefined || m.id === '') m.id = String(this.next);
    if (this.items.has(m.id)) throw new Fail(`${this.label()} "${m.id}" already exists`, 409);
    await this.checkUnique(m);
    this.next = Math.max(this.next, (Number(m.id) || 0)) + 1;
    this.items.set(m.id, m);
    await this.persist();
    this.changed?.();
    return this.copy(m);
  }
  async update(id, changes) {
    await this.enter(true);
    const current = await this.get(id);
    const patch = changes instanceof Model ? changes.toJSON() : (changes || {});
    const m = new this.M({ ...current.toJSON(), ...patch, id: current.id });
    await this.checkUnique(m, m.id);
    this.items.set(m.id, m);
    await this.persist();
    this.changed?.();
    return this.copy(m);
  }
  async remove(id) { await this.enter(true); await this.get(id); this.items.delete(String(id)); await this.persist(); this.changed?.(); return true; }
  async where(fn) { return (await this.all()).filter(fn); }
  // list(where:, sortBy:, descending:, skip:, take:): all named and optional.
  async list(o = {}) {
    listCount(o.skip, 'skip'); listCount(o.take, 'take');
    // Only paging: copy just the items of the page.
    if (!o.where && !o.sortBy && this.items) { await this.enter(); return listInApp([...this.items.values()], o).map((x) => this.copy(x)); }
    return listInApp(o.where ? await this.where(o.where) : await this.all(), o);
  }
  // `unique on email`: a second item with the same (non-empty) value is refused.
  async checkUnique(m, exceptId = null) {
    for (const f of this.unique || []) {
      if (!uniqueValue(m[f])) continue;
      if (await this.taken(f, m[f], exceptId)) throw new Fail(`${this.label()} with this ${f} already exists`, 409);
    }
  }
  async taken(f, v, exceptId) { for (const x of this.items.values()) if (x.id !== exceptId && __eq(x[f], v)) return true; return false; }
  async count() { await this.enter(); return this.items.size; }
  async clear() { await this.enter(true); this.items.clear(); this.next = 1; await this.persist(); this.changed?.(); }
  load(list) { for (const x of list || []) { const m = new this.M(x); this.items.set(m.id, m); this.next = Math.max(this.next, (Number(m.id) || 0) + 1); } }
  async persist() {}
}

// ---------- network layer ----------
// An `extern` route calls a function of an npm package loaded into npm["package"] (see dist/npm.mjs).
function externCall(spec, name, r, npm, models) {
  return async (...args) => {
    const values = r.params.map((p, i) => {
      const v = args[i] === undefined && p.default ? p.default() : args[i];
      if (v === undefined || v === null) { if (!p.optional) throw new ValidationError(msg.missingParam(p.name), p.name); return undefined; }
      return validateValue(p.name, { type: p.type }, v, models);
    });
    while (values.length && values[values.length - 1] === undefined) values.pop();
    const mod = npm?.[r.pkg];
    if (!mod) throw new CluubRuntimeError(`${spec.name}.${name} needs the npm package "${r.pkg}", which is not loaded. Run \`npm install ${r.pkg}\` in the project, then build again.`, 500, { code: 'npm' });
    const base = mod.default ?? mod;
    let fn = r.prop ? base?.[r.prop] ?? mod[r.prop] : base;
    if (typeof fn !== 'function' && !r.prop) fn = base?.[r.importName] ?? mod[r.importName];
    if (typeof fn !== 'function') throw new CluubRuntimeError(`${spec.name}.${name}: the package "${r.pkg}" has no function ${r.prop ? `"${r.prop}"` : 'as its default export'}. Check the package's docs and the \`extern\` line.`, 500, { code: 'npm' });
    const result = await fn.apply(r.prop ? base : undefined, values);
    return r.returns ? validateValue(`the result of ${spec.name}.${name}`, { type: r.returns }, result, models) : result;
  };
}

// A test's `fake Weather.today returns {...}` / `fails "..."`: arguments are checked as usual, then the fake answers.
function faked(fake, spec, name, args) {
  fake.calls.push(args);
  const v = fake.value();
  if (fake.mode === 'fails') throw new NetworkError(`${spec.name}.${name} failed: ${typeof v === 'string' ? v : JSON.stringify(v)}`);
  const out = typeof v === 'function' ? v(...args) : v;
  return out === undefined ? null : JSON.parse(JSON.stringify(out));
}

export function createClient(spec, env, fetchImpl, { npm = null, models = {}, fakes = null } = {}) {
  const out = {};
  for (const [name, r] of Object.entries(spec.routes)) {
    const fake = () => fakes?.get(`${spec.name}.${name}`);
    if (r.method === 'EXTERN') {
      const call = externCall(spec, name, r, npm, models);
      // The fake answers after the arguments were checked (externCall checks them before calling the package).
      out[name] = fakes ? async (...args) => { const f = fake(); if (!f) return call(...args); r.params.forEach((p, i) => { const v = args[i]; if ((v === undefined || v === null) && !p.optional && !p.default) throw new ValidationError(msg.missingParam(p.name), p.name); if (v !== undefined && v !== null) validateValue(p.name, { type: p.type }, v, models); }); return faked(f, spec, name, args); } : call;
      continue;
    }
    out[name] = async (...args) => {
      let path = r.path;
      const query = new URLSearchParams();
      let body = null;
      r.params.forEach((p, i) => {
        let v = args[i] === undefined && p.default ? p.default() : args[i];
        if (v === undefined || v === null) { if (!p.optional) throw new ValidationError(msg.missingParam(p.name), p.name); return; }
        v = validateValue(p.name, { type: p.type }, v, {});
        if (p.from === 'path' || path.includes(`{${p.name}}`)) path = path.replace(`{${p.name}}`, encodeURIComponent(v));
        else if (p.from === 'query') query.set(p.name, v);
        else (body ||= {})[p.name] = v;
      });
      if (fake()) return faked(fake(), spec, name, args);
      if (!fetchImpl) return null; // tests: arguments are checked, but there is no real network
      const qs = query.toString();
      const url = spec.base.replace(/\/$/, '') + path + (qs ? (path.includes('?') ? '&' : '?') + qs : '');
      let res;
      try {
        res = await fetchImpl(url, { method: r.method, headers: { accept: 'application/json', ...(body ? { 'content-type': 'application/json' } : {}), ...spec.headers() }, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout?.(15000) });
      } catch (e) {
        throw new NetworkError(`${spec.name}.${name} could not reach ${url}: ${e.name === 'TimeoutError' ? 'timed out after 15s' : e.message}`);
      }
      const text = await res.text();
      if (!res.ok) throw new NetworkError(`${spec.name}.${name} failed: ${r.method} ${url} returned ${res.status} ${res.statusText}${text ? ` (${text.slice(0, 120)})` : ''}`);
      try { return JSON.parse(text); } catch { return text; }
    };
  }
  return out;
}

// ---------- the R object passed to generated programs ----------
export function makeR(extra = {}) {
  const R = {
    h: (tag, props, children) => ({ tag, props: props || {}, children }),
    B, __t, __eq, __has, __oneOf, __empty, __count, __first, __last, __list, __sortBy, __take, __skip, __reversed,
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
export function instantiate(code, R, { name = null, map = null } = {}) {
  name ||= `cluub-program-${++programCount}.js`;
  programs.delete(name);
  programs.set(name, { lines: code.split('\n'), files: new Set(Array.from(code.matchAll(/\/\*@(.+?):\d+\*\//g), (m) => m[1])) });
  if (programs.size > 20) programs.delete(programs.keys().next().value);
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
      const at = frame.lastIndexOf(`${name}:`);
      const m = at >= 0 && frame.slice(at + name.length).match(/^:(\d+):\d+/);
      if (!m) continue;
      for (let i = Number(m[1]) - 3; i >= 0 && i < lines.length; i--) {
        const marks = [...lines[i].matchAll(/\/\*@(.+?:\d+)\*\//g)];
        if (marks.length) return marks[marks.length - 1][1];
      }
    }
  }
  return null;
}

// ---------- backend: container + api dispatcher ----------
// `saml` (runtime/saml.js createSaml(), Node only) handles `oauth saml` routes.
export function createBackend(prog, R, { storeFactory, fetchImpl = null, dev = true, onError, saml = null } = {}) {
  const deps = {};
  // Automatic caching. A store's stamp changes with every change this process makes to it, and with changes other
  // processes make to its file (SQLite's stamp()). In a transaction it changes again at the end, so an answer made
  // around a change that was then undone is not kept.
  const changes = new Map(), rawStores = new Map();
  const bump = (name) => changes.set(name, (changes.get(name) || 0) + 1);
  const stampOf = (reads) => { let out = ''; for (const n of reads) { get(n); out += `${changes.get(n) || 0}:${rawStores.get(n).stamp?.() ?? ''};`; } return out; };
  const keptValues = createKeeper(20e6), keptTexts = createKeeper(20e6);
  // Runs a pure action, or answers with a copy of what it returned last time. An answer is kept from the second
  // time it is asked for between two changes, so work that is never repeated costs no copy.
  const keepAnswers = (name, reads, run) => async (...args) => {
    const key = requestContext()?.tx ? null : argsKey(args);
    if (key === null) return run(...args);
    const id = `${name}${key}`, stamp = stampOf(reads);
    const hit = keptValues.get(id, stamp);
    if (hit && hit.value !== keptValues) return snapshot(hit.value);
    const result = await run(...args);
    if (stampOf(reads) !== stamp) return result;
    if (!hit) keptValues.set(id, stamp, keptValues, 0); // seen once
    else { try { const copy = snapshot(result); keptValues.set(id, stamp, copy, weigh(copy)); } catch { /* a value that can't be copied is not kept */ } }
    return result;
  };
  const get = (name) => {
    if (deps[name]) return deps[name];
    if (prog.stores[name]) {
      const s = prog.stores[name];
      const store = storeFactory ? storeFactory(name, prog.models[s.model], s.file, s.engine, s.upgrades || [], s) : new MemoryStore(name, prog.models[s.model]);
      store.unique = s.unique || [];
      rawStores.set(name, store);
      const again = () => bump(name);
      store.changed = () => { again(); requestContext()?.tx?.touched.add(again); R.notify(name); };
      // A change that failed half-way (the disk is full) may have reached the copy in memory.
      for (const m of ['add', 'update', 'remove', 'clear']) { const f = store[m]; store[m] = async (...a) => { try { return await f.apply(store, a); } catch (e) { again(); throw e; } }; }
      if (prog.app?.files) for (const m of ['add', 'update']) {
        const f = store[m].bind(store);
        store[m] = async (...a) => { const out = await f(...a); await keepFiles(R, out); return out; };
      }
      return (deps[name] = s.allow ? guardStore(store, s) : store);
    }
    if (prog.clients[name]) return (deps[name] = createClient(prog.clients[name], R.env, fetchImpl, { npm: R.npm, models: prog.models, fakes: R.clientFakes }));
    if (prog.services[name]) {
      const S = prog.services[name];
      const d = {};
      for (const u of S.uses) d[u] = get(u);
      const svc = new S(d);
      for (const [a, reads] of Object.entries(S.cached || {})) svc[a] = keepAnswers(`${name}.${a}`, reads, S.prototype[a].bind(svc));
      return (deps[name] = svc);
    }
    const api = prog.apis.find((a) => a.name === name);
    if (api) {
      const facade = {};
      for (const r of api.routes) facade[r.name] = async (...values) => {
        const args = {};
        r.params.forEach((p, i) => {
          const raw = values[i];
          if (raw === undefined || raw === null || raw === '') {
            if (!p.optional) throw new ValidationError(msg.missingParam(p.name), p.name);
            args[p.name] = p.default ? p.default() : null;
          } else args[p.name] = validateValue(p.name, { type: p.type }, raw, prog.models);
        });
        checkGuard(api.guard, requestContext()?.user || null);
        checkGuard(r.guard, requestContext()?.user || null);
        const d = {};
        for (const u of api.uses) d[u] = get(u);
        const result = await r.handler(d, args);
        if (isStream(result)) return collect(result); // called directly (tests): the whole text
        return result === undefined ? null : JSON.parse(JSON.stringify(result ?? null));
      };
      return (deps[name] = facade);
    }
    throw new Error(`Unknown dependency ${name}`);
  };
  // Static path segments win over {params}: /todos/stats is matched before /todos/{id}.
  // An oauth route answers at its path (start) and at path/callback (the provider's reply). SAML: the identity
  // provider POSTs its reply (HTTP-POST binding), and path/metadata describes the app for the identity provider.
  const oauthRoutes = (r, api) => {
    const base = r.path.replace(/\/$/, '');
    const at = (oauth, method, path) => ({ ...r, api, method, oauth, oauthBase: base, path, re: pathRegex(path) });
    return [at('start', 'GET', base || '/'), at('callback', r.provider === 'saml' ? 'POST' : 'GET', `${base}/callback`),
      ...(r.provider === 'saml' ? [at('metadata', 'GET', `${base}/metadata`)] : [])];
  };
  const routes = prog.apis.flatMap((api) => api.routes.flatMap((r) => r.method !== 'OAUTH' ? [{ ...r, api, re: pathRegex(r.path) }] : oauthRoutes(r, api)))
    .sort(bySpecificity);

  const privateFiles = () => String(prog.app?.settings?.files || '').toLowerCase() === 'private';
  // `cache "30 seconds"` on a get route: answers per address (path and query) and signed-in user, kept
  // until the time runs out or any store changes (R.live.seq moves; with workers, a change on any of them).
  const cache = new Map();
  const cached = (key) => {
    const c = cache.get(key);
    if (c && c.until > Date.now() && c.bus === R.live && c.seq === R.live.seq) return c;
    if (c) cache.delete(key);
    return null;
  };
  // Jobs queued while answering a request start once the answer has been handed to the server.
  async function dispatch(method, rawUrl, body, ctx = null) {
    if (!ctx) return answer(method, rawUrl, body, ctx);
    const held = ctx.heldJobs = [];
    try { return await answer(method, rawUrl, body, ctx); }
    finally { ctx.heldJobs = null; for (const j of held) R.jobs.add(j); }
  }
  async function answer(method, rawUrl, body, ctx) {
    const url = new URL(rawUrl, 'http://cluub.local');
    const path = url.pathname.replace(/\/+$/, '') || '/';
    // An upload: {name, type, bytes}, from the server (raw request body) or the test runner.
    if (path === UPLOAD_PATH && (method === 'POST' || method === 'UPLOAD')) {
      if (!prog.app?.files) return { status: 404, body: { error: { code: 'not_found', message: 'This app does not accept uploads.' } } };
      try {
        const ref = await saveUpload(R, body, parseSize(prog.app.settings?.maxUpload, 10 * 1024 * 1024));
        if (privateFiles()) { if (ctx && ctx.user === undefined) ctx.user = await verifySession(ctx.session, R.authSecret); await signFiles(ref, R.authSecret, ctx?.user?.id); }
        return { status: 201, body: ref };
      }
      catch (e) { return errorResponse(e, 'upload', dev, onError); }
    }
    // Page guards ask who is signed in: only the id and role, never the session itself.
    if (path === ME_PATH && method === 'GET') {
      if (ctx && ctx.user === undefined) ctx.user = await verifySession(ctx.session, R.authSecret);
      const u = ctx?.user || null;
      return { status: 200, body: { user: u ? { id: u.id, role: u.role } : null } };
    }
    const allowed = new Set();
    for (const r of routes) {
      const m = path.match(r.re);
      if (!m) continue;
      if (r.method !== method) { allowed.add(r.method); continue; }
      if (r.oauth) return oauthRoute(r, url, body, ctx);
      try {
        if (ctx && ctx.user === undefined) ctx.user = await verifySession(ctx.session, R.authSecret);
        checkGuard(r.api.guard, ctx?.user || null);
        checkGuard(r.guard, ctx?.user || null);
        const key = r.cache && method === 'GET' ? `${ctx?.user?.id ?? ''}\u0000${url.pathname}${url.search}` : null;
        const hit = key && cached(key);
        if (hit) return Object.assign(jsonAnswer(hit.text), { etag: hit.etag, cached: true });
        const seq = R.live.seq, bus = R.live;
        const args = {};
        for (const p of r.params) {
          let raw = p.from === 'path' ? decodeURIComponent(m.groups[p.name]) : p.from === 'query' ? url.searchParams.get(p.name) : body?.[p.name];
          if (raw === undefined || raw === null || raw === '') {
            if (p.optional) { args[p.name] = p.default ? p.default() : null; continue; }
            throw new ValidationError(msg.missingParam(p.name), p.name);
          }
          args[p.name] = validateValue(p.name, { type: p.type }, raw, prog.models);
        }
        // A route that only reads stores the same way for everyone (r.reads, from the compiler): its JSON is kept
        // until one of them changes. The guards above ran first, whoever asks.
        const keepKey = r.reads && !key && !privateFiles() && !ctx?.tx ? argsKey(r.params.map((p) => args[p.name])) : null;
        const keepId = keepKey === null ? null : `${r.api.name}.${r.name}${keepKey}`, stamp = keepId === null ? null : stampOf(r.reads);
        const keptText = keepId === null ? null : keptTexts.get(keepId, stamp);
        if (keptText) return jsonAnswer(keptText.value);
        const d = {};
        for (const u of r.api.uses) d[u] = get(u);
        const result = await ctxProvider.run(ctx, () => r.handler(d, args));
        let out = isStream(result) ? { status: 200, stream: result }
          : result === undefined ? { status: 204, body: null } : jsonAnswer(JSON.stringify(result ?? null) ?? 'null');
        if (out.body && privateFiles()) { const body = out.body; await signFiles(body, R.authSecret, ctx?.user?.id); out = jsonAnswer(JSON.stringify(body)); }
        if (keepId !== null && out.json !== undefined && !ctx?.sessionChanged && stampOf(r.reads) === stamp) keptTexts.set(keepId, stamp, out.json, out.json.length);
        // `sign in` / `sign out` ran: hand the new cookie value (or null to clear it) to the server.
        if (ctx?.sessionChanged) out.session = ctx.user ? await signSession(ctx.user, R.authSecret) : null;
        // Kept only when nothing changed while it was made, so an answer is never older than its store.
        else if (key && out.status === 200 && !out.stream) {
          const text = out.json;
          out.etag = etagOf(text);
          if (bus === R.live && seq === R.live.seq) {
            if (cache.size >= 1000) cache.delete(cache.keys().next().value);
            cache.set(key, { text, etag: out.etag, until: Date.now() + r.cache, bus, seq });
          }
        }
        return out;
      } catch (e) {
        return errorResponse(e, `${r.api.name}.${r.name}`, dev, onError);
      }
    }
    if (allowed.size) return { status: 405, body: { error: { code: 'method', message: `${method} is not allowed on ${path}. Use ${[...allowed].join(' or ')}.` } } };
    return { status: 404, body: { error: { code: 'not_found', message: `No api route matches ${method} ${path}` } } };
  }

  async function oauthRoute(r, url, body, ctx) {
    const origin = String(R.env.CLUUB_URL || `${ctx?.proto || 'http'}://${ctx?.host || 'localhost'}`).replace(/\/+$/, '');
    const callback = `${r.oauthBase}/callback`, isSaml = r.provider === 'saml', https = origin.startsWith('https:');
    const opts = { env: R.env, secret: R.authSecret, redirectUri: origin + callback };
    // SAML: the identity provider posts the reply from its own site, so the cookie must travel cross-site
    // (SameSite=None, which browsers only accept with Secure; over plain http in development it has no SameSite).
    const sameSite = isSaml ? (https ? '; SameSite=None' : '') : '; SameSite=Lax';
    const flags = `; Path=${callback}; HttpOnly${sameSite}${https ? '; Secure' : ''}`;
    const sp = { env: R.env, secret: R.authSecret, acsUrl: origin + callback, spEntityId: String(R.env.SAML_SP_ENTITY_ID || `${origin}${r.oauthBase}/metadata`).trim() };
    try {
      if (isSaml && !saml) throw new CluubRuntimeError('Sign-in with SAML needs the Node server (cluub dev or cluub start).', 501, { code: 'oauth_setup' });
      if (r.oauth === 'metadata') return { status: 200, text: saml.metadata(sp), contentType: 'application/samlmetadata+xml; charset=utf-8' };
      if (!R.authSecret) throw new CluubRuntimeError('Sign-in needs CLUUB_SECRET to be set.', 500);
      if (r.oauth === 'start') {
        const s = isSaml ? saml.start(sp) : await oauthStart(r.provider, opts);
        return { status: 302, redirect: s.location, cookies: [`cluub_oauth=${s.cookie}; Max-Age=600${flags}`] };
      }
      const profile = isSaml ? saml.finish({ ...sp, form: body || {}, cookie: ctx?.oauth })
        : await oauthFinish(r.provider, { ...opts, query: url.searchParams, cookie: ctx?.oauth, fetchImpl: fetchImpl || globalThis.fetch });
      const d = {};
      for (const u of r.api.uses) d[u] = get(u);
      if (ctx && ctx.user === undefined) ctx.user = await verifySession(ctx.session, R.authSecret);
      await ctxProvider.run(ctx, () => r.handler(d, { profile }));
      const out = { status: 302, redirect: r.redirect || '/', cookies: [`cluub_oauth=; Max-Age=0${flags}`] };
      if (ctx?.sessionChanged) out.session = ctx.user ? await signSession(ctx.user, R.authSecret) : null;
      return out;
    } catch (e) {
      const er = errorResponse(e, `${r.api.name}.${r.name}`, dev, onError);
      if (r.oauth !== 'callback') return er;
      // The visitor arrives here from the provider, so send them back into the app instead of showing JSON.
      const to = r.redirect || '/';
      return { status: 302, redirect: `${to}${to.includes('?') ? '&' : '?'}signin=failed`, cookies: [`cluub_oauth=; Max-Age=0${flags}`], error: er.body?.error };
    }
  }

  // `seed` blocks: fill each empty store once, when the app (or a test) starts.
  async function seedStores() {
    for (const [name, s] of Object.entries(prog.stores)) {
      if (!s.seed) continue;
      const store = get(name);
      await store.ready;
      if ((await store.count()) > 0) continue;
      for (const item of s.seed()) await store.add(item);
    }
  }

  // Tests: `sign in with google as {...}` runs the oauth route's body with that profile.
  async function runOAuth(provider, profile, ctx) {
    const r = routes.find((x) => x.oauth === 'callback' && x.provider === provider);
    if (!r) throw new CluubRuntimeError(`No api has an oauth ${provider} route.`);
    const d = {};
    for (const u of r.api.uses) d[u] = get(u);
    const p = { provider, id: '1', email: null, name: null, picture: null, ...(profile || {}) };
    p.id = String(p.id);
    await ctxProvider.run(ctx, () => r.handler(d, { profile: p }));
  }

  // Tests: `run schedule Reports` (every schedule of the service) or `run schedule Reports.cleanup`.
  async function runSchedule(service, method = null) {
    const list = (prog.services[service]?.schedules || []).filter((sc) => !method || sc.method === method);
    if (!list.length) throw new CluubRuntimeError(`${service} has no schedule${method ? ` that runs ${method}` : ''}.`);
    for (const sc of list) await ctxProvider.run({ user: null }, () => get(service)[sc.method]());
  }

  return { get, dispatch, routes, runOAuth, seedStores, runSchedule, clearCache: () => { cache.clear(); keptValues.clear(); keptTexts.clear(); } };
}

// A 200 answer with its JSON text (`json`, sent as it is); `body` is the parsed value, made when it is read.
function jsonAnswer(json) {
  let body;
  return Object.defineProperty({ status: 200, json }, 'body', { enumerable: true, configurable: true, get: () => (body === undefined ? (body = JSON.parse(json)) : body) });
}

export function errorResponse(e, where, dev, onError) {
  if (e instanceof CluubRuntimeError && e.status < 500) return { status: e.status, body: { error: e.toJSON() } };
  if (e instanceof CluubRuntimeError) {
    onError?.(e, where);
    // Messages you wrote with `fail` are meant for users and always shown.
    // Automatic AI/network errors may contain upstream details, so production hides them.
    if (dev || e.code === 'failed' || e.code === 'not_found' || e.code === 'forbidden') return { status: e.status, body: { error: e.toJSON() } };
    const safe = { ai: 'The AI service is not available right now. Please try again.', network: 'An outside service is not available right now. Please try again.' }[e.code] || 'Something went wrong on the server.';
    return { status: e.status, body: { error: { code: e.code, message: safe } } };
  }
  onError?.(e, where);
  return { status: 500, body: { error: { code: 'internal', message: dev ? `Unexpected error in ${where}: ${e.message}${clbLocation(e) ? ` (at ${clbLocation(e)})` : ''}` : 'Something went wrong on the server.' } } };
}

// Routes and pages are tried most specific first: fewer segments, then fixed segments before `{param}`
// ones (`/users/new` before `/users/{name}`), then in the order they were declared.
const pathScore = (p) => p.split('/').map((seg) => (seg.startsWith('{') ? '1' : '0')).join('');
export function bySpecificity(a, b) { return a.path.split('/').length - b.path.split('/').length || pathScore(a.path).localeCompare(pathScore(b.path)); }

export function pathRegex(path) {
  const src = path.replace(/[.*+?^$()|[\]\\]/g, '\\$&').replace(/\\?\{([A-Za-z_]\w*)\\?\}/g, '(?<$1>[^/]+)');
  return new RegExp(`^${src}$`);
}

export function createBackendR({ env = {}, settings = {}, fakeAI = false, fetchImpl, aiReplies = null, onAIReply = null } = {}) {
  const R = makeR({ env });
  const ai = createAI({ env, settings, fake: fakeAI, fetchImpl, replies: aiReplies, onReply: onAIReply, userKey: () => requestContext()?.aiKey || null });
  // Tool arguments come from the AI: check them against the action's parameter types before calling it.
  const checked = (t) => ({ ...t, run: (...a) => t.run(...t.params.map((p, i) => {
    const v = a[i];
    if (v === undefined || v === null || v === '') { if (!p.optional) throw new ValidationError(msg.missingParam(p.name), p.name); return p.default ? p.default() : undefined; }
    return validateValue(p.name, { type: p.type }, v, R.models);
  })) });
  // aiLimit: AI calls per signed-in user (or per visitor address); aiBudget: AI calls for the whole
  // app, not counting calls paid with the end user's own key.
  // R.limits may be replaced by the server (shared counters with --workers); take() may then be async.
  R.limits = createLimiter();
  const allowAI = async () => {
    const limits = R.limits;
    const ctx = requestContext();
    const per = parseLimit(settings.aiLimit), budget = parseLimit(settings.aiBudget);
    if (per) {
      const who = ctx?.user ? `user:${ctx.user.id}` : `ip:${ctx?.ip || 'local'}`;
      const wait = await limits.take(`ai:${who}`, per);
      if (wait) throw tooMany("You've reached the limit of AI requests", wait);
    }
    if (budget && !(ctx?.aiKey && ['user', 'either'].includes(settings.aiKeys))) {
      const wait = await limits.take('ai:app', budget);
      if (wait) throw tooMany('This app has reached its limit of AI requests', wait);
    }
  };
  R.ai = { ask: async (p, o) => { await allowAI(); return ai.ask(p, o?.tools ? { ...o, tools: o.tools.map(checked) } : o, R.models); } };
  // `stream ai ... then save`: once every piece was sent, run the action with the full reply, as the
  // same signed-in user. A reply that fails or is cut off part-way is not saved.
  R.ai.stream = (p, o) => {
    const ctx = requestContext();
    // The limit is checked when the first piece is asked for, so a refusal is still a normal JSON error.
    const allowed = allowAI();
    allowed.catch(() => {});
    const s = ai.stream(p, o);
    return { cluubStream: true, async *[Symbol.asyncIterator]() {
      await allowed;
      if (!o?.done) { yield* s; return; }
      let full = '';
      for await (const piece of s) { full += piece; yield piece; }
      await (ctx ? ctxProvider.run(ctx, () => o.done(full)) : o.done(full));
    } };
  };
  // `transaction`: every store change inside happens, or none does. Nested blocks join the outer one.
  R.transaction = async (fn) => {
    let ctx = requestContext();
    if (ctx?.tx) return fn();
    const tx = new Transaction();
    const run = async () => {
      ctx.tx = tx;
      try {
        const out = await fn();
        for (const p of tx.parts.values()) await p.commit?.();
        for (const name of tx.after) R.live.publish(name); // pages hear about changes once they are saved
        for (const job of tx.jobs) R.queueJob(job); // and jobs queued inside run only once it is saved
        return out;
      } catch (e) {
        for (const p of [...tx.parts.values()].reverse()) await p.rollback?.().catch(() => {});
        throw e;
      } finally {
        ctx.tx = null;
        for (const again of tx.touched) again();
        for (const p of tx.parts.values()) p.release?.();
      }
    };
    if (!ctx) { ctx = { system: true }; return runInContext(ctx, run); } // no request: store permissions don't apply
    return run();
  };
  R.authSecret = env.CLUUB_SECRET || null;
  R.makeToken = (purpose, id, minutes, bind) => makeToken(R.authSecret, purpose, id, minutes, bind);
  R.checkToken = (token, purpose, bind) => checkToken(R.authSecret, token, purpose, bind);
  // The app's public address: CLUUB_URL, else the address of the current request.
  R.appUrl = () => { const ctx = requestContext(); return String(env.CLUUB_URL || (ctx?.host ? `${ctx.proto || 'http'}://${ctx.host}` : 'http://localhost:3000')).replace(/\/+$/, ''); };
  // `send email`: checked here, delivered by R.mailer (node.js sets a real one; tests keep R.outbox).
  R.files = memoryFiles();
  // Live updates: store changes and `notify "x"` reach pages with `when "x" changes`. Only the name travels.
  R.live = createBus();
  R.notify = (name) => { const tx = requestContext()?.tx; if (tx) tx.after.add(String(name)); else R.live.publish(String(name)); };
  // `run Service.action(args) later`: inside a transaction the job waits for the commit (and is dropped on
  // rollback); during a request it waits until the answer is sent. The server sets R.jobs with its logger.
  R.jobs = createJobs();
  R.queueJob = (job) => { const ctx = requestContext(); if (ctx?.heldJobs) ctx.heldJobs.push(job); else R.jobs.add(job); };
  R.later = (name, target, method, args) => {
    const ctx = requestContext();
    // The arguments as they are now: later changes to the same values (or a failed try's) don't reach the job.
    const snap = args.map(snapshot);
    const job = { name, run: () => target[method](...snap.map(snapshot)), ctx: { user: ctx?.user ?? null, ip: ctx?.ip, aiKey: ctx?.aiKey, host: ctx?.host, proto: ctx?.proto } };
    if (ctx?.tx) ctx.tx.jobs.push(job); else R.queueJob(job);
  };
  R.outbox = [];
  R.mailer = async (m) => { R.outbox.push(m); };
  R.email = async ({ to, subject, text }) => {
    to = String(to ?? '').trim(); subject = String(subject ?? ''); text = String(text ?? '');
    if (!/^[^\s@<>,;]+@[^\s@<>,;]+\.[^\s@<>,;]+$/.test(to)) throw new ValidationError(`"${to}" is not an email address`, 'to');
    if (/[\r\n]/.test(subject)) throw new ValidationError('An email subject must be one line', 'subject');
    if (!subject.trim()) throw new ValidationError('An email needs a subject', 'subject');
    try { await R.mailer({ to, subject, text }); }
    catch (e) { throw e instanceof CluubRuntimeError ? e : new CluubRuntimeError(e.message, e.status || 502, { code: e.code || 'email' }); }
  };
  R.user = () => requestContext()?.user || null;
  R.nobody = NOBODY;
  R.signIn = (who) => {
    const ctx = requestContext();
    if (!ctx) throw new CluubRuntimeError('`sign in` only works while handling a request or in a test.');
    const id = who?.id ?? (typeof who === 'string' || typeof who === 'number' ? who : null);
    if (id === null || id === undefined || id === '') throw new ValidationError('`sign in` needs a value with an id, such as a saved user');
    ctx.user = { id: String(id), role: String(who?.role || 'user') };
    ctx.sessionChanged = true;
  };
  R.signOut = () => { const ctx = requestContext(); if (ctx) { ctx.user = null; ctx.sessionChanged = true; } };
  return R;
}
