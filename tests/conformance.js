// Conformance suite runner. Every program in tests/conformance/<area>/*.clb is one check:
//   * a program whose first line is `# expect: E105, E201` must fail to compile with exactly those
//     error codes (each code once in the list; the order does not matter; warnings are ignored);
//   * any other program must compile with no errors, and its own `test` blocks must all pass
//     (at least one must run).
// Any implementation can use it: pass its own `compile` and `runTests` to runConformance(), or run
//   node tests/conformance.js [folder] [--impl path/to/module.js]
// where the module exports compile(files) -> { ok, diagnostics: [{ code, severity }], server, client }
// and runTests({ serverCode, clientCode }) -> { passed, failed, results: [{ name, ok, error }] }.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const CONFORMANCE_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), 'conformance');

// The expected error codes of a program, or null when it must compile and pass its tests.
export function expectedCodes(src) {
  const m = String(src).match(/^#\s*expect:\s*(.*)$/m);
  return m ? m[1].split(',').map((s) => s.trim()).filter(Boolean).sort() : null;
}

export function listPrograms(dir = CONFORMANCE_DIR) {
  const out = [];
  const walk = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) { const f = path.join(d, e.name); if (e.isDirectory()) walk(f); else if (e.name.endsWith('.clb')) out.push(f); } };
  walk(dir);
  return out.map((f) => ({ name: path.relative(dir, f).split(path.sep).join('/'), src: fs.readFileSync(f, 'utf8') }));
}

// Returns [{ name, ok, detail }] for every program.
export async function runConformance({ compile, runTests, dir = CONFORMANCE_DIR } = {}) {
  if (!compile || !runTests) {
    ({ compile } = await import('../compiler/index.js'));
    ({ runTests } = await import('../runtime/testing.js'));
  }
  const results = [];
  for (const { name, src } of listPrograms(dir)) {
    const file = path.basename(name);
    const want = expectedCodes(src);
    let r;
    try { r = compile({ [file]: src }); } catch (e) { results.push({ name, ok: false, detail: `the compiler crashed: ${e.message}` }); continue; }
    const errors = r.diagnostics.filter((d) => d.severity === 'error');
    const got = [...new Set(errors.map((d) => d.code))].sort();
    if (want) {
      const ok = !r.ok && got.join() === want.join();
      results.push({ name, ok, detail: ok ? `reports ${want.join(', ')}` : `expected ${want.join(', ')}, got ${got.join(', ') || 'no errors'}${errors.length ? ': ' + errors.map((d) => `${d.code} ${d.line}:${d.col} ${d.message}`).join('; ') : ''}` });
      continue;
    }
    if (!r.ok) { results.push({ name, ok: false, detail: `does not compile: ${errors.map((d) => `${d.code} ${d.line}:${d.col} ${d.message}`).join('; ')}` }); continue; }
    let res;
    try { res = await runTests({ serverCode: r.server, clientCode: r.client }); } catch (e) { results.push({ name, ok: false, detail: `the test run crashed: ${e.message}` }); continue; }
    const failed = res.results.filter((x) => !x.ok);
    results.push({ name, ok: !failed.length && res.passed > 0, detail: failed.length ? failed.map((x) => `${x.name}: ${x.error.message}`).join('\n') : res.passed ? `${res.passed} test${res.passed === 1 ? '' : 's'} pass` : 'no tests ran' });
  }
  return results;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const i = process.argv.indexOf('--impl');
  const impl = i > 0 ? await import(pathToFileURL(path.resolve(process.argv[i + 1])).href) : {};
  const dir = process.argv.slice(2).find((a, k, all) => !a.startsWith('--') && all[k - 1] !== '--impl');
  const results = await runConformance({ compile: impl.compile, runTests: impl.runTests, dir: dir ? path.resolve(dir) : CONFORMANCE_DIR });
  for (const r of results) console.log(`${r.ok ? '✓' : '✗'} ${r.name}${r.ok ? '' : '\n    ' + r.detail.replace(/\n/g, '\n    ')}`);
  const bad = results.filter((r) => !r.ok).length;
  console.log(`\n${results.length - bad}/${results.length} conformance programs pass`);
  process.exit(bad ? 1 : 0);
}
