// `cluub lsp`: the Cluub language server (LSP 3.17 over stdio, JSON-RPC 2.0 with Content-Length
// framing). Node built-ins only. Diagnostics come from compiling the whole project (every .clb file
// under the folder with app.clb, with the editor's unsaved buffers in place of the files on disk).
// It never crashes on broken input: every handler is wrapped and problems are logged to stderr.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { compile, format, fix } from '../compiler/index.js';
import { rename as renameEverywhere, quickFixes } from '../compiler/fix.js';
import { lex } from '../compiler/lexer.js';
import { DECL_KEYWORDS, ALL_TAGS, CONTAINER_TAGS, VOID_TAGS, PROP_KEYS } from '../compiler/parser.js';
import { BUILTINS, BUILTIN_TYPES, STORE_METHODS, APP_SETTINGS } from '../compiler/checker.js';

const HOME = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const VERSION = JSON.parse(fs.readFileSync(path.join(HOME, 'package.json'), 'utf8')).version;
const SITE = 'https://cluub-lang.github.io';
const OPTS = { enforceFolders: true }; // the same checks as `cluub check`
const IDENT = /[A-Za-z0-9_]/;
const PASCAL = /^[A-Z][A-Za-z0-9]*$/;
const CAMEL = /^[a-z][A-Za-z0-9]*$/;
const WORDS = ['let', 'return', 'if', 'else', 'require', 'and', 'or', 'not', 'is', 'yes', 'no', 'nothing', 'about', 'uses', 'action', 'state', 'view', 'when', 'ask', 'ai', 'expect', 'fail'];
const SEVERITY = { error: 1, warning: 2, hint: 4 };
const KIND_PAGE = { App: 'app', Model: 'model', Store: 'store', Client: 'client', Service: 'service', Api: 'api', Page: 'page', Component: 'component', Layout: 'layout', Theme: 'theme', Test: 'test' };
const ITEM_KIND = { Model: 22, Store: 9, Client: 9, Service: 9, Api: 9, Page: 7, Component: 7, Layout: 7, Theme: 21, App: 9 };

const DECL_DOCS = {
  app: 'The app: its name and settings (port, ai, theme, ...). One per project, in app.clb.',
  model: 'A shape of data: typed fields with rules (required, min, max, ...).',
  store: 'A saved collection of one model: `store Orders holds Order`.',
  client: 'Calls an outside HTTP api (or an npm package) from the backend.',
  service: 'Business logic: actions that use stores, clients and AI.',
  api: 'HTTP routes the pages call; each route calls services.',
  page: 'A screen at an address: state, actions and a view.',
  component: 'A reusable piece of view that takes properties.',
  layout: 'A frame around pages, with exactly one `slot`.',
  theme: 'Colours, fonts and spacing tokens for the whole app.',
  test: 'A test: statements and `expect` checks, run by `cluub test`.',
};
const BUILTIN_DOCS = {
  now: 'The current date and time.', today: "Today's date.", round: 'Rounds a number.', text: 'Turns a value into text.', number: 'Turns text into a number.',
  uuid: 'A new unique id.', json: 'Turns a value into JSON text.', random: 'A random number.', sleep: 'Waits a number of milliseconds.', hasAiKey: 'Whether an AI key is set.',
  hashPassword: 'Hashes a password (backend only).', checkPassword: 'Checks a password against its hash (backend only).', user: 'The signed-in user (backend only).',
  makeToken: 'Makes a signed token (backend only).', checkToken: 'Checks a signed token (backend only).', tokenId: 'The id inside a signed token (backend only).',
  appUrl: "The app's public address (backend only).", query: "The page address's query values.", currentTheme: 'The theme in use.', env: 'Environment variables (backend only).',
  screen: 'The drawn page, in a UI test.', sentEmails: 'The emails sent during a test.', sampleFile: 'A sample uploaded file, in a test.', app: 'The app settings.',
};

// ---------- text positions (LSP counts UTF-16 code units, like JS strings and the lexer) ----------
const lineStarts = (t) => { const s = [0]; for (let i = 0; i < t.length; i++) if (t[i] === '\n') s.push(i + 1); return s; };
function offsetAt(text, pos) {
  const s = lineStarts(text);
  if (pos.line >= s.length) return text.length;
  const end = pos.line + 1 < s.length ? s[pos.line + 1] - 1 : text.length;
  return Math.min(s[pos.line] + pos.character, end);
}
function positionAt(text, off) {
  const s = lineStarts(text);
  let lo = 0, hi = s.length - 1;
  while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (s[mid] <= off) lo = mid; else hi = mid - 1; }
  return { line: lo, character: off - s[lo] };
}
const lineOf = (text, n) => (text.split('\n')[n] ?? '').replace(/\r$/, '');
const isHigh = (c) => c >= 0xd800 && c <= 0xdbff;
const isLow = (c) => c >= 0xdc00 && c <= 0xdfff;

