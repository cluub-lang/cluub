// Server rendering: draws a page's first view as HTML text, with the same page code as the browser.
// Browser-safe (no Node imports); the server gives it a way to ask the app's own api.
import { createFrontend, safeUrl } from './client.js';
import { ME_PATH } from './base.js';

const VOID = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'source', 'track', 'wbr']);
const NAME = /^[A-Za-z][\w:-]*$/;
export const escapeHtml = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
// JSON inside a <script type="application/json">: no `<`, so nothing in it can end the element.
export const scriptJson = (v) => JSON.stringify(v).replace(/</g, '\\u003c');

// The drawn tree (vnodes of runtime/client.js) as HTML. Event handlers are left out: the browser adds them.
export function toHtml(nodes, selected = null) {
  let out = '', chosen = false; // of two options with the same value, the first is the chosen one
  for (const n of nodes) {
    if (n.text !== undefined) { out += escapeHtml(n.text); continue; }
    if (!NAME.test(n.tag)) continue;
    out += `<${n.tag}`;
    for (const [k, v] of Object.entries(n.props)) {
      if (v === null || v === undefined || k.startsWith('on') || !NAME.test(k)) continue;
      if (k === 'checked' || k === 'disabled') { if (v) out += ` ${k}`; continue; }
      if (k === 'value' && (n.tag === 'select' || n.tag === 'textarea')) continue;
      out += ` ${k}="${escapeHtml(k === 'href' || k === 'src' ? safeUrl(v) : v)}"`;
    }
    if (n.tag === 'option' && !chosen && selected !== null && String(n.props.value) === selected) { out += ' selected'; chosen = true; }
    out += '>';
    if (VOID.has(n.tag)) continue;
    // The HTML parser drops a newline right after <textarea>.
    if (n.tag === 'textarea') out += `\n${escapeHtml(n.props.value ?? '')}`;
    else out += toHtml(n.children, n.tag === 'select' && n.props.value !== null && n.props.value !== undefined ? String(n.props.value) : selected);
    out += `</${n.tag}>`;
  }
  return out;
}

// Draws the page at `path`. ask(url) answers a get call of the page ({ status, body }), or null when the server
// must not make it (a route that changes something, asks the AI, ...): the page is then drawn as it is while that
// call is waiting, and the browser makes it. Gives { html, title, answers } or { redirect }. html is null when
// the browser should draw the page itself (it failed here, went to another page, or took longer than `limit`).
// Page code can wait or loop for as long as it likes in a browser, but not here: a loop is stopped after `busyLimit`
// ms without a pause, a page may make `maxCalls` calls, and nothing of it runs on once this function is done.
// early({ html, title, answers, waiting, still, parts }): called once when the page is still waiting for data after
// `earlyAfter` ms, with the page as it is drawn until then. The page then goes on for up to `lateLimit` ms:
// more({ answers, late }) is called with each new answer and the calls still waiting then, and the result is { sent: true }.
export async function renderPage(prog, { path, ask, theme = null, limit = 1000, busyLimit = 100, maxCalls = 50, tick = (f) => setTimeout(f, 0), early = null, more = null, earlyAfter = 50, lateLimit = 10000 }) {
  const answers = [], waiting = []; let sent = -1;
  const never = new Promise(() => {}), pause = () => new Promise((r) => tick(r));
  let flying = 0, calls = 0, visits = 0, redirect = null, over = false, gaveUp = false, awake = Date.now(), wake = () => {};
  const giveUp = () => { gaveUp = over = true; fe.stop(); wake(); };
  // Two parts of a page that ask for the same thing at once get one answer, so the browser can tell whose it is.
  const asking = new Map();
  const shared = (url) => {
    if (!asking.has(url)) asking.set(url, Promise.resolve().then(() => ask(url)).catch(() => null).then((a) => { asking.delete(url); return a; }));
    return asking.get(url);
  };
  const request = (method, url) => {
    if (method !== 'GET' || over) return never;
    if (++calls > maxCalls) { giveUp(); return never; }
    flying++; waiting.push(url);
    // The pause lets the server answer others (and the time limit work) between two calls of a page that loops.
    return shared(url).then(async (a) => {
      await pause();
      awake = Date.now();
      flying--; waiting.splice(waiting.indexOf(url), 1);
      if (!flying) wake();
      if (!over && a) answers.push([url, a.status, a.body]);
      if (sent >= 0 && !over) tick(() => { if (!over) tell(); }); // once the page has used it, and asked what it asks next
      return over || !a ? never : a;
    });
  };
  const turn = () => { if (over || Date.now() - awake > busyLimit) throw new Error('This page takes too long to draw on the server.'); };
  const fe = createFrontend(prog, { request, headless: true, strict: true, quiet: true, theme, turn,
    onNavigate: () => { if (++visits > 1) giveUp(); }, onRedirect: (to) => { redirect = to; over = true; fe.stop(); wake(); } });
  let timer, earlyTimer;
  const tell = () => { more({ answers: answers.slice(sent), late: over ? [] : waiting.slice() }); sent = answers.length; };
  // Not while the page still asks who the visitor is: it may turn out to be a page they can't open.
  const sendEarly = () => {
    if (over || !flying || fe.crash || waiting.includes(ME_PATH)) return;
    awake = Date.now();
    fe.draw();
    const html = fe.crash ? '' : toHtml(fe.tree);
    if (!html || over) return;
    const count = answers.length;
    early({ html, title: fe.title, answers: answers.slice(), waiting: waiting.slice(), still: false, parts: fe.parts });
    sent = count;
  };
  try {
    fe.start(path);
    if (early) earlyTimer = setTimeout(() => { try { sendEarly(); } catch { /* not sent: the page goes out when it is done */ } }, earlyAfter);
    const late = new Promise((r) => { timer = setTimeout(() => { if (sent < 0) r(true); else timer = setTimeout(() => r(true), lateLimit); }, limit); });
    // Done when no answer is awaited and the page asked for nothing more after the last one.
    const done = (async () => { do { if (flying && !over) await new Promise((r) => { wake = r; }); await pause(); } while (flying && !over); return false; })();
    const slow = await Promise.race([done, late]);
    over = true;
    if (sent >= 0) { tell(); return { sent: true }; } // the browser runs the page too, and goes where it leads
    if (redirect) return { redirect };
    if (!slow && !gaveUp && !fe.crash) fe.draw();
    if (slow || gaveUp || fe.crash) return { html: null, title: null, answers: gaveUp ? [] : answers };
    return { html: toHtml(fe.tree), title: fe.title, answers, still: fe.still, parts: fe.parts };
  } finally { over = true; clearTimeout(timer); clearTimeout(earlyTimer); fe.stop(); wake(); }
}

// The built-in functions page code gets on the server: `sleep` never ends (the page is drawn as it is then), and
// `log` stays silent: it is for the visitor's own console, and may hold their data.
export const serverSide = (B) => ({ B: { ...B, sleep: () => new Promise(() => {}) }, log: () => {} });
