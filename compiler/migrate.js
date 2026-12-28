// Deprecations and `cluub migrate`. Pure and browser-safe.
//
// A deprecated form still compiles, with warning W109 that names its replacement. `cluub migrate` rewrites
// every deprecated form in a project to the current spelling. The policy (docs/reference/specification.md):
// a form is deprecated in one release, keeps working for at least one more minor release during 0.x (one
// major release from 1.0 on), and is only removed once `cluub migrate` can rewrite it.
//
// Each entry: { id, since, removal, message, hint, match(tokens, i) -> { at: token, length, replacement } | null }.
// `match` looks at the token stream from the lexer, so text inside "strings" and # comments is never touched.
import { lex } from './lexer.js';

// Cluub 0.1 has no deprecated forms yet: every spelling in the docs is current.
export const DEPRECATIONS = [];

// Every deprecated form in one file: [{ id, line, col, length, replacement, message, hint, since, removal }].
export function findDeprecations(src, file = 'main.clb', list = DEPRECATIONS) {
  if (!list.length) return [];
  let tokens;
  try { tokens = lex(src, file); } catch { return []; } // a file that doesn't lex gets its syntax error instead
  // Code inside "text {interpolation}" is code too: lex each part at its real position and look there as well.
  const inner = (toks) => toks.flatMap((t) => (t.type !== 'string' ? [] : t.value.filter((p) => p.expr !== undefined).flatMap((p) => {
    try { const sub = lex(p.expr, file, { line: p.line, col: p.col, inline: true }).filter((x) => x.type !== 'eof'); return [sub, ...inner(sub)]; }
    catch { return []; }
  })));
  const out = [];
  for (const sub of inner(tokens)) out.push(...findIn(sub, list, file));
  out.push(...findIn(tokens, list, file));
  return out;
}
function findIn(tokens, list, file) {
  const out = [];
  for (let i = 0; i < tokens.length; i++) {
    for (const d of list) {
      const m = d.match(tokens, i);
      if (!m) continue;
      out.push({ id: d.id, file, line: m.at.line, col: m.at.col, length: m.length ?? m.at.len, replacement: m.replacement,
        message: typeof d.message === 'function' ? d.message(m) : d.message, hint: d.hint, since: d.since, removal: d.removal });
    }
  }
  return out;
}

// Replaces each found form (line/col/length) in the source, from the end so earlier positions stay valid.
function apply(src, found) {
  const lines = src.split('\n');
  for (const f of [...found].sort((a, b) => b.line - a.line || b.col - a.col)) {
    const l = lines[f.line - 1];
    if (l === undefined) continue;
    const at = f.col - 1;
    lines[f.line - 1] = l.slice(0, at) + f.replacement + l.slice(at + f.length);
  }
  return lines.join('\n');
}

// files: { path: text }. Returns { files: { path: newText } (changed files only), applied: [found...] }.
// Repeats until nothing is left (one rewrite can reveal another), at most 5 rounds.
export function migrate(files, list = DEPRECATIONS) {
  const current = Object.fromEntries(Object.entries(files).map(([f, s]) => [f, String(s).replace(/^\uFEFF/, '')])), changed = {}, applied = [];
  for (let round = 0; round < 5; round++) {
    let any = false;
    for (const [file, src] of Object.entries(current)) {
      const found = findDeprecations(src, file, list);
      // Overlapping edits on the same line can't both apply: keep the first of each overlap, the rest next round.
      const keep = [];
      for (const f of found.sort((a, b) => a.line - b.line || a.col - b.col)) {
        const prev = keep[keep.length - 1];
        if (prev && prev.line === f.line && f.col < prev.col + prev.length) continue;
        keep.push(f);
      }
      if (!keep.length) continue;
      current[file] = changed[file] = apply(src, keep);
      applied.push(...keep);
      any = true;
    }
    if (!any) break;
  }
  return { files: changed, applied };
}
