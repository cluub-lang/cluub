// The Cluub command line. Zero dependencies.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { compile, createCompiler, formatAll, formatDiagnostic, generateTests, explain, CODES, sourceMap, migrate, format, fix } from '../compiler/index.js';
import { createProject } from './new.js';
import { shrinkJs, shrinkCss } from './shrink.js';
import { numberServices } from '../compiler/numbers.js';

const HOME = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const VERSION = JSON.parse(fs.readFileSync(path.join(HOME, 'package.json'), 'utf8')).version;
const color = process.stdout.isTTY && !process.env.NO_COLOR;
const c = (code, s) => (color ? `\x1b[${code}m${s}\x1b[0m` : s);
const bold = (s) => c(1, s), dim = (s) => c(2, s), green = (s) => c(32, s), red = (s) => c(31, s), yellow = (s) => c(33, s), cyan = (s) => c(36, s);

const argv = process.argv.slice(2);
// `cluub --help`, `cluub -h`, `cluub --version` and `cluub -v` are the help and version commands.
const TOP = { '--help': 'help', '-h': 'help', '--version': 'version', '-v': 'version' };
const [cmd = 'help', ...rest] = TOP[argv[0]] ? [TOP[argv[0]], ...argv.slice(1)] : argv;
// Every option the commands read. A switch never takes the next word; an option with a value always does.
const BOOLEAN = ['replace', 'no-generate', 'help', 'record-ai', 'docker', 'gitlab', 'azure', 'deploy', 'dry-run', 'fix', 'check', 'coverage'];
const VALUED = { template: 'showcase', db: 'sqlite', port: '3000', out: 'backups/today', for: 'qa', workers: '4', 'min-score': '80', using: 'claude' };
const SHORT = { h: 'help', t: 'template' };
const fail = (m) => { console.error(red(`✗ ${m}`)); process.exit(1); };
const flags = {}; const args = [];
for (let i = 0; i < rest.length; i++) {
  const a = rest[i];
  if (a === '--') { args.push(...rest.slice(i + 1)); break; }
  if (!/^--?[a-zA-Z]/.test(a)) { args.push(a); continue; }
  const eq = a.indexOf('=');
  const raw = eq === -1 ? a : a.slice(0, eq);
  const k = raw.startsWith('--') ? raw.slice(2) : SHORT[raw.slice(1)];
  const inline = eq === -1 ? undefined : a.slice(eq + 1);
  if (!k || !(BOOLEAN.includes(k) || Object.hasOwn(VALUED, k) || k === 'inspect' || k === 'mutate')) fail(`Unknown option ${raw}. Run \`cluub ${cmd === 'help' ? '' : `${cmd} `}--help\` to see the options.`);
  if (inline !== undefined) flags[k] = inline;
  // --inspect takes a port only when one follows (`cluub test --inspect orders` filters by "orders").
  // --mutate takes a count only when a number follows (`cluub test --mutate orders` filters by "orders").
  else if (k === 'inspect' || k === 'mutate') flags[k] = /^\d+$/.test(rest[i + 1] || '') ? rest[++i] : true;
  else if (BOOLEAN.includes(k)) flags[k] = true;
  else flags[k] = rest[i + 1] !== undefined && !/^--?[a-zA-Z]/.test(rest[i + 1]) ? rest[++i] : true;
}
// A switch written as --fix=false (or no, n, 0) is off; any other value turns it on.
for (const k of BOOLEAN) {
  if (typeof flags[k] === 'string') flags[k] = !/^(no|n|false|0|off)$/i.test(flags[k]);
}
if (typeof flags.mutate === 'string' && /^(no|n|false|off|0)$/i.test(flags.mutate)) flags.mutate = false;
// An option that needs a value but got none.
for (const [k, example] of Object.entries(VALUED)) {
  if (flags[k] === true || flags[k] === '') fail(`--${k} needs ${k === 'min-score' ? 'a percentage from 0 to 100' : 'a value'}, like --${k} ${example}.`);
}
if (flags.port !== undefined && !(/^\d+$/.test(flags.port) && Number(flags.port) <= 65535)) fail(`--port needs a port number from 0 to 65535, like --port 3000 (got "${flags.port}").`);

const commands = {
  help, version: () => console.log(`cluub ${VERSION}`), new: newProject, build, dev, start, test, check, explain: explainCmd, ci: ciCmd, make, errors: errorsCmd, ai: aiCmd,
  backup: backupCmd, restore: restoreCmd, migrate: migrateCmd, fmt: fmtCmd, fix: fixCmd,
  lsp: async () => (await import('./lsp.js')).startServer(),
};
const run = flags.help && cmd !== 'help' && commands[cmd] ? () => help(cmd) : commands[cmd] || (() => { console.error(red(`Unknown command "${cmd}".`) + ` Run ${cyan('cluub help')} to see all commands.`); process.exit(1); });
Promise.resolve().then(run).catch((e) => { console.error(red(`✗ ${e.message}`)); if (process.env.CLUUB_DEBUG) console.error(e.stack); process.exit(1); });

// `cluub <command> --help` shows only that command's lines (and does nothing else).
function help(only = null) {
  const text = helpText();
  if (only) {
    const lines = text.split('\n');
    const mine = [];
    for (let i = 0; i < lines.length; i++) {
      if (!lines[i].startsWith(`  cluub ${only}`) || (lines[i][`  cluub ${only}`.length] || ' ') !== ' ') continue;
      mine.push(lines[i]);
      while (lines[i + 1]?.startsWith('              ')) mine.push(lines[++i]); // its continued lines
    }
    if (mine.length) { console.log(`\n${mine.join('\n')}\n\nRun ${cyan('cluub help')} to see all commands.\n`); return; }
  }
  console.log(text);
}

function helpText() {
  return `
${bold('Cluub')} ${dim(VERSION)}: one language for frontend, backend and AI.

${bold('Start')}
  cluub new <name> [--template|-t app|ai-chat|blank|showcase]   Create a project
              [--db json|sqlite|postgres|mysql|mongo] Where the stores keep their data (default json)
              [--fix]                              \`npm run dev\` fixes safe problems on every save
  cluub dev [--port 3000] [--fix]                   Run with live reload (--fix: fix problems on every save)
  cluub dev --inspect[=9229]                        Also open the debugger (breakpoints in .clb files)
  cluub make "<what you want>"                      Let AI write or change code for you

${bold('Quality')}
  cluub check                                       Find errors and get suggestions
  cluub fix [--dry-run]                             Fix the problems that have one safe fix
  cluub fmt [file|folder] [--check]                 Format .clb files (--check: list, don't write)
  cluub test [filter] [--no-generate]               Generate and run tests (frontend + backend)
  cluub test --inspect[=9229] [filter]              Wait for a debugger, then run the tests
  cluub test --coverage                             Also report which backend .clb lines ran
                                                    (and write coverage/lcov.info)
  cluub test --mutate[=N] [--min-score X]           Change service/api code (at most N times) and
                                                    report the changes the tests don't notice
  cluub test --record-ai                           Run tests against the real AI and save replies
                                                    in tests/ai-replies.json (replayed by \`cluub test\`)
  cluub explain [--for po|ba|qa|dev] [--out file]   Explain the project in plain English
  cluub lsp                                         Language server for editors (stdio)

${bold('AI keys')} ${dim('(bring your own key; Cluub never ships or proxies one)')}
  cluub ai                                          Show which provider keys are set
  cluub ai set <claude|openai|gemini>               Save a key in .env (asked for privately)
  cluub ai use <provider[:model]>                   Choose the default provider and model
  cluub ai test [provider]                          Check that a key works (one tiny request)
  cluub ai remove <provider>                        Delete a key from .env

${bold('Ship')}
  cluub ci [--gitlab | --azure] [--deploy]          Write a CI pipeline (GitHub Actions, GitLab CI or Azure Pipelines)
  cluub build [--docker]                            Compile to dist/ (--docker: add Dockerfile + compose)
  cluub start [--port 3000] [--workers N|auto]      Run the built app (N processes share the port)
  cluub backup [--out folder]                       Save every saved store (and uploads) as JSON
  cluub restore <folder> [--replace]                Load a backup into the stores
  cluub errors [CODE]                               Look up an error code
  cluub migrate [--dry-run]                         Rewrite deprecated syntax to the current spelling
`;
}

// ---------- project helpers ----------
function findRoot() {
  let dir = process.cwd();
  for (;;) {
    if (fs.existsSync(path.join(dir, 'app.clb'))) return dir;
    const up = path.dirname(dir);
    if (up === dir) throw new Error('No Cluub project here (no app.clb found). Create one with `cluub new my-app`.');
    dir = up;
  }
}

