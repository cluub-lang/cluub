// Turns every ```cluub example of the docs into a demo: a complete Cluub program that runs in the window beside it.
// Used by the docs build (config.mjs) and by the self-test (tests/demos.js), so it needs nothing but Node.
//
// An example is often a part of a program. What it leaves out is found by name, in this order: the marker in front of
// it, the same example, the page's `demo-setup`, the page's other examples (the nearest one before it first), the
// other pages of the tutorial, and library.clb. An example without a page gets one (see explorer.mjs).
// How to write the markers: docs/contributing.md, "Live examples".
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { compile } from '../../../compiler/index.js';
import { explore, sampleItem } from './explorer.mjs';
import { compileDemo } from './window.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const DOCS = path.resolve(HERE, '../..');
const DECL = /^(app|model|store|client|service|api|page|component|layout|theme|test)\s+("(?:[^"\\]|\\.)*"|\w+)/;
const OPTIONS = ['open', 'with', 'note', 'error', 'as', 'samples', 'show', 'old', 'from', 'file'];

// ---------- reading the pages ----------
export function pagesOf(dir = DOCS) {
  const out = [];
  const walk = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) {
    if (e.name === 'node_modules' || e.name.startsWith('.')) continue;
    const f = path.join(d, e.name);
    if (e.isDirectory()) walk(f); else if (e.name.endsWith('.md')) out.push(path.relative(dir, f).split(path.sep).join('/'));
  } };
  walk(dir);
  return out.sort();
}

// `<!-- demo open="/orders/1" -->`, or with hidden code on the lines after the options.
export function parseMarker(comment) {
  const m = comment.trim().match(/^<!--\s*(demo-setup|demo|no-demo)\b(:?)([^\n]*?)(?:\n([\s\S]*?))?\s*-->$/);
  if (!m) return null;
  const [, kind, , first, body = ''] = m;
  if (kind === 'no-demo') {
    const reason = `${first} ${body}`.trim();
    if (!reason) throw new Error('`no-demo` needs a reason: <!-- no-demo: why it cannot run -->');
    return { kind, reason };
  }
  const options = {};
  const rest = first.replace(/([\w-]+)=(?:"([^"]*)"|'([^']*)'|(\S+))/g, (_, k, a, b, c) => { options[k] = a ?? b ?? c; return ''; }).trim();
  if (rest) throw new Error(`Can't read "${rest}" in a demo marker: options look like open="/orders/1"`);
  for (const k of Object.keys(options)) if (!OPTIONS.includes(k)) throw new Error(`Unknown demo option "${k}". Options: ${OPTIONS.join(', ')}.`);
  return { kind, options, code: body.trim() ? `${body.replace(/^\n+/, '').trimEnd()}\n` : '' };
}

