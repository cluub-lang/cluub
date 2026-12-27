// Server rendering: draws a page's first view as HTML text, with the same page code as the browser.
// Browser-safe (no Node imports); the server gives it a way to ask the app's own api.
import { createFrontend, safeUrl } from './client.js';

const VOID = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'source', 'track', 'wbr']);
const NAME = /^[A-Za-z][\w:-]*$/;
export const escapeHtml = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
// JSON inside a <script type="application/json">: no `<`, so nothing in it can end the element.
export const scriptJson = (v) => JSON.stringify(v).replace(/</g, '\\u003c');

// The drawn tree (vnodes of runtime/client.js) as HTML. Event handlers are left out: the browser adds them.
export function toHtml(nodes, selected = null) {
  let out = '';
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
    if (n.tag === 'option' && selected !== null && String(n.props.value) === selected) out += ' selected';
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
export async function renderPage(prog, { path, ask, theme = null, limit = 1000, tick = (f) => setTimeout(f, 0) }) {
  const answers = [], never = new Promise(() => {});
  let flying = 0, visits = 0, redirect = null, over = false, idle = () => {};
  const request = (method, url) => {
    if (method !== 'GET' || over) return never;
    flying++;
    return Promise.resolve().then(() => ask(url)).catch(() => null).then((a) => {
      flying--;
      if (!flying) idle();
      if (over || !a) return never;
      answers.push([url, a.status, a.body]);
      return a;
    });
  };
  const fe = createFrontend(prog, { request, headless: true, strict: true, quiet: true, theme, onNavigate: () => { visits++; }, onRedirect: (to) => { redirect = to; } });
  fe.start(path);
  let timer;
  const late = new Promise((r) => { timer = setTimeout(() => r(true), limit); });
  // Done when no answer is awaited and the page asked for nothing more after the last one.
  const done = (async () => { do { if (flying) await new Promise((r) => { idle = r; }); await new Promise((r) => tick(r)); } while (flying && !over); return false; })();
  const slow = await Promise.race([done, late]);
  over = true; idle();
  clearTimeout(timer);
  if (redirect) return { redirect };
  if (slow || fe.crash || visits > 1) return { html: null, title: null, answers };
  fe.draw();
  if (fe.crash) return { html: null, title: null, answers };
  return { html: toHtml(fe.tree), title: fe.title, answers, still: fe.still, parts: fe.parts };
}
