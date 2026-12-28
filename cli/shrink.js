// Takes comments and indentation out of the browser runtime (`cluub build`). It reads the text as JavaScript, so
// strings, templates and regular expressions stay as they are. No names change: errors and dev tools stay readable.
// Made for Cluub's own files only: a regular expression right after `if (...)` would be read as a division.
const WORD = /[\w$]/;
// After one of these words a `/` starts a regular expression, not a division.
const BEFORE_REGEX = new Set(['return', 'typeof', 'case', 'in', 'of', 'delete', 'void', 'throw', 'new', 'instanceof', 'await', 'yield', 'else', 'do']);

export function shrinkJs(src) {
  let out = '', i = 0;
  const braces = []; // for each open `{`: is it a `${` of a template?
  const copy = (to) => { out += src.slice(i, to); i = to; };
  const template = () => { // from after the ` or } to after the closing ` or the next ${
    let j = i;
    while (j < src.length) {
      if (src[j] === '\\') j += 2;
      else if (src[j] === '`') { copy(j + 1); return; }
      else if (src[j] === '$' && src[j + 1] === '{') { copy(j + 2); braces.push(true); return; }
      else j++;
    }
    throw new Error('A template is not closed.');
  };
  while (i < src.length) {
    const ch = src[i], next = src[i + 1];
    if (ch === '/' && next === '/') { while (i < src.length && src[i] !== '\n') i++; continue; }
    if (ch === '/' && next === '*') {
      const end = src.indexOf('*/', i + 2);
      if (end < 0) throw new Error('A comment is not closed.');
      const lines = src.slice(i, end).includes('\n');
      i = end + 2;
      if (!/\s$/.test(out)) out += lines ? '\n' : ' ';
      continue;
    }
    if (ch === '\n' || ch === ' ' || ch === '\t' || ch === '\r') {
      let line = false;
      while (i < src.length && /\s/.test(src[i])) { if (src[i] === '\n') line = true; i++; }
      // One line break or one space is kept: a line can end a statement.
      if (line) out = `${out.trimEnd()}\n`; else if (!/\s$/.test(out)) out += ' ';
      continue;
    }
    if (ch === '"' || ch === "'") {
      let j = i + 1;
      while (src[j] !== ch) { if (src[j] === '\\') j++; if (++j > src.length) throw new Error('A string is not closed.'); }
      copy(j + 1); continue;
    }
    if (ch === '`') { copy(i + 1); template(); continue; }
    if (ch === '{') braces.push(false);
    if (ch === '}' && braces.pop()) { copy(i + 1); template(); continue; }
    if (ch === '/') {
      const before = out.trimEnd(), last = before.at(-1), word = WORD.test(last || '') ? /[\w$]+$/.exec(before)[0] : '';
      if (!last || BEFORE_REGEX.has(word) || (!word && !')]}"\'`'.includes(last))) {
        let j = i + 1, set = false;
        for (; src[j] !== '/' || set; j++) {
          if (src[j] === '\\') j++; else if (src[j] === '[') set = true; else if (src[j] === ']') set = false;
          if (j >= src.length || src[j] === '\n') throw new Error('A regular expression is not closed.');
        }
        copy(j + 1); continue;
      }
    }
    copy(i + 1);
  }
  return out.trim() + '\n';
}
export const shrinkCss = (src) => src.replace(/("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*')|\/\*[\s\S]*?\*\/|\s+/g, (m, text) => text ?? (m[0] === '/' ? '' : ' ')).replace(/("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*')| ?([{};,]) ?/g, (m, text, mark) => text ?? mark).trim() + '\n';
