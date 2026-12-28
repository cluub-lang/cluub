// Formatter: rewrites a .clb file in the one canonical style. Browser-safe.
// It only changes whitespace between tokens and blank lines; text ("..." and """...""") and
// comments are kept byte for byte. Spaces inside a line never change what the code means
// (the lexer drops them), and the result is lexed again and compared token by token, so
// formatting can never change meaning. A file that does not lex or parse is never formatted.
import { lex } from './lexer.js';
import { parse, DECL_KEYWORDS, PROP_KEYS } from './parser.js';
import { CluubError } from './diagnostics.js';

const OPEN = ['(', '[', '{'];
const CLOSE = [')', ']', '}'];
const BINARY = ['=', '->', '=>', '<=', '>=', '<', '>', '+', '-', '*', '/', '%'];
const TWO = ['->', '=>', '<=', '>=', '==', '!=', '&&', '||'];
// After these words a `-` starts a negative number (`return -1`, `min -5`), not a subtraction.
const UNARY_AFTER = new Set(['return', 'is', 'not', 'and', 'or', 'min', 'max', 'if', 'while', 'then', 'else', 'in', 'at', 'with',
  'of', 'to', 'by', 'require', 'expect', 'plus', 'minus', 'times', 'divided', 'than', 'least', 'most', 'equals', 'has', 'log', 'fail', 'let']);
// Before `(`, `[` or `{` these words always take a space: `if (a or b)`, `in [1, 2]`, `with {total: 1}`.
// After any other name, `(` and `[` keep whether they had a space: `Orders.get(id)`, `button "Go", options [1]`.
const SPACED_WORDS = new Set(['if', 'while', 'not', 'and', 'or', 'in', 'return', 'is', 'with', 'require', 'expect', 'then', 'else', 'of', 'to', 'by', 'has', 'equals', 'than']);

// Checks that a file lexes and parses; throws a CluubError (with every problem in `.diagnostics`) if not.
function assertParses(src, file) {
  let prog;
  try { prog = parse(src, file); } catch (e) {
    if (e instanceof CluubError) { e.diagnostics = [e.diag]; }
    throw e;
  }
  if (prog.errors.length) {
    const err = new CluubError(prog.errors[0]);
    err.diagnostics = prog.errors;
    throw err;
  }
}

// What the lexer sees, minus positions: two sources with the same signature mean the same thing.
function signature(src, file) {
  const toks = lex(src, file).map((t) => `${t.type}:${JSON.stringify(t.value?.map ? t.value.map((p) => p.text ?? `{${p.expr}}`) : t.value)}`);
  return toks.join('\n');
}

// Splits a source into rows (one physical line each, except that a """text block""" keeps
// its lines inside the row that opened it) of { kind: 'blank' | 'comment' | 'code', ... }.
function scan(src) {
  const rows = [];
  let i = 0, depth = 0;
  const n = src.length;
  while (i <= n) {
    // ---- start of a physical line ----
    let j = i;
    while (j < n && (src[j] === ' ' || src[j] === '\t')) j++;
    const lead = src.slice(i, j);
    if (j >= n || src[j] === '\n') { rows.push({ kind: 'blank' }); i = j + 1; if (j >= n) break; continue; }
    const cont = depth > 0;
    if (src[j] === '#') {
      let e = j; while (e < n && src[e] !== '\n') e++;
      rows.push({ kind: 'comment', text: (cont ? lead.replace(/\t/g, '  ') : lead) + src.slice(j, e).trimEnd(), indent: lead.length, cont });
      i = e + 1; if (e >= n) break; continue;
    }
    // ---- tokens up to the end of the line ----
    const row = { kind: 'code', lead: cont ? lead.replace(/\t/g, '  ') : lead, cont, depth0: !cont, toks: [], comment: null };
    let k = j, space = false, lineStart = i;
    while (k < n && src[k] !== '\n') {
      const ch = src[k];
      if (ch === ' ' || ch === '\t' || ch === '\r') { space = true; k++; continue; }
      if (ch === '#') {
        let e = k; while (e < n && src[e] !== '\n') e++;
        // Where the comment started, counted from the start of its physical line.
        let gap = 0; for (let b = k - 1; b >= lineStart && (src[b] === ' ' || src[b] === '\t'); b--) gap++;
        row.comment = { text: src.slice(k, e).trimEnd(), col: k - lineStart, gap };
        k = e; break;
      }
      let tok;
      if (ch === '"') {
        const triple = src.startsWith('"""', k);
        let e = k + (triple ? 3 : 1);
        while (e < n) {
          if (triple ? src.startsWith('"""', e) : src[e] === '"') break;
          if (src[e] === '\\' && e + 1 < n) { if (src[e + 1] === '\n' && !triple) break; e += 2; continue; }
          if (src[e] === '\n') { if (!triple) break; lineStart = e + 1; }
          e++;
        }
        e += triple ? 3 : 1;
        tok = { type: 'string', text: src.slice(k, e) };
        k = e;
      } else if (/[0-9]/.test(ch)) {
        let e = k; while (e < n && /[0-9_]/.test(src[e])) e++;
        if (src[e] === '.' && /[0-9]/.test(src[e + 1] || '')) { e++; while (e < n && /[0-9_]/.test(src[e])) e++; }
        tok = { type: 'number', text: src.slice(k, e) }; k = e;
      } else if (/[A-Za-z_]/.test(ch)) {
        let e = k; while (e < n && /[A-Za-z0-9_]/.test(src[e])) e++;
        tok = { type: 'name', text: src.slice(k, e) }; k = e;
      } else {
        const two = src.slice(k, k + 2);
        const text = TWO.includes(two) ? two : ch;
        tok = { type: 'op', text };
        if (OPEN.includes(text)) depth++;
        if (CLOSE.includes(text)) depth = Math.max(0, depth - 1);
        k += text.length;
      }
      tok.space = space; space = false;
      row.toks.push(tok);
    }
    row.endDepth = depth;
    rows.push(row);
    i = k + 1;
    if (k >= n) break;
  }
  return rows;
}

