// Fuzz and property tests for the compiler.
//
// A seeded generator writes random, syntactically and semantically valid Cluub programs from the grammar
// (models, stores, services, apis, pages with views, tests), and a mutator breaks them in random ways
// (deleted, duplicated and swapped tokens and lines, random characters, tabs, CRLF, unicode, unterminated
// text, deep nesting). Every program is checked against these properties:
//   1. compile() never throws anything but a reported diagnostic;
//   2. every diagnostic names a file, a line within the file and a column within that line (+1);
//   3. generated (valid) programs compile with no errors, and their own and generated tests pass;
//   4. format() is idempotent and keeps the compiled output; migrate() is idempotent;
//   5. the generated server and client JavaScript parses (new Function).
//
// `npm test` runs a small fixed-seed round. Longer runs: node tests/fuzz.js --seed 7 --count 5000
// A failure prints the seed and the program, so it can be replayed exactly.
import { compile, format, migrate, generateTests } from '../compiler/index.js';
import { runTests } from '../runtime/testing.js';

// ---------- seeded random numbers (mulberry32) ----------
export function rng(seed) {
  let a = seed >>> 0;
  const next = () => { a = (a + 0x6D2B79F5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  const r = {
    next,
    int: (lo, hi) => lo + Math.floor(next() * (hi - lo + 1)),
    pick: (xs) => xs[Math.floor(next() * xs.length)],
    chance: (p) => next() < p,
  };
  return r;
}

// ---------- program generator ----------
const WORDS = ['apple', 'note', 'task', 'river', 'stone', 'cloud', 'paper', 'light', 'bird', 'green'];
const cap = (s) => s[0].toUpperCase() + s.slice(1);

// Number expressions over integers, with their value: [source, value].
function numExpr(r, vars, depth = 0) {
  if (depth > 2 || r.chance(0.35)) {
    if (vars.length && r.chance(0.5)) { const v = r.pick(vars); return [v.name, v.value]; }
    const n = r.int(0, 20); return [String(n), n];
  }
  const [a, av] = numExpr(r, vars, depth + 1), [b0, bv] = numExpr(r, vars, depth + 1);
  const b = b0.includes(' ') ? `(${b0})` : b0; // the right operand of a left-associative operator
  switch (r.int(0, 5)) {
    case 0: return [`${a} + ${b}`, av + bv];
    case 1: return [`${a} - ${b}`, av - bv];
    case 2: return [`(${a}) * ${b}`, av * bv];
    case 3: return [`${a} plus ${b}`, av + bv];
    case 4: return [`(${a} minus ${b})`, av - bv];
    default: return [`-(${a})`, -av];
  }
}
function boolExpr(r, vars, depth = 0) {
  const [a, av] = numExpr(r, vars, 1), [b, bv] = numExpr(r, vars, 1);
  if (depth < 2 && r.chance(0.3)) {
    const [x, xv] = boolExpr(r, vars, depth + 1), [y, yv] = boolExpr(r, vars, depth + 1);
    return r.chance(0.5) ? [`(${x}) and (${y})`, xv && yv] : [`(${x}) or (${y})`, xv || yv];
  }
  if (depth < 2 && r.chance(0.15)) { const [x, xv] = boolExpr(r, vars, depth + 1); return [`not (${x})`, !xv]; }
  switch (r.int(0, 8)) {
    case 0: return [`${a} < ${b}`, av < bv];
    case 1: return [`${a} >= ${b}`, av >= bv];
    case 2: return [`${a} is ${b}`, av === bv];
    case 3: return [`${a} is not ${b}`, av !== bv];
    case 4: return [`${a} is greater than ${b}`, av > bv];
    case 5: return [`${a} is at most ${b}`, av <= bv];
    case 6: return [`${a} <= ${b}`, av <= bv];
    case 7: { const t = r.chance(0.5); return [String(t), t]; }
    default: return [`${a} > ${b}`, av > bv];
  }
}
const fixBool = ([s, v]) => [s, v === null ? s === 'true' : v];

// One program as { 'main.clb': source }: every declaration kind the generator knows, in random amounts.
export function generateProgram(r) {
  const out = [];
  const W = r.pick(WORDS), Model = cap(W), Store = `${Model}s`, Svc = `${Model}Service`;
  out.push(`app Fuzz${r.int(1, 999)}`);
  // model + store
  const fields = [`  title: text, required${r.chance(0.5) ? `, max ${r.int(40, 80)}` : ''}`, `  qty: number = ${r.int(0, 5)}, min 0${r.chance(0.5) ? `, max ${r.int(50, 100)}` : ''}`];
  if (r.chance(0.6)) fields.push(`  done: bool = ${r.chance(0.5) ? 'true' : 'false'}`);
  if (r.chance(0.5)) fields.push(`  kind: text = "a", one of ["a", "b", "c"]`);
  if (r.chance(0.3)) fields.push(`  tags: list of text = []`);
  out.push(`model ${Model}\n${r.chance(0.5) ? `  about "A ${W}"\n` : ''}${fields.join('\n')}`);
  out.push(`store ${Store} holds ${Model}`);
  // service: pure number actions with a known result, plus store actions
  const actions = [], tests = [];
  const nActions = r.int(1, 4);
  for (let k = 0; k < nActions; k++) {
    const params = Array.from({ length: r.int(0, 3) }, (_, i) => ({ name: `p${i}`, value: r.int(-5, 9) }));
    const body = [];
    const vars = [...params];
    const nLets = r.int(0, 3);
    for (let i = 0; i < nLets; i++) {
      const [e, v] = numExpr(r, vars);
      body.push(`let v${i} = ${e}`);
      vars.push({ name: `v${i}`, value: v });
    }
    let result = vars.length ? vars[vars.length - 1] : null;
    let acc = r.int(0, 3);
    body.push(`let acc = ${acc}`);
    vars.push({ name: 'acc', value: acc });
    if (r.chance(0.6)) {
      const [c, cv] = fixBool(boolExpr(r, vars));
      const [x, xv] = numExpr(r, vars), [y, yv] = numExpr(r, vars);
      body.push(`if ${c}`, `  acc = acc + (${x})`, 'else', `  acc = acc - (${y})`);
      acc = cv ? acc + xv : acc - yv;
    }
    if (r.chance(0.5)) {
      const items = Array.from({ length: r.int(0, 4) }, () => r.int(0, 9));
      body.push(`for item in [${items.join(', ')}]`, '  acc = acc + item');
      acc += items.reduce((a, b) => a + b, 0);
    }
    if (r.chance(0.3)) {
      const n = r.int(0, 4);
      body.push('let i = 0', `while i < ${n}`, '  i = i + 1', '  acc = acc + 2');
      acc += 2 * n;
    }
    if (r.chance(0.3)) body.push('try', '  acc = acc + 1', 'catch', '  acc = 0'), acc += 1;
    void result;
    body.push('return acc');
    const sig = params.map((p) => `${p.name}: number`).join(', ');
    actions.push(`  action calc${k}(${sig}) -> number\n${body.map((l) => '    ' + l).join('\n')}`);
    tests.push(`test "calc${k} computes its value"\n  expect ${Svc}.calc${k}(${params.map((p) => String(p.value)).join(', ')}) is ${acc < 0 ? `-${-acc}` : acc}`);
  }
  actions.push(`  action add(title: text, qty: number = 1) -> ${Model}\n    require title is not empty, "Title is required"\n    return ${Store}.add(${Model}(title: title, qty: qty))`);
  actions.push(`  action label(name: text) -> text\n    let n = name.count\n    if n > 3\n      return "long {name}"\n    return "short {name}"`);
  actions.push(`  action all() -> list of ${Model}\n    return ${Store}.all()`);
  actions.push(`  action count() -> number\n    return ${Store}.all().count`);
  out.push(`service ${Svc}\n  uses ${Store}\n${actions.join('\n\n')}`);
  tests.push(`test "add keeps the title"\n  let x = ${Svc}.add("${W} one")\n  expect x.title is "${W} one"\n  expect ${Svc}.count() is 1`);
  tests.push(`test "label"\n  expect ${Svc}.label("ab") is "short ab"\n  expect ${Svc}.label("abcde") is "long abcde"`);
  // api
  if (r.chance(0.7)) {
    out.push(`api ${Model}Api at "/api/${W}s"\n  uses ${Svc}\n\n  get list at "/"\n    return ${Svc}.all()\n\n  post add at "/" with title: text\n    return ${Svc}.add(title)\n\n  get count at "/count" -> number\n    return ${Svc}.count()`);
  }
  // page with a view
  if (r.chance(0.7)) {
    const view = [];
    const depth = r.int(0, 3);
    const line = (d, s) => view.push('    ' + '  '.repeat(d) + s);
    line(0, `heading "${cap(W)}s: {count}"`);
    let d = 0;
    for (let i = 0; i < depth; i++) { line(d, r.pick(['row', 'column', 'card', 'box', 'section'])); d++; }
    line(d, `button "More", on click more${r.chance(0.5) ? ', style primary' : ''}`);
    line(d, `input draft, placeholder "Type a ${W}"`);
    if (r.chance(0.6)) { line(d, 'if count > 2'); line(d + 1, 'text "Many"'); line(d, 'else'); line(d + 1, 'text "Few"'); }
    if (r.chance(0.6)) { line(d, 'for n in [1, 2, 3]'); line(d + 1, 'text "Item {n}"'); }
    if (r.chance(0.3)) line(d, 'divider');
    out.push(`page Home at "/"\n  state count = 0\n  state draft = ""\n\n  action more()\n    count = count + 1\n\n  view\n${view.join('\n')}`);
    tests.push(`test "the page counts clicks"\n  render Home\n  click "More"\n  click "More"\n  expect screen has "${cap(W)}s: 2"`);
  }
  // constant expressions evaluated by the runtime must match JS
  for (let i = 0; i < r.int(1, 3); i++) {
    const [e, v] = numExpr(r, []);
    const [b, bv] = fixBool(boolExpr(r, []));
    tests.push(`test "expression ${i}"\n  expect ${e} is ${v < 0 ? `-${-v}` : v}\n  expect (${b}) is ${bv}`);
  }
  out.push(...tests);
  if (r.chance(0.3)) out.unshift(`# ${W} program`);
  return { 'main.clb': out.join('\n\n') + '\n' };
}

// ---------- mutator ----------
const NOISE = ['\t', '\r\n', '\r', '"', '"""', '{', '}', '(', ')', '[', ']', ',', ':', '.', '=', '->', '=>', '!', "'", '#', '\\', 'é', '日本', '😀', ' ', '​', '\0', ' ', '  ', '\n', 'is', 'not', 'if', 'view', 'model', 'test', '0', '1_0', '9.', 'nothing', '?', '%'];

export function mutate(r, src) {
  const n = r.int(1, 4);
  for (let k = 0; k < n; k++) {
    const lines = src.split('\n');
    const li = r.int(0, Math.max(0, lines.length - 1));
    const line = lines[li] ?? '';
    const pos = r.int(0, src.length);
    switch (r.int(0, 11)) {
      case 0: lines.splice(li, 1); src = lines.join('\n'); break; // delete a line
      case 1: lines.splice(li, 0, line); src = lines.join('\n'); break; // duplicate a line
      case 2: { const lj = r.int(0, lines.length - 1); [lines[li], lines[lj]] = [lines[lj], lines[li]]; src = lines.join('\n'); break; } // swap lines
      case 3: src = src.slice(0, pos) + r.pick(NOISE) + src.slice(pos); break; // insert noise
      case 4: { const toks = line.split(/(\s+)/); const t = r.int(0, toks.length - 1); toks.splice(t, 1); lines[li] = toks.join(''); src = lines.join('\n'); break; } // delete a token
      case 5: { const toks = line.split(/(\s+)/); const t = r.int(0, toks.length - 1); toks.splice(t, 0, toks[t] ?? ''); lines[li] = toks.join(''); src = lines.join('\n'); break; } // duplicate a token
      case 6: { const toks = line.split(/\s+/).filter(Boolean); if (toks.length > 1) { const a = r.int(0, toks.length - 1), b = r.int(0, toks.length - 1); [toks[a], toks[b]] = [toks[b], toks[a]]; lines[li] = line.match(/^\s*/)[0] + toks.join(' '); src = lines.join('\n'); } break; } // swap tokens
      case 7: src = src.replace(/\n/g, r.chance(0.5) ? '\r\n' : '\n'); break; // line endings
      case 8: lines[li] = line.replace(/^ {2}/, r.chance(0.5) ? '\t' : r.chance(0.5) ? '   ' : ' '); src = lines.join('\n'); break; // bad indentation
      case 9: { const d = r.int(5, 60); const open = r.pick(['(', '[', '{']); const close = { '(': ')', '[': ']', '{': '}' }[open]; const tail = r.chance(0.7) ? close.repeat(d) : ''; lines[li] = line.replace(/= .*$/, `= ${open.repeat(d)}1${tail}`); src = lines.join('\n'); break; } // deep nesting
      case 10: { const q = r.pick(['"', '"""', '"{', '"\\']); src = src.slice(0, pos) + q + src.slice(pos).replace(/"/, ''); break; } // unterminated text
      default: src = src.slice(0, pos) + src.slice(pos + r.int(1, 12)); break; // cut a span
    }
  }
  return src;
}

// ---------- properties ----------
const strip = (r) => [r.ok, r.server, r.client, r.diagnostics.map((d) => `${d.code}`).join()].map((x) => String(x).replace(/\/\*@[^*]*\*\//g, '').replace(/\bline:\d+|\.clb:\d+/g, '')).join('\n');

function checkDiagnostics(files, diags) {
  const problems = [];
  for (const d of diags) {
    const src = files[d.file];
    if (src === undefined) { problems.push(`${d.code} names no known file (${d.file})`); continue; }
    const lines = String(src).replace(/\r\n?/g, '\n').split('\n');
    if (!(d.line >= 1 && d.line <= lines.length)) { problems.push(`${d.code} at line ${d.line}, but the file has ${lines.length} lines: ${d.message}`); continue; }
    if (!(d.col >= 1 && d.col <= lines[d.line - 1].length + 1)) problems.push(`${d.code} at ${d.line}:${d.col}, but that line has ${lines[d.line - 1].length} characters: ${d.message}`);
  }
  return problems;
}

// Checks one set of files. valid: it must compile and its tests must pass. Returns a list of problems.
export async function checkProgram(files, { valid = false, runTestsToo = valid } = {}) {
  const problems = [];
  let r;
  try { r = compile(files); } catch (e) { return [`compile() threw ${e.name}: ${e.message}\n${String(e.stack).split('\n').slice(1, 4).join('\n')}`]; }
  problems.push(...checkDiagnostics(files, r.diagnostics));
  if (valid && !r.ok) problems.push(`a valid program does not compile: ${r.diagnostics.filter((d) => d.severity === 'error').map((d) => `${d.code} ${d.line}:${d.col} ${d.message}`).join('; ')}`);
  if (r.ok) {
    for (const [name, code] of [['server', r.server], ['client', r.client]]) {
      // eslint-disable-next-line no-new-func
      if (code) try { new Function('R', code); } catch (e) { problems.push(`the generated ${name} JavaScript does not parse: ${e.message}`); }
    }
  }
  // format: idempotent and meaning-preserving (only for files that parse)
  for (const [file, src] of Object.entries(files)) {
    let once;
    try { once = format(src, file); } catch (e) { if (!e.diag) problems.push(`format() threw ${e.name}: ${e.message}`); continue; }
    let twice;
    try { twice = format(once, file); } catch (e) { problems.push(`format() of formatted output threw: ${e.message}`); continue; }
    if (twice !== once) problems.push(`format is not idempotent for ${file}`);
    let r2;
    try { r2 = compile({ ...files, [file]: once }); } catch (e) { problems.push(`compile() threw on formatted output: ${e.message}`); continue; }
    if (strip(r2) !== strip(r)) problems.push(`formatting ${file} changed the compiled output`);
  }
  // migrate: idempotent
  try {
    const m1 = migrate(files);
    const m2 = migrate({ ...files, ...m1.files });
    if (Object.keys(m2.files).length) problems.push('migrate is not idempotent');
  } catch (e) { problems.push(`migrate() threw: ${e.message}`); }
  if (runTestsToo && r.ok && !problems.length) {
    const g = compile({ ...files, ...generateTests(r.decls) });
    if (!g.ok) problems.push(`generated tests do not compile: ${g.diagnostics.filter((d) => d.severity === 'error').map((d) => `${d.file} ${d.code} ${d.message}`).join('; ')}`);
    else {
      const res = await runTests({ serverCode: g.server, clientCode: g.client });
      if (res.failed) problems.push(`tests fail: ${res.results.filter((x) => !x.ok).map((x) => `${x.name}: ${x.error.message}`).join('; ')}`);
      if (!res.passed) problems.push('no tests ran');
    }
  }
  return problems;
}

// Runs `count` rounds from `seed`: each round one generated program (checked as valid, tests run every
// `testEvery` rounds) and `mutants` mutations of it. Returns [{ seed, round, kind, problems, files }].
export async function runFuzz({ seed = 1, count = 20, mutants = 8, testEvery = 1, onProgress = null } = {}) {
  const failures = [];
  for (let round = 0; round < count; round++) {
    const r = rng(seed * 100003 + round);
    const files = generateProgram(r);
    const p = await checkProgram(files, { valid: true, runTestsToo: round % testEvery === 0 });
    if (p.length) failures.push({ seed, round, kind: 'generated', problems: p, files });
    for (let m = 0; m < mutants; m++) {
      const mutated = { 'main.clb': mutate(r, files['main.clb']) };
      const q = await checkProgram(mutated);
      if (q.length) failures.push({ seed, round, kind: `mutant ${m}`, problems: q, files: mutated });
    }
    onProgress?.(round + 1, failures.length);
  }
  return failures;
}

// Command line: node tests/fuzz.js [--seed N] [--count N] [--mutants N]
if (import.meta.url === `file://${process.argv[1]}`) {
  const arg = (k, d) => { const i = process.argv.indexOf(`--${k}`); return i > 0 ? Number(process.argv[i + 1]) : d; };
  const seed = arg('seed', Date.now() % 100000), count = arg('count', 200), mutants = arg('mutants', 8);
  const started = Date.now();
  console.log(`Fuzzing: seed ${seed}, ${count} programs, ${mutants} mutants each`);
  const failures = await runFuzz({ seed, count, mutants, testEvery: 1, onProgress: (n, f) => { if (n % 100 === 0) console.log(`  ${n}/${count} (${f} failures)`); } });
  for (const f of failures.slice(0, 10)) {
    console.log(`\n✗ seed ${f.seed} round ${f.round} (${f.kind}):\n  ${f.problems.join('\n  ')}\n--- program ---\n${JSON.stringify(f.files['main.clb'])}`);
  }
  console.log(`\n${failures.length ? `${failures.length} failure(s)` : 'No failures'} in ${((Date.now() - started) / 1000).toFixed(1)}s (seed ${seed})`);
  process.exit(failures.length ? 1 : 0);
}
