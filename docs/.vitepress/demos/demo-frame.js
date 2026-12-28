// Runs inside the window beside each example: an <iframe sandbox="allow-scripts"> with an origin of its own and no
// network (see frameHtml in window.js). The docs page sends it the compiled program; it runs the program and tells
// the page how high it is. Bundled with the runtime by plugin.mjs.
import { startDemo, NOBODY } from './demo-app.js';
import { PACKAGES, ENV } from './stand-ins.js';
import { runTests } from '../../../runtime/testing.js';

// This window has no storage of its own (its origin is opaque), so what a program keeps there lasts until the reset.
for (const name of ['localStorage', 'sessionStorage']) {
  const kept = new Map();
  Object.defineProperty(window, name, { value: { getItem: (k) => kept.get(String(k)) ?? null, setItem: (k, v) => { kept.set(String(k), String(v)); }, removeItem: (k) => { kept.delete(String(k)); }, clear: () => kept.clear(), key: (i) => [...kept.keys()][i] ?? null, get length() { return kept.size; } } });
}

const tell = (message) => parent.postMessage({ cluubDemo: true, ...message }, '*'); // the page's origin is unknown here; nothing in these messages is private
const root = document.getElementById('app');
const el = (tag, props = {}, ...children) => { const e = Object.assign(document.createElement(tag), props); e.append(...children); return e; };

// The window's own controls live in shadow trees, so that the program's styles don't reach them.
const CSS = `
  :host { display: block; font: 13px/1.5 ui-sans-serif, system-ui, sans-serif; color: var(--ink); background: var(--back); }
  :host([hidden]) { display: none; }
  .bar { display: flex; flex-wrap: wrap; gap: 6px 10px; align-items: center; padding: 6px 10px; }
  :host(#top) .bar { border-bottom: 1px solid var(--line); } :host(#bottom) .bar, :host(#bottom) section { border-top: 1px solid var(--line); }
  label { display: flex; gap: 6px; align-items: center; } label.address { flex: 1 1 150px; min-width: 0; }
  input, select, button { font: inherit; color: inherit; background: var(--field); border: 1px solid var(--control); border-radius: 6px; padding: 2px 8px; min-height: 26px; }
  input { width: 100%; min-width: 0; font-family: ui-monospace, monospace; font-size: 12px; box-sizing: border-box; }
  button { cursor: pointer; font-weight: 600; } button[aria-pressed=true] { background: var(--accent); color: var(--on-accent); border-color: transparent; }
  :focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
  section { padding: 6px 10px; } h2 { font: inherit; font-weight: 600; margin: 0 0 2px; }
  pre { margin: 0; font: 12px/1.5 ui-monospace, monospace; white-space: pre-wrap; overflow-wrap: anywhere; max-height: 140px; overflow: auto; }
  .note { padding: 6px 10px; } .note:empty { display: none; }
  ul { list-style: none; margin: 6px 0 0; padding: 0; } li { padding: 2px 0; overflow-wrap: anywhere; } .ok { color: var(--good); font-weight: 600; } .no { color: var(--bad); font-weight: 600; }`;
const shadow = (id) => { const s = document.getElementById(id).attachShadow({ mode: 'open' }); s.append(el('style', { textContent: CSS })); return s; };
const top_ = shadow('top'), bottom = shadow('bottom'), topBar = el('div', { className: 'bar' }), bottomBar = el('div', { className: 'bar' });
const note = el('div', { className: 'note' }); note.setAttribute('role', 'status');
const testList = el('div');
top_.append(topBar);
bottom.append(note, bottomBar);
const showBars = () => { for (const [bar, host] of [[topBar, top_.host]]) host.hidden = !bar.childNodes.length; bottomBar.hidden = !bottomBar.childNodes.length; bottomBar.style.display = bottomBar.hidden ? 'none' : ''; };

// ---------- light and dark ----------
// The program's styles ask for the visitor's system setting; the window follows the docs page instead.
let sheets = [];
function setTheme(dark) {
  document.documentElement.classList.toggle('demo-dark', dark);
  document.documentElement.style.colorScheme = dark ? 'dark' : 'light';
  for (const { node, css } of sheets) node.textContent = css.replace(/\(\s*prefers-color-scheme\s*:\s*(dark|light)\s*\)/g, (_, k) => ((k === 'dark') === dark ? '(min-width: 0px)' : '(max-width: 0px)'));
}
const addSheet = (css, node = document.head.appendChild(el('style'))) => sheets.push({ node, css });
const theme = document.getElementById('theme-css');
addSheet(theme.textContent, theme); // stays in its place, before frame.css

