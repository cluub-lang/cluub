// Repository self-test: templates compile and pass their tests, playground
// examples compile, and every ```cluub block in the docs compiles.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { compile, formatAll, generateTests, CODES, format } from '../compiler/index.js';
import { DECL_KEYWORDS, ALL_TAGS, PROP_KEYS } from '../compiler/parser.js';
import { BUILTINS, STORE_METHODS, BUILTIN_TYPES } from '../compiler/checker.js';
import { runTests } from '../runtime/testing.js';
import { runRegressions } from './regressions.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// The parts don't depend on each other, so `npm test` runs them at the same time, each in its own process, and
// prints them in order. `node tests/run.js regressions` runs one part here (with its output as it happens).
const PARTS = ['samples', 'regressions', 'speed', 'faults', 'editor', 'language', 'demos'];
const PART = process.argv[2];
if (PART && !PARTS.includes(PART)) { console.error(`Unknown part "${PART}". Parts: ${PARTS.join(', ')}.`); process.exit(1); }
if (!PART) {
  const { spawn } = await import('node:child_process');
  const runs = PARTS.map((p) => new Promise((resolve) => {
    const child = spawn(process.execPath, [fileURLToPath(import.meta.url), p], { stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    for (const s of [child.stdout, child.stderr]) s.on('data', (d) => { out += d; });
    child.on('close', (code) => resolve({ p, code, out }));
  }));
  const failed = [];
  for (const run of runs) { const r = await run; process.stdout.write(r.out); if (r.code !== 0) failed.push(r.p); }
  console.log(failed.length ? `\n\x1b[31mFailed: ${failed.join(', ')}\x1b[0m` : '\n\x1b[32mAll good\x1b[0m');
  process.exit(failed.length ? 1 : 0);
}
let failures = 0;
const ok = (m) => console.log(`  \x1b[32m✓\x1b[0m ${m}`);
const bad = (m, detail) => { failures++; console.log(`  \x1b[31m✗\x1b[0m ${m}${detail ? '\n' + detail.replace(/^/gm, '      ') : ''}`); };

function read(dir, base = dir, out = {}) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) read(full, base, out);
    else if (e.name.endsWith('.clb')) out[path.relative(base, full).split(path.sep).join('/')] = fs.readFileSync(full, 'utf8').replaceAll('{{AppName}}', 'Demo');
  }
  return out;
}