// The examples of one page, its hidden setup and the style sheets its demos use: the ```css blocks
// marked with `demo-css`. Any other ```css block is only something to read (`unused`).
export function readPage(page, dir = DOCS) {
  const lines = fs.readFileSync(path.join(dir, page), 'utf8').split('\n');
  const out = { page, blocks: [], setup: '', css: '', unused: [] };
  let marker = null, uses = 0;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (/^<!--\s*demo-css\s*-->\s*$/.test(line)) { uses = i + 1; continue; }
    if (/^<!--\s*(demo|no-demo)/.test(line)) {
      let end = i;
      while (end < lines.length && !lines[end].includes('-->')) end++;
      const at = i + 1;
      let found;
      try { found = parseMarker(lines.slice(i, end + 1).join('\n')); } catch (e) { throw new Error(`${page}:${at}: ${e.message}`); }
      if (!found) throw new Error(`${page}:${at}: can't read this demo marker`);
      if (found.kind === 'demo-setup') out.setup += `${found.code}\n`; else marker = { ...found, line: at };
      i = end;
      continue;
    }
    const fence = line.match(/^(\s*)(`{3,})(\w*)/);
    if (!fence) { if (marker && line.trim()) throw new Error(`${page}:${marker.line}: a demo marker must stand right before a code block`); if (uses && line.trim()) throw new Error(`${page}:${uses}: demo-css must stand right before a css block`); continue; }
    let end = i + 1;
    while (end < lines.length && !lines[end].trim().startsWith(fence[2])) end++;
    const code = `${lines.slice(i + 1, end).join('\n')}\n`;
    if (uses && fence[3] !== 'css') throw new Error(`${page}:${uses}: demo-css must stand right before a css block`);
    if (fence[3] === 'css') { if (uses) out.css += code; else out.unused.push({ line: i + 1, code }); }
    uses = 0;
    if (fence[3] === 'cluub' || marker) out.blocks.push({ page, n: out.blocks.length, line: i + 1, lang: fence[3], code, marker });
    marker = null;
    i = end;
  }
  if (marker) throw new Error(`${page}:${marker.line}: a demo marker must stand right before a code block`);
  return out;
}

// ---------- finding what an example leaves out ----------
// The top-level declarations of a piece of Cluub, each with its text.
export function declsOf(code, from) {
  const out = [];
  let cur = null;
  for (const line of code.split('\n')) {
    const h = line.match(DECL);
    if (h) out.push(cur = { kind: h[1], name: h[2].replace(/^"|"$/g, ''), lines: [line], from });
    else if (/^\S/.test(line)) cur = null; // a comment between declarations
    else cur?.lines.push(line);
  }
  return out.map((d) => ({ ...d, code: `${d.lines.join('\n').trimEnd()}\n` }));
}

// The code without comments and text, but with the {expressions} inside text.
function withoutText(code) {
  let out = '';
  for (let i = 0; i < code.length;) {
    if (code[i] === '#') { while (i < code.length && code[i] !== '\n') i++; continue; }
    if (code[i] !== '"') { out += code[i++]; continue; }
    const q = code.startsWith('"""', i) ? '"""' : '"';
    i += q.length;
    let depth = 0;
    while (i < code.length && (depth || !code.startsWith(q, i))) {
      if (code[i] === '\\') { i += 2; continue; }
      if (code[i] === '{') depth++;
      if (depth) out += code[i];
      if (code[i] === '}') depth--;
      i++;
    }
    out += ' ';
    i += q.length;
  }
  return out;
}
const namesIn = (code) => [...new Set([...(withoutText(code).match(/\b[A-Z]\w*\b/g) || []), ...[...code.matchAll(/\btheme "(\w+)"/g)].map((m) => m[1])])];

// The addresses of pages and apis that a declaration uses as text: `go to "/login"`, `request "POST" "/api/todos"`.
const addressesIn = (code) => [...code.matchAll(/"(\/[^"\s?#]*)/g)].map((m) => m[1].replace(/\{[^}]*\}/g, '1'));
const addressOf = (d) => d.lines[0].match(/^(?:page|api) \w+ at "([^"]*)"/)?.[1];
const answers = (d, to) => { const at = addressOf(d); if (!at) return false; const re = at.replace(/\{\w+\}/g, '[^/]+').replace(/\/$/, ''); return new RegExp(d.kind === 'api' ? `^${re}(/|$)` : `^${re || '/'}$`).test(to); };

let library = null;
export const readLibrary = () => (library ||= declsOf(fs.readFileSync(path.join(HERE, 'library.clb'), 'utf8'), { place: 'library' }));

// Where a declaration may be found, seen from block `n` of a page: nearest first.
function places(ctx, n, from) {
  if (from === 'library') return [...ctx.decls.filter((d) => d.from.n === n), ...ctx.setup, ...readLibrary()];
  const own = ctx.decls.filter((d) => d.from.n === n), before = ctx.decls.filter((d) => d.from.n < n).reverse(), after = ctx.decls.filter((d) => d.from.n > n);
  return [...own, ...ctx.setup, ...before, ...after, ...ctx.around, ...readLibrary()];
}

// `start` plus every declaration it needs, directly or not. `extra`: more names to add.
// A page may have the name of a store or a model (`page Orders`, `store Orders`). An api or a service never means the
// page; when the program needs both, the hidden one gets another name.
const isUI = (kind) => ['page', 'component', 'layout'].includes(kind);
const wants = (d, name) => (d.kind === 'test' ? !new RegExp(`\\b${name}\\s*[.(]`).test(d.code) : isUI(d.kind) ? null : false); // true: the page; null: either
function complete(start, ctx, n, extra = [], from = '') {
  const have = new Map(start.filter((d) => d.kind !== 'test').map((d) => [d.name, d])), out = [...start], added = [], renamed = new Map();
  const need = (name, by, at) => {
    const ui = by ? wants(by, name) : null, fits = (d) => ui === null || isUI(d.kind) === ui, there = have.get(name);
    if (there && (fits(there) || (by.kind === 'test' && ui))) return;
    if (there && renamed.has(name)) { rename(by, name); return; }
    const d = places(ctx, at, from).find((x) => x.name === name && x.kind !== 'test' && fits(x));
    if (!d) return;
    const copy = { ...d };
    if (there) {
      renamed.set(name, `Saved${name}`);
      copy.name = `Saved${name}`;
      copy.code = d.code.replace(new RegExp(`^(\\w+ )${name}\\b`), `$1${copy.name}`);
      copy.lines = copy.code.split('\n');
      rename(by, name);
    }
    have.set(copy.name, copy); out.push(copy); added.push(copy);
  };
  const rename = (d, name) => { if (!start.includes(d)) d.code = d.code.replace(new RegExp(`\\b${name}\\b(?!\\w* at )`, 'g'), renamed.get(name)); };
  for (const name of extra) need(name, null, n);
  for (let i = 0; i < out.length; i++) for (const name of namesIn(out[i].code)) if (name !== out[i].name) need(name, out[i], out[i].from.n ?? n);
  // Pages and apis that are only named by their address. Pages come from the docs' own examples, not from the library.
  const needsPages = start.some((d) => d.kind === 'page' || d.kind === 'test'); // else the example gets a page of its own
  const near = places(ctx, n, from).filter((d) => addressOf(d) && (d.kind === 'api' || needsPages));
  for (let i = 0; i < out.length; i++) for (const to of ['page', 'test', 'layout', 'component'].includes(out[i].kind) ? addressesIn(out[i].code) : []) {
    if (out.some((d) => answers(d, to))) continue;
    const d = near.find((x) => answers(x, to) && (out[i].kind === 'test' || x.from.place !== 'library'));
    if (d && !have.has(d.name)) { need(d.name, null, d.from.n ?? n); for (let k = i + 1; k < out.length; k++) for (const name of namesIn(out[k].code)) if (name !== out[k].name) need(name, out[k], out[k].from.n ?? n); }
  }
  return { decls: out, added };
}

// ---------- fragments ----------
const indent = (code, by) => code.trimEnd().split('\n').map((l) => (l ? ' '.repeat(by) + l : l)).join('\n');
const VIEW = /^(button|row|card|heading|subheading|text|input|upload|link|grid|list|table|image)\b/;

// A complete declaration around a fragment. Values that a run of statements makes are what it answers with.
export function wrapFragment(code) {
  if (DECL.test(code.replace(/^(#.*\n|\n)+/, ''))) return null;
  const deps = [...new Set(code.match(/\b[A-Z]\w*(?=\.)/g))];
  const uses = deps.length ? `  uses ${deps.join(', ')}\n\n` : '';
  if (/^action\b/.test(code)) return `service Example\n${uses}${indent(code, 2)}\n`;
  if (VIEW.test(code)) return `page Example at "/"\n  state draft = ""\n  state results = []\n\n  view\n${indent(code, 4)}\n`;
  const made = [...code.matchAll(/^let (\w+) = (?!\([^)]*\) =>|\w+ =>)/gm)].map((m) => m[1]);
  const answer = /^\s*return\b/m.test(code) || !made.length ? '' : `    return {${[...new Set(made)].map((x) => `${x}: ${x}`).join(', ')}}\n`;
  return `service Example\n${uses}  action example() -> any\n${indent(code, 4)}\n${answer}`;
}

// ---------- what is not real in the browser ----------
const DATABASES = { sqlite: 'SQLite', postgres: 'PostgreSQL', mysql: 'MySQL', mongo: 'MongoDB' };
const PROVIDERS = { google: 'Google', github: 'GitHub', microsoft: 'Microsoft', okta: 'Okta', saml: 'company (SAML)' };
export function simulatedParts(code) {
  const out = [];
  if (/\b(ask|stream) ai\b/.test(code)) out.push('AI replies are simulated');
  if (/^client \w+ at /m.test(code)) out.push('the outside API is simulated');
  if (/\bimport \w+ from npm /.test(code)) out.push('npm packages are stand-ins');
  const engines = [...new Set([...code.matchAll(/\bsaved in (\w+|")/g)].map((m) => DATABASES[m[1]] || 'a file'))];
  if (engines.length) out.push(`data is kept in memory, not in ${engines.join(' or ')}`);
  if (/^\s+send email to /m.test(code)) out.push('emails are shown, not sent');
  for (const p of new Set([...code.matchAll(/^\s+oauth (\w+)/gm)].map((m) => m[1]))) out.push(`${PROVIDERS[p] || p} sign-in is simulated`);
  if (/^\s+every "/m.test(code)) out.push('schedules run when you press a button');
  if (/^\s+(upload \w+|aikey\b)/m.test(code)) out.push(/^\s+aikey\b/m.test(code) ? 'a key you type is only kept in this window: use a made-up one' : 'files stay in your browser');
  return out;
}

// ---------- one demo ----------
const errorsOf = (r) => r.diagnostics.filter((d) => d.severity === 'error');
const rolesIn = (code) => [...new Set([...code.matchAll(/\brole(?: is(?: not)?|:)? "(\w+)"/g)].map((m) => m[1]).concat([...code.matchAll(/\bfor role \[([^\]]*)\]/g)].flatMap((m) => m[1].match(/\w+/g) || [])))].filter((r) => r !== 'user' && r !== 'assistant');

export function demoOf(block, ctx) {
  const marker = block.marker, o = marker?.options || {};
  if (marker?.kind === 'no-demo') return { ...base(block), mode: 'none', reason: marker.reason };
  const hidden = marker?.code || '';

  // An example of an error: the program, and what the compiler says about it.
  if (o.error) {
    const code = hidden || block.code;
    const file = o.file || '', r = compileDemo(compile, { file }, code);
    const got = [...new Set(errorsOf(r).map((d) => d.code))].sort().join(',');
    if (got !== o.error) throw new Error(`${where(block)}: should report ${o.error}, but reports ${got || 'no error'}`);
    // A block that shows the message (instead of the program) shows the one the compiler gives.
    const missing = !hidden ? null : errorsOf(r).filter((d) => !block.code.replace(/\s+/g, ' ').includes(d.message.replace(/\s+/g, ' ')));
    if (missing?.length) throw new Error(`${where(block)}: the compiler's message has changed. It now says:\n${missing.map((d) => `  ${d.code} ${d.message}`).join('\n')}`);
    return { ...base(block), mode: 'error', code, file, codes: got, simulated: [], note: o.note || '' };
  }

  const from = { n: block.n };
  let start;
  if (hidden.includes('{{example}}')) start = declsOf(hidden.replace(/^( *)\{\{example\}\}$/m, (_, by) => indent(block.code, by.length)), from);
  else start = [...declsOf(hidden, from), ...(block.lang === 'cluub' ? declsOf(wrapFragment(block.code) || block.code, from) : [])];
  const { decls } = complete(start, ctx, block.n, o.with?.split(',') || [], o.from);
  const own = new Set(start);
  const isTest = (d) => d.kind === 'test';
  const tests = start.filter(isTest);

  // The page the window opens: a page of the marker or the example, else one made for it.
  const pages = start.filter((d) => d.kind === 'page').concat(o.with ? decls.filter((d) => d.kind === 'page' && !own.has(d)) : []);
  const program = decls.filter((d) => !isTest(d));
  const text = (l) => l.map((d) => d.code).join('\n');
  let code = text(program), made = '';
  if (!pages.length && !(tests.length && o.show !== 'try' && start.every(isTest))) {
    const r = compile({ 'main.clb': code });
    if (!r.ok) throw broken(block, r);
    made = explore(r.decls, { shown: start.filter((d) => !isTest(d)).map((d) => d.name), fragment: !DECL.test(block.code), old: o.old ? JSON.parse(o.old) : null });
    code = `${code}\n${made}`;
  }
  const hasPage = pages.length > 0 || !!made;
  // The hidden parts say so when the program is opened in the playground.
  const shown = start.filter((d) => block.code.includes(d.lines[0]));
  const rest = decls.filter((d) => !shown.includes(d) && !isTest(d));
  const source = [text(shown), rest.length || made ? `# ---- Added by the docs, so that the example runs on its own ----\n\n${text(rest)}` : '', made].filter(Boolean).join('\n');

  const testCode = tests.length ? `${text(program)}\n${text(tests)}` : '';
  for (const c of [code, testCode, source]) if (c) { const r = compile({ 'main.clb': c }); if (!r.ok) throw broken(block, r); }

  const first = pages[0]?.lines[0].match(/ at "([^"]*)"/)?.[1] || '/';
  const open = o.open || first.replace(/\{\w+\}/g, '1');
  const guard = pages[0]?.lines[0].match(/ for (?:role "(\w+)"|(signed in))/);
  const auth = /\bfor signed in\b|\bfor role\b|\buser\.(id|role)\b|\buser is\b|^\s+sign in \S/m.test(withoutText(code)) || /^\s+allow \w+/m.test(code);
  // Two sample items for each store the example leaves empty, so that lists have something to show.
  const all = hasPage ? compile({ 'main.clb': code }).decls : [], models = Object.fromEntries(all.filter((d) => d.kind === 'Model').map((d) => [d.name, d]));
  const items = Object.fromEntries(all.filter((d) => d.kind === 'Store' && models[d.holds]).map((d) => [d.name, [0, 1].map((i) => sampleItem(models[d.holds], models, i))]));
  const emptyState = pages.length && /\bif \w+(\.\w+)? is empty\b|\.total is 0\b|\bCategor|Samples\(/.test(text(pages));
  // An example of a store has a form to add the first sample item, so its table starts with the second.
  if (made && start.some((d) => d.kind === 'store') && !start.some((d) => ['service', 'api', 'component', 'layout'].includes(d.kind))) for (const l of Object.values(items)) l.shift();
  return {
    ...base(block), mode: hasPage ? 'app' : 'tests', tests: tests.length, open, source,
    code: hasPage ? code : testCode, testCode: hasPage ? testCode : '',
    generated: !!made, auth: auth ? { roles: rolesIn(code), as: o.as || (guard ? guard[1] || 'user' : made && /^\s+allow \w+/m.test(code) ? rolesIn(code)[0] || 'user' : 'nobody') } : null,
    items: (o.samples ? o.samples === 'yes' : !!made || /\{\w+\}/.test(first) || !emptyState) ? items
      : Object.fromEntries(Object.entries(items).filter(([, [first]]) => first && 'role' in first)), // whoever is signed in has an account
    old: o.old ? JSON.parse(o.old) : null,
    simulated: simulatedParts(`${code}\n${testCode}`), note: o.note || '',
  };
}
const where = (b) => `docs/${b.page}:${b.line}`;
const base = (b) => ({ page: b.page, n: b.n, line: b.line });
const broken = (b, r) => new Error(`${where(b)}: the demo of this example does not compile:\n${errorsOf(r).slice(0, 5).map((d) => `  ${d.code} ${d.message}\n    ${(Object.values(r.sources)[0].split('\n')[d.line - 1] || '').trim()}`).join('\n')}\n  Add what is missing in a demo marker (see "Live examples" in docs/contributing.md).`);

// Every demo of a page, in order. onError(error, block): instead of throwing at the first problem.
export function planPage(page, dir = DOCS, onError = (e) => { throw e; }) {
  const read = readPage(page, dir);
  const decls = read.blocks.filter((b) => b.lang === 'cluub' && !b.marker?.options?.error).flatMap((b) => declsOf(b.code, { n: b.n }));
  // The tutorial builds one app over its chapters: the latest version up to this one, then the later chapters.
  let around = [];
  if (page.startsWith('tutorial/')) {
    const others = pagesOf(dir).filter((p) => p.startsWith('tutorial/') && p !== page);
    const of = (p) => readPage(p, dir).blocks.flatMap((b) => declsOf(b.code, { chapter: p }));
    around = [...others.filter((p) => p < page).reverse().flatMap((p) => of(p).reverse()), ...others.filter((p) => p > page).flatMap(of)];
  }
  const ctx = { decls, setup: declsOf(read.setup, { place: 'setup' }), around };
  const demos = [];
  for (const b of read.blocks) { try { demos.push(demoOf(b, ctx)); } catch (e) { onError(e, b); demos.push({ ...base(b), mode: 'none', reason: 'broken' }); } }
  return { page, css: read.css, unused: read.unused, demos };
}
