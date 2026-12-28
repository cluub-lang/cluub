// Mutation testing (`cluub test --mutate`). Pure and browser-safe: the caller passes `runTests`.
//
// A mutant is the project with one small change in the code of a service or api: a comparison
// flipped (`is` <-> `is not`, `<` <-> `>=`, `>` <-> `<=`), `and` <-> `or`, `+` <-> `-`, `true` <-> `false`,
// a `require` line dropped, or a returned value replaced by `nothing`. Changes are made on the tokens
// of the lexer, so text and comments are never touched, and a mutant that does not compile is skipped.
// The tests (generated and hand-written) run against every mutant: a mutant is killed when a test
// fails, and survives when they all still pass, which points at code the tests don't really check.
//
// Code inside a `while` loop is not mutated: a flipped condition could loop forever, and the tests run
// in the same process.
import { lex } from './lexer.js';
import { compile } from './index.js';
import { generate } from './codegen.js';

const FLIP = { '<': '>=', '>=': '<', '>': '<=', '<=': '>', and: 'or', or: 'and', true: 'false', false: 'true', yes: 'no', no: 'yes', plus: 'minus', minus: 'plus' };
const VALUE_END = (t) => t && (t.type === 'number' || t.type === 'string' || (t.type === 'name' && !['return', 'is', 'not', 'and', 'or', 'if', 'while', 'require', 'let', 'in', 'then', 'else'].includes(t.value)) || (t.type === 'op' && [')', ']', '}'].includes(t.value)));

// Line ranges [from, to] of the service and api declarations in each file.
function spans(decls) {
  const byFile = {};
  for (const d of decls) (byFile[d.file] ||= []).push(d);
  const out = {};
  for (const [file, ds] of Object.entries(byFile)) {
    ds.sort((a, b) => a.line - b.line);
    out[file] = ds.map((d, i) => ({ kind: d.kind, from: d.line, to: ds[i + 1] ? ds[i + 1].line - 1 : Infinity })).filter((s) => s.kind === 'Service' || s.kind === 'Api');
  }
  return out;
}

// Every candidate mutant of a project: [{ file, line, col, change, edit: { start, end, text } }].
// files: { path: source }. decls: the compiled declarations (compile(files).decls).
export function findMutants(files, decls) {
  const out = [];
  const sp = spans(decls);
  for (const [file, ranges] of Object.entries(sp)) {
    if (!ranges.length) continue;
    const src = String(files[file]).replace(/\r\n?/g, '\n');
    let toks;
    try { toks = lex(src, file); } catch { continue; }
    const lines = src.split('\n');
    const starts = [];
    let at = 0;
    for (const l of lines) { starts.push(at); at += l.length + 1; }
    const pos = (t) => starts[t.line - 1] + t.col - 1;
    const inDecl = (line) => ranges.some((r) => line > r.from && line <= r.to);
    // Lines inside `while` blocks.
    const skip = new Set();
    for (let i = 0; i < lines.length; i++) {
      const m = lines[i].match(/^( *)while\b/);
      if (!m) continue;
      skip.add(i + 1);
      for (let j = i + 1; j < lines.length && (!lines[j].trim() || lines[j].match(/^ */)[0].length > m[1].length); j++) skip.add(j + 1);
    }
    const startsLine = (i) => i === 0 || ['newline', 'indent', 'dedent'].includes(toks[i - 1].type);
    // End (exclusive offset) of the statement that starts at token i: up to its newline token.
    const stmtEnd = (i) => { let j = i; while (j < toks.length && toks[j].type !== 'newline' && toks[j].type !== 'eof') j++; const last = toks[j - 1]; return { end: pos(last) + last.len, lastLine: last.line, next: toks[j + 1] }; };
    const add = (t, change, start, end, text) => out.push({ file, line: t.line, col: t.col, change, edit: { start, end, text } });
    for (let i = 0; i < toks.length; i++) {
      const t = toks[i];
      if (!['name', 'op'].includes(t.type) || !inDecl(t.line) || skip.has(t.line)) continue;
      const v = t.value, next = toks[i + 1];
      if (t.type === 'name' && v === 'is') {
        if (next?.type === 'name' && next.value === 'not') add(t, '`is not` → `is`', pos(t), pos(next) + next.len, 'is');
        else add(t, '`is` → `is not`', pos(t), pos(t) + t.len, 'is not');
      } else if (FLIP[v] && (t.type === 'op' ? ['<', '>=', '>', '<='].includes(v) : true)) {
        if ((v === 'plus' || v === 'minus') && !VALUE_END(toks[i - 1])) continue;
        add(t, `\`${v}\` → \`${FLIP[v]}\``, pos(t), pos(t) + t.len, FLIP[v]);
      } else if (t.type === 'op' && (v === '+' || v === '-') && VALUE_END(toks[i - 1])) {
        add(t, `\`${v}\` → \`${v === '+' ? '-' : '+'}\``, pos(t), pos(t) + 1, v === '+' ? '-' : '+');
      } else if (t.type === 'name' && v === 'require' && startsLine(i)) {
        const { lastLine, next: after } = stmtEnd(i);
        if (after && after.type === 'indent') continue; // a block follows: not a plain statement
        add(t, 'removed this `require`', starts[t.line - 1], lastLine < lines.length ? starts[lastLine] : src.length, '');
      } else if (t.type === 'name' && v === 'return' && startsLine(i) && next && next.type !== 'newline' && !(next.type === 'name' && next.value === 'nothing' && toks[i + 2]?.type === 'newline')) {
        const { end } = stmtEnd(i + 1);
        add(t, 'returns `nothing` instead', pos(next), end, 'nothing');
      }
    }
  }
  return out;
}