function readSources(root, { withGenerated = false, withTests = true } = {}) {
  const files = {};
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (e.name.startsWith('.') || ['dist', 'node_modules'].includes(e.name)) continue;
      const full = path.join(dir, e.name);
      const rel = path.relative(root, full).split(path.sep).join('/');
      if (e.isDirectory()) {
        if (rel === 'tests/generated' && !withGenerated) continue;
        if (rel === 'tests' && !withTests) continue;
        walk(full);
      } else if (e.name.endsWith('.clb')) files[rel] = fs.readFileSync(full, 'utf8');
    }
  };
  walk(root);
  return files;
}

function report(result, { quiet = false } = {}) {
  const errors = result.diagnostics.filter((d) => d.severity === 'error');
  const shown = quiet ? errors : result.diagnostics;
  if (shown.length) console.log(formatAll(shown, result.sources, color));
  const warnings = result.diagnostics.filter((d) => d.severity === 'warning').length;
  const hints = result.diagnostics.filter((d) => d.severity === 'hint').length;
  if (errors.length) console.log(red(bold(`✗ ${errors.length} error${errors.length > 1 ? 's' : ''}`)) + dim(` · ${warnings} warnings · ${hints} suggestions`));
  return errors.length === 0;
}

function compileProject(root, opts = {}) {
  const sources = readSources(root, opts);
  return compile(sources, { enforceFolders: true });
}