if (PART === 'samples') {
console.log('\nTemplates');
for (const t of fs.readdirSync(path.join(ROOT, 'templates'))) {
  const files = read(path.join(ROOT, 'templates', t));
  let r = compile(files, { enforceFolders: true });
  if (!r.ok) { bad(`${t}: compiles`, formatAll(r.diagnostics.filter((d) => d.severity === 'error'), r.sources)); continue; }
  ok(`${t}: compiles in ${r.ms}ms (${r.diagnostics.length} suggestions)`);
  // Templates are what new projects start from: no static type warnings (W110, W111).
  const typeWarnings = r.diagnostics.filter((d) => ['W110', 'W111'].includes(d.code));
  if (typeWarnings.length) bad(`${t}: no type warnings`, formatAll(typeWarnings, r.sources));
  r = compile({ ...files, ...generateTests(r.decls) }, { enforceFolders: true });
  if (!r.ok) { bad(`${t}: generated tests compile`, formatAll(r.diagnostics.filter((d) => d.severity === 'error'), r.sources)); continue; }
  const res = await runTests({ serverCode: r.server, clientCode: r.client });
  if (res.failed) bad(`${t}: tests`, res.results.filter((x) => !x.ok).map((x) => `${x.name}: ${x.error.message}`).join('\n'));
  else ok(`${t}: ${res.passed} tests pass in ${res.ms}ms`);
}

console.log('\nPlayground examples');
const { examples } = await import('../docs/.vitepress/theme/examples.js');
{
  // The "Team board" example is the showcase template in one file; regenerate it when the template changes.
  const { showcaseSource } = await import('./showcase-source.js');
  examples['Team board (everything)'] === showcaseSource(ROOT) ? ok('Team board example matches templates/showcase')
    : bad('Team board example matches templates/showcase', 'Copy the output of showcaseSource() from tests/showcase-source.js into docs/.vitepress/theme/examples.js.');
}
for (const [name, src] of Object.entries(examples)) {
  const r = compile({ 'main.clb': src });
  const expectErrors = name === 'See an error';
  const codes = r.diagnostics.filter((d) => d.severity === 'error').map((d) => d.code).sort().join(',');
  if (expectErrors && codes !== 'E013,E105,E201') bad(`${name}: should report exactly E013, E105, E201`, `got: ${codes}`);
  else if (r.ok === !expectErrors) ok(`${name}: ${expectErrors ? `reports its 3 deliberate errors (${codes})` : 'compiles'}`);
  else bad(`${name}`, formatAll(r.diagnostics.filter((d) => d.severity === 'error'), r.sources));
  if (r.ok) {
    const g = compile({ 'main.clb': src, ...generateTests(r.decls) });
    const res = await runTests({ serverCode: g.server, clientCode: g.client });
    if (res.failed) bad(`${name}: tests`, res.results.filter((x) => !x.ok).map((x) => `${x.name}: ${x.error.message}`).join('\n'));
    else ok(`${name}: ${res.passed} tests pass`);
  }
}

// Docs: each page's cluub blocks are compiled together. Blocks may reference
// things a page doesn't show (e.g. `uses Orders`), so only syntax and
// structural errors count; unknown-name errors are allowed in snippets.
console.log('\nDocs code samples');
const SNIPPET_OK = new Set(['E104', 'E105', 'E106', 'E107', 'E108', 'E109', 'E116', 'E101', 'E118', 'E121']);
const mdFiles = [];
const walk = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { if (e.name === 'node_modules' || e.name.startsWith('.')) continue; const f = path.join(d, e.name); if (e.isDirectory()) walk(f); else if (e.name.endsWith('.md')) mdFiles.push(f); } };
walk(path.join(ROOT, 'docs'));
mdFiles.push(path.join(ROOT, 'LANGUAGE.md'));
for (const f of mdFiles) {
  const md = fs.readFileSync(f, 'utf8');
  const blocks = [...md.matchAll(/```cluub\n([\s\S]*?)```/g)].map((m) => m[1]);
  if (!blocks.length) continue;
  const rel = path.relative(ROOT, f);
  const errs = [];
  blocks.forEach((b, i) => {
    // A block that starts indented is a fragment of a declaration: wrap it.
    let src = b;
    if (/^\s/.test(src)) src = `service Wrapper\n  action wrapped()\n${src.split('\n').map((l) => '  ' + l).join('\n')}`;
    else if (/^action\b/.test(src)) src = `service Wrapper\n${src.split('\n').map((l) => '  ' + l).join('\n')}`;
    else if (/^(button|row|card|heading|text|input)\b/.test(src)) src = `page Wrapper at "/"\n  state draft = ""\n  state results = []\n  view\n${src.split('\n').map((l) => '    ' + l).join('\n')}`;
    else if (/^(let|if|return|expect|try|require)\b/.test(src)) src = `service Wrapper\n  action wrapped()\n${src.split('\n').map((l) => '    ' + l).join('\n')}`;
    const r = compile({ [`${rel}#${i + 1}`]: src });
    errs.push(...r.diagnostics.filter((d) => d.severity === 'error' && !SNIPPET_OK.has(d.code)).map((d) => ({ d, sources: r.sources })));
  });
  if (errs.length) bad(`${rel} (${blocks.length} blocks)`, errs.map(({ d, sources }) => formatAll([d], sources)).join('\n'));
  else ok(`${rel} (${blocks.length} blocks)`);
}

