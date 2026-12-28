// Automatic fixes for diagnostics (`cluub fix`, `cluub dev --fix`). Browser-safe.
// Only fixes whose result is certain are made: a symbol operator becomes its word, tabs become
// spaces, a misspelling with exactly one "Did you mean" suggestion is corrected, a missing
// `uses` line is added, a badly cased name is renamed everywhere, a declaration in the wrong
// folder is moved. After every fix the project is compiled again, and a fix is kept only when
// it lowers the number of errors (or, with no error change, the number of warnings).
import { compile } from './index.js';
import { parse, DECL_KEYWORDS } from './parser.js';
import { lex } from './lexer.js';
import { CluubError } from './diagnostics.js';
import { LAYERS, BUILTINS, BUILTIN_TYPES } from './checker.js';

const WORDS = { '==': 'is', '!=': 'is not', '&&': 'and', '||': 'or', '!': 'not' };
const MAX_FIXES = 200;
const IDENT = /^[A-Za-z_][A-Za-z0-9_]*$/;

const lineStarts = (src) => { const s = [0]; for (let i = 0; i < src.length; i++) if (src[i] === '\n') s.push(i + 1); return s; };
const offsetOf = (src, line, col) => { const s = lineStarts(src); return line >= 1 && line <= s.length ? s[line - 1] + (col - 1) + (line === 1 && src[0] === '\uFEFF' ? 1 : 0) : -1; };
const lineText = (src, line) => src.split('\n')[line - 1] ?? '';
const splice = (src, at, len, text) => src.slice(0, at) + text + src.slice(at + len);
const wordAt = (src, at, word) => src.startsWith(word, at) && !/[A-Za-z0-9_]/.test(src[at - 1] || '') && !/[A-Za-z0-9_]/.test(src[at + word.length] || '');

// ---------- lexer-level fixes: tabs (E001) and symbol operators (E006) ----------
function lexFixes(file, src, applied) {
  for (let guard = 0; guard < 20000; guard++) {
    let err = null;
    // Problems inside `{expressions}` in text are collected by the parser instead of thrown.
    try { err = parse(src, file).errors.find((d) => ['E001', 'E006'].includes(d.code)) || null; } catch (e) { if (e instanceof CluubError) err = e.diag; else throw e; }
    if (!err || !['E001', 'E006'].includes(err.code)) return src;
    if (err.code === 'E001') {
      // Only the reported line: tabs inside a """text block""" are text, not indentation.
      const lines = src.split('\n');
      const l = lines[err.line - 1] ?? '';
      const lead = l.match(/^[ \t]*/)[0];
      if (!lead.includes('\t')) return src;
      lines[err.line - 1] = lead.replace(/\t/g, '  ') + l.slice(lead.length);
      src = lines.join('\n');
      const prev = applied[applied.length - 1];
      if (prev?.file === file && prev.code === 'E001') { prev.count++; prev.title = `tabs → 2 spaces (${prev.count} lines)`; } else applied.push({ file, line: err.line, code: 'E001', title: 'tabs → 2 spaces (1 line)', count: 1 });
      continue;
    }
    const at = offsetOf(src, err.line, err.col);
    const sym = Object.keys(WORDS).find((k) => k.length === (err.length || 1) && src.startsWith(k, at));
    if (at < 0 || !sym) return src;
    const before = at > 0 && !/[\s([{]/.test(src[at - 1]) ? ' ' : '';
    const after = /[\s)\]}]/.test(src[at + sym.length] || '\n') ? '' : ' ';
    src = splice(src, at, sym.length, before + WORDS[sym] + after);
    applied.push({ file, line: err.line, code: 'E006', title: `\`${sym}\` → \`${WORDS[sym]}\`` });
  }
  return src;
}

// ---------- renaming a name everywhere (E102, E103) ----------
// Every place the name appears as code: plain tokens, `{expressions}` inside text, the
// store names in `when "Orders" changes` / `notify "Orders"`, and the field names in view lists
// such as `columns ["first_name", "age"]` and `series ["sales"]`. Returns null when unsure.
function occurrences(file, src, name) {
  const toks = lex(src, file);
  const found = [];
  const names = new Set();
  toks.forEach((t, i) => {
    if (t.type === 'name') { names.add(t.value); if (t.value === name) found.push(offsetOf(src, t.line, t.col)); }
    if (t.type !== 'string') return;
    const prev = toks[i - 1];
    if (t.value.length === 1 && t.value[0].text === name && prev?.type === 'name' && ['when', 'notify'].includes(prev.value)) found.push(offsetOf(src, t.line, t.col) + 1);
    if (t.value.length === 1 && t.value[0].text === name && inFieldList(toks, i)) found.push(offsetOf(src, t.line, t.col) + 1);
    inside(t);
  });
  // The expressions in a text, and in the texts inside those: `"{rows.map(r => "{r.total}")}"`.
  function inside(t) {
    for (const p of t.value) {
      if (p.expr === undefined) continue;
      for (const s of lex(p.expr, file, { line: p.line, col: p.col, inline: true })) {
        if (s.type === 'string') inside(s);
        if (s.type !== 'name') continue;
        names.add(s.value);
        if (s.value === name) found.push(offsetOf(src, s.line, s.col));
      }
    }
  }
  return { found, names };
}