function writeDist(root, result, { dev = false, build = null } = {}) {
  const dist = path.join(root, 'dist');
  const pub = path.join(dist, 'public');
  fs.rmSync(dist, { recursive: true, force: true });
  for (const d of [path.join(pub, '_cluub', 'runtime'), path.join(pub, '_cluub', 'compiler'), path.join(dist, 'runtime'), path.join(dist, 'compiler')]) fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(path.join(dist, 'server.js'), result.server);
  // The server's source map, with the .clb text: stack traces and debuggers name .clb lines. It stays
  // outside public/, so it is never served.
  fs.writeFileSync(path.join(dist, 'server.js.map'), JSON.stringify(sourceMap(result.server, { file: 'server.js', sources: result.sources, sourceRoot: '../' })));
  if (result.npm) {
    fs.writeFileSync(path.join(dist, 'npm.mjs'), result.npm);
    let deps = {};
    try { const pj = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')); deps = { ...pj.dependencies, ...pj.devDependencies }; } catch { /* no package.json */ }
    const pkgs = [...result.npm.matchAll(/from "([^"]+)"/g)].map((m) => m[1]);
    for (const p of pkgs) { const base = p.startsWith('@') ? p.split('/').slice(0, 2).join('/') : p.split('/')[0]; if (!deps[base]) console.log(yellow(`! The npm package "${base}" is not in package.json. Run \`npm install ${base}\` so builds and deployments get it.`)); }
  }
  // The source map points browser dev tools and error locations at the .clb files. Development embeds
  // the .clb text of the pages, components and models (sourcesContent); a build only names files and lines.
  // A build puts each page in its own file (loaded on first visit); development keeps one bundle.
  const split = !dev && Object.keys(result.pageModules || {}).length > 1;
  const main = split ? result.clientShell : result.client;
  const map = sourceMap(main, { file: 'app.client.js', lineOffset: 1, sources: dev ? result.sources : null });
  fs.writeFileSync(path.join(pub, '_cluub', 'app.client.js'), `export default function (R) {\n${main}}\n//# sourceMappingURL=app.client.js.map\n`);
  fs.writeFileSync(path.join(pub, '_cluub', 'app.client.js.map'), JSON.stringify(map));
  if (split) {
    fs.mkdirSync(path.join(pub, '_cluub', 'pages'), { recursive: true });
    for (const [name, code] of Object.entries(result.pageModules)) {
      fs.writeFileSync(path.join(pub, '_cluub', 'pages', `${name}.js`), `export default function (R, shared) {\n${code}}\n//# sourceMappingURL=${name}.js.map\n`);
      // The code of its parts that never change: loaded only by a browser that didn't get them as HTML.
      if (result.pageParts?.[name]) fs.writeFileSync(path.join(pub, '_cluub', 'pages', `${name}.still.js`), `export default function (R) {\n${result.pageParts[name]}}\n`);
      fs.writeFileSync(path.join(pub, '_cluub', 'pages', `${name}.js.map`), JSON.stringify(sourceMap(code, { file: `${name}.js`, lineOffset: 1 })));
    }
  }
  // The whole frontend for the server, which draws each page's first view (runtime/render.js).
  if (dev) fs.writeFileSync(path.join(dist, 'client.js'), result.client);
  else {
    // Both programs as modules, so that a built app makes no code from text (see programModule in runtime/node.js).
    // Actions that only calculate also come as WebAssembly (compiler/numbers.js); the server uses that when it can.
    const numbers = numberServices(result.decls), extra = { server: Object.keys(numbers).length ? `export const numbers = ${JSON.stringify(numbers)};\n` : '', client: '' };
    for (const [name, code] of [['server', result.server], ['client', result.client]]) {
      fs.writeFileSync(path.join(dist, `${name}.mjs`), `// Made by cluub build.\nexport default function (R) {\n${code}}\n${extra[name]}//# sourceMappingURL=${name}.mjs.map\n`);
      fs.writeFileSync(path.join(dist, `${name}.mjs.map`), JSON.stringify(sourceMap(code, { file: `${name}.mjs`, lineOffset: 2, sources: result.sources, sourceRoot: '../' })));
    }
  }
  // Browser runtime
  for (const f of ['runtime/client.js', 'runtime/base.js', 'runtime/errors.js', 'runtime/messages.js', 'compiler/suggest.js']) {
    const text = fs.readFileSync(path.join(HOME, f), 'utf8');
    fs.writeFileSync(path.join(pub, '_cluub', f), dev ? text : shrinkJs(text));
  }
  const css = fs.readFileSync(path.join(HOME, 'runtime', 'theme.css'), 'utf8');
  fs.writeFileSync(path.join(pub, '_cluub', 'theme.css'), dev ? css : shrinkCss(css));
  fs.writeFileSync(path.join(pub, '_cluub', 'themes.css'), result.themes || '');
  // Server runtime, so `node dist/start.mjs` runs without Cluub installed
  for (const f of ['node.js', 'client.js', 'render.js', 'saml.js', 'postgres.js', 'mysql.js', 'mongo.js', 'email.js', 'files.js', 'observe.js', 'base.js', 'core.js', 'errors.js', 'messages.js', 'ai.js']) fs.copyFileSync(path.join(HOME, 'runtime', f), path.join(dist, 'runtime', f));
  fs.copyFileSync(path.join(HOME, 'compiler', 'suggest.js'), path.join(dist, 'compiler', 'suggest.js'));
  fs.writeFileSync(path.join(dist, 'start.mjs'), `// Runs the built app with plain Node: node dist/start.mjs
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runServer } from './runtime/node.js';
const dist = path.dirname(fileURLToPath(import.meta.url));
// CLUUB_WORKERS=4 (or auto, one per CPU core): that many processes share the port.
const srv = await runServer({ root: path.resolve(dist, '..'), dist, port: process.env.PORT ? Number(process.env.PORT) : undefined });
if (!srv.worker) {
  console.log(\`Running at http://localhost:\${srv.port}\`);
  // Docker, Kubernetes and systemd stop with SIGTERM: finish the requests in flight, then exit.
  for (const sig of ['SIGTERM', 'SIGINT']) process.once(sig, () => srv.shutdown().then(() => process.exit(0), () => process.exit(1)));
}
`);
  fs.writeFileSync(path.join(pub, '_cluub', 'boot.js'), `import { bootClient } from './runtime/client.js';
import program from './app.client.js';
// Requests that change something carry the CSRF token from the cluub_csrf cookie (the server checks it
// for signed-in visitors). A first request without the cookie gets one with its 403, and is sent again.
const csrf = () => /(?:^|;\\s*)cluub_csrf=([^;]+)/.exec(document.cookie)?.[1] || '';
// GET api calls started at the same moment (a page loading its data) travel together in one
// POST /_cluub/batch, 20 at most per batch; a single call, or anything the server can't batch (a stream),
// goes on its own. Calls with different extra headers (an end user's AI key) are batched apart.
let queue = null;
const single = (it) => request('GET', it.url, null, it.extra, true, false).then(it.resolve, it.reject);
async function sendBatch(items) {
  if (items.length === 1) return single(items[0]);
  try {
    const res = await fetch('/_cluub/batch', { method: 'POST', headers: { ...items[0].extra, 'x-cluub-csrf': csrf(), 'content-type': 'application/json' }, body: JSON.stringify({ requests: items.map((i) => ({ url: i.url })) }) });
    if (!res.ok) throw new Error(String(res.status));
    const { responses } = await res.json();
    items.forEach((it, n) => { const r = responses[n]; if (!r || r.again) single(it); else it.resolve({ status: r.status, body: r.body }); });
  } catch { items.forEach(single); }
}
const batched = (url, extra) => new Promise((resolve, reject) => {
  if (!queue) {
    queue = [];
    setTimeout(() => {
      const items = queue; queue = null;
      const groups = new Map();
      for (const it of items) { const k = JSON.stringify(it.extra); if (!groups.has(k)) groups.set(k, []); groups.get(k).push(it); }
      for (const g of groups.values()) for (let i = 0; i < g.length; i += 20) sendBatch(g.slice(i, i + 20));
    }, 0);
  }
  queue.push({ url, extra, resolve, reject });
});
const request = async (method, url, body, extra = {}, retry = true, batch = true) => {
  if (method === 'GET' && batch && url.startsWith('/') && !url.startsWith('/_cluub/')) return batched(url, extra);
  const token = method === 'GET' ? {} : { 'x-cluub-csrf': csrf() };
  const res = method === 'UPLOAD'
    ? await fetch(url, { method: 'POST', headers: { ...extra, ...token, 'content-type': body.type || 'application/octet-stream', 'x-file-name': encodeURIComponent(body.name) }, body: body.bytes })
    : await fetch(url, { method, headers: { ...extra, ...token, ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
  if (res.status === 403 && retry && res.headers.get('x-cluub-csrf') === 'retry') return request(method, url, body, extra, false);
  if (res.headers.get('x-cluub-stream')) return { status: res.status, stream: (async function* () { const d = new TextDecoder(); for await (const b of res.body) yield d.decode(b, { stream: true }); })() };
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
};
// Live updates (pages with \`when "x" changes\`): a WebSocket that reconnects, then asks the page to catch up.
const live = (cb) => {
  let ws, tries = 0, stopped = false, at = preloaded ? '?at=' + encodeURIComponent(preloaded.at) : '';
  const open = () => {
    ws = new WebSocket(\`\${location.protocol === 'https:' ? 'wss' : 'ws'}://\${location.host}/_cluub/live\${at}\`);
    ws.onopen = () => { if (tries) cb('*'); tries = 0; at = ''; };
    ws.onmessage = (e) => { try { cb(JSON.parse(e.data).changed); } catch { /* not for us */ } };
    ws.onclose = () => { if (!stopped) setTimeout(open, Math.min(30000, 500 * 2 ** tries++)); };
  };
  open();
  return () => { stopped = true; ws.close(); };
};
// What the server sent with the page: whether it drew the first view, and the answers it used for that.
const sent = document.getElementById('cluub-data');
const preloaded = sent ? JSON.parse(sent.textContent) : null;
sent?.remove();
// Data that wasn't ready yet comes at the end of this page, answer by answer: the calls that need it wait for that.
if (preloaded?.late) preloaded.more = (use) => {
  let seen = null;
  const read = () => {
    const whole = document.readyState !== 'loading';
    for (const el of document.querySelectorAll('script.cluub-late')) {
      if (!whole && !el.nextElementSibling) return;
      el.remove();
      try { use(JSON.parse(el.textContent)); } catch { /* the connection broke off in it */ }
    }
    if (whole) { seen?.disconnect(); use(null); }
  };
  if (document.readyState === 'loading') { seen = new MutationObserver(read); seen.observe(document.body, { childList: true }); document.addEventListener('DOMContentLoaded', read, { once: true }); }
  read();
};
const fe = bootClient(program, { root: document.getElementById('app'), request, live, preloaded, sourceMapUrl: new URL('./app.client.js.map', import.meta.url).href, pageModule: (name) => import(\`./pages/\${name}.js\`)${dev ? ', dev: true' : ''} }).start();
${dev ? `// Hot updates: the dev server reports each new build. A build it can apply in place comes with the new
// client program: it is swapped in and the open page keeps its state; anything else reloads the page.
// The page knows the build it was made from, so a page loaded during a rebuild still hears that it is behind.
let build = ${JSON.stringify(String(build))};
let overlay = null;
const showErrors = (text) => {
  if (!overlay) {
    overlay = document.createElement('div');
    overlay.setAttribute('role', 'alert');
    overlay.style.cssText = 'position:fixed;left:0;right:0;bottom:0;max-height:50vh;overflow:auto;margin:0;padding:12px 16px;background:#1d1d1f;color:#fff;font:13px/1.45 ui-monospace,Menlo,Consolas,monospace;white-space:pre-wrap;z-index:2147483647;box-shadow:0 -2px 12px rgba(0,0,0,.35)';
    document.body.appendChild(overlay);
  }
  overlay.textContent = 'Cluub: the last save has errors; the page keeps running the build before it.\\n\\n' + text;
};
const hideErrors = () => { overlay?.remove(); overlay = null; };
new EventSource('/_cluub/reload?since=' + encodeURIComponent(build)).onmessage = async (e) => {
  let m; try { m = JSON.parse(e.data); } catch { m = { build: e.data }; }
  if (m.error) showErrors(m.error); else hideErrors();
  if (m.build === build) return;
  build = m.build;
  if (!m.module) { location.reload(); return; }
  try {
    const next = (await import(m.module)).default;
    for (const l of document.querySelectorAll('link[rel=stylesheet]')) { const u = new URL(l.href); u.searchParams.set('v', m.build); l.href = u.href; }
    if (!fe.replace(next)) { location.reload(); return; }
    console.info('Cluub: hot update (' + m.kind + ' change), page state kept');
  } catch (err) { console.error(err); location.reload(); }
};` : ''}
`);
  // A build's files are asked for under an address that names their content, /_cluub/v-HASH/..., so browsers keep them
  // until the next build (runtime/node.js). On disk they stay in _cluub/.
  const base = dev ? '/_cluub' : `/_cluub/v-${contentHash(path.join(pub, '_cluub'))}`;
  const userCss = path.join(root, 'theme.css');
  const assets = path.join(root, 'assets');
  if (fs.existsSync(assets)) fs.cpSync(assets, path.join(pub, 'assets'), { recursive: true });
  const esc = (t) => String(t).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
  const title = result.app?.name || 'Cluub app';
  const langExpr = result.app?.settings?.lang;
  const lang = langExpr?.kind === 'Str' ? langExpr.parts.map((x) => x.text ?? '').join('') : 'en';
  fs.writeFileSync(path.join(pub, 'index.html'), `<!doctype html>
<html lang="${esc(lang)}">
<head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}</title>
<link rel="stylesheet" href="${base}/theme.css">
<link rel="stylesheet" href="${base}/themes.css">${fs.existsSync(userCss) ? '\n<link rel="stylesheet" href="/assets/theme.css">' : ''}
${['runtime/client.js', 'app.client.js', 'runtime/base.js', 'runtime/errors.js', 'runtime/messages.js', 'compiler/suggest.js'].map((f) => `<link rel="modulepreload" href="${base}/${f}">`).join('\n')}
</head>
<body>
<div id="app"></div>
<script type="module" src="${base}/boot.js"></script>
</body>
</html>
`);
  if (fs.existsSync(userCss)) { fs.mkdirSync(path.join(pub, 'assets'), { recursive: true }); fs.copyFileSync(userCss, path.join(pub, 'assets', 'theme.css')); }
  if (!dev) compressFiles(pub);
  return dist;
}

const filesIn = (dir) => fs.readdirSync(dir, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => path.join(e.parentPath ?? e.path, e.name)).sort();
function contentHash(dir) {
  const hash = crypto.createHash('sha256');
  for (const f of filesIn(dir)) hash.update(path.relative(dir, f)).update('\0').update(fs.readFileSync(f)).update('\0');
  return hash.digest('hex').slice(0, 12);
}
// X.cluub-br and X.cluub-gz (names of our own: assets/ may hold an X.gz that is something else) next to each text file that gets smaller by it: the server sends them to browsers that can read them.
function compressFiles(pub) {
  for (const f of filesIn(pub)) {
    if (!['.js', '.css', '.svg', '.json', '.txt', '.xml', '.webmanifest', '.wasm'].includes(path.extname(f).toLowerCase())) continue;
    const data = fs.readFileSync(f);
    if (data.length < 500) continue;
    const quality = data.length > 1e6 ? 9 : 11;
    const packed = { br: zlib.brotliCompressSync(data, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: quality, [zlib.constants.BROTLI_PARAM_SIZE_HINT]: data.length } }), gz: zlib.gzipSync(data, { level: 9 }) };
    for (const [ext, small] of Object.entries(packed)) if (small.length < data.length * 0.9) fs.writeFileSync(`${f}.cluub-${ext}`, small);
  }
}