// Formatter: templates and docs samples are already in the canonical style, formatting twice changes
// nothing more, and the compiled code is the same before and after (line markers aside).
console.log('\nFormatter (cluub fmt)');
{
  const strip = (r) => [r.ok, r.server, r.client, r.diagnostics.map((d) => d.code).join()].map((x) => String(x).replace(/\/\*@[^*]*\*\//g, '')).join('\n');
  const samples = [];
  for (const t of fs.readdirSync(path.join(ROOT, 'templates'))) for (const [f, src] of Object.entries(read(path.join(ROOT, 'templates', t)))) samples.push([`templates/${t}/${f}`, src]);
  for (const [n, src] of Object.entries(examples)) samples.push([`playground: ${n}`, src]);
  for (const f of mdFiles) [...fs.readFileSync(f, 'utf8').matchAll(/```cluub\n([\s\S]*?)```/g)].forEach((m, i) => {
    let src = m[1];
    if (/^\s/.test(src)) src = `service Wrapper\n  action wrapped()\n${src.split('\n').map((l) => (l ? '  ' + l : l)).join('\n')}`;
    else if (/^action\b/.test(src)) src = `service Wrapper\n${src.split('\n').map((l) => (l ? '  ' + l : l)).join('\n')}`;
    else if (/^(button|row|card|heading|text|input)\b/.test(src)) src = `page Wrapper at "/"\n  view\n${src.split('\n').map((l) => (l ? '    ' + l : l)).join('\n')}`;
    else if (/^(let|if|return|expect|try|require)\b/.test(src)) src = `service Wrapper\n  action wrapped()\n${src.split('\n').map((l) => (l ? '    ' + l : l)).join('\n')}`;
    samples.push([`${path.relative(ROOT, f)}#${i + 1}`, src]);
  });
  const problems = [];
  let unparsed = 0;
  for (const [name, src] of samples) {
    let once;
    try { once = format(src, name); } catch (e) { if (e.diag) { unparsed++; continue; } problems.push(`${name}: ${e.message}`); continue; }
    if (once !== src) problems.push(`${name}: not in the canonical style (run cluub fmt on it)`);
    if (format(once, name) !== once) problems.push(`${name}: formatting twice changes it again`);
    if (strip(compile({ [name]: src })) !== strip(compile({ [name]: once }))) problems.push(`${name}: the compiled code changed`);
  }
  problems.length ? bad('templates and docs samples are formatted, idempotent and keep their meaning', problems.join('\n'))
    : ok(`${samples.length - unparsed} templates and docs samples are formatted, idempotent and keep their meaning (${unparsed} deliberate errors skipped)`);
}

// Tutorial: every top-level declaration shown in the chapters, in order, with
// later versions replacing earlier ones, must build into one working project.
const tdir = path.join(ROOT, 'docs/tutorial');
if (fs.existsSync(tdir)) {
  console.log('\nTutorial (built as one project)');
  const DECL = /^(app|model|store|client|service|api|page|component|layout|test)\s+("[^"]*"|\w+)/;
  const latest = new Map();
  for (const f of fs.readdirSync(tdir).filter((x) => x.endsWith('.md')).sort()) {
    const md = fs.readFileSync(path.join(tdir, f), 'utf8');
    for (const m of md.matchAll(/```cluub\n([\s\S]*?)```/g)) {
      let cur = null;
      for (const line of m[1].split('\n')) {
        const h = line.match(DECL);
        if (h) { cur = { key: `${h[1]} ${h[2]}`, lines: [line] }; latest.set(cur.key, cur); }
        else if (cur) cur.lines.push(line);
      }
    }
  }
  const files = {};
  [...latest.values()].forEach((d, i) => { files[`tutorial-${String(i).padStart(2, '0')}-${d.key.replace(/\W+/g, '-')}.clb`] = d.lines.join('\n') + '\n'; });
  const r = compile(files);
  if (!latest.size) bad('tutorial has no declarations');
  else if (!r.ok) bad(`tutorial project compiles (${latest.size} declarations)`, formatAll(r.diagnostics.filter((d) => d.severity === 'error'), r.sources));
  else {
    const g = compile({ ...files, ...generateTests(r.decls) });
    const res = g.ok ? await runTests({ serverCode: g.server, clientCode: g.client }) : null;
    if (!res) bad('tutorial generated tests compile', formatAll(g.diagnostics.filter((d) => d.severity === 'error'), g.sources));
    else if (res.failed) bad(`tutorial tests`, res.results.filter((x) => !x.ok).map((x) => `${x.name}: ${x.error.message}`).join('\n'));
    else ok(`tutorial builds as one project (${latest.size} declarations) and ${res.passed} tests pass`);
  }
}

// Full-stack example: the page's blocks, each under a "### `path.clb`" heading, are exactly the files
// of docs/examples/repair-cafe, and together they build one project whose tests pass.
{
  console.log('\nFull-stack example (docs/guide/full-stack-example.md = docs/examples/repair-cafe)');
  const page = path.join(ROOT, 'docs/guide/full-stack-example.md');
  const dir = path.join(ROOT, 'docs/examples/repair-cafe');
  const fromPage = {};
  const problems = [];
  let heading = null;
  const lines = fs.readFileSync(page, 'utf8').split('\n');
  for (let i = 0; i < lines.length; i++) {
    const h = lines[i].match(/^#{2,4} `([\w/.-]+\.clb)`$/);
    if (h) { heading = h[1]; continue; }
    if (lines[i] !== '```cluub') continue;
    let end = i + 1;
    while (end < lines.length && lines[end] !== '```') end++;
    const code = lines.slice(i + 1, end).join('\n') + '\n';
    if (!heading) problems.push(`line ${i + 1}: a cluub block that is not under a "### \`path.clb\`" heading`);
    else if (heading in fromPage) problems.push(`line ${i + 1}: a second block for ${heading}`);
    else fromPage[heading] = code;
    i = end;
  }
  const fromFolder = {};
  const readDir = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) {
    const full = path.join(d, e.name);
    const rel = path.relative(dir, full).split(path.sep).join('/');
    if (e.isDirectory()) { if (rel !== 'tests/generated') readDir(full); } else if (e.name.endsWith('.clb')) fromFolder[rel] = fs.readFileSync(full, 'utf8');
  } };
  readDir(dir);
  for (const f of Object.keys(fromFolder)) if (!(f in fromPage)) problems.push(`${f} is in the folder but not on the page`);
  for (const f of Object.keys(fromPage)) if (!(f in fromFolder)) problems.push(`${f} is on the page but not in the folder`);
  else if (fromPage[f] !== fromFolder[f]) problems.push(`${f} differs between the page and the folder`);
  problems.length ? bad('the page shows exactly the files of the example project', problems.join('\n'))
    : ok(`the page shows exactly the ${Object.keys(fromFolder).length} files of the example project`);
  let r = compile(fromFolder, { enforceFolders: true });
  if (!r.ok) bad('example compiles', formatAll(r.diagnostics.filter((d) => d.severity === 'error'), r.sources));
  else {
    const typeWarnings = r.diagnostics.filter((d) => ['W110', 'W111'].includes(d.code));
    typeWarnings.length ? bad('example: no type warnings', formatAll(typeWarnings, r.sources)) : ok(`example compiles with no type warnings (${r.diagnostics.length} suggestions)`);
    r = compile({ ...fromFolder, ...generateTests(r.decls) }, { enforceFolders: true });
    const res = r.ok ? await runTests({ serverCode: r.server, clientCode: r.client }) : null;
    if (!res) bad('example generated tests compile', formatAll(r.diagnostics.filter((d) => d.severity === 'error'), r.sources));
    else if (res.failed) bad('example tests', res.results.filter((x) => !x.ok).map((x) => `${x.name}: ${x.error.message}`).join('\n'));
    else ok(`example: ${res.passed} hand-written and generated tests pass`);
  }
}

// Reference coverage: every keyword the compiler knows is documented.
console.log('\nReference coverage');
{
  const ref = (f) => { const p = path.join(ROOT, 'docs/reference', f); return fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : null; };
  const checks = [
    ['declarations have their own page', DECL_KEYWORDS.filter((k) => !ref(`${k}.md`))],
    ['view elements in view-elements.md', ALL_TAGS.concat(['slot']).filter((t) => !(ref('view-elements.md') || '').includes('`' + t))],
    ['properties in properties-events.md', PROP_KEYS.filter((t) => !(ref('properties-events.md') || '').includes('`' + t))],
    ['events in properties-events.md', ['click', 'change', 'input', 'enter', 'submit', 'blur', 'focus'].filter((t) => !(ref('properties-events.md') || '').includes(t))],
    ['built-ins in builtins.md', Object.keys(BUILTINS).filter((t) => t !== 'app' && !(ref('builtins.md') || '').includes('`' + t))],
    ['store methods in store.md', Object.keys(STORE_METHODS).filter((t) => !(ref('store.md') || '').includes(t + '('))],
    ['types in types.md', BUILTIN_TYPES.filter((t) => !(ref('types.md') || '').includes('`' + t))],
    ['error codes in errors.md', Object.keys(CODES).filter((c) => !(ref('errors.md') || '').includes(c))],
  ];
  for (const [label, missing] of checks) missing.length ? bad(label, `missing: ${missing.join(', ')}`) : ok(label);
}

// Claude skills: valid frontmatter, and shipped into every new project.
console.log('\nClaude skills');
{
  const os = await import('node:os');
  const check = (dir, label) => {
    const names = fs.existsSync(dir) ? fs.readdirSync(dir).filter((n) => fs.existsSync(path.join(dir, n, 'SKILL.md'))) : [];
    const invalid = names.filter((n) => { const t = fs.readFileSync(path.join(dir, n, 'SKILL.md'), 'utf8'); return !new RegExp(`^---\\nname: ${n}\\ndescription: .{40,}\\n---\\n`).test(t); });
    if (!names.length) invalid.push('(none found)');
    invalid.length ? bad(`${label} have valid frontmatter`, `invalid: ${invalid.join(', ')}`) : ok(`${label}: ${names.length} skills with valid frontmatter`);
    return names;
  };
  const appSkills = check(path.join(ROOT, 'skills'), 'app skills');
  check(path.join(ROOT, '.claude/skills'), 'repo skills');
  const { createProject } = await import('../cli/new.js');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cluub-skills-'));
  const { dest } = createProject('skilltest', { template: 'blank', cwd: tmp });
  const shipped = fs.readdirSync(path.join(dest, '.claude/skills'));
  (shipped.length === appSkills.length && fs.existsSync(path.join(dest, 'CLAUDE.md'))) ? ok(`new projects get ${shipped.length} skills and CLAUDE.md`) : bad('new projects get the skills and CLAUDE.md', `got ${shipped.length}`);
  fs.rmSync(tmp, { recursive: true, force: true });
}

}