// Whether the string token at i is an item of `columns [...]` or `series [...]` (names of fields).
function inFieldList(toks, i) {
  let j = i - 1;
  while (j >= 0 && (toks[j].type === 'string' || (toks[j].type === 'op' && toks[j].value === ',') || toks[j].type === 'newline')) j--;
  return j > 0 && toks[j].type === 'op' && toks[j].value === '[' && toks[j - 1].type === 'name' && ['columns', 'series'].includes(toks[j - 1].value);
}

// Exported for the language server (`cluub lsp` rename). Returns null when the rename is unsafe.
export function rename(files, from, to) {
  if (!IDENT.test(to) || DECL_KEYWORDS.includes(to) || BUILTINS[to] || BUILTIN_TYPES.includes(to)) return null;
  const out = {};
  let count = 0;
  for (const [file, src] of Object.entries(files)) {
    let occ;
    try { occ = occurrences(file, src, from); } catch { if (src.includes(from)) return null; out[file] = src; continue; }
    if (occ.names.has(to)) return null; // the new name is taken: renaming would merge two things
    if (occ.found.some((at) => at < 0 || !wordAt(src, at, from))) return null;
    let next = src;
    for (const at of [...new Set(occ.found)].sort((a, b) => b - a)) next = splice(next, at, from.length, to);
    count += new Set(occ.found).size;
    out[file] = next;
  }
  return count ? { files: out, count } : null;
}