function summary(result) {
  const n = (k) => result.decls.filter((d) => d.kind === k).length;
  return `${n('Page')} pages · ${n('Api')} apis · ${n('Service')} services · ${n('Model')} models`;
}

// ---------- commands ----------
function newProject() {
  const { dest } = createProject(args[0], { template: flags.template || 'app', database: flags.db || 'json', autofix: !!flags.fix });
  const name = path.basename(dest);
  const template = flags.template || 'app';
  console.log(`\n${green('✓')} Created ${bold(name)} from the ${cyan(template)} template.\n\n  cd ${name}\n  cluub dev${flags.fix ? ' --fix' : ''}\n\nThen open http://localhost:3000. Edit any .clb file and the page reloads.\n${template !== 'blank' ? `For AI features, run ${cyan('cluub ai set claude')} (or openai / gemini) to add your own key.\n` : ''}`);
}

async function build() {
  const root = findRoot();
  const r = compileProject(root);
  if (!report(r, { quiet: true })) process.exit(1);
  writeDist(root, r);
  console.log(`${green('✓')} Built in ${r.ms}ms → dist/ ${dim(`(${summary(r)})`)}`);
  if (flags.docker) await dockerCmd(root, r);
}

// `cluub build --docker`: Dockerfile, docker-compose.yml and .dockerignore next to dist/.
async function dockerCmd(root, r) {
  const { writeDockerFiles } = await import('./docker.js');
  let pj = null;
  try { pj = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')); } catch { /* none */ }
  if (!pj) throw new Error('`cluub build --docker` needs a package.json (the image installs Cluub and your npm packages from it). Create one with `npm init -y` and `npm install -D @cluub-lang/cluub`.');
  if (!pj.devDependencies?.['@cluub-lang/cluub'] && !pj.dependencies?.['@cluub-lang/cluub'])
    console.log(yellow('! package.json does not list @cluub-lang/cluub. The image builds with it: run `npm install -D @cluub-lang/cluub`.'));
  const port = r.app?.settings?.port?.kind === 'Num' ? Number(r.app.settings.port.value) : 3000;
  // The folders the app writes to: those of its file stores, and storage/ for uploaded files.
  const files = r.decls.filter((d) => d.kind === 'Store' && d.savedIn?.kind === 'Str' && !['postgres', 'mysql', 'mongo'].includes(d.engine)).map((d) => ({ name: d.name, file: path.posix.normalize(d.savedIn.parts.map((p) => p.text ?? '').join('')) }));
  const storage = [...new Set([...files.map((s) => path.posix.dirname(s.file)), ...(/, files:true\}/.test(r.server) ? ['storage'] : [])])].filter((dir) => dir !== '.' && !dir.startsWith('/') && !dir.startsWith('..'));
  for (const s of files) if (path.posix.dirname(s.file) === '.') console.log(yellow(`! Store ${s.name} is saved in ${s.file}, outside a folder, so the container can't keep it. Save it in "storage/${s.file}".`));
  // The first database the stores use gets a service in the Compose file.
  const database = ['postgres', 'mysql', 'mongo'].find((e) => r.decls.some((d) => d.kind === 'Store' && d.engine === e)) || null;
  const { written, kept } = writeDockerFiles(root, { name: r.app?.name || path.basename(root), port, storage, files: files.map((s) => s.file), database });
  const label = { postgres: 'PostgreSQL', mysql: 'MySQL', mongo: 'MongoDB' }[database];
  if (written.length) console.log(`${green('✓')} Wrote ${written.join(', ')} ${dim(`(port ${port}${storage.length ? `, ${storage.join(' and ')} volume${storage.length > 1 ? 's' : ''}` : ''}${label ? `, ${label} service` : ''})`)}. Run ${cyan('docker compose up -d --build')}.`);
  if (kept.length) console.log(yellow(`! Kept your own ${kept.join(', ')} (no Cluub mark). Delete ${kept.length === 1 ? 'it' : 'them'} to regenerate.`));
}