if (PART === 'regressions') {
console.log('\nRegressions');
await runRegressions(ok, bad);
}

if (PART === 'language') {
console.log('\nEdges of the language (tests/edges.js)');
const { runEdges } = await import('./edges.js');
await runEdges(ok, bad);
}

if (PART === 'demos') {
  const { checkDemos } = await import('./demos.js');
  await checkDemos({ ok, bad });
}

if (PART === 'faults') {
console.log('\nWhen things go wrong (tests/faults.js)');
const { runFaults } = await import('./faults.js');
await runFaults(ok, bad);
}

if (PART === 'speed') {
console.log('\nSpeed (caching, preloading, server rendering, hydration)');
const { runSpeed } = await import('./speed.js');
await runSpeed(ok, bad);
}

if (PART === 'editor') {
console.log('\nVS Code extension (editors/vscode/extension.js with a fake vscode module and a real cluub lsp)');
{
  // VS Code runs its extensions with Node.
  if (globalThis.Bun || globalThis.Deno) ok('skipped: the extension only runs on Node');
  else { const { runVscodeTests } = await import('./vscode.js'); await runVscodeTests(ok, bad); }
}

}

if (PART === 'language') {
console.log('\nConformance suite (tests/conformance)');
{
  const { runConformance } = await import('./conformance.js');
  const results = await runConformance({ compile, runTests });
  const failed = results.filter((r) => !r.ok);
  failed.length ? bad(`conformance: ${failed.length} of ${results.length} programs fail`, failed.map((r) => `${r.name}: ${r.detail}`).join('\n'))
    : ok(`${results.length} conformance programs (${results.filter((r) => r.detail.startsWith('reports')).length} expect diagnostics)`);
}

console.log('\nFuzzing (tests/fuzz.js, fixed seed)');
{
  const { runFuzz } = await import('./fuzz.js');
  const started = Date.now();
  const failures = await runFuzz({ seed: 1, count: 60, mutants: 8 });
  failures.length ? bad(`fuzz: ${failures.length} failure(s)`, failures.slice(0, 3).map((f) => `seed ${f.seed} round ${f.round} (${f.kind}): ${f.problems.join('; ')}`).join('\n'))
    : ok(`60 generated programs and 480 mutants keep every property (${Date.now() - started}ms; longer runs: node tests/fuzz.js --seed N --count 5000)`);
}

console.log('\nTheme');
{
  const css = fs.readFileSync(path.join(ROOT, 'runtime/theme.css'), 'utf8');
  const js = fs.readFileSync(path.join(ROOT, 'runtime/client.js'), 'utf8') + fs.readFileSync(path.join(ROOT, 'compiler/codegen.js'), 'utf8');
  const used = [...new Set([...js.matchAll(/class:\s*'([a-z-]+)'|"(row|col|card|grid|badge|spinner)"/g)].map((m) => m[1] || m[2]))];
  const missing = used.filter((c) => !new RegExp(`\\.${c}\\b`).test(css));
  if (missing.length) bad('theme defines every class the runtime uses', `missing: ${missing.join(', ')}`);
  else ok(`theme defines all ${used.length} runtime classes (${used.join(', ')})`);
}

}

if (failures) console.log(`\n\x1b[31m${failures} failure(s) in ${PART}\x1b[0m`);
process.exit(failures ? 1 : 0);
