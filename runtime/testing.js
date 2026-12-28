// Cluub test runner. Every test gets a fresh backend (empty in-memory stores,
// fake AI or recorded AI replies, no network) and, when it renders a page, a headless frontend wired
// straight to that backend. So UI tests are real full-stack tests.
import { createBackendR, instantiate, clbLocation, runInContext, collect, saveUpload, createBus, createJobs, createBackend, CluubRuntimeError, ctxFromHeaders, __eq, __has, __oneOf, __t } from './core.js';
import { createFrontend, h, textOf, findNode } from './client.js';
import { makeR } from './core.js';

export class TestFailure extends Error {
  constructor(message, at) { super(message); this.at = at; this.name = 'TestFailure'; }
}

const show = (v) => (typeof v === 'string' ? JSON.stringify(v) : v === null || v === undefined ? 'nothing' : typeof v === 'object' ? JSON.stringify(v) : String(v));

// Nearest ancestor with the given tag (used for submit buttons inside forms).
function findParent(nodes, target, tag, stack = []) {
  for (const n of [nodes].flat(Infinity)) {
    if (!n || n.text !== undefined) continue;
    if (n === target) return [...stack].reverse().find((p) => p.tag === tag) || null;
    const found = findParent(n.children, target, tag, [...stack, n]);
    if (found !== undefined) return found;
  }
  return undefined;
}

// aiReplies: recorded replies ([{ prompt, system?, reply }]) answered before the fake AI.
// npm: the loaded npm imports ({ "package": module }) for clients with `extern` functions.
// recordAI: call the real provider instead of the fake AI and report each reply to onAIReply.
// serverName/serverMap, clientName/clientMap: sourceURL and source map of each program (see instantiate),
// so stack traces and debuggers (`cluub test --inspect`) name the .clb lines.
const TYPES = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', pdf: 'application/pdf', txt: 'text/plain', csv: 'text/csv', json: 'application/json' };
const guessType = (name) => TYPES[String(name).split('.').pop().toLowerCase()] || 'application/octet-stream';