// ---------- height ----------
let last = 0;
function measure() {
  // A dialog or a message at the bottom floats over the page and needs room of its own.
  const floats = root.querySelector('dialog[open], [role=dialog], .cluub-toast, [role=listbox]') ? 300 : 0;
  const height = Math.ceil(Math.max(document.body.getBoundingClientRect().height, floats));
  if (height !== last) tell({ kind: 'height', height: (last = height) });
}
new ResizeObserver(measure).observe(document.body);
new MutationObserver(measure).observe(root, { childList: true, subtree: true });

// ---------- pictures and files ----------
const PICTURE = `data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 180"><rect width="320" height="180" fill="#56B4E9"/><circle cx="250" cy="48" r="22" fill="#E69F00"/><path d="M0 180l90-90 60 60 50-40 120 70z" fill="#009E73"/></svg>')}`;
let files = null;
async function realFile(url) {
  const id = url.match(/\/_cluub\/files\/([^?/]+)/)?.[1], f = id && await files?.get(id);
  return f ? URL.createObjectURL(new Blob([f.bytes], { type: f.meta.type })) : null;
}
document.addEventListener('error', async (e) => {
  const img = e.target;
  if (img.tagName !== 'IMG' || img.dataset.demo) return;
  img.dataset.demo = 'stand-in';
  img.src = (await realFile(img.getAttribute('src') || '')) || PICTURE;
}, true);

// ---------- the program ----------
function field(name, control) { return el('label', {}, `${name}`, control); }
const say = (text) => { note.textContent = text; };

function panel(title) {
  const pre = el('pre', { tabIndex: 0 }), s = el('section', {}, el('h2', { textContent: title }), pre);
  s.hidden = true;
  bottom.append(s);
  return (text) => { s.hidden = false; pre.textContent += `${pre.textContent ? '\n' : ''}${text}`; pre.scrollTop = pre.scrollHeight; };
}

async function runApp(demo) {
  const log = panel('Server log'), mail = panel('Emails (shown here, not sent)');
  const app = await startDemo(demo, { onLog: log, onError: (e) => { if (e?.name !== 'CluubRuntimeError') console.warn(e); } });
  files = app.R.files;
  app.R.mailer = async (m) => { app.R.outbox.push(m); mail(`To: ${m.to}\nSubject: ${m.subject}\n${m.text ?? ''}\n`); };
  if (app.settings.lang) document.documentElement.lang = app.settings.lang;

  const address = el('input', { type: 'text', spellcheck: false, autocapitalize: 'off' });
  address.setAttribute('aria-label', 'Address of the page');
  let fe = null, here = demo.open;
  const start = (to) => {
    fe?.stop();
    root.replaceChildren();
    here = to;
    address.value = to;
    fe = app.open({ root, doc: document, onNavigate: (p) => { here = p; address.value = p; say(''); }, leave: visit }).start(to);
  };
  // An address outside the pages: a sign-in route goes to the (made-up) provider and back, the rest is only named.
  async function visit(to) {
    const path = String(to);
    if (/^\/(?!\/)/.test(path)) {
      try { const next = await app.signIn(path.split('?')[0]); if (next) { const there = app.hasPage(next); start(there ? next : here); say(`The provider said yes: a made-up person signed in.${there ? '' : ` In a real app, ${next} opens now.`}`); return; } }
      catch (e) { say(e.message); return; }
    }
    say(/^\/(?!\/)/.test(path) ? `This opens ${path}, which is not part of this example.` : `In a real app, this opens ${path}`);
  }
  document.addEventListener('click', (e) => {
    const a = e.target.closest?.('a[href]');
    if (!a || !root.contains(a)) return;
    const to = a.getAttribute('href');
    if (to.startsWith('#')) { e.preventDefault(); if (to.length > 1) document.getElementById(to.slice(1))?.scrollIntoView(); return; }
    if (e.defaultPrevented) return; // the program went to one of its own pages
    e.preventDefault();
    visit(to);
  });
  document.addEventListener('submit', (e) => e.preventDefault());

  if (!demo.generated && (app.pages.length > 1 || demo.open !== '/')) {
    address.addEventListener('keydown', (e) => { if (e.key === 'Enter') { const to = address.value.trim(); fe.go(to.startsWith('/') ? to : `/${to}`); } });
    topBar.append(el('label', { className: 'address' }, address));
  }
  if (demo.auth) {
    const who = el('select');
    const options = [[NOBODY, 'nobody'], ['user', 'Ada (user)'], ...demo.auth.roles.filter((r) => r !== 'user').map((r) => [r, `Ada (${r})`])];
    who.append(...options.map(([value, text]) => new Option(text, value)));
    const show = (user) => { const v = user ? (options.some(([x]) => x === user.role) ? user.role : 'user') : NOBODY; who.value = v; };
    show(app.session.user);
    who.onchange = () => { app.become(who.value); say(''); start(here === '/login' && who.value !== NOBODY ? demo.open : here); };
    app.onSession(show);
    topBar.append(field('Signed in:', who));
  }
  for (const s of app.schedules) {
    const b = el('button', { type: 'button', textContent: `Run ${s.service}.${s.action} now` });
    b.onclick = async () => { b.disabled = true; try { await app.runSchedule(s); say(`${s.service}.${s.action} ran.`); } catch (e) { say(e.message); } b.disabled = false; };
    bottomBar.append(b);
  }
  showBars();
  start(demo.open);
}