const closesValue = (t) => t && (t.type !== 'op' || CLOSE.includes(t.text) || t.text === '?');

function spaceBefore(prev, tok) {
  if (!prev) return '';
  if (tok.type === 'op') {
    const v = tok.text;
    if (CLOSE.includes(v) || v === ',' || v === ':' || v === '.' || v === '?') return '';
    if (prev.type === 'op' && (OPEN.includes(prev.text) || prev.text === '.' || prev.unary)) return '';
    if (OPEN.includes(v)) {
      if (prev.type === 'name') return SPACED_WORDS.has(prev.text) && !prev.member ? ' ' : tok.space ? ' ' : '';
      if (prev.type === 'op' && (CLOSE.includes(prev.text))) return tok.space ? ' ' : '';
      if (prev.type === 'string' || prev.type === 'number') return tok.space ? ' ' : '';
      return ' ';
    }
    return ' ';
  }
  if (prev.type === 'op' && (OPEN.includes(prev.text) || prev.text === '.' || prev.unary)) return '';
  return ' ';
}

function renderCode(row) {
  let out = '';
  let prev = null;
  for (const [i, tok] of row.toks.entries()) {
    // `text max - 1` subtracts from a state called max, `max -1` is the property max: only the spaces tell them apart.
    // The same goes for every property word right after the element: `text label -1`, `text to - 1`.
    const byspace = ['min', 'max'].includes(prev?.text) || (i === 2 && PROP_KEYS.includes(prev?.text));
    const word = prev?.type === 'name' && (byspace ? !!tok.space && !row.toks[i + 1]?.space : UNARY_AFTER.has(prev.text));
    if (tok.type === 'op' && tok.text === '-' && (!closesValue(prev) || word)) tok.unary = true;
    if (prev?.type === 'op' && prev.text === '.') tok.member = true;
    out += spaceBefore(prev, tok) + tok.text;
    prev = tok;
  }
  if (row.comment) {
    const lastLine = out.slice(out.lastIndexOf('\n') + 1);
    const width = (out.includes('\n') ? 0 : row.lead.length) + lastLine.length;
    // Keep the comment's column when there is room (aligned comments stay aligned), else keep a gap of 1 or 2.
    const pad = row.comment.col > width ? row.comment.col - width : Math.min(Math.max(row.comment.gap, 1), 2);
    out += ' '.repeat(pad) + row.comment.text;
  }
  return row.lead + out;
}

const isDecl = (row) => row.kind === 'code' && row.depth0 && row.lead === '' && row.toks[0]?.type === 'name' && DECL_KEYWORDS.includes(row.toks[0].text);
const isTopComment = (row) => row.kind === 'comment' && !row.cont && row.indent === 0;

export function format(src, file = 'main.clb') {
  // Line endings as the lexer reads them: \r\n and a lone \r both end a line.
  src = String(src).replace(/\r\n?/g, '\n').replace(/^\uFEFF/, '');
  assertParses(src, file);
  const rows = scan(src);
  // Blank lines: none at the start or end, never two in a row, and one before every top-level
  // declaration that follows a declaration with a body (comments right above a declaration stay with it).
  const out = [];
  let inBody = false; // the previous declaration has indented lines
  for (let r = 0; r < rows.length; r++) {
    const row = rows[r];
    if (row.kind === 'blank') { if (out.length && out[out.length - 1] !== '') out.push(''); continue; }
    let startsDecl = isDecl(row);
    if (isTopComment(row)) {
      // A comment block directly above a declaration belongs to it.
      let k = r; while (k < rows.length && isTopComment(rows[k])) k++;
      startsDecl = k < rows.length && isDecl(rows[k]) && rows.slice(r, k).every(isTopComment);
      if (startsDecl && r > 0 && isTopComment(rows[r - 1])) startsDecl = false;
    }
    if (startsDecl && inBody && out.length && out[out.length - 1] !== '') out.push('');
    if (startsDecl) inBody = false;
    if (isDecl(row)) inBody = false;
    else if (row.kind === 'code' && (row.lead !== '' || row.cont)) inBody = true;
    else if (row.kind === 'comment' && row.indent > 0) inBody = true;
    out.push(row.kind === 'comment' ? row.text : renderCode(row));
  }
  while (out.length && out[out.length - 1] === '') out.pop();
  const result = out.length ? out.join('\n') + '\n' : '';
  // Safety net: the formatted file must lex to exactly the same tokens and keep every comment.
  const comments = (s) => scan(s).flatMap((row) => (row.kind === 'comment' ? [row.text.trim()] : row.comment ? [row.comment.text] : []));
  if (signature(result, file) !== signature(src, file) || JSON.stringify(comments(result)) !== JSON.stringify(comments(src)))
    throw new Error(`Formatting ${file} would change its meaning, so it was left as it is. Please report this as a Cluub bug.`);
  return result;
}
