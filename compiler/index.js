// Public compiler API. Pure and browser-safe: give it sources, get JS + diagnostics.
import { parse } from './parser.js';
import { check } from './checker.js';
import { generate } from './codegen.js';
import { Reporter, CluubError, formatDiagnostic, CODES } from './diagnostics.js';

export { formatDiagnostic, CODES };
export { generateTests } from './testgen.js';
export { explain } from './explain.js';
export { sourceMap } from './sourcemap.js';
export { migrate, findDeprecations, DEPRECATIONS } from './migrate.js';
import { findDeprecations } from './migrate.js';
export { format } from './format.js';
export { fix } from './fix.js';

const now = () => (globalThis.performance ?? Date).now();

// Parses one file: its syntax tree (null when it could not be parsed), the diagnostics of the parse
// (and of deprecated forms), and the declarations that failed to parse.
function parseFile(file, src, opts) {
  const diags = [];
  let prog = null;
  try {
    prog = parse(src, file);
    // W109: a deprecated form, with its replacement (`cluub migrate` rewrites them all).
    for (const d of findDeprecations(src, file, opts.deprecations)) diags.push({ severity: 'warning', code: 'W109', message: `${d.message} It is deprecated since Cluub ${d.since}${d.removal ? ` and will be removed in ${d.removal}` : ''}.`, hint: `${d.hint || `Write \`${d.replacement}\` instead.`} \`cluub migrate\` rewrites every deprecated form for you.`, file, line: d.line, col: d.col, length: d.length });
    for (const d of prog.errors) diags.push({ severity: 'error', ...d });
  }
  catch (e) {
    if (e instanceof CluubError) diags.push({ severity: 'error', ...e.diag, file: e.diag.file || file });
    else throw e;
  }
  return { prog, diags, failed: prog ? prog.failed : [] };
}

// Checks the parsed files together, then generates the code.
function link(parsed, files, opts, started) {
  const rep = new Reporter();
  const programs = [];
  const failed = []; // declarations that could not be parsed
  for (const p of parsed) {
    if (p.prog) programs.push(p.prog);
    rep.items.push(...p.diags.map((d) => ({ ...d })));
    failed.push(...p.failed);
  }
  const decls = programs.flatMap((p) => p.decls);
  const apps = decls.filter((d) => d.kind === 'App');
  if (apps.length > 1) rep.error({ code: 'E101', message: 'Only one `app` declaration is allowed per project.', file: apps[1].file, line: apps[1].line, col: apps[1].col, hint: 'Keep a single `app` in app.clb.' });
  check(programs, rep, opts);
  // Don't pile "unknown name" errors on top of a declaration that failed to parse.
  if (failed.length) rep.items = rep.items.filter((d) => !(['E104', 'E105', 'E106', 'E116'].includes(d.code) && failed.some((n) => d.message.includes(`"${n}"`))));

  const result = {
    ok: !rep.hasErrors,
    diagnostics: rep.items.sort((a, b) => (a.file || '').localeCompare(b.file || '') || (a.line || 0) - (b.line || 0)),
    decls, app: apps[0] || null, sources: files,
  };
  if (result.ok) Object.assign(result, generate(decls, apps[0], opts));
  result.ms = Math.round((now() - started) * 10) / 10;
  return result;
}

// files: { "models/todo.clb": "model Todo ...", ... }
export function compile(files, opts = {}) {
  const started = now();
  return link(Object.entries(files).map(([file, src]) => parseFile(file, src, opts)), files, opts, started);
}

// An incremental compiler for watch loops (`cluub dev`, editors, the playground). update(files) takes
// every file of the project, like compile(), and returns the same result; a file whose path and text are
// the same as in the previous update is not parsed again (its syntax tree is reused). Checking and code
// generation run on every update: they look across files, and they are fast. `result.parsed` lists the
// files this update parsed. Pure and browser-safe, like compile().
export function createCompiler(opts = {}) {
  let cache = new Map(); // file → { src, parsed }
  return {
    update(files) {
      const started = now();
      const next = new Map();
      const parsed = [];
      for (const [file, src] of Object.entries(files)) {
        const hit = cache.get(file);
        if (hit && hit.src === src) { next.set(file, hit); continue; }
        next.set(file, { src, parsed: parseFile(file, src, opts) });
        parsed.push(file);
      }
      cache = next; // removed files are dropped
      const result = link([...next.values()].map((e) => e.parsed), files, opts, started);
      result.parsed = parsed;
      return result;
    },
    // Forgets every parsed file: the next update parses them all.
    reset() { cache = new Map(); },
  };
}

export function formatAll(diags, sources, color = false) {
  return diags.map((d) => formatDiagnostic(d, sources, color)).join('\n');
}
