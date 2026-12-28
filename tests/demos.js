// Every ```cluub example of the docs runs in the window beside it. This starts each of those programs the way the window
// does, without a browser: it must compile, open its page and answer with no program error; the examples that are tests
// must pass, and the examples of errors must still give the errors they show. See docs/contributing.md, "Live examples".
import fs from 'node:fs';
import { programStyles, lookProblems, classesOf } from '../docs/.vitepress/demos/styles.js';
import { compile, generateTests } from '../compiler/index.js';
import '../runtime/node.js'; // requests that run at the same time keep to their own visitor, as on a server
import { CluubRuntimeError } from '../runtime/core.js';
import { textOf, findNode } from '../runtime/client.js';
import { runTests } from '../runtime/testing.js';
import { pagesOf, planPage, parseMarker } from '../docs/.vitepress/demos/plan.mjs';
import { compileDemo } from '../docs/.vitepress/demos/window.js';
import { startDemo } from '../docs/.vitepress/demos/demo-app.js';
import { standIn, PACKAGES, ENV } from '../docs/.vitepress/demos/stand-ins.js';

const findAll = (tree, want) => { const out = []; findNode(tree, (n) => { if (want(n)) out.push(n); return false; }); return out; };
const pause = () => new Promise((r) => setTimeout(r, 2));

async function runPage(demo, say, code = demo.code) {
  const { server, client, ...built } = compileDemo(compile, demo, code);
  if (!built.ok) { say('it does not compile'); return; }
  const app = await startDemo({ ...demo, server, client }, {
    fetchImpl: standIn(0),
    onError: (e) => { if (!(e instanceof CluubRuntimeError)) say(`program error: ${e.stack}`); }, // `fail ... status 502` is the program's own answer
  });
  const fe = app.open({ headless: true, quiet: true, onNavigate() {}, leave() {} }).start(app.first(demo.open));
  const settle = async () => { await fe.settle(); await pause(); await fe.settle(); };
  await settle();
  if (fe.crash) say(`the page crashed: ${fe.crash.message}`);
  if (fe.toast) say(`it starts with the message "${fe.toast.message}"`);
  const text = textOf(fe.tree);
  if (!text.trim() && !findNode(fe.tree, (n) => ['input', 'img', 'svg', 'textarea', 'select'].includes(n.tag) || n.props?.class === 'spinner')) say('the page is empty');
  if (/^Page not found|Nothing lives at |^Please sign in You need|^Not allowed Your account/.test(text)) say(`it opens ${demo.open}, which shows: ${text.slice(0, 100)}`);
  // The pages made for examples without one: press each button, with the values it starts with.
  if (demo.generated) for (const b of findAll(fe.tree, (n) => n.tag === 'button' && !n.props.disabled && /^(Run|Send|Call|Ask|Add|Create \w+)$/.test(textOf(n.children)))) {
    b.props.onclick?.({ preventDefault() {}, target: {} });
    await settle();
    if (fe.crash) { say(`the page crashed after "${textOf(b.children)}": ${fe.crash.message}`); break; }
    if (fe.toast) { say(`"${textOf(b.children)}" fails: ${fe.toast.message}`); break; }
  }
  fe.stop();
}

export async function checkDemos({ ok, bad }) {
  console.log('\nLive examples in the docs');
  const count = { examples: 0, app: 0, tests: 0, error: 0, none: 0, simulated: 0 }, reasons = [];
  for (const page of pagesOf()) {
    const problems = [];
    let n = 0;
    const { demos, css, unused } = planPage(page, undefined, (e) => problems.push(e.message));
    // A style sheet on a page is for its examples only when the page says so, and then it must be for one of them.
    const used = new Set(demos.flatMap((d) => [...(d.source || '').matchAll(/\bclass "([^"]*)"/g)].flatMap((m) => m[1].split(/\s+/))));
    for (const b of unused) { const c = [...classesOf(b.code)].filter((x) => used.has(x)); if (c.length) problems.push(`docs/${page}:${b.line}: the examples use .${c.join(', .')} from this css block: put <!-- demo-css --> before it`); }
    if (css && !demos.some((d) => d.mode === 'app')) problems.push(`docs/${page}: demo-css, but no example shows a program`);
    for (const d of demos) {
      const at = `docs/${page}:${d.line}`, say = (m) => problems.push(`${at}: ${m}`);
      count.examples++; count[d.mode]++; n++;
      if (d.simulated?.length) count.simulated++;
      if (d.mode === 'none') reasons.push(`${at}: ${d.reason}`);
      try {
        if (d.mode === 'error') {
          const codes = [...new Set(compileDemo(compile, d, d.code).diagnostics.filter((x) => x.severity === 'error').map((x) => x.code))].sort().join(',');
          if (codes !== d.codes) say(`the window shows ${codes}, not ${d.codes}`);
        }
        if (d.mode === 'app') {
          await runPage(d, say);
          await runPage(d, (m) => say(`in the playground: ${m}`), d.source);
          const { decls } = compile({ 'main.clb': d.source }), at = decls.filter((x) => x.kind === 'Page').map((x) => x.pathText);
          if (new Set(at).size < at.length) say(`two pages have the same address: ${at.join(', ')}`);
        }
        // The Tests tab of the playground: the example's own tests and the ones Cluub writes for it.
        if (d.source) {
          const g = compile({ 'main.clb': d.source, ...generateTests(compile({ 'main.clb': d.source }).decls) });
          const r = g.ok && await runTests({ serverCode: g.server, clientCode: g.client, npm: PACKAGES, env: ENV });
          if (!r || r.failed) say(`the playground's tests fail: ${r ? r.results.filter((t) => !t.ok).map((t) => `${t.name}: ${t.error.message}`).join('\n') : 'they do not compile'}`);
        }
        if (d.tests) {
          const c = compileDemo(compile, d, d.testCode || d.code), r = await runTests({ serverCode: c.server, clientCode: c.client, npm: PACKAGES, env: ENV });
          if (!r.results.length) say('no test ran');
          for (const t of r.results) if (!t.ok) say(`test "${t.name}": ${t.error.message}`);
        }
      } catch (e) { say(e.stack); }
    }
    if (problems.length) bad(`${page} (${n} examples)`, problems.join('\n')); else if (n) ok(`${page}: ${n} run`);
  }
  ok(`${count.examples} examples: ${count.app} run as an app, ${count.tests} run their tests, ${count.error} show the compiler's errors, ${count.none} opted out; ${count.simulated} have a simulated part`);
  for (const r of reasons) console.log(`      not run: ${r}`);

  const look = lookProblems(fs.readFileSync(new URL('../docs/.vitepress/demos/frame.css', import.meta.url), 'utf8'));
  const [, night] = programStyles({ themeCss: '', css: '@media (prefers-color-scheme: dark) { a { color: red } }' }, true);
  if (!night.includes('(min-width: 0px)')) look.push('a dark style sheet does not follow the docs');
  look.length ? bad('examples look the same in the window and in the playground', look.join('\n')) : ok('examples look the same in the window and in the playground');

  const refused = (marker, message) => { try { parseMarker(marker); } catch (e) { return e.message.includes(message); } return false; };
  refused('<!-- no-demo: -->', 'needs a reason') && refused('<!-- demo opne="/x" -->', 'Unknown demo option') && refused('<!-- demo what -->', "Can't read")
    ? ok('demo markers: an opt-out needs a reason, and unknown options are refused') : bad('demo markers are checked');
}