// Applies one mutant to the project's files.
export function applyMutant(files, m) {
  const src = String(files[m.file]).replace(/\r\n?/g, '\n');
  return { ...files, [m.file]: src.slice(0, m.edit.start) + m.edit.text + src.slice(m.edit.end) };
}

// Runs the project's tests against each mutant. files: every .clb file of the project, tests included
// (generated tests too). runTests: runtime/testing.js runTests (or a wrapper with env, npm, ...).
// limit: at most this many mutants (spread evenly over all candidates). onMutant(result): progress.
// Returns { killed, survived, skipped, total, score, results: [{ file, line, col, change, status }] }.
export async function runMutation({ files, runTests, limit = Infinity, onMutant = null, testOptions = {} }) {
  const base = compile(files);
  if (!base.ok) throw new Error('The project does not compile, so it cannot be mutated.');
  const baseRun = await runTests({ serverCode: base.server, clientCode: base.client, ...testOptions });
  if (baseRun.failed) throw new Error(`${baseRun.failed} test${baseRun.failed === 1 ? '' : 's'} already fail without any change; fix ${baseRun.failed === 1 ? 'it' : 'them'} first.`);
  if (!baseRun.passed) throw new Error(testOptions.filter ? `No test name contains "${testOptions.filter}".` : 'There are no tests to run against the mutants.');
  let all = findMutants(files, base.decls);
  if (all.length > limit) { const step = all.length / limit; all = Array.from({ length: limit }, (_, i) => all[Math.floor(i * step)]); }
  const results = [];
  for (const m of all) {
    let r = compile(applyMutant(files, m), { limitLoops: true });
    // `return nothing` in a `-> T` action is a type error (E134), but it is just the bug this mutant
    // stands for, and types don't change the generated code: run it anyway.
    const errors = r.diagnostics.filter((d) => d.severity === 'error');
    if (!r.ok && m.edit.text === 'nothing' && errors.every((d) => d.code === 'E134' && d.file === m.file && d.line === m.line)) r = { ...r, ok: true, ...generate(r.decls, r.app, { limitLoops: true }) };
    let status;
    if (!r.ok) status = 'skipped';
    else {
      try {
        const res = await runTests({ serverCode: r.server, clientCode: r.client, ...testOptions });
        status = res.failed || !res.passed ? 'killed' : 'survived';
      } catch { status = 'killed'; } // the mutant broke the program itself
    }
    const result = { file: m.file, line: m.line, col: m.col, change: m.change, status };
    results.push(result);
    onMutant?.(result);
  }
  const killed = results.filter((x) => x.status === 'killed').length, survived = results.filter((x) => x.status === 'survived').length;
  return { killed, survived, skipped: results.length - killed - survived, total: results.length, score: killed + survived ? Math.round((killed / (killed + survived)) * 1000) / 10 : 100, results };
}