async function start() {
  const root = findRoot();
  const dist = path.join(root, 'dist');
  if (!fs.existsSync(path.join(dist, 'server.js'))) throw new Error('Nothing built yet. Run `cluub build` first (or `cluub dev`).');
  const { runServer } = await import('../runtime/node.js');
  // --workers N (or CLUUB_WORKERS; auto = one per CPU core): N processes share the port.
  const srv = await runServer({ root, dist, port: flags.port || process.env.PORT ? Number(flags.port || process.env.PORT) : undefined, workers: flags.workers ?? process.env.CLUUB_WORKERS });
  if (srv.worker) return;
  console.log(`${green('✓')} Running at ${cyan(`http://localhost:${srv.port}`)}${srv.workers ? dim(` (${srv.workers} workers)`) : ''}`);
  for (const sig of ['SIGTERM', 'SIGINT']) process.once(sig, () => srv.shutdown().then(() => process.exit(0), () => process.exit(1)));
}

// How a dev rebuild reaches open browsers: 'client' (only the frontend changed: hot update), 'server'
// (the server program or .env changed: restart it, then hot update), 'none' (same output).
function devChange(prev, r, others) {
  if (prev.server !== r.server || prev.npm !== r.npm || others.includes('.env')) return 'server';
  if (prev.client !== r.client || prev.themes !== r.themes || others.length) return 'client';
  return 'none';
}

// The dev server's /_cluub/reload hub (server-sent events). It outlives server restarts: each message
// carries the build id (the SSE id), so a browser that reconnects after a restart says which build it runs
// (Last-Event-ID), and hears how to catch up: a hot update with the new client module, or a reload when a
// change since its build can't be applied in place (or the hub never saw its build).
function reloadHub() {
  const clients = new Set();
  let current = null;
  const since = new Map(); // build id → 'client' | 'server' | 'reload': what changed since that build
  const rank = { client: 1, server: 2, reload: 3 };
  let error = null; // the errors of the last save, while it doesn't compile
  const message = (from) => {
    const kind = from === current ? null : since.get(from);
    const m = { build: current };
    if (kind && kind !== 'reload') Object.assign(m, { kind, module: `/_cluub/app.client.js?v=${current}` });
    if (error) m.error = error;
    return `retry: 300\nid: ${current}\ndata: ${JSON.stringify(m)}\n\n`;
  };
  return {
    get current() { return current; },
    connect(res, from) { clients.add(res); res.write(message(from ?? current)); },
    disconnect(res) { clients.delete(res); },
    // A save that doesn't compile: open pages show the errors (and keep running the last build).
    error(text) { error = text; for (const res of clients) res.write(message(current)); },
    publish(build, kind) {
      const prev = current;
      const hadError = error !== null;
      error = null;
      current = build;
      // The first build, or a save that compiles to the same output: only clear the errors shown.
      if (prev === null || kind === 'start' || kind === 'none') { if (hadError) for (const res of clients) res.write(message(current)); return; }
      for (const [id, k] of since) since.set(id, rank[k] >= rank[kind] ? k : kind);
      since.set(prev, kind);
      while (since.size > 100) since.delete(since.keys().next().value);
      for (const res of clients) res.write(message(prev));
    },
  };
}

async function dev() {
  const root = findRoot();
  // Shown after every rebuild, which clears the screen.
  const debugNote = await openInspector({ wait: false });
  const { startServer } = await import('../runtime/node.js');
  let port = Number(flags.port || 0);
  let srv = null;
  // --fix: files this process wrote, so writing them doesn't trigger another rebuild.
  const selfWrites = new Map();
  // Only the files that changed are parsed again.
  const compiler = createCompiler({ enforceFolders: true });
  const hub = reloadHub();
  let last = null; // the last build that compiled
  const touched = new Set(); // changed files that aren't .clb (theme.css, .env) since the last build that compiled
  let seq = 0;
  const rebuild = async (first) => {
    const started = performance.now();
    const fixed = flags.fix ? applyFixes(root, { selfWrites }) : [];
    const r = compiler.update(readSources(root));
    console.clear?.();
    for (const a of fixed) console.log(`${green('✓ fixed')} ${a.file}:${a.line} ${dim(a.code)} ${a.title}`);
    const ok = report(r);
    if (!ok) {
      // Open pages keep running the last good build and show the errors. `touched` is kept, so a
      // .env or theme.css change made meanwhile still counts once the project compiles again.
      hub.error(formatAll(r.diagnostics.filter((d) => d.severity === 'error'), r.sources, false));
      console.log(dim('Waiting for you to fix the errors above…'));
      return;
    }
    const others = [...touched]; touched.clear();
    if (!port) port = process.env.PORT ? Number(process.env.PORT) : undefined; // undefined: the app's port, else 3000
    // What changed since the last build that compiled (the one open pages run, also after a save with
    // errors) decides how open browsers catch up: the server restarts only when its program (or .env)
    // changed; the browsers get the new client program and keep their page state.
    const kind = !srv ? (last ? 'reload' : 'start') : devChange(last, r, others);
    const build = kind === 'none' ? hub.current : `${Date.now()}-${++seq}`;
    writeDist(root, r, { dev: true, build });
    if (kind !== 'client' && kind !== 'none') {
      // A server that can't start (a store without its address) is tried again at the next save, whatever changes.
      const old = srv; srv = null;
      if (old) await old.close();
      try { srv = await startServer({ root, dist: path.join(root, 'dist'), port, dev: true, reload: hub }); }
      catch (e) { for (const f of others) touched.add(f); throw e; }
      port = srv.port;
    }
    last = r;
    hub.publish(build, kind);
    const ms = Math.round(performance.now() - started);
    const how = { start: '', client: ' · hot update, page state kept', server: ' · server restarted, page state kept', reload: ' · browsers reload', none: ' · nothing to update' }[kind];
    console.log(`${green('✓')} ${first ? 'Started' : 'Rebuilt'} in ${ms}ms ${dim(`(compiled in ${r.ms}ms, parsed ${r.parsed.length} of ${Object.keys(r.sources).length} files${how})`)}\n  ${dim(summary(r))}\n  ${cyan(`http://localhost:${port}`)}  ${dim('· watching for changes · Ctrl+C to stop')}${debugNote ? `\n${debugNote}` : ''}`);
  };
  await rebuild(true);
  let timer = null, running = Promise.resolve();
  fs.watch(root, { recursive: true }, (_, file) => {
    const f = String(file || '');
    if (!f || f.startsWith('dist') || f.startsWith('storage') || !(f.endsWith('.clb') || f.endsWith('.css') || f === '.env')) return;
    const rel = f.split(path.sep).join('/');
    if (selfWrites.has(rel)) {
      let now = null; try { now = fs.readFileSync(path.join(root, f), 'utf8'); } catch { /* deleted */ }
      if (now === selfWrites.get(rel)) return; // our own --fix write
      selfWrites.delete(rel);
    }
    if (!rel.endsWith('.clb')) touched.add(rel);
    clearTimeout(timer);
    // One rebuild at a time: a save during a server restart waits for it.
    timer = setTimeout(() => { running = running.then(() => rebuild(false)).catch((e) => console.error(red(e.message))); }, 60);
  });
}

async function test() {
  const root = findRoot();
  let r = compileProject(root);
  if (!report(r, { quiet: true })) process.exit(1);
  const genDir = path.join(root, 'tests', 'generated');
  if (!flags['no-generate']) {
    fs.rmSync(genDir, { recursive: true, force: true });
    const gen = generateTests(r.decls);
    for (const [file, content] of Object.entries(gen)) { fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true }); fs.writeFileSync(path.join(root, file), content); }
    { const n = Object.values(gen).join('').split('\ntest ').length - 1; console.log(dim(`Generated ${n} test${n === 1 ? '' : 's'} in tests/generated/`)); }
  }
  r = compileProject(root, { withGenerated: true });
  if (!report(r, { quiet: true })) process.exit(1);
  const { runTests } = await import('../runtime/testing.js');
  const { loadEnv, loadNpmImports, enableSourceMaps } = await import('../runtime/node.js');
  enableSourceMaps();
  await openInspector({ wait: true });

  const npm = await loadNpmImports(root, r.npm);
  let lastFile = null;
  // Recorded AI replies make AI features deterministic in tests (see docs/guide/ai.md).
  const repliesFile = path.join(root, 'tests', 'ai-replies.json');
  let aiReplies = null;
  if (fs.existsSync(repliesFile)) {
    try { aiReplies = JSON.parse(fs.readFileSync(repliesFile, 'utf8')).replies || []; } catch (e) { throw new Error(`tests/ai-replies.json is not valid JSON: ${e.message}`); }
  }
  if (flags.mutate) return mutationReport(root, r, { runTests, env: loadEnv(root), npm, aiReplies });
  const recorded = [];
  if (flags['record-ai']) console.log(dim('Recording: AI calls go to the real provider (this uses your API key).'));
  const coverage = flags.coverage ? await startCoverage() : null;
  const res = await runTests({
    serverCode: r.server, clientCode: r.client, env: loadEnv(root), filter: args[0],
    // Named as if in dist/, like the server of `cluub dev`, so the .clb paths resolve the same way.
    ...programMaps(root, r),
    aiReplies, recordAI: !!flags['record-ai'], npm, onAIReply: (entry) => recorded.push(entry),
    onResult: (t) => {
      if (t.file !== lastFile) { console.log(`\n${bold(t.file)}`); lastFile = t.file; }
      console.log(`  ${t.ok ? green('✓') : red('✗')} ${t.name} ${dim(`${t.ms}ms`)}`);
      if (!t.ok) console.log(red(`      ${t.error.message.split('\n').join('\n      ')}`) + dim(`\n      at ${t.error.at}`));
    },
  });
  console.log(`\n${res.failed ? red(bold(`✗ ${res.failed} failed`)) + ', ' : ''}${green(`${res.passed} passed`)} ${dim(`in ${res.ms}ms`)}`);
  if (coverage) await coverageReport(root, r, coverage);
  if (flags['record-ai']) {
    const key = (x) => JSON.stringify([x.prompt, x.system || null]);
    const merged = new Map((aiReplies || []).map((x) => [key(x), x]));
    for (const x of recorded) merged.set(key(x), x);
    fs.mkdirSync(path.dirname(repliesFile), { recursive: true });
    fs.writeFileSync(repliesFile, JSON.stringify({ replies: [...merged.values()] }, null, 2) + '\n');
    console.log(`${green('✓')} Saved ${recorded.length} AI repl${recorded.length === 1 ? 'y' : 'ies'} in tests/ai-replies.json. Plain \`cluub test\` now replays them.`);
  } else if (aiReplies) console.log(dim(`Replayed recorded AI replies from tests/ai-replies.json.`));
  if (res.failed) process.exit(1);
  if (args[0] && !res.passed && !res.failed) { console.error(red(`✗ No test name contains "${args[0]}".`)); process.exit(1); }
}

// `cluub test --coverage`: V8 precise coverage of the test run (block level, with counts), through the
// inspector of this process. Returns the session, read by coverageReport().
async function startCoverage() {
  // Bun has another JavaScript engine, without these counts.
  if (globalThis.Bun) throw new Error('`cluub test --coverage` needs Node or Deno: Bun can\'t count which lines ran. Run `npx cluub test --coverage`. The tests themselves also run on Bun, without --coverage.');
  const inspector = await import('node:inspector');
  const session = new inspector.Session();
  session.connect();
  const post = (method, params = {}) => new Promise((resolve, reject) => session.post(method, params, (e, res) => (e ? reject(e) : resolve(res))));
  await post('Profiler.enable');
  await post('Profiler.startPreciseCoverage', { callCount: true, detailed: true });
  await post('Debugger.enable'); // to read the compiled script's source (where the program starts in it)
  return { session, post };
}

