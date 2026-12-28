// Scoped component styles: `css """..."""` in a component applies only to that component's own elements.
// Every element the component draws carries data-c="Name"; each selector gets [data-c="Name"] on its last
// part (before any :pseudo), so `.title:hover` becomes `.title[data-c="Card"]:hover`. Rules inside
// @media, @supports, @container and @layer are scoped the same way; @keyframes and @font-face pass through.

// Throws an Error with a plain message when the CSS can not be read.
export function scopeCss(name, text) {
  if (/<|\\/.test(text)) throw new Error('Component styles can not contain `<` or `\\`.');
  if (/@import\b/i.test(text)) throw new Error('`@import` is not allowed in component styles; put shared styles in theme.css.');
  // Quoted text (`content: "}"`) and addresses are passed over: `mark` is the same text with them blanked out.
  const QUOTED = /"[^"\n]*"|'[^'\n]*'|url\([^"')]*\)/gi;
  const src = text.replace(/("[^"\n]*"|'[^'\n]*')|\/\*[\s\S]*?\*\//g, (m, quoted) => quoted || '');
  const mark = src.replace(QUOTED, (m) => '_'.repeat(m.length));
  const attr = `[data-c="${name}"]`;
  let i = 0;
  const block = (depth) => {
    let out = '';
    while (i < src.length) {
      const open = mark.indexOf('{', i), close = mark.indexOf('}', i);
      if (close !== -1 && (open === -1 || close < open)) {
        if (!depth || src.slice(i, close).trim()) throw new Error(src.slice(i, close).trim() ? `"${src.slice(i, close).trim()}" needs to be inside a rule, like \`.title { ${src.slice(i, close).trim()} }\`.` : 'There is a `}` without a matching `{`.');
        i = close + 1;
        return out;
      }
      if (open === -1) {
        if (src.slice(i).trim()) throw new Error(`"${src.slice(i).trim()}" needs to be inside a rule, like \`.title { color: red }\`.`);
        if (depth) throw new Error('A `{` is never closed with `}`.');
        i = src.length;
        return out;
      }
      const head = src.slice(i, open).trim();
      if (!head) throw new Error('A rule is missing its selector before `{`.');
      i = open + 1;
      if (/^@(keyframes|-webkit-keyframes|font-face|page)\b/i.test(head)) {
        let d = 1, j = i;
        for (; j < src.length && d; j++) { if (mark[j] === '{') d++; else if (mark[j] === '}') d--; }
        if (d) throw new Error('A `{` is never closed with `}`.');
        out += `${head} {${src.slice(i, j - 1)}}\n`;
        i = j;
      } else if (head.startsWith('@')) {
        out += `${head} {\n${block(depth + 1)}}\n`;
      } else {
        const end = mark.indexOf('}', i);
        if (end === -1) throw new Error('A `{` is never closed with `}`.');
        const body = src.slice(i, end);
        if (mark.slice(i, end).includes('{')) throw new Error(`Rules can not be nested inside \`${head}\`; write each selector on its own.`);
        i = end + 1;
        out += `${splitTop(head, ',').map((sel) => scopeSelector(sel.trim(), attr)).join(', ')} {${body.trim() ? ` ${body.trim()} ` : ''}}\n`;
      }
    }
    if (depth) throw new Error('A `{` is never closed with `}`.');
    return out;
  };
  return block(0);
}

// Splits at `sep` outside brackets, parentheses and quotes.
function splitTop(s, sep) {
  const parts = []; let d = 0, q = null, buf = '';
  for (const ch of s) {
    if (q) { if (ch === q) q = null; } else if (ch === '"' || ch === "'") q = ch;
    else if ('([' .includes(ch)) d++; else if (')]'.includes(ch)) d--;
    else if (ch === sep && !d) { parts.push(buf); buf = ''; continue; }
    buf += ch;
  }
  parts.push(buf);
  return parts;
}

function scopeSelector(sel, attr) {
  if (!sel) throw new Error('A selector list has an empty entry.');
  // The start of the last compound selector: after the last combinator outside brackets.
  let d = 0, q = null, start = 0;
  for (let j = 0; j < sel.length; j++) {
    const ch = sel[j];
    if (q) { if (ch === q) q = null; continue; }
    if (ch === '"' || ch === "'") q = ch;
    else if ('(['.includes(ch)) d++;
    else if (')]'.includes(ch)) d--;
    else if (!d && /[\s>+~]/.test(ch)) start = j + 1;
  }
  // Insert before the first :pseudo of that compound (outside brackets).
  let at = sel.length; d = 0; q = null;
  for (let j = start; j < sel.length; j++) {
    const ch = sel[j];
    if (q) { if (ch === q) q = null; continue; }
    if (ch === '"' || ch === "'") q = ch;
    else if ('(['.includes(ch)) d++;
    else if (')]'.includes(ch)) d--;
    else if (!d && ch === ':') { at = j; break; }
  }
  return sel.slice(0, at) + attr + sel.slice(at);
}