export async function runTests({ serverCode, clientCode, env = {}, filter = null, onResult, aiReplies = null, recordAI = false, onAIReply = null, fetchImpl, npm = null, serverName = null, serverMap = null, clientName = null, clientMap = null } = {}) {
  const settings = {};
  const R = createBackendR({ env, settings, fakeAI: !recordAI, aiReplies: recordAI ? null : aiReplies, onAIReply, fetchImpl });
  R.authSecret ||= `test-${Math.random()}-${Date.now()}`; // tokens work in tests without CLUUB_SECRET
  R.npm = npm; // npm packages imported by clients: { "package": module }
  const prog = instantiate(serverCode, R, { name: serverName, map: serverMap });
  Object.assign(settings, prog.app.settings);
  const clientProg = clientCode ? instantiate(clientCode, makeR({ h }), { name: clientName, map: clientMap }) : null;
  const results = [];
  const started = Date.now();

  for (const t of prog.tests) {
    if (filter && !t.name.toLowerCase().includes(filter.toLowerCase())) continue;
    const backend = createBackend(prog, R, { dev: true });
    R.limits.clear(); // every test starts with fresh rate and AI limits
    R.outbox.length = 0; // and an empty outbox
    R.clientFakes = new Map(); // and no faked client answers
    R.live = createBus(); // and no listeners left over from earlier tests
    // Background jobs wait for `wait for jobs`, which runs them (retries straight away); the last failure fails the test.
    let jobError = null;
    R.jobs = createJobs({ manual: true, onError: (e, where) => { jobError ||= Object.assign(e, { where }); } });
    await backend.seedStores(); // seed blocks fill the fresh stores, as on a real start
    // The signed-in user for this test: set by `sign in` in the test itself, or by an api it calls.
    const session = { user: null };
    const call = async (m, u, b, hd = {}) => {
      const ctx = { ...ctxFromHeaders(hd), user: session.user };
      const r = await backend.dispatch(m, u, b, ctx);
      if (r.session !== undefined) session.user = ctx.user;
      return r;
    };
    let fe = null;
    const ui = () => {
      if (!clientProg) throw new TestFailure('This project has no pages to render.');
      if (!fe) fe = createFrontend(clientProg, { request: (m, u, b, hd) => call(m, u, b, hd), headless: true, strict: true, onNavigate: () => {}, live: (cb) => R.live.subscribe(cb) });
      return fe;
    };
    const settle = async (at) => {
      await fe.settle();
      if (fe.crash) throw new TestFailure(`The page crashed: ${fe.crash.message}`, clbLocation(fe.crash) || at);
    };
    const T = {
      dep: (name) => backend.get(name),
      oauth: (provider, profile) => backend.runOAuth(provider, profile, session),
      sentEmails: () => R.outbox.map((m) => ({ ...m })),
      schedule: (service, action) => backend.runSchedule(service, action),
      async waitForJobs() {
        await R.jobs.drain();
        if (jobError) { const e = jobError; jobError = null; throw new TestFailure(`A background job failed after 3 retries (${e.where}): ${e.message}`, clbLocation(e)); }
      },
      fake: (client, route, mode, value) => { R.clientFakes.set(`${client}.${route}`, { mode, value, calls: [] }); },
      // sampleFile("cat.png"): a stored file to pass to services and apis.
      sampleFile: (name = 'sample.txt', text = `Sample file ${name}`) => saveUpload(R, { name, type: guessType(name), bytes: new TextEncoder().encode(String(text)) }, Infinity),
      // upload "cat.png" into "Photo": chooses a file in the page's upload field with that label.
      async upload(name, target, at) {
        const f = ui();
        const want = String(target).toLowerCase();
        const node = findNode(f.tree, (n) => n.tag === 'input' && n.props.type === 'file' && String(n.props['aria-label'] || '').toLowerCase().includes(want));
        if (!node) throw new TestFailure(`There is no upload field labelled "${target}" on screen.`, at);
        const bytes = new TextEncoder().encode(`Sample file ${name}`);
        node.props.onchange?.({ target: { files: [{ name: String(name), type: guessType(name), size: bytes.length, arrayBuffer: async () => bytes.buffer }] } });
        await settle(at);
      },
      expect(v, src, at) { if (!v) throw new TestFailure(`Expected ${src}, but it was not true.`, at); },
      expectOp(op, l, r, src, at) {
        const ok = { is: () => __eq(l, r), 'is not': () => !__eq(l, r), '<': () => l < r, '>': () => l > r, '<=': () => l <= r, '>=': () => l >= r, has: () => __has(l, r), oneOf: () => __oneOf(l, r) }[op]();
        if (!ok) throw new TestFailure(`Expected ${src}\n      got:      ${show(l)}\n      expected: ${op === 'is' ? '' : op + ' '}${show(r)}`, at);
      },
      async expectFails(fn, message, at) {
        try { await fn(); } catch (e) {
          if (e instanceof TestFailure) throw e;
          if (!(e instanceof CluubRuntimeError)) throw new TestFailure(`It failed, but with an unexpected program error instead of a Cluub error: ${e.message}`, at);
          if (message && !e.message.toLowerCase().includes(String(message).toLowerCase()))
            throw new TestFailure(`It failed as expected, but with the message:\n      "${e.message}"\n    instead of one containing:\n      "${message}"`, at);
          return;
        }
        throw new TestFailure(`Expected this to fail${message ? ` with "${message}"` : ''}, but it succeeded.`, at);
      },
      request: async (method, path, body) => { const r = await call(method, path, body); return r.stream ? { status: r.status, body: await collect(r.stream) } : r; },
      async render(name) {
        const f = ui();
        const p = clientProg.pages.find((x) => x.name === name);
        f.go(p.path.replace(/\{(\w+)\}/g, '1'));
        await settle(`${t.file}:${t.line}`);
      },
      async go(path) { ui().go(path); await settle(); },
      screen: async () => { const f = ui(); await f.settle(); return textOf(f.tree); },
      async click(label, at) {
        const f = ui();
        const want = String(label).replace(/\s+/g, ' ').trim().toLowerCase(); // as the screen shows it
        const node = findNode(f.tree, (n) => (n.tag === 'button' || n.tag === 'a') && textOf(n.children).toLowerCase().includes(want));
        if (!node) {
          const all = [];
          findNode(f.tree, (n) => { if (n.tag === 'button' || n.tag === 'a') all.push(`"${textOf(n.children)}"`); return false; });
          throw new TestFailure(`There is no button or link labelled "${label}" on screen.${all.length ? ` Found: ${all.join(', ')}.` : ''}`, at);
        }
        if (node.props.disabled) throw new TestFailure(`The "${label}" button is disabled.`, at);
        const ev = { preventDefault() {}, target: {} };
        if (node.props.onclick) node.props.onclick(ev);
        else if (node.props.type === 'submit') {
          const form = findParent(f.tree, node, 'form');
          if (form?.props.onsubmit) form.props.onsubmit(ev);
        }
        await settle(at);
      },
      async type(value, target, at) {
        const f = ui();
        const want = String(target).toLowerCase();
        const box = (n) => ['input', 'textarea'].includes(n.tag);
        // By placeholder; else by the text of its <label> (as `field` and `fields` draw it), the exact text
        // first, or by its aria-label.
        const byLabel = (exact) => {
          const label = findNode(f.tree, (n) => n.tag === 'label' && n.props.for && (exact ? textOf(n.children).toLowerCase() === want : textOf(n.children).toLowerCase().includes(want)));
          return label ? findNode(f.tree, (n) => box(n) && n.props.id === label.props.for) : null;
        };
        const node = findNode(f.tree, (n) => box(n) && String(n.props.placeholder || '').toLowerCase().includes(want))
          || byLabel(true) || byLabel(false)
          || findNode(f.tree, (n) => box(n) && String(n.props['aria-label'] || '').toLowerCase().includes(want));
        if (!node) throw new TestFailure(`There is no input with the placeholder or label "${target}" on screen.`, at);
        node.props.oninput?.({ target: { value: String(value) } });
        await settle(at);
      },
    };
    const t0 = Date.now();
    let error = null;
    try { await runInContext(session, () => t.run(T)); } catch (e) { error = e; }
    const r = { name: t.name, file: t.file, line: t.line, generated: t.generated, ok: !error, ms: Date.now() - t0,
      error: error ? { message: error instanceof TestFailure ? error.message : `Unexpected error: ${error.message}`, at: error.at || clbLocation(error) || `${t.file}:${t.line}` } : null };
    results.push(r);
    onResult?.(r);
  }
  return { results, passed: results.filter((r) => r.ok).length, failed: results.filter((r) => !r.ok).length, ms: Date.now() - started };
}

export { __t };