// Maps the coverage of the server program to .clb lines (through its source map), prints a table per
// file and writes coverage/lcov.info. Test files are left out: only the code they test is reported.
async function coverageReport(root, r, { session, post }) {
  const { lineCoverage, toLcov } = await import('../compiler/coverage.js');
  const { result } = await post('Profiler.takePreciseCoverage');
  await post('Profiler.stopPreciseCoverage');
  const maps = programMaps(root, r);
  const script = result.find((s) => s.url === maps.serverName);
  if (!script) { session.disconnect(); console.log(yellow('! No coverage was collected for the server program.')); return; }
  const { scriptSource } = await post('Debugger.getScriptSource', { scriptId: script.scriptId });
  session.disconnect();
  const offset = scriptSource.indexOf(r.server);
  const testFiles = new Set(r.decls.filter((d) => d.kind === 'Test').map((d) => d.file));
  const nonTest = new Set(r.decls.filter((d) => d.kind !== 'Test').map((d) => d.file));
  const files = lineCoverage({ code: r.server, map: maps.serverMap, functions: script.functions, offset: Math.max(0, offset), include: (f) => nonTest.has(f) || !testFiles.has(f) });
  const names = Object.keys(files).sort();
  if (!names.length) { console.log(dim('No backend code to measure.')); return; }
  const pct = (c, t) => (t ? (Math.round((c / t) * 1000) / 10).toFixed(1) : '100.0');
  const width = Math.max(4, ...names.map((n) => n.length));
  console.log(`\n${bold('Coverage')} ${dim('(backend .clb lines that ran during the tests)')}`);
  console.log(dim(`  ${'File'.padEnd(width)}  Lines      %   Not run`));
  let covered = 0, total = 0;
  for (const n of names) {
    const f = files[n];
    covered += f.covered; total += f.total;
    const missed = Object.entries(f.lines).filter(([, c]) => !c).map(([l]) => l);
    const p = Number(pct(f.covered, f.total));
    const colorP = p >= 80 ? green : p >= 50 ? yellow : red;
    console.log(`  ${n.padEnd(width)}  ${`${f.covered}/${f.total}`.padEnd(9)} ${colorP(pct(f.covered, f.total).padStart(5))}   ${dim(missed.slice(0, 12).join(', ') + (missed.length > 12 ? ', …' : ''))}`);
  }
  console.log(`  ${bold('All files'.padEnd(width))}  ${`${covered}/${total}`.padEnd(9)} ${bold(pct(covered, total).padStart(5))}`);
  fs.mkdirSync(path.join(root, 'coverage'), { recursive: true });
  fs.writeFileSync(path.join(root, 'coverage', 'lcov.info'), toLcov(files));
  console.log(dim('Wrote coverage/lcov.info'));
}

// `cluub test --mutate[=N] [--min-score X]`: small changes to service and api code, the tests run
// against each; a surviving change is code the tests don't really check.
async function mutationReport(root, r, { runTests, env, npm, aiReplies }) {
  const { runMutation } = await import('../compiler/mutate.js');
  const limit = typeof flags.mutate === 'string' && /^\d+$/.test(flags.mutate) ? Number(flags.mutate) : Infinity;
  if (typeof flags.mutate === 'string' && !Number.isFinite(limit)) throw new Error(`--mutate takes a number of mutants, for example --mutate=50 (got "${flags.mutate}").`);
  const raw = flags['min-score'];
  const min = raw === undefined ? null : typeof raw === 'string' && raw.trim() !== '' ? Number(raw) : NaN;
  if (min !== null && !(min >= 0 && min <= 100)) throw new Error(`--min-score needs a percentage from 0 to 100, for example --min-score 80 (got "${flags['min-score']}").`);
  console.log(dim(`Mutation testing: changing service and api code${Number.isFinite(limit) ? ` (at most ${limit} changes)` : ''} and running the tests against each change…`));
  const quiet = (opts) => runTests({ ...opts, env, npm, aiReplies });
  let n = 0;
  // `cluub test --mutate orders`: only the tests whose name contains "orders" run against each change.
  const rep = await runMutation({ files: r.sources, runTests: quiet, limit, testOptions: args[0] ? { filter: args[0] } : {}, onMutant: (m) => { n++; if (process.stdout.isTTY) process.stdout.write(`\r${dim(`  ${n} tried`)}`); } });
  if (process.stdout.isTTY) process.stdout.write('\r\x1b[K');
  const survived = rep.results.filter((x) => x.status === 'survived');
  if (survived.length) {
    console.log(`\n${bold('Survived')} ${dim('(the tests still pass with this change: add a test that tells the difference)')}`);
    for (const s of survived) console.log(`  ${yellow('●')} ${s.file}:${s.line}  ${s.change}`);
  }
  console.log(`\n${green(`${rep.killed} killed`)}, ${survived.length ? yellow(`${rep.survived} survived`) : `${rep.survived} survived`}${rep.skipped ? dim(`, ${rep.skipped} skipped (did not compile)`) : ''} ${dim(`of ${rep.total}`)}`);
  console.log(`${bold('Mutation score:')} ${rep.score}%`);
  if (min !== null && rep.score < min) { console.error(red(`✗ The mutation score ${rep.score}% is below --min-score ${min}.`)); process.exit(1); }
}

// Source maps of the test programs: stack traces and `cluub test --inspect` name .clb lines.
function programMaps(root, r) {
  const at = (f) => pathToFileURL(path.join(root, 'dist', f)).href;
  return {
    serverName: at('test-server.js'), serverMap: sourceMap(r.server, { file: 'test-server.js', sources: r.sources, sourceRoot: '../' }),
    clientName: at('test-client.js'), clientMap: sourceMap(r.client, { file: 'test-client.js', sources: r.sources, sourceRoot: '../' }),
  };
}

// `--inspect[=port]`: open the Node inspector on 127.0.0.1 (default port 9229), so Chrome DevTools or
// VS Code can attach and stop at breakpoints in .clb files. wait: hold until a debugger attaches.
// Returns the attach instructions (null without --inspect).
async function openInspector({ wait }) {
  if (!flags.inspect) return null;
  const inspector = await import('node:inspector');
  const port = flags.inspect === true ? 9229 : Number(flags.inspect);
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error(`--inspect needs a port number, for example --inspect=9229 (got "${flags.inspect}").`);
  if (!inspector.url()) {
    try { inspector.open(port, '127.0.0.1'); } catch (e) { throw new Error(`Could not open the debugger on port ${port}: ${e.message}. Try another port: --inspect=9230.`); }
  }
  const url = inspector.url();
  if (!url) throw new Error(`Could not open the debugger on port ${port} (is it in use? Try --inspect=9230).`);
  const at = new URL(url.replace(/^ws/, 'http')).port;
  // Node itself prints "Debugger listening on ws://..." on stderr.
  const note = `${green('✓')} Debugger open on ${cyan(`127.0.0.1:${at}`)}
  ${dim('VS Code:')} Run and Debug → attach to port ${at} (https://cluub-lang.github.io/guide/debugging)
  ${dim('Chrome:')}  chrome://inspect → Configure… → add 127.0.0.1:${at} → inspect
  ${dim('Set breakpoints in your .clb files.')}`;
  if (wait) {
    console.log(`${note}\n${dim('Waiting for a debugger to attach…')}`);
    inspector.waitForDebugger();
  }
  return note;
}

// `cluub ci`: a pipeline that runs check, test and build (and the Docker build when there is a Dockerfile).
async function backupCmd() {
  const root = findRoot();
  const r = compileProject(root);
  report(r, { quiet: true });
  if (!r.ok) process.exit(1);
  const out = path.resolve(flags.out || path.join(root, 'backups', new Date().toISOString().replace(/[:.]/g, '-')));
  const { backupApp } = await import('../runtime/node.js');
  const res = await backupApp({ root, serverCode: r.server, out });
  const list = Object.entries(res.counts).map(([n, c]) => `${n} ${c}`).join(', ') || 'no saved stores';
  console.log(`${green('✓')} Backed up ${list}${res.uploads !== null ? `, ${res.uploads} uploaded files` : ''} to ${path.relative(process.cwd(), out) || '.'}`);
  if (res.s3) console.log(yellow('! Uploaded files are in S3 and were not copied. Back up the bucket with your provider (versioning or replication).'));
}

async function restoreCmd() {
  const root = findRoot();
  if (!args[0]) { console.error(red('Name the backup folder: cluub restore backups/2026-11-30T12-00-00-000Z')); process.exit(1); }
  const r = compileProject(root);
  report(r, { quiet: true });
  if (!r.ok) process.exit(1);
  const { restoreApp } = await import('../runtime/node.js');
  const res = await restoreApp({ root, serverCode: r.server, from: path.resolve(args[0]), replace: !!flags.replace });
  console.log(`${green('✓')} Restored ${Object.entries(res.counts).map(([n, c]) => `${n} ${c}`).join(', ') || 'nothing'}${res.uploads ? `, ${res.uploads} uploaded files` : ''}.`);
  if (res.skipped.length) console.log(yellow(`! Not in the backup: ${res.skipped.join(', ')} (left as they are).`));
}

