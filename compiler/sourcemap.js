// Source maps for the browser bundle and the server program. Generated code carries `/*@file:line*/`
// marks before each statement and view element; this turns them into a standard (v3) source map, so dev
// tools and debuggers show the .clb files and error stacks can be traced back to them. Pure and browser-safe.
const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

export function vlq(n) {
  let v = n < 0 ? (-n << 1) | 1 : n << 1, out = '';
  do { let d = v & 31; v >>>= 5; if (v) d |= 32; out += B64[d]; } while (v);
  return out;
}

// code: generated JavaScript. lineOffset: lines written before it in the output file.
// sources: { "ui/pages/chat.clb": "page Chat ..." } to embed the .clb text (sourcesContent), or null.
// sourceRoot: prefix of the .clb paths, relative to the generated file ("../" for dist/server.js).
export function sourceMap(code, { file, lineOffset = 0, sources = null, sourceRoot = null } = {}) {
  const names = [], index = new Map();
  const src = (f) => { if (!index.has(f)) { index.set(f, names.length); names.push(f); } return index.get(f); };
  const lines = [];
  let cur = null; // [sourceIndex, line] of the last mark seen
  let prev = { src: 0, line: 0 };
  const seg = (col, at, state) => {
    const s = vlq(col - state.col) + vlq(at[0] - prev.src) + vlq(at[1] - prev.line) + vlq(0 - state.srcCol);
    state.col = col; state.srcCol = 0; prev = { src: at[0], line: at[1] };
    return s;
  };
  for (let i = 0; i < lineOffset; i++) lines.push('');
  for (const text of code.split('\n')) {
    const state = { col: 0, srcCol: 0 }, segs = [];
    const marks = [...text.matchAll(/\/\*@(.+?):(\d+)\*\//g)];
    // A line without its own mark at the start belongs to the statement before it.
    if (cur && marks[0]?.index !== 0) segs.push(seg(0, cur, state));
    for (const m of marks) {
      cur = [src(m[1]), Number(m[2]) - 1];
      segs.push(seg(m.index, cur, state));
    }
    lines.push(segs.join(','));
  }
  const map = { version: 3, file, ...(sourceRoot ? { sourceRoot } : {}), sources: names, names: [], mappings: lines.join(';') };
  if (sources) map.sourcesContent = names.map((n) => sources[n] ?? null);
  return map;
}
