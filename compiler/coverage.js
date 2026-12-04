// Coverage of .clb lines (`cluub test --coverage`). Pure and browser-safe: the CLI collects V8 precise
// coverage (byte ranges of the generated server program with how often each ran) and this maps them
// back to .clb lines through the program's source map (compiler/sourcemap.js).
//
// A line is coverable when a statement mark (`/*@file:line*/`, written by codegen before each statement)
// maps to it; it is covered when the innermost V8 range around that mark ran at least once.
const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

// A v3 source map's mappings as [[ [genCol, sourceIndex, sourceLine0], ... ] per generated line].
export function decodeMappings(mappings) {
  const out = [];
  let src = 0, line = 0, scol = 0;
  for (const text of mappings.split(';')) {
    const segs = [];
    let col = 0;
    for (const seg of text ? text.split(',') : []) {
      const v = [];
      let n = 0, shift = 0;
      for (const ch of seg) {
        const d = B64.indexOf(ch);
        n += (d & 31) << shift;
        if (d & 32) shift += 5;
        else { v.push(n & 1 ? -(n >>> 1) : n >>> 1); n = 0; shift = 0; }
      }
      col += v[0];
      if (v.length >= 4) { src += v[1]; line += v[2]; scol += v[3]; segs.push([col, src, line]); }
    }
    out.push(segs);
  }
  return out;
}

// code: the generated program; map: its source map (same lines as code); functions: V8's
// Profiler.takePreciseCoverage() result for that script; offset: where `code` starts in the script V8
// compiled (new Function puts a header before it). include(file): which .clb files to report.
// Returns { "services/x.clb": { lines: { 12: 3, 14: 0 }, covered, total } }.
export function lineCoverage({ code, map, functions, offset = 0, include = () => true }) {
  const ranges = functions.flatMap((f) => f.ranges);
  // The innermost range containing a position decides how often it ran.
  const countAt = (pos) => {
    let best = null;
    for (const r of ranges) {
      if (r.startOffset <= pos && pos < r.endOffset && (!best || r.endOffset - r.startOffset <= best.endOffset - best.startOffset)) best = r;
    }
    return best ? best.count : 0;
  };
  const lines = code.split('\n');
  const starts = [];
  let at = 0;
  for (const l of lines) { starts.push(at); at += l.length + 1; }
  const decoded = decodeMappings(map.mappings);
  const files = {};
  decoded.forEach((segs, i) => {
    const text = lines[i];
    if (text === undefined) return;
    for (const [col, si, sl] of segs) {
      if (!text.startsWith('/*@', col)) continue; // a statement mark, not a continuation line
      const file = map.sources[si];
      if (!include(file)) continue;
      const count = countAt(offset + starts[i] + col);
      const f = (files[file] ||= { lines: {} });
      f.lines[sl + 1] = Math.max(f.lines[sl + 1] ?? 0, count);
    }
  });
  for (const f of Object.values(files)) {
    const counts = Object.values(f.lines);
    f.total = counts.length;
    f.covered = counts.filter((c) => c > 0).length;
  }
  return files;
}

// LCOV text (geninfo format) for CI tools: one record per .clb file, with line hits.
export function toLcov(files) {
  let out = '';
  for (const [file, f] of Object.entries(files).sort(([a], [b]) => a.localeCompare(b))) {
    out += `TN:\nSF:${file}\n`;
    for (const [line, count] of Object.entries(f.lines).sort((a, b) => a[0] - b[0])) out += `DA:${line},${count}\n`;
    out += `LF:${f.total}\nLH:${f.covered}\nend_of_record\n`;
  }
  return out;
}