async function ciCmd() {
  const root = findRoot();
  const { writeCiFiles } = await import('./ci.js');
  const docker = fs.existsSync(path.join(root, 'Dockerfile'));
  const { written, kept } = writeCiFiles(root, { provider: flags.gitlab ? 'gitlab' : flags.azure ? 'azure' : 'github', docker, deploy: !!flags.deploy });
  if (written.length) console.log(`${green('✓')} Wrote ${written.join(', ')} ${dim(`(check, test, build${docker ? ', Docker image' : ''}${flags.deploy ? ', deploy on main' : ''})`)}. Commit it and push.`);
  if (written.length && flags.deploy) console.log(dim(`  The deploy step pushes the image to ${flags.gitlab ? "the project's GitLab registry" : flags.azure ? 'the "cluub-registry" service connection' : 'ghcr.io'} and calls DEPLOY_HOOK_URL when that secret is set.`));
  if (kept.length) console.log(yellow(`! Kept your own ${kept.join(', ')} (no Cluub mark). Delete it to regenerate.`));
  if (!fs.existsSync(path.join(root, 'package.json'))) console.log(yellow('! The pipeline installs Cluub from package.json. Run `npm init -y` and `npm install -D @cluub-lang/cluub`.'));
}

function check() {
  const root = findRoot();
  const r = compileProject(root);
  report(r);
  if (r.ok) console.log(`${green('✓')} No errors ${dim(`(${r.diagnostics.length} suggestions · checked in ${r.ms}ms)`)}`);
  else process.exit(1);
}

// The formatter writes \n line endings; a file with \r\n endings (a Windows checkout) keeps them.
const keepEol = (orig, next) => (orig.includes('\r\n') ? next.replace(/\r?\n/g, '\r\n') : next);

// Applies `fix` to the project's files, writes the result and formats the changed files.
// Returns the fixes made. With dryRun nothing is written.
function applyFixes(root, { dryRun = false, selfWrites = null } = {}) {
  const sources = readSources(root);
  const res = fix(sources, { enforceFolders: true });
  if (dryRun) return res.applied;
  const write = (rel, text) => {
    const full = path.join(root, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, text);
    selfWrites?.set(rel, text);
  };
  // Moves come first: where Services/ and services/ are one folder (macOS, Windows), deleting the old name after
  // writing the new one would delete the file.
  for (const m of res.moves) { moveFile(root, m.from, m.to); selfWrites?.set(m.from, null); }
  for (let [rel, text] of Object.entries(res.files)) {
    try { text = keepEol(text, format(text, rel)); } catch { /* still has a syntax error: keep the fixed text as it is */ }
    write(rel, text);
  }
  return res.applied;
}

// Moves a file inside the project. A folder that differs only in its letters' case gets the new name.
function moveFile(root, from, to) {
  let dir = root;
  for (const name of path.dirname(to).split('/')) {
    const next = path.join(dir, name);
    const other = fs.existsSync(next) && !fs.readdirSync(dir).includes(name) ? fs.readdirSync(dir).find((n) => n.toLowerCase() === name.toLowerCase()) : null;
    if (other) { const tmp = path.join(dir, `.${name}-${process.pid}`); fs.renameSync(path.join(dir, other), tmp); fs.renameSync(tmp, next); }
    dir = next;
  }
  fs.mkdirSync(dir, { recursive: true });
  fs.renameSync(path.join(root, from), path.join(root, to));
}

function fixCmd() {
  const root = findRoot();
  const dryRun = !!flags['dry-run'];
  const applied = applyFixes(root, { dryRun });
  for (const a of applied) console.log(`${a.file}:${a.line} ${yellow(a.code)} ${a.title}`);
  if (!applied.length) console.log(dim('Nothing to fix automatically.'));
  else if (dryRun) console.log(dim(`${applied.length} fix${applied.length === 1 ? '' : 'es'} found (dry run: nothing was changed). Run \`cluub fix\` to apply them.`));
  else console.log(`${green('✓')} Made ${applied.length} fix${applied.length === 1 ? '' : 'es'}. Run ${cyan('cluub check')} to see what is left.`);
}

// `cluub fmt [file|folder ...] [--check]`: the one canonical style for .clb files.
function fmtCmd() {
  const targets = [];
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (e.name.startsWith('.') || ['dist', 'node_modules'].includes(e.name)) continue;
      const full = path.join(dir, e.name);
      if (e.isDirectory()) { if (!(e.name === 'generated' && path.basename(dir) === 'tests')) walk(full); }
      else if (e.name.endsWith('.clb')) targets.push(full);
    }
  };
  if (args.length) for (const a of args) {
    const full = path.resolve(a);
    if (!fs.existsSync(full)) throw new Error(`There is no file or folder "${a}".`);
    if (fs.statSync(full).isDirectory()) walk(full); else targets.push(full);
  } else walk(findRoot());
  const check = !!flags.check;
  let changed = 0, failed = 0;
  for (const full of targets) {
    const rel = path.relative(process.cwd(), full) || full;
    const src = fs.readFileSync(full, 'utf8');
    let out;
    try { out = keepEol(src, format(src, rel)); } catch (e) {
      failed++;
      if (e.diag) console.log(formatDiagnostic(e.diag, { [rel]: src.replace(/\r\n/g, '\n') }, color) + dim(`  ${rel} was not formatted (fix the error first).`));
      else console.log(red(`✗ ${rel}: ${e.message}`));
      continue;
    }
    if (out === src) continue;
    changed++;
    if (check) console.log(`${yellow('would format')} ${rel}`);
    else { fs.writeFileSync(full, out); console.log(`${green('formatted')} ${rel}`); }
  }
  if (check && changed) console.log(red(`✗ ${changed} file${changed === 1 ? '' : 's'} not formatted.`) + ` Run ${cyan('cluub fmt')} to format ${changed === 1 ? 'it' : 'them'}.`);
  else if (!changed && !failed) console.log(`${green('✓')} ${targets.length} file${targets.length === 1 ? '' : 's'} already formatted.`);
  if (failed || (check && changed)) process.exit(1);
}

function explainCmd() {
  const root = findRoot();
  const r = compileProject(root, { withGenerated: true });
  if (!report(r, { quiet: true })) process.exit(1);
  if (flags.for && !['po', 'ba', 'qa', 'dev', 'all'].includes(flags.for)) fail(`--for takes po, ba, qa or dev (got "${flags.for}").`);
  const md = explain(r.decls, flags.for || 'all');
  if (flags.out) {
    const out = path.resolve(flags.out);
    fs.mkdirSync(path.dirname(out), { recursive: true });
    fs.writeFileSync(out, md);
    console.log(`${green('✓')} Wrote ${flags.out}`);
  }
  else console.log(md);
}

// `cluub migrate`: rewrites every deprecated form (W109) to its current spelling, then checks the project.
function migrateCmd() {
  const root = findRoot();
  const sources = readSources(root, { withGenerated: false });
  const { files, applied } = migrate(sources);
  if (!applied.length) { console.log(`${green('✓')} Nothing to migrate: the project uses only current Cluub ${VERSION} syntax.`); return; }
  for (const a of applied) console.log(`  ${a.file}:${a.line}  ${dim(a.id)}  ${a.message} ${dim('→')} ${cyan(a.replacement)}`);
  if (flags['dry-run']) { console.log(yellow(`! ${applied.length} change${applied.length === 1 ? '' : 's'} in ${Object.keys(files).length} file${Object.keys(files).length === 1 ? '' : 's'} not written (--dry-run).`)); return; }
  for (const [file, text] of Object.entries(files)) fs.writeFileSync(path.join(root, file), text);
  console.log(`${green('✓')} Migrated ${applied.length} place${applied.length === 1 ? '' : 's'} in ${Object.keys(files).length} file${Object.keys(files).length === 1 ? '' : 's'}.`);
  const r = compileProject(root);
  if (!report(r, { quiet: true })) process.exit(1);
}

function errorsCmd() {
  const code = args[0]?.toUpperCase();
  if (code && !CODES[code]) fail(`Unknown code ${code}. Run \`cluub errors\` to list them all.`);
  if (code) { console.log(`${bold(code)}: ${CODES[code]}\nMore: https://cluub-lang.github.io/reference/errors#${code.toLowerCase()}`); return; }
  for (const [k, v] of Object.entries(CODES)) console.log(`${k.startsWith('E') ? red(k) : yellow(k)}  ${v}`);
}