// ---------- candidate fixes from the compiler's diagnostics ----------
function candidates(res, files) {
  const list = [];
  for (const d of res.diagnostics) {
    const src = files[d.file];
    if (src === undefined || !d.line) continue;
    // A misspelling with exactly one suggestion.
    const sug = (d.hint || '').match(/^Did you mean [`"]([^`"]+)[`"]\?$/);
    const bad = (d.message.match(/[`"]([A-Za-z_][A-Za-z0-9_]*)[`"]/) || [])[1];
    if (sug && bad && IDENT.test(sug[1]) && bad !== sug[1]) {
      const good = sug[1];
      list.push({
        key: `${d.file}:${d.line}:${d.code}:${bad}>${good}`, code: d.code, file: d.file, line: d.line, title: `"${bad}" → "${good}"`,
        apply: (fs) => {
          const text = fs[d.file];
          const start = offsetOf(text, d.line, 1);
          const line = d.line === 1 ? lineText(text, 1).replace(/^\uFEFF/, '') : lineText(text, d.line); // offsetOf skips the mark too
          const hits = [...line.matchAll(new RegExp(`(?<![A-Za-z0-9_])${bad}(?![A-Za-z0-9_])`, 'g'))].map((m) => m.index);
          const col = (d.col || 1) - 1;
          const at = hits.includes(col) ? col : hits.find((h) => h >= col) ?? (hits.length === 1 ? hits[0] : null);
          if (at === null || at === undefined) return null;
          return { files: { ...fs, [d.file]: splice(text, start + at, bad.length, good) } };
        },
      });
      continue;
    }
    // A dependency used without `uses` (only when the layer rules allow it).
    const dep = d.code === 'E106' && d.message.match(/^(\w+) uses (\w+) (?:as an AI tool )?but doesn't declare it\./);
    if (dep) {
      const [, ownerName, n] = dep;
      const owner = res.decls.find((x) => x.name === ownerName && x.file === d.file && x.kind !== 'Test');
      const target = res.decls.find((x) => x.name === n && x.kind !== 'Test');
      if (!owner || !target || !(LAYERS[owner.kind] || []).includes(target.kind)) continue;
      list.push({
        key: `E106:${ownerName}:${n}`, code: 'E106', file: d.file, line: d.line, title: `added \`uses ${n}\` to ${ownerName}`,
        apply: (fs) => {
          const text = fs[d.file];
          const lines = text.split('\n');
          if (owner.uses?.length) {
            const ln = owner.uses[owner.uses.length - 1].line - 1;
            const m = lines[ln].match(/^(.*?)(\s*#.*)?$/);
            if (!/^\s*uses\b/.test(m[1])) return null;
            lines[ln] = `${m[1].trimEnd()}, ${n}${m[2] || ''}`;
          } else {
            let at = owner.line; // the line after the header (0-based index of the next line)
            const indent = (lines.slice(at).find((l) => l.trim() && !l.trim().startsWith('#')) || '').match(/^ */)[0] || '  ';
            if (indent.length <= (lines[owner.line - 1].match(/^ */)[0].length)) return null;
            if (/^\s*about\b/.test(lines[at] || '')) at++;
            lines.splice(at, 0, `${indent}uses ${n}`);
          }
          return { files: { ...fs, [d.file]: lines.join('\n') } };
        },
      });
      continue;
    }
    // Badly cased names: rename every reference in the project.
    const ren = ['E102', 'E103'].includes(d.code) && (d.hint || '').match(/^Rename it to "(\w+)"\.$/);
    const old = (d.message.match(/"(\w+)" should be/) || [])[1];
    if (ren && old) {
      list.push({
        key: `rename:${old}>${ren[1]}`, code: d.code, file: d.file, line: d.line, title: `renamed "${old}" to "${ren[1]}"`,
        apply: (fs) => { const r = rename(fs, old, ren[1]); return r && { files: r.files, note: ` (${r.count} place${r.count === 1 ? '' : 's'})` }; },
      });
      continue;
    }
    // A declaration in the wrong folder: move its file when it holds only that declaration.
    const mv = d.code === 'E301' && (d.hint || '').match(/^Move it to (\S+?\.clb)\./);
    if (mv) {
      const to = mv[1];
      const inFile = res.decls.filter((x) => x.file === d.file);
      if (inFile.length !== 1 || files[to] !== undefined || to.includes('..')) continue;
      list.push({
        key: `move:${d.file}>${to}`, code: 'E301', file: d.file, line: d.line, title: `moved to ${to}`,
        apply: (fs) => { const next = { ...fs }; next[to] = next[d.file]; delete next[d.file]; return { files: next, move: { from: d.file, to } }; },
      });
    }
  }
  return list;
}

const counts = (res) => ({ errors: res.diagnostics.filter((d) => d.severity === 'error').length, warnings: res.diagnostics.filter((d) => d.severity === 'warning').length });
const better = (a, b) => a.errors < b.errors || (a.errors === b.errors && a.warnings < b.warnings);

// files: { path: text }. Returns the changed files (with their new text), the fixes made and
// the files that moved. `opts` is passed to `compile` (use { enforceFolders: true } for a project).
export function fix(files, opts = {}) {
  const crlf = new Set();
  let cur = {};
  for (const [f, s] of Object.entries(files)) { if (s.includes('\r\n')) crlf.add(f); cur[f] = s.replace(/\r\n/g, '\n'); }
  const applied = [];
  const moves = [];
  for (const f of Object.keys(cur)) cur[f] = lexFixes(f, cur[f], applied);

  let res = compile(cur, opts);
  let score = counts(res);
  const rejected = new Set();
  for (let n = 0; n < MAX_FIXES && score.errors + score.warnings > 0; n++) {
    let accepted = false;
    for (const c of candidates(res, cur)) {
      if (rejected.has(c.key)) continue;
      let next = null;
      try { next = c.apply(cur); } catch { next = null; }
      if (!next) { rejected.add(c.key); continue; }
      const r2 = compile(next.files, opts);
      const s2 = counts(r2);
      if (!better(s2, score)) { rejected.add(c.key); continue; }
      cur = next.files; res = r2; score = s2;
      if (next.move) { moves.push(next.move); if (crlf.delete(next.move.from)) crlf.add(next.move.to); }
      applied.push({ file: c.file, line: c.line, code: c.code, title: c.title + (next.note || '') });
      accepted = true;
      break;
    }
    if (!accepted) break;
  }

  const moved = new Map(moves.map((m) => [m.to, m.from]));
  const out = {};
  for (const [f, s] of Object.entries(cur)) {
    const text = crlf.has(f) ? s.replace(/\n/g, '\r\n') : s;
    const original = files[moved.get(f) ?? f];
    if (text !== original || moved.has(f)) out[f] = text;
  }
  return { files: out, applied: applied.map(({ file, line, code, title }) => ({ file, line, code, title })), moves, diagnostics: res.diagnostics };
}

// Every single fix `fix` could make right now, each on its own, for an editor's quick fixes:
// [{ file, line, code, codes, title, files: { changed path: text }, move }]. Lexer fixes (tabs,
// symbol operators) are made for the whole file at once. Like `fix`, a fix is offered only when it
// lowers the number of errors (or, with no error change, of warnings).
export function quickFixes(files, opts = {}) {
  const cur = {};
  for (const [f, s] of Object.entries(files)) cur[f] = s.replace(/\r\n/g, '\n');
  const out = [];
  for (const f of Object.keys(cur)) {
    const applied = [];
    let next;
    try { next = lexFixes(f, cur[f], applied); } catch { continue; }
    if (next !== cur[f] && applied.length) out.push({ file: f, line: applied[0].line, code: applied[0].code, codes: [...new Set(applied.map((a) => a.code))], title: applied.length === 1 ? applied[0].title : `${applied.length} fixes in this file`, files: { [f]: next }, move: null });
  }
  const res = compile(cur, opts);
  const score = counts(res);
  const seen = new Set();
  for (const c of candidates(res, cur)) {
    if (seen.has(c.key)) continue;
    seen.add(c.key);
    let next = null;
    try { next = c.apply(cur); } catch { next = null; }
    if (!next || !better(counts(compile(next.files, opts)), score)) continue;
    const changed = {};
    for (const [f, s] of Object.entries(next.files)) if (s !== cur[f]) changed[f] = s;
    out.push({ file: c.file, line: c.line, code: c.code, codes: [c.code], title: c.title + (next.note || ''), files: changed, move: next.move || null });
  }
  return out;
}