async function showTests({ server, client }) {
  testList.replaceChildren(el('p', { textContent: 'Running the tests…' }));
  const r = await runTests({ serverCode: server, clientCode: client, npm: PACKAGES, env: ENV });
  const sum = el('p', { className: r.failed ? 'no' : 'ok', textContent: r.failed ? `✗ ${r.failed} failed, ${r.passed} passed` : `✓ ${r.passed} passed` });
  const again = el('button', { type: 'button', textContent: 'Run again' });
  again.onclick = async () => { await showTests({ server, client }); testList.querySelector('button').focus(); };
  testList.replaceChildren(sum, el('ul', {}, ...r.results.map((t) => el('li', {}, el('span', { className: t.ok ? 'ok' : 'no', textContent: t.ok ? '✓ ' : '✗ ' }), t.name, ...(t.ok ? [] : [el('pre', { textContent: t.error.message })])))), again);
  return r;
}

async function start({ demo, app, tests, themes, css, dark }) {
  if (themes) addSheet(themes);
  if (css) addSheet(css);
  setTheme(dark);
  const testHost = document.getElementById('tests'), testRoot = shadow('tests');
  testRoot.append(el('section', {}, testList));
  const show = (which) => { root.hidden = which !== 'app'; bottom.host.hidden = which !== 'app'; testHost.hidden = which !== 'tests'; };
  if (app && tests) {
    const tabs = [['app', 'App'], ['tests', 'Tests']].map(([id, text]) => {
      const b = el('button', { type: 'button', textContent: text });
      b.onclick = () => { show(id); for (const t of tabs) t.setAttribute('aria-pressed', String(t === b)); if (id === 'tests' && !testList.childNodes.length) showTests(tests).catch(broken); };
      b.setAttribute('aria-pressed', String(id === 'app'));
      return b;
    });
    topBar.append(...tabs);
  }
  show(app ? 'app' : 'tests');
  showBars();
  if (app) await runApp({ ...demo, ...app }); else await showTests(tests);
  document.documentElement.dataset.ready = 'yes';
  measure();
  tell({ kind: 'ready' });
}

const broken = (e) => { console.error(e); tell({ kind: 'broken', message: String(e?.message || e) }); };
addEventListener('error', (e) => { if (e.error) broken(e.error); });
addEventListener('unhandledrejection', (e) => broken(e.reason));
addEventListener('message', (e) => {
  if (e.source !== parent || !e.data?.cluubDemo) return;
  if (e.data.kind === 'start') start(e.data).catch(broken);
  if (e.data.kind === 'theme') setTheme(e.data.dark);
});
tell({ kind: 'loaded' });