// `cluub make "add a page that lists customers"` - AI writes Cluub code, the compiler
// checks it, and errors are fed back to the AI until the project compiles.
async function make() {
  const want = args.join(' ').trim();
  if (!want) throw new Error('Say what you want, e.g. `cluub make "add a contact form that emails me"`.');
  const root = findRoot();
  const { loadEnv } = await import('../runtime/node.js');
  const { createAI } = await import('../runtime/ai.js');
  const env = loadEnv(root);
  const ai = createAI({ env, settings: flags.using ? { ai: flags.using } : {} });
  const guide = fs.readFileSync(path.join(HOME, 'LANGUAGE.md'), 'utf8');
  const current = readSources(root, { withTests: true });
  const system = `You write code in the Cluub programming language. Follow this reference exactly:\n\n${guide}\n\nReply ONLY with files in this exact format, one block per file you create or change, using full file contents:\n=== file: <relative/path.clb>\n<content>\n=== end`;
  let prompt = `Current project files:\n\n${Object.entries(current).map(([f, s]) => `=== file: ${f}\n${s}\n=== end`).join('\n')}\n\nRequest: ${want}`;
  for (let attempt = 1; attempt <= 3; attempt++) {
    console.log(dim(attempt === 1 ? 'Asking AI…' : `Fixing compile errors (attempt ${attempt})…`));
    const reply = await ai.ask(prompt, { system, using: flags.using });
    const changed = {};
    for (const m of reply.matchAll(/=== file: (.+?)\n([\s\S]*?)\n=== end/g)) {
      const f = m[1].trim();
      if (!f.endsWith('.clb') || f.includes('..') || path.isAbsolute(f)) continue;
      changed[f] = m[2] + '\n';
    }
    if (!Object.keys(changed).length) throw new Error('The AI reply did not contain any files. Try rephrasing your request.');
    const r = compile({ ...current, ...changed }, { enforceFolders: true });
    if (r.ok) {
      for (const [f, s] of Object.entries(changed)) { fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true }); fs.writeFileSync(path.join(root, f), s); console.log(`  ${current[f] ? yellow('changed') : green('created')} ${f}`); }
      console.log(`${green('✓')} Done. The project compiles. Run ${cyan('cluub test')} to check it.`);
      return;
    }
    const errs = formatAll(r.diagnostics.filter((d) => d.severity === 'error'), { ...current, ...changed });
    prompt += `\n\nYour previous answer:\n${reply}\n\nIt has compile errors:\n${errs}\nReturn corrected files in the same format.`;
  }
  throw new Error('The AI could not produce code that compiles after 3 tries. Nothing was changed.');
}

// ---------- `cluub ai`: manage your own AI provider keys ----------
const KEY_VARS = { claude: 'ANTHROPIC_API_KEY', openai: 'OPENAI_API_KEY', gemini: 'GEMINI_API_KEY' };
const mask = (k) => (k.length > 8 ? `${k.slice(0, 4)}…${k.slice(-4)}` : '••••');

function editEnv(root, changes) {
  const file = path.join(root, '.env');
  let lines = fs.existsSync(file) ? fs.readFileSync(file, 'utf8').split('\n') : [];
  for (const [name, value] of Object.entries(changes)) {
    const re = new RegExp(`^\\s*(export\\s+)?${name}\\s*=`);
    lines = lines.filter((l) => !re.test(l));
    if (value !== null) lines.push(`${name}=${value}`);
  }
  while (lines.length && lines[lines.length - 1] === '') lines.pop();
  fs.writeFileSync(file, lines.join('\n') + '\n', { mode: 0o600 });
  fs.chmodSync(file, 0o600);
  // Make sure keys can never be committed by accident.
  const gi = path.join(root, '.gitignore');
  const ignore = fs.existsSync(gi) ? fs.readFileSync(gi, 'utf8') : '';
  if (!/^\.env$/m.test(ignore)) fs.writeFileSync(gi, ignore + (ignore && !ignore.endsWith('\n') ? '\n' : '') + '.env\n');
}

function askHidden(question) {
  return new Promise((resolve) => {
    const stdin = process.stdin;
    process.stdout.write(question);
    if (!stdin.isTTY) { let data = ''; stdin.setEncoding('utf8'); stdin.on('data', (c) => { data += c; }); stdin.on('end', () => resolve(data.trim())); return; }
    let value = '';
    stdin.setRawMode(true); stdin.resume(); stdin.setEncoding('utf8');
    const onData = (ch) => {
      if (ch === '\r' || ch === '\n') { stdin.setRawMode(false); stdin.pause(); stdin.off('data', onData); process.stdout.write('\n'); resolve(value.trim()); }
      else if (ch === '\u0003') { process.stdout.write('\n'); process.exit(1); }
      else if (ch === '\u007f') value = value.slice(0, -1);
      else value += ch;
    };
    stdin.on('data', onData);
  });
}

async function aiCmd() {
  const root = findRoot();
  const { loadEnv, parseEnv } = await import('../runtime/node.js');
  const [sub = 'status', providerArg, keyArg] = args;
  const provider = (providerArg || '').toLowerCase().replace(/^anthropic$/, 'claude').replace(/^google$/, 'gemini');
  const fileEnv = fs.existsSync(path.join(root, '.env')) ? parseEnv(fs.readFileSync(path.join(root, '.env'), 'utf8')) : {};
  const r = compileProject(root);
  const setting = (k) => { const e = r.app?.settings?.[k]; return e?.kind === 'Str' ? e.parts.map((p) => p.text ?? '').join('') : null; };

  if (sub === 'status') {
    console.log(`\n${bold('AI keys for this project')} ${dim('(stored in .env, which is git-ignored)')}`);
    for (const [p, v] of Object.entries(KEY_VARS)) {
      const k = process.env[v] || fileEnv[v];
      console.log(`  ${p.padEnd(7)} ${k ? green('✓ set') + dim(`  ${mask(k)}${process.env[v] ? ' (from your environment)' : ''}`) : dim('– not set')}`);
    }
    console.log(`  ${'ollama'.padEnd(7)} ${dim('no key needed (local models)')}`);
    console.log(`\n  Default provider: ${cyan(process.env.CLUUB_AI || fileEnv.CLUUB_AI || setting('ai') || 'first provider with a key')}`);
    console.log(`  Whose keys pay:   ${cyan(setting('aiKeys') || 'server')} ${dim('(app.clb `aiKeys`: server, user or either)')}\n`);
    return;
  }
  if (sub === 'set') {
    if (!KEY_VARS[provider]) throw new Error('Say which provider: `cluub ai set claude`, `cluub ai set openai` or `cluub ai set gemini`.');
    let key = keyArg;
    if (key) console.log(yellow('Tip: next time leave the key out and paste it when asked, so it is not saved in your shell history.'));
    else key = await askHidden(`Paste your ${provider} API key (input is hidden): `);
    if (!key || key.length < 10) throw new Error('That does not look like an API key. Nothing was saved.');
    editEnv(root, { [KEY_VARS[provider]]: key });
    console.log(`${green('✓')} Saved your ${provider} key (${mask(key)}) in .env. Check it with ${cyan(`cluub ai test ${provider}`)}.`);
    return;
  }
  if (sub === 'remove') {
    if (!KEY_VARS[provider]) throw new Error('Say which provider: `cluub ai remove claude`.');
    editEnv(root, { [KEY_VARS[provider]]: null });
    console.log(`${green('✓')} Removed the ${provider} key from .env.`);
    return;
  }
  if (sub === 'use') {
    if (!providerArg) throw new Error('Say which provider, e.g. `cluub ai use claude` or `cluub ai use ollama:llama3.2`.');
    editEnv(root, { CLUUB_AI: providerArg });
    console.log(`${green('✓')} Default AI provider is now ${cyan(providerArg)} (CLUUB_AI in .env).`);
    return;
  }
  if (sub === 'test') {
    const { createAI } = await import('../runtime/ai.js');
    const env = loadEnv(root);
    const settings = { ai: setting('ai') || undefined, aiModel: setting('aiModel') || undefined };
    const ai = createAI({ env, settings });
    const t0 = Date.now();
    process.stdout.write(dim(`Sending one tiny request${provider ? ` to ${provider}` : ''}… `));
    const reply = await ai.ask('Reply with exactly the word OK.', { using: provider || undefined });
    console.log(`\n${green('✓')} The key works. Reply: "${String(reply).trim().slice(0, 40)}" ${dim(`(${Date.now() - t0}ms)`)}`);
    return;
  }
  throw new Error(`Unknown \`cluub ai ${sub}\`. Use: status, set, use, test, remove.`);
}