// One edit that turns `a` into `b` (the changed middle part), or null when nothing changed.
function diffEdit(a, b) {
  if (a === b) return null;
  const max = Math.min(a.length, b.length);
  let s = 0; while (s < max && a[s] === b[s]) s++;
  if (s > 0 && isHigh(a.charCodeAt(s - 1))) s--;
  let e = 0; while (e < max - s && a[a.length - 1 - e] === b[b.length - 1 - e]) e++;
  if (e > 0 && isLow(a.charCodeAt(a.length - e))) e--;
  return { range: { start: positionAt(a, s), end: positionAt(a, a.length - e) }, newText: b.slice(s, b.length - e) };
}
// Fixes and the formatter write \n; keep a file's Windows line endings.
const keepEol = (orig, next) => (orig.includes('\r\n') ? next.replace(/\r?\n/g, '\r\n') : next);

class LspError extends Error { constructor(message, code = -32803) { super(message); this.code = code; } }

export function startServer({ input = process.stdin, output = process.stdout, onExit = (c) => process.exit(c), log = (m) => process.stderr.write(`[cluub lsp] ${m}\n`) } = {}) {
  // Nothing but protocol messages may reach stdout.
  for (const k of ['log', 'info', 'warn', 'debug']) console[k] = (...a) => log(a.join(' '));
  process.on('uncaughtException', (e) => log(`uncaught: ${e?.stack || e}`));
  process.on('unhandledRejection', (e) => log(`unhandled: ${e?.stack || e}`));

  const docs = new Map(); // absolute path -> { uri, text }
  const timers = new Map();
  const published = new Map(); // uri -> number of diagnostics last sent
  const roots = new Set();
  let clientCaps = {};
  let shutdown = false;
  let generation = 0;
  const cache = new Map(); // root -> { generation, proj, res }

  const send = (msg) => { const json = JSON.stringify({ jsonrpc: '2.0', ...msg }); output.write(`Content-Length: ${Buffer.byteLength(json, 'utf8')}\r\n\r\n${json}`); };
  const notify = (method, params) => send({ method, params });

  // ---------- projects ----------
  const toPath = (uri) => { try { return uri.startsWith('file:') ? fileURLToPath(uri) : null; } catch { return null; } };
  function findRoot(file) {
    let dir = path.dirname(file);
    for (;;) {
      if (fs.existsSync(path.join(dir, 'app.clb'))) return dir;
      const up = path.dirname(dir);
      if (up === dir) return null;
      dir = up;
    }
  }
  function readSources(root) {
    const files = {};
    const walk = (dir) => {
      let entries = [];
      try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
      for (const e of entries) {
        if (e.name.startsWith('.') || ['dist', 'node_modules'].includes(e.name)) continue;
        const full = path.join(dir, e.name);
        const rel = path.relative(root, full).split(path.sep).join('/');
        if (e.isDirectory()) { if (rel !== 'tests/generated') walk(full); }
        else if (e.name.endsWith('.clb')) { try { files[rel] = fs.readFileSync(full, 'utf8'); } catch { /* unreadable: skip */ } }
      }
    };
    walk(root);
    return files;
  }
  // { root, files: { rel: text } } for the project a file belongs to. Without app.clb the file is alone.
  function projectOf(file) {
    const root = findRoot(file);
    if (!root) {
      const rel = path.basename(file);
      return { root: path.dirname(file), files: { [rel]: docs.get(file)?.text ?? safeRead(file) }, single: true };
    }
    const files = readSources(root);
    for (const [p, d] of docs) {
      if (!p.startsWith(root + path.sep) || !p.endsWith('.clb')) continue;
      const rel = path.relative(root, p).split(path.sep).join('/');
      if (!rel.startsWith('tests/generated/')) files[rel] = d.text;
    }
    return { root, files };
  }
  const safeRead = (f) => { try { return fs.readFileSync(f, 'utf8'); } catch { return ''; } };
  function analyse(file) {
    const root = findRoot(file) || path.dirname(file);
    const hit = cache.get(root);
    if (hit && hit.generation === generation && (!hit.proj.single || hit.file === file)) return hit;
    const proj = projectOf(file);
    let res;
    try { res = compile(proj.files, proj.single ? {} : OPTS); } catch (e) { log(`compile failed: ${e?.stack || e}`); res = { diagnostics: [], decls: [] }; }
    const entry = { generation, proj, res, file };
    cache.set(root, entry);
    return entry;
  }
  const relOf = (proj, file) => path.relative(proj.root, file).split(path.sep).join('/');
  const uriOf = (proj, rel) => { const full = path.join(proj.root, ...rel.split('/')); return docs.get(full)?.uri ?? pathToFileURL(full).href; };
  const target = (params) => {
    const file = toPath(params.textDocument.uri);
    if (!file) return null;
    const a = analyse(file);
    const rel = relOf(a.proj, file);
    const text = a.proj.files[rel] ?? docs.get(file)?.text ?? safeRead(file);
    return { ...a, file, rel, text };
  };

  // ---------- diagnostics ----------
  function toDiagnostic(d, text) {
    const ln = Math.max(0, (d.line || 1) - 1);
    const lt = lineOf(text, ln);
    const indent = lt.length - lt.trimStart().length;
    const start = d.col ? Math.min(d.col - 1, lt.length) : indent;
    let len = d.length || (d.col ? (lt.slice(start).match(/^[A-Za-z_][A-Za-z0-9_]*/)?.[0].length || 1) : lt.length - start);
    let end = Math.min(start + len, lt.length);
    if (end <= start) end = Math.min(start + 1, Math.max(lt.length, start));
    const out = {
      range: { start: { line: ln, character: start }, end: { line: ln, character: end } },
      severity: SEVERITY[d.severity] || 1, source: 'cluub', message: d.hint ? `${d.message}\n${d.hint}` : d.message,
    };
    if (d.code) { out.code = d.code; out.codeDescription = { href: `${SITE}/reference/errors#${d.code.toLowerCase()}` }; }
    return out;
  }
  function publish(file) {
    const { proj, res } = analyse(file);
    roots.add(proj.root);
    const byFile = new Map(Object.keys(proj.files).map((f) => [f, []]));
    const fallback = proj.files['app.clb'] !== undefined ? 'app.clb' : Object.keys(proj.files)[0];
    for (const d of res.diagnostics) {
      const f = d.file && byFile.has(d.file) ? d.file : fallback;
      if (f !== undefined) byFile.get(f).push(toDiagnostic(d, proj.files[f]));
    }
    for (const [f, list] of byFile) {
      const uri = uriOf(proj, f);
      if (!list.length && !published.get(uri) && !docs.has(path.join(proj.root, ...f.split('/')))) continue;
      published.set(uri, list.length);
      notify('textDocument/publishDiagnostics', { uri, diagnostics: list });
    }
    // Files of this project that are gone (deleted or renamed on disk): clear what was shown for them.
    const live = new Set([...byFile.keys()].map((f) => uriOf(proj, f)));
    for (const [uri, n] of published) {
      const f = toPath(uri);
      if (!f || live.has(uri) || !f.startsWith(proj.root + path.sep) || findRoot(f) !== proj.root) continue;
      published.delete(uri);
      if (n) notify('textDocument/publishDiagnostics', { uri, diagnostics: [] });
    }
  }
  function schedule(file, wait = 200) {
    const key = findRoot(file) || file;
    clearTimeout(timers.get(key));
    timers.set(key, setTimeout(() => { timers.delete(key); try { publish(file); } catch (e) { log(`diagnostics failed: ${e?.stack || e}`); } }, wait));
  }

  // ---------- symbols ----------
  const realDecls = (res) => res.decls.filter((d) => d.kind !== 'Test' && d.name);
  const strText = (s) => (s?.parts ? s.parts.map((p) => p.text ?? `{${p.expr}}`).join('') : '');
  function members(d) {
    const out = [];
    for (const a of d.actions || []) out.push({ kind: 'action', node: a, name: a.name });
    for (const r of d.routes || []) out.push({ kind: 'route', node: r, name: r.name });
    for (const s of d.states || []) out.push({ kind: 'state', node: s, name: s.name });
    for (const f of d.fields || []) out.push({ kind: 'field', node: f, name: f.name });
    return out.filter((m) => m.name);
  }
  // Where `name` is written on line `line` (1-based) at or after `col`.
  function nameRange(text, line, col, name) {
    const lt = lineOf(text, line - 1);
    const re = new RegExp(`(?<![A-Za-z0-9_])${name}(?![A-Za-z0-9_])`, 'g');
    re.lastIndex = Math.max(0, (col || 1) - 1);
    const m = re.exec(lt) || (re.lastIndex = 0, re.exec(lt));
    const at = m ? m.index : Math.max(0, (col || 1) - 1);
    return { start: { line: line - 1, character: at }, end: { line: line - 1, character: at + name.length } };
  }
  const declLocation = (proj, d) => ({ uri: uriOf(proj, d.file), range: nameRange(proj.files[d.file] || '', d.line, d.col + (KIND_PAGE[d.kind]?.length || 0), d.name) });
  const memberLocation = (proj, d, m) => ({ uri: uriOf(proj, d.file), range: nameRange(proj.files[d.file] || '', m.node.line, m.node.col, m.name) });
  // The lines a declaration covers in its file.
  function declSpan(res, d) {
    const next = realDecls(res).concat(res.decls.filter((x) => x.kind === 'Test')).filter((x) => x.file === d.file && x.line > d.line).map((x) => x.line);
    return [d.line, next.length ? Math.min(...next) - 1 : Infinity];
  }
  function enclosing(res, rel, line) {
    let best = null;
    for (const d of realDecls(res)) if (d.file === rel && d.line <= line && (!best || d.line > best.line)) best = d;
    return best && line <= declSpan(res, best)[1] ? best : null;
  }
  // Every name token of a file, also inside "{expressions}" and in `when "Orders" changes`.
  function nameTokens(file, src) {
    const out = [];
    let toks;
    try { toks = lex(src, file); } catch {
      src.split('\n').forEach((l, i) => { for (const m of l.replace(/#.*$/, '').matchAll(/(?<![A-Za-z0-9_."])([A-Za-z_][A-Za-z0-9_]*)/g)) out.push({ value: m[1], line: i + 1, col: m.index + 1, dot: l[m.index - 1] === '.', owner: null }); });
      return out;
    }
    const add = (list) => list.forEach((t, i) => {
      if (t.type !== 'name') return;
      const dot = list[i - 1]?.type === 'op' && list[i - 1].value === '.';
      out.push({ value: t.value, line: t.line, col: t.col, dot, before: list[i - 1]?.type === 'name' ? list[i - 1].value : null, owner: dot && list[i - 2]?.type === 'name' ? list[i - 2].value : null });
    });
    add(toks);
    toks.forEach((t, i) => {
      if (t.type !== 'string') return;
      if (t.value.length === 1 && t.value[0].text && toks[i - 1]?.type === 'name' && ['when', 'notify'].includes(toks[i - 1].value) && PASCAL.test(t.value[0].text)) out.push({ value: t.value[0].text, line: t.line, col: t.col + 1, dot: false, owner: null });
      for (const p of t.value) if (p.expr !== undefined) { try { add(lex(p.expr, file, { line: p.line, col: p.col, inline: true })); } catch { /* broken expression */ } }
    });
    return out;
  }
  function symbolAt(a, pos) {
    const lt = lineOf(a.text, pos.line);
    let s = pos.character, e = pos.character;
    while (s > 0 && IDENT.test(lt[s - 1])) s--;
    while (e < lt.length && IDENT.test(lt[e])) e++;
    if (s === e || !/[A-Za-z_]/.test(lt[s])) return null;
    const word = lt.slice(s, e);
    const range = { start: { line: pos.line, character: s }, end: { line: pos.line, character: e } };
    const owner = lt.slice(0, s).match(/([A-Za-z_][A-Za-z0-9_]*)\s*\.\s*$/)?.[1];
    const decls = realDecls(a.res);
    const inString = (lt.slice(0, s).split('"').length - 1) % 2 === 1 && !/\{[^}]*$/.test(lt.slice(0, s));
    if (inString) return null;
    if (owner) {
      const od = decls.find((d) => d.name === owner);
      const m = od && members(od).find((x) => x.name === word && x.kind !== 'state');
      if (m) return { kind: 'member', decl: od, member: m, word, range };
      if (od?.kind === 'Store' && STORE_METHODS[word]) return { kind: 'storeMethod', decl: od, word, range };
      return { kind: 'word', word, range, owner };
    }
    const d = decls.find((x) => x.name === word);
    if (d) return { kind: 'decl', decl: d, word, range };
    const enc = enclosing(a.res, a.rel, pos.line + 1);
    const m = enc && members(enc).find((x) => x.name === word && x.kind !== 'field');
    if (m) return { kind: 'member', decl: enc, member: m, word, range };
    return { kind: 'word', word, range };
  }
  function references(proj, res, sym) {
    const out = [];
    if (sym.kind === 'decl') {
      for (const [f, src] of Object.entries(proj.files)) for (const t of nameTokens(f, src)) if (t.value === sym.decl.name) out.push({ uri: uriOf(proj, f), range: { start: { line: t.line - 1, character: t.col - 1 }, end: { line: t.line - 1, character: t.col - 1 + t.value.length } } });
      return out;
    }
    if (sym.kind !== 'member') return out;
    const d = sym.decl, name = sym.member.name;
    const [from, to] = declSpan(res, d);
    // Inside its declaration the name alone can also be a parameter, a local, the key of an object, a named value
    // (`place(title: title)`) or a word of the language (`input title, label label`): only what the checker linked counts.
    const linked = new Set();
    const walk = (n) => {
      if (!n || typeof n !== 'object') return;
      if (Array.isArray(n)) { n.forEach(walk); return; }
      if (n.kind === 'Name' && n.name === name && ['state', 'action'].includes(n.ref?.kind)) linked.add(`${n.line}:${n.col}`);
      for (const [k, v] of Object.entries(n)) if (!['ref', 'decl', 'resolved', 'type'].includes(k)) walk(v);
    };
    walk(d);
    const def = memberLocation(proj, d, sym.member)?.range.start;
    for (const [f, src] of Object.entries(proj.files)) {
      for (const t of nameTokens(f, src)) {
        if (t.value !== name) continue;
        const qualified = t.dot && t.owner === d.name;
        const local = f === d.file && t.line >= from && t.line <= to && !t.dot
          && (linked.has(`${t.line}:${t.col}`) || (def?.line === t.line - 1 && def.character === t.col - 1) || ['then', 'run', 'into'].includes(t.before));
        if (qualified || local) out.push({ uri: uriOf(proj, f), range: { start: { line: t.line - 1, character: t.col - 1 }, end: { line: t.line - 1, character: t.col - 1 + name.length } } });
      }
    }
    return out;
  }
  function signature(proj, node) { return lineOf(proj.files[node.file] || '', node.line - 1).trim(); }

  // ---------- workspace edits ----------
  function editFor(proj, changed, move = null) {
    const changes = {};
    for (const [rel, next] of Object.entries(changed)) {
      if (move && rel === move.to) continue;
      const orig = proj.files[rel];
      if (orig === undefined) continue;
      const e = diffEdit(orig, keepEol(orig, next));
      if (e) changes[uriOf(proj, rel)] = [e];
    }
    if (!move) return { changes };
    if (!(clientCaps.workspace?.workspaceEdit?.resourceOperations || []).includes('rename')) return null;
    return { documentChanges: [{ kind: 'rename', oldUri: uriOf(proj, move.from), newUri: pathToFileURL(path.join(proj.root, ...move.to.split('/'))).href }] };
  }

  // ---------- requests ----------
  const handlers = {
    initialize(params) {
      clientCaps = params?.capabilities || {};
      return {
        capabilities: {
          textDocumentSync: { openClose: true, change: 1, save: { includeText: false } },
          completionProvider: { triggerCharacters: ['.'] },
          hoverProvider: true, definitionProvider: true, referencesProvider: true,
          renameProvider: clientCaps.textDocument?.rename?.prepareSupport ? { prepareProvider: true } : true,
          documentFormattingProvider: true,
          codeActionProvider: { codeActionKinds: ['quickfix', 'source.fixAll.cluub'] },
        },
        serverInfo: { name: 'cluub', version: VERSION },
      };
    },
    initialized() {},
    shutdown() { shutdown = true; for (const t of timers.values()) clearTimeout(t); timers.clear(); return null; },
    exit() { onExit(shutdown ? 0 : 1); },
    'textDocument/didOpen'({ textDocument: td }) { const f = toPath(td.uri); if (!f) return; docs.set(f, { uri: td.uri, text: td.text }); generation++; schedule(f, 0); },
    'textDocument/didChange'({ textDocument: td, contentChanges }) {
      const f = toPath(td.uri); if (!f) return;
      const doc = docs.get(f) || { uri: td.uri, text: '' };
      for (const c of contentChanges) {
        if (!c.range) doc.text = c.text;
        else doc.text = doc.text.slice(0, offsetAt(doc.text, c.range.start)) + c.text + doc.text.slice(offsetAt(doc.text, c.range.end));
      }
      docs.set(f, doc); generation++; schedule(f);
    },
    'textDocument/didSave'({ textDocument: td }) { const f = toPath(td.uri); if (!f) return; generation++; schedule(f, 0); },
    'textDocument/didClose'({ textDocument: td }) {
      const f = toPath(td.uri); if (!f) return;
      docs.delete(f); generation++;
      if (!findRoot(f)) { published.delete(td.uri); notify('textDocument/publishDiagnostics', { uri: td.uri, diagnostics: [] }); } else schedule(f);
    },
    'workspace/didChangeWatchedFiles'({ changes = [] } = {}) {
      generation++;
      // Recheck the projects of the open files and of the files that changed (a deleted file's
      // diagnostics are cleared, another file that used it shows the new errors).
      const files = [...docs.keys(), ...changes.map((c) => toPath(c.uri || '')).filter((f) => f && f.endsWith('.clb') && findRoot(f))];
      const done = new Set();
      for (const f of files) { const key = findRoot(f) || f; if (!done.has(key)) { done.add(key); schedule(f); } }
    },
    'textDocument/completion'(params) {
      const a = target(params); if (!a) return null;
      const lt = lineOf(a.text, params.position.line).slice(0, params.position.character);
      const items = [];
      const add = (label, kind, detail, documentation) => items.push({ label, kind, ...(detail ? { detail } : {}), ...(documentation ? { documentation } : {}) });
      const decls = realDecls(a.res);
      const dot = lt.match(/([A-Za-z_][A-Za-z0-9_]*)\s*\.\s*([A-Za-z0-9_]*)$/);
      if (dot) {
        const owner = dot[1];
        const d = decls.find((x) => x.name === owner);
        if (d?.kind === 'Store') for (const [m, ps] of Object.entries(STORE_METHODS)) add(m, 2, `${owner}.${m}(${ps.join(', ')})`, 'Store method');
        else if (d) for (const m of members(d)) { if (m.kind === 'action' || m.kind === 'route') add(m.name, 2, signature(a.proj, m.node), strText(m.node.about) || undefined); }
        else {
          const model = modelOf(a, owner);
          if (model) for (const f of model.fields || []) add(f.name, 5, signature(a.proj, f));
        }
        return { isIncomplete: false, items };
      }
      if (/^[A-Za-z]*$/.test(lt)) { for (const k of DECL_KEYWORDS) add(k, 14, `${k} declaration`, DECL_DOCS[k]); return { isIncomplete: false, items }; }
      const ctx = context(a.text, params.position.line, lt.length - lt.trimStart().length);
      if (ctx.top === 'app' && ctx.indent === 2) { for (const s of APP_SETTINGS) add(s, 10, 'app setting'); return { isIncomplete: false, items }; }
      if (ctx.inView) {
        for (const t of ALL_TAGS) add(t, 14, CONTAINER_TAGS.includes(t) ? 'container element' : VOID_TAGS.includes(t) ? 'element' : 'content element');
        for (const p of PROP_KEYS) add(p, 10, 'property');
        for (const d of decls) if (d.kind === 'Component') add(d.name, 7, 'component', strText(d.about) || undefined);
      }
      for (const w of WORDS) add(w, 14);
      for (const [b] of Object.entries(BUILTINS)) add(b, BUILTINS[b].fn ? 3 : 6, 'built-in', BUILTIN_DOCS[b]);
      for (const d of decls) add(d.name, ITEM_KIND[d.kind] || 7, KIND_PAGE[d.kind], strText(d.about) || undefined);
      const enc = enclosing(a.res, a.rel, params.position.line + 1);
      if (enc) for (const m of members(enc)) if (m.kind === 'action' || m.kind === 'state') add(m.name, m.kind === 'action' ? 2 : 6, m.kind);
      return { isIncomplete: false, items };
    },
    'textDocument/hover'(params) {
      const a = target(params); if (!a) return null;
      const sym = symbolAt(a, params.position); if (!sym) return null;
      const md = (value) => ({ contents: { kind: 'markdown', value }, range: sym.range });
      const code = (s) => `\`\`\`cluub\n${s}\n\`\`\``;
      if (sym.kind === 'decl') {
        const d = sym.decl;
        let v = code(signature(a.proj, d)) + `\n\n**${KIND_PAGE[d.kind]}**` + (strText(d.about) ? `: ${strText(d.about)}` : '');
        const ms = members(d).filter((m) => m.kind === 'action' || m.kind === 'route' || m.kind === 'field');
        if (ms.length) v += `\n\n${ms.map((m) => `- \`${signature(a.proj, m.node)}\``).join('\n')}`;
        return md(v + `\n\n[Reference](${SITE}/reference/${KIND_PAGE[d.kind]})`);
      }
      if (sym.kind === 'member') {
        const n = sym.member.node;
        return md(code(signature(a.proj, n)) + `\n\n${sym.member.kind} of ${KIND_PAGE[sym.decl.kind]} **${sym.decl.name}**` + (strText(n.about) ? `: ${strText(n.about)}` : ''));
      }
      if (sym.kind === 'storeMethod') return md(code(`${sym.decl.name}.${sym.word}(${STORE_METHODS[sym.word].join(', ')})`) + `\n\nStore method of **${sym.decl.name}** (holds ${sym.decl.holds}).\n\n[Reference](${SITE}/reference/store)`);
      const w = sym.word;
      const ctx = context(a.text, params.position.line, sym.range.start.character);
      const firstWord = lineOf(a.text, params.position.line).trim().split(/\s/)[0] === w;
      if (DECL_KEYWORDS.includes(w) && sym.range.start.character === 0) return md(`**${w}**: ${DECL_DOCS[w]}\n\n[Reference](${SITE}/reference/${w})`);
      if (ctx.inView && firstWord && ALL_TAGS.includes(w)) return md(`**${w}**: view element.\n\n[Reference](${SITE}/reference/view-elements)`);
      if (ctx.inView && PROP_KEYS.includes(w)) return md(`**${w}**: element property.\n\n[Reference](${SITE}/reference/properties-events)`);
      if (ctx.top === 'app' && ctx.indent === 2 && firstWord && APP_SETTINGS.includes(w)) return md(`**${w}**: app setting.\n\n[Reference](${SITE}/reference/app)`);
      if (BUILTINS[w] && !sym.owner) return md(`**${w}**${BUILTINS[w].fn ? '()' : ''}: built-in. ${BUILTIN_DOCS[w] || ''}\n\n[Reference](${SITE}/reference/builtins)`);
      if (BUILTIN_TYPES.includes(w)) return md(`**${w}**: built-in type.\n\n[Reference](${SITE}/reference/types)`);
      return null;
    },
    'textDocument/definition'(params) {
      const a = target(params); if (!a) return null;
      const sym = symbolAt(a, params.position);
      if (sym?.kind === 'decl') return declLocation(a.proj, sym.decl);
      if (sym?.kind === 'member') return memberLocation(a.proj, sym.decl, sym.member);
      if (sym?.kind === 'word' && sym.owner) {
        const model = modelOf(a, sym.owner);
        const f = model?.fields?.find((x) => x.name === sym.word);
        if (f) return memberLocation(a.proj, model, { node: f, name: f.name });
      }
      return null;
    },
    'textDocument/references'(params) {
      const a = target(params); if (!a) return null;
      const sym = symbolAt(a, params.position); if (!sym) return [];
      let refs = references(a.proj, a.res, sym);
      if (params.context && !params.context.includeDeclaration) {
        const def = sym.kind === 'decl' ? declLocation(a.proj, sym.decl) : sym.kind === 'member' ? memberLocation(a.proj, sym.decl, sym.member) : null;
        if (def) refs = refs.filter((r) => !(r.uri === def.uri && r.range.start.line === def.range.start.line && r.range.start.character === def.range.start.character));
      }
      return refs;
    },
    'textDocument/prepareRename'(params) {
      const a = target(params); if (!a) return null;
      const sym = symbolAt(a, params.position);
      if (!sym || !(sym.kind === 'decl' || (sym.kind === 'member' && sym.member.kind !== 'field'))) throw new LspError('Only declarations, actions, routes and state can be renamed.');
      return { range: sym.range, placeholder: sym.word };
    },
    'textDocument/rename'(params) {
      const a = target(params); if (!a) return null;
      const sym = symbolAt(a, params.position);
      const to = params.newName;
      if (!sym || !(sym.kind === 'decl' || (sym.kind === 'member' && sym.member.kind !== 'field'))) throw new LspError('Only declarations, actions, routes and state can be renamed.');
      if (to === sym.word) return { changes: {} };
      const reserved = DECL_KEYWORDS.includes(to) || WORDS.includes(to) || BUILTINS[to] || BUILTIN_TYPES.includes(to) || ALL_TAGS.includes(to);
      if (sym.kind === 'decl') {
        if (!PASCAL.test(to)) throw new LspError(`"${to}" is not a valid ${KIND_PAGE[sym.decl.kind]} name: declaration names are PascalCase, like OrderService.`);
        if (reserved || realDecls(a.res).some((d) => d.name === to)) throw new LspError(`"${to}" is already taken.`);
        const r = renameEverywhere(a.proj.files, sym.word, to);
        if (!r) throw new LspError(`Can't rename "${sym.word}" to "${to}": the new name is already used in the project, or a file has a syntax error.`);
        return editFor(a.proj, r.files);
      }
      if (!CAMEL.test(to)) throw new LspError(`"${to}" is not a valid ${sym.member.kind} name: use camelCase, like placeOrder.`);
      if (reserved || members(sym.decl).some((m) => m.name === to)) throw new LspError(`"${to}" is already taken in ${sym.decl.name}.`);
      const refs = references(a.proj, a.res, sym);
      const changes = {};
      for (const r of refs) (changes[r.uri] ||= []).push({ range: r.range, newText: to });
      // The project must still mean the same: a rename that adds an error is not made.
      const next = { ...a.proj.files };
      for (const f of Object.keys(next)) {
        const edits = changes[uriOf(a.proj, f)]; if (!edits) continue;
        const lines = next[f].split('\n');
        for (const e of [...edits].sort((x, y) => y.range.start.character - x.range.start.character)) { const { line, character } = e.range.start; lines[line] = lines[line].slice(0, character) + to + lines[line].slice(e.range.end.character); }
        next[f] = lines.join('\n');
      }
      const errors = (files) => compile(files, a.proj.single ? {} : OPTS).diagnostics.filter((x) => x.severity === 'error').length;
      if (errors(next) > errors(a.proj.files)) throw new LspError(`Can't rename "${sym.word}" to "${to}": the project would no longer compile, for example because a parameter or value there has that name.`);
      return { changes };
    },
    'textDocument/formatting'(params) {
      const a = target(params); if (!a) return null;
      let out;
      try { out = format(a.text, a.rel); } catch { return []; } // a file with a syntax error is not formatted
      const e = diffEdit(a.text, keepEol(a.text, out));
      return e ? [e] : [];
    },
    'textDocument/codeAction'(params) {
      const a = target(params); if (!a || a.proj.single) return [];
      const only = params.context?.only;
      const want = (k) => !only || only.some((o) => k === o || k.startsWith(`${o}.`));
      const actions = [];
      const diags = (params.context?.diagnostics || []).filter((d) => d.source === 'cluub' && d.code);
      if (want('quickfix') && diags.length) {
        const seen = new Set();
        const fixes = quickFixes(a.proj.files, OPTS);
        for (const d of diags) {
          for (const q of fixes) {
            if (q.file !== a.rel || !q.codes.includes(d.code)) continue;
            if (!['E001', 'E006'].includes(d.code) && q.line !== d.range.start.line + 1) continue;
            if (seen.has(q.title)) continue;
            const edit = editFor(a.proj, q.files, q.move);
            if (!edit) continue;
            seen.add(q.title);
            actions.push({ title: `Fix: ${q.title}`, kind: 'quickfix', diagnostics: [d], isPreferred: true, edit });
          }
        }
      }
      if (want('source.fixAll.cluub')) {
        const r = fix(a.proj.files, OPTS);
        if (r.applied.length) {
          const changed = {};
          for (const [rel, text] of Object.entries(r.files)) { let t = text; try { t = format(t, rel); } catch { /* still broken: keep the fixed text */ } changed[rel] = t; }
          
          const edit = editFor(a.proj, changed); // a move to another folder is left to `cluub fix`
          if (edit && Object.keys(edit.changes || {}).length) actions.push({ title: `Fix all Cluub problems that have a safe fix (${r.applied.length})`, kind: 'source.fixAll.cluub', edit });
        }
      }
      return actions;
    },
  };

  // The model a variable holds, when the code says so: `x: Order`, `let x = Orders.get(id)`, `let x = Order(...)`.
  function modelOf(a, name) {
    const decls = realDecls(a.res);
    const model = (n) => decls.find((d) => d.kind === 'Model' && d.name === n);
    const typed = a.text.match(new RegExp(`(?<![A-Za-z0-9_])${name}\\s*:\\s*([A-Z][A-Za-z0-9]*)`));
    if (typed && model(typed[1])) return model(typed[1]);
    const made = a.text.match(new RegExp(`let\\s+${name}\\s*=\\s*([A-Z][A-Za-z0-9]*)\\s*(\\.\\s*(\\w+))?\\s*\\(`));
    if (!made) return null;
    if (!made[2]) return model(made[1]);
    const store = decls.find((d) => d.kind === 'Store' && d.name === made[1]);
    return store && ['get', 'find', 'add', 'update'].includes(made[3]) ? model(store.holds) : null;
  }
  // Which block a line is in: the top-level declaration keyword, and whether a `view` encloses it.
  function context(text, line, indent) {
    const lines = text.split('\n');
    let level = indent, top = null, inView = false;
    if (indent === 0) return { top: null, inView: false, indent };
    for (let i = line - 1; i >= 0; i--) {
      const l = lines[i].replace(/\r$/, '');
      if (!l.trim() || l.trim().startsWith('#')) continue;
      const ind = l.length - l.trimStart().length;
      if (ind >= level) continue;
      level = ind;
      const w = l.trim().split(/[\s(]/)[0];
      if (w === 'view') inView = true;
      if (ind === 0) { top = w; break; }
    }
    if (top === 'layout' && !inView) inView = true;
    return { top, inView, indent };
  }

  // ---------- transport ----------
  async function handle(msg) {
    const isRequest = msg.id !== undefined && msg.id !== null && msg.method;
    if (!msg.method) return; // a response to something we never send
    const h = Object.prototype.hasOwnProperty.call(handlers, msg.method) ? handlers[msg.method] : null;
    if (!isRequest) { if (h) { try { await h(msg.params || {}); } catch (e) { log(`${msg.method} failed: ${e?.stack || e}`); } } return; }
    if (shutdown && msg.method !== 'shutdown') return send({ id: msg.id, error: { code: -32600, message: 'The server is shutting down.' } });
    if (!h) return send({ id: msg.id, error: { code: -32601, message: `Unsupported method ${msg.method}` } });
    try { send({ id: msg.id, result: (await h(msg.params || {})) ?? null }); } catch (e) {
      if (e instanceof LspError) send({ id: msg.id, error: { code: e.code, message: e.message } });
      else { log(`${msg.method} failed: ${e?.stack || e}`); send({ id: msg.id, error: { code: -32603, message: `Internal error: ${e?.message || e}` } }); }
    }
  }
  let buf = Buffer.alloc(0);
  input.on('data', (chunk) => {
    buf = Buffer.concat([buf, chunk]);
    for (;;) {
      const end = buf.indexOf('\r\n\r\n');
      if (end < 0) return;
      const len = Number(buf.subarray(0, end).toString('ascii').match(/Content-Length:\s*(\d+)/i)?.[1]);
      if (!Number.isFinite(len)) { buf = buf.subarray(end + 4); log('message without Content-Length skipped'); continue; }
      if (buf.length < end + 4 + len) return;
      const body = buf.subarray(end + 4, end + 4 + len).toString('utf8');
      buf = buf.subarray(end + 4 + len);
      let msg;
      try { msg = JSON.parse(body); } catch { send({ id: null, error: { code: -32700, message: 'Parse error' } }); continue; }
      handle(msg);
    }
  });
  input.on('end', () => onExit(shutdown ? 0 : 1));
  log(`Cluub language server ${VERSION} started`);
  return { handlers };
}
