// Cluub UI runtime: a ~250 line virtual DOM, router, typed api client and
// global error handling. Runs in the browser, or headless for tests.
import { makeR, instantiate, pathRegex, bySpecificity, ApiError, CluubRuntimeError, aiKeyStore, ME_PATH, pageAccess, sourceMapLocation, UPLOAD_PATH } from './base.js';

// ---------- the end user's own AI key ----------
// Kept only in this browser: sessionStorage by default (gone when the tab closes),
// localStorage when the user ticks "Remember on this device". Sent only to this
// app's own server, in request headers, never in URLs.
const KEY_NAME = 'cluub.aiKey';
const PROVIDER_NAMES = { claude: 'Claude (Anthropic)', openai: 'OpenAI', gemini: 'Google Gemini' };
function installKeyStore(headless) {
  let memory = null;
  const stores = () => (headless ? [] : [globalThis.sessionStorage, globalThis.localStorage].filter(Boolean));
  aiKeyStore.get = () => {
    if (memory) return memory;
    for (const st of stores()) { try { const v = JSON.parse(st.getItem(KEY_NAME) || 'null'); if (v?.key) return v; } catch { /* storage blocked */ } }
    return null;
  };
  aiKeyStore.set = (value, remember = false) => {
    aiKeyStore.clear();
    if (headless) { memory = value; return; }
    try { (remember ? globalThis.localStorage : globalThis.sessionStorage).setItem(KEY_NAME, JSON.stringify(value)); } catch { memory = value; }
  };
  aiKeyStore.clear = () => { memory = null; for (const st of stores()) { try { st.removeItem(KEY_NAME); } catch { /* ignore */ } } };
}
export function aiKeyHeaders() {
  const k = aiKeyStore.get();
  return k ? { 'x-cluub-ai-provider': k.provider, 'x-cluub-ai-key': k.key } : {};
}

// ---------- virtual DOM ----------
function norm(children, out = []) {
  for (const c of children || []) {
    if (c === null || c === undefined || c === false || c === true) continue;
    if (Array.isArray(c)) norm(c, out);
    else if (typeof c === 'object' && !c.tab) out.push(c); // a `tab` only means something inside `tabs`
    else out.push({ text: String(c) });
  }
  return out;
}
export const h = (tag, props, children) => ({ tag, props: props || {}, children: norm(children) });

// Browsers skip spaces and control characters in front of and inside `javascript:`, so the test does too.
export const safeUrl = (v) => (/^javascript:/i.test(String(v).replace(/[\u0000-\u0020\u007f-\u009f]+/g, '')) ? '#' : v);

// A number box keeps what the user is typing ("2." or "-") while it means the same number as the state,
// or while the browser can't read it yet.
function sameNumber(el, v) {
  if (el.type !== 'number') return false;
  if (el.value === '') return v === '' || (el.validity?.badInput === true && el.ownerDocument?.activeElement === el);
  return v !== '' && Number(el.value) === Number(v);
}

function setProps(el, old, neu) {
  for (const k of Object.keys(old)) if (!(k in neu)) {
    if (k.startsWith('on')) el[k] = null; else if (k === 'class') el.className = ''; else el.removeAttribute(k);
  }
  for (const [k, v] of Object.entries(neu)) {
    if (v === null || v === undefined) { if (old[k] !== undefined && old[k] !== null && !k.startsWith('on')) el.removeAttribute(k); continue; }
    if (k.startsWith('on')) el[k] = v;
    else if (k === 'value') { if (el.value !== v && !sameNumber(el, v)) el.value = v ?? ''; }
    else if (k === 'checked' || k === 'disabled') el[k] = !!v;
    else if (k === 'class') { if (el.namespaceURI === SVG_NS) el.setAttribute('class', v || ''); else if (el.className !== v) el.className = v || ''; }
    else if (old[k] !== v) el.setAttribute(k, k === 'href' || k === 'src' ? safeUrl(v) : v);
  }
}
// Charts draw SVG, whose elements live in their own namespace.
const SVG_NS = 'http://www.w3.org/2000/svg';
function create(doc, v, svg = false) {
  if (v.text !== undefined) return doc.createTextNode(v.text);
  if (v.part) { // a copy of the one the server drew; else its code is needed: an empty element until it is here
    const drawn = v.drawn[v.mark];
    if (drawn) return drawn.cloneNode(true);
    const el = doc.createElement(v.tag);
    v.part().then((n) => { if (n) el.parentNode?.replaceChild(create(doc, n), el); }).catch(v.failed);
    return el;
  }
  const inSvg = svg || v.tag === 'svg';
  const el = inSvg ? doc.createElementNS(SVG_NS, v.tag) : doc.createElement(v.tag);
  setProps(el, {}, v.props);
  for (const c of v.children) el.appendChild(create(doc, c, inSvg));
  selectValue(el, v.props);
  return el;
}
// Rows of a list carry a key (the id of their item): their elements move with the item, so adding, removing or
// sorting touches only the rows it concerns, and typed text, focus and scroll stay with theirs.
const hasKey = (n) => n.key !== undefined;
function patchKeyed(doc, el, oldK, newK) {
  const at = new Map(), svg = el.namespaceURI === SVG_NS;
  for (let i = 0; i < oldK.length; i++) if (hasKey(oldK[i])) { if (at.has(oldK[i].key)) return false; at.set(oldK[i].key, i); }
  const seen = new Set();
  for (const v of newK) if (hasKey(v)) { if (seen.has(v.key)) return false; seen.add(v.key); } // two items with one id: by position
  let from = 0, oldEnd = oldK.length, newEnd = newK.length;
  while (from < oldEnd && from < newEnd && oldK[from].key === newK[from].key) { if (oldK[from] !== newK[from]) patchNode(doc, el, el.childNodes[from], oldK[from], newK[from]); from++; }
  while (oldEnd > from && newEnd > from && oldK[oldEnd - 1].key === newK[newEnd - 1].key) { oldEnd--; newEnd--; if (oldK[oldEnd] !== newK[newEnd]) patchNode(doc, el, el.childNodes[oldEnd], oldK[oldEnd], newK[newEnd]); }
  if (from === oldEnd && from === newEnd) return true;
  const nodes = Array.prototype.slice.call(el.childNodes, from, oldEnd), after = el.childNodes[oldEnd] || null;
  // Which old node each new one continues: the one with its key, else (no key) the next old one without a key.
  const plain = []; for (let i = from; i < oldEnd; i++) if (!hasKey(oldK[i])) plain.push(i);
  const source = [], used = new Set();
  for (let i = from; i < newEnd; i++) {
    let o = hasKey(newK[i]) ? at.get(newK[i].key) : plain.shift();
    if (o === undefined || o < from || o >= oldEnd) o = -1; else used.add(o);
    source.push(o);
  }
  // Another list altogether: its rows take over the elements that are there, which is quicker than new ones.
  if (!used.size) { patchPlaces(doc, el, oldK, newK, from, oldEnd, newEnd, nodes, after); return true; }
  const focused = doc.activeElement;
  for (let i = from; i < oldEnd; i++) if (!used.has(i)) el.removeChild(nodes[i - from]);
  const stay = longestRun(source);
  let next = after;
  for (let i = source.length - 1; i >= 0; i--) {
    const v = newK[from + i], o = source[i];
    if (o < 0) { next = el.insertBefore(create(doc, v, svg), next); continue; }
    let dom = nodes[o - from];
    if (!stay.has(i)) el.insertBefore(dom, next);
    if (oldK[o] !== v) dom = patchNode(doc, el, dom, oldK[o], v) || dom;
    next = dom;
  }
  if (focused && doc.activeElement !== focused && focused.isConnected) focused.focus?.({ preventScroll: true }); // a moved element loses it
  return true;
}
function patchPlaces(doc, el, oldK, newK, from, oldEnd, newEnd, nodes, after) {
  const svg = el.namespaceURI === SVG_NS;
  for (let i = from; i < Math.max(oldEnd, newEnd); i++) {
    if (i >= newEnd) el.removeChild(nodes[i - from]);
    else if (i >= oldEnd) el.insertBefore(create(doc, newK[i], svg), after);
    else patchNode(doc, el, nodes[i - from], oldK[i], newK[i]);
  }
}
// The places (in `list`) of the longest run of growing numbers, leaving out -1: the nodes that can stay put.
function longestRun(list) {
  const ends = [], before = [];
  list.forEach((x, i) => {
    if (x < 0) return;
    let lo = 0, hi = ends.length;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (list[ends[mid]] < x) lo = mid + 1; else hi = mid; }
    before[i] = lo ? ends[lo - 1] : -1;
    ends[lo] = i;
  });
  const run = new Set();
  for (let i = ends.length ? ends[ends.length - 1] : -1; i >= 0; i = before[i]) run.add(i);
  return run;
}
export function patchChildren(doc, el, oldK, newK) {
  if (oldK.some(hasKey) && newK.some(hasKey) && patchKeyed(doc, el, oldK, newK)) return;
  // Something came or went: what looks alike at the start and at the end stays, so that a line that appears above an
  // input doesn't take the input's place (and its focus). What is left between is matched by position.
  let from = 0, end = 0;
  const short = Math.min(oldK.length, newK.length);
  if (oldK.length !== newK.length) {
    while (from < short && alike(oldK[from], newK[from])) from++;
    while (end < short - from && alike(oldK[oldK.length - 1 - end], newK[newK.length - 1 - end])) end++;
  } else from = short;
  const nodes = [...el.childNodes], svg = el.namespaceURI === SVG_NS, oldEnd = oldK.length - end, newEnd = newK.length - end;
  const patch = (i, j) => { if (oldK[i] !== newK[j]) patchNode(doc, el, nodes[i], oldK[i], newK[j]); };
  for (let i = 0; i < from; i++) patch(i, i);
  for (let i = from; i < Math.max(oldEnd, newEnd); i++) {
    if (i >= newEnd) el.removeChild(nodes[i]);
    else if (i >= oldEnd) { const made = create(doc, newK[i], svg), next = nodes[oldEnd]; if (next) el.insertBefore(made, next); else el.appendChild(made); }
    else patch(i, i);
  }
  for (let i = 0; i < end; i++) patch(oldEnd + i, newEnd + i);
}
const alike = (o, v) => o === v || (o.text !== undefined ? v.text !== undefined : o.tag === v.tag && o.mark === v.mark && ['type', 'placeholder', 'name', 'class', 'id'].every((k) => (o.props[k] ?? null) === (v.props[k] ?? null)));
function patchNode(doc, parent, dom, o, v) {
  if (o.mark && o.mark === v.mark) return; // a part that never changes
  if (o.text !== undefined && v.text !== undefined) { if (o.text !== v.text) dom.nodeValue = v.text; return; }
  if (o.text !== undefined || v.text !== undefined || o.tag !== v.tag || o.part || v.part) { const made = create(doc, v, parent.namespaceURI === SVG_NS); parent.replaceChild(made, dom); return made; }
  setProps(dom, o.props, v.props);
  patchChildren(doc, dom, o.children, v.children);
  selectValue(dom, v.props);
}
// A <select> can only show a value once its <option>s are there: set it again after the children.
function selectValue(el, props) {
  if (el.tagName !== 'SELECT' || props.value === undefined || props.value === null) return;
  if (el.value !== String(props.value)) el.value = props.value;
}

// ---------- taking over a page the server drew ----------
// Whether the visitor (or the browser, filling in a password) changed a control before the scripts ran.
function touched(doc, el) {
  if (el.tagName === 'SELECT') {
    // Untouched, a browser shows the last option marked as selected, else the first one that can be chosen.
    const l = [...el.options], marked = l.map((o) => !!o.defaultSelected).lastIndexOf(true);
    return l.length > 0 && el.selectedIndex !== (marked >= 0 ? marked : Math.max(0, l.findIndex((o) => !o.disabled)));
  }
  if (el.type === 'file') return !!el.files?.length;
  if (el.type === 'checkbox' || el.type === 'radio') return el.checked !== el.defaultChecked;
  if ((el.tagName !== 'INPUT' && el.tagName !== 'TEXTAREA') || el.value === el.defaultValue) return false;
  if (el.tagName === 'TEXTAREA') return el.value !== el.defaultValue.replace(/\r\n?/g, '\n');
  // Browsers show some values differently (a date box drops the time, a text box the line breaks): compare with
  // what a new box with the same attributes shows.
  const fresh = doc.createElement('input');
  for (const k of el.getAttributeNames()) if (/^(type|min|max|step|multiple|value)$/.test(k)) fresh.setAttribute(k, el.getAttribute(k));
  return el.value !== fresh.value;
}
// Goes through the elements the server sent next to the drawn tree: adds the event handlers, sets what differs,
// and replaces only what doesn't match. Elements stay in place, so focus, scrolling and typed text do too.
// `typed` collects the controls whose value the visitor changed: that value is kept, not overwritten.
function adoptChildren(doc, el, kids, typed) {
  const svg = el.namespaceURI === SVG_NS;
  let dom = el.firstChild;
  for (const v of kids) {
    if (v.text !== undefined) {
      // Neighbouring texts arrive as one text node, and an empty text as none.
      if (dom?.nodeType !== 3 || v.text === '') { el.insertBefore(doc.createTextNode(v.text), dom); continue; }
      if (dom.nodeValue !== v.text) { if (dom.nodeValue.startsWith(v.text)) dom.splitText(v.text.length); else dom.nodeValue = v.text; }
    } else if (v.part && dom?.nodeType === 1 && dom.getAttribute('data-part') === v.mark) {
      v.drawn[v.mark] = dom; // the server drew it: it stays as it is
    } else if (!v.part && dom?.nodeType === 1 && dom.tagName.toLowerCase() === v.tag.toLowerCase()) adoptNode(doc, dom, v, typed);
    else {
      const made = create(doc, v, svg);
      if (!dom) { el.appendChild(made); continue; }
      el.replaceChild(made, dom); dom = made;
    }
    dom = dom.nextSibling;
  }
  while (dom) { const next = dom.nextSibling; el.removeChild(dom); dom = next; }
}
function adoptNode(doc, el, v, typed) {
  const keep = touched(doc, el);
  // An attribute only the server's drawing had (it drew the other branch of an `if`) goes. toHtml adds `selected`.
  const has = new Set(Object.entries(v.props).filter(([, x]) => x !== null && x !== undefined).map(([k]) => k.toLowerCase()));
  for (const k of el.getAttributeNames()) if (!has.has(k.toLowerCase()) && k !== 'selected' && !(keep && (k === 'value' || k === 'checked'))) el.removeAttribute(k);
  if (el.tagName !== 'TEXTAREA') adoptChildren(doc, el, v.children, typed);
  const same = {}, props = {};
  for (const [k, x] of Object.entries(v.props)) {
    if (keep && (k === 'value' || k === 'checked')) continue;
    props[k] = x;
    if (!k.startsWith('on') && x !== null && x !== undefined && el.getAttribute(k) === String(x)) same[k] = x;
  }
  setProps(el, same, props);
  if (keep) typed.push(el); else selectValue(el, v.props);
}

export function textOf(nodes) {
  return norm([nodes]).map((n) => (n.text !== undefined ? n.text : [n.props.value, n.props.placeholder, textOf(n.children)].filter(Boolean).join(' '))).join(' ').replace(/\s+/g, ' ').trim();
}
export function findNode(nodes, pred) {
  for (const n of norm([nodes])) {
    if (n.text !== undefined) continue;
    if (pred(n)) return n;
    const f = findNode(n.children, pred);
    if (f) return f;
  }
  return null;
}


// ---------- UI kit: table, chart, date, autocomplete, field, modal, drawer, tabs, menu ----------
// Each element draws plain, accessible HTML styled by the theme tokens. Elements with their own
// state (sorting, the open tab) keep it per place on the page through $.local, like component state.
const toNumber = (s) => (s === '' ? null : Number(s)); // an emptied number box is `nothing`, not 0
const humanize = (s) => String(s).replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/^./, (c) => c.toUpperCase());
const cellText = (v) => (v === null || v === undefined ? '' : typeof v === 'object' ? (v.name ?? v.title ?? JSON.stringify(v)) : String(v));

export function uiKit($, { headless, focus, nextId }) {
  const cls = (base, o) => [base, o.class].filter(Boolean).join(' ');
  return {
    // table rows, columns ["item", "total"], pageSize 10, search
    table(rows, o) {
      const st = $.local(o.key, () => ({ sort: null, dir: 1, page: 0, q: '' }));
      let list = Array.isArray(rows) ? rows : [];
      const cols = (Array.isArray(o.columns) && o.columns.length ? o.columns : Object.keys(list[0] || {}).filter((k) => k !== 'id')).map(String);
      if (st.q) { const q = st.q.toLowerCase(); list = list.filter((r) => cols.some((c) => cellText(r?.[c]).toLowerCase().includes(q))); }
      if (st.sort) {
        const c = st.sort;
        list = [...list].sort((a, b) => { const x = a?.[c], y = b?.[c]; return (typeof x === 'number' && typeof y === 'number' ? x - y : cellText(x).localeCompare(cellText(y), undefined, { numeric: true })) * st.dir; });
      }
      const size = Number(o.pageSize) > 0 ? Number(o.pageSize) : 0;
      const pages = size ? Math.max(1, Math.ceil(list.length / size)) : 1;
      const page = Math.min(st.page, pages - 1);
      const shown = size ? list.slice(page * size, page * size + size) : list;
      const head = cols.map((c) => {
        const sorted = st.sort === c;
        return h('th', { scope: 'col', 'aria-sort': sorted ? (st.dir > 0 ? 'ascending' : 'descending') : 'none' }, [
          h('button', { type: 'button', class: 'cluub-sort', onclick: () => { if (st.sort === c) st.dir = -st.dir; else { st.sort = c; st.dir = 1; } st.page = 0; } }, [`${humanize(c)}${sorted ? (st.dir > 0 ? ' ▲' : ' ▼') : ''}`]),
        ]);
      });
      const body = shown.length ? shown.map((r) => h('tr', {}, cols.map((c) => h('td', {}, [cellText(r?.[c])]))))
        : [h('tr', {}, [h('td', { colspan: String(cols.length || 1), class: 'cluub-empty' }, [st.q ? 'Nothing matches.' : 'Nothing here yet.'])])];
      return [h('div', { class: cls('cluub-table', o) }, [
        o.search ? h('input', { type: 'search', placeholder: 'Search', 'aria-label': `Search ${o.label || 'the table'}`, value: st.q, oninput: (e) => { st.q = e.target.value; st.page = 0; } }) : null,
        h('table', {}, [o.label ? h('caption', {}, [String(o.label)]) : null, h('thead', {}, [h('tr', {}, head)]), h('tbody', {}, body)].filter(Boolean)),
        pages > 1 ? h('div', { class: 'cluub-pager' }, [
          h('button', { type: 'button', disabled: page === 0, onclick: () => { st.page = page - 1; } }, ['Previous']),
          h('span', {}, [`Page ${page + 1} of ${pages}`]),
          h('button', { type: 'button', disabled: page >= pages - 1, onclick: () => { st.page = page + 1; } }, ['Next']),
        ]) : null,
      ].filter(Boolean))];
    },

    // chart sales, type "line", label "Sales per month": numbers, or {label, value} items.
    // series ["sales", "costs"]: several numbers per item, one bar or line per name, with a legend.
    chart(data, o) {
      const names = Array.isArray(o.series) ? o.series.map(String).filter(Boolean).slice(0, 12) : null;
      const label = (d, i) => String(d.label ?? d.name ?? i + 1);
      const items = (Array.isArray(data) ? data : []).map((d, i) => (typeof d === 'object' && d
        ? { label: label(d, i), value: Number(d.value ?? d.count ?? d.total) || 0, values: names ? names.map((k) => Number(d[k]) || 0) : null }
        : { label: String(i + 1), value: Number(d) || 0, values: names ? names.map(() => Number(d) || 0) : null }));
      const multi = !!(names && names.length);
      let type = ['hbar', 'line', 'area', 'pie', 'donut'].includes(o.type) ? o.type : 'bar';
      if (multi && (type === 'pie' || type === 'donut')) type = 'bar'; // a pie shows one series (the checker reports it)
      const S = multi ? names.length : 1;
      const vals = (d) => (multi ? d.values : [d.value]);
      const summary = `${o.label || 'Chart'}: ${items.map((d) => (multi ? `${d.label} ${names.map((k, j) => `${k} ${d.values[j]}`).join(' ')}` : `${d.label} ${d.value}`)).join(', ')}`;
      const tip = (d, j = -1) => h('title', {}, [j >= 0 && multi ? `${d.label}, ${names[j]}: ${d.values[j]}` : `${d.label}: ${d.value}`]);
      const n = Math.max(1, items.length);
      const color = (i) => `cluub-chart-c${i % 6}`;
      const sc = (j) => (multi ? ` cluub-chart-s${j % 6}` : '');
      let W = 320, H = 180, marks = [], legend = null;
      if (type === 'pie' || type === 'donut') {
        // Each slice is a circle outline showing only its share (stroke-dasharray), starting at the top.
        const total = items.reduce((t, d) => t + Math.max(0, d.value), 0) || 1;
        const r = type === 'donut' ? 50 : 35, width = type === 'donut' ? 26 : 70, C = 2 * Math.PI * r;
        let start = 0;
        W = 180; H = 180;
        marks = items.map((d, i) => {
          const share = Math.max(0, d.value) / total;
          const el = h('circle', { cx: '90', cy: '90', r: String(r), fill: 'none', 'stroke-width': String(width), class: color(i),
            'stroke-dasharray': `${share * C} ${C}`, 'stroke-dashoffset': String(-start * C), transform: 'rotate(-90 90 90)' }, [tip(d)]);
          start += share;
          return el;
        });
        legend = h('ul', { class: 'cluub-chart-legend' }, items.map((d, i) => h('li', {}, [h('span', { class: `cluub-swatch ${color(i)}` }, []), `${d.label}: ${d.value} (${Math.round((Math.max(0, d.value) / total) * 100)}%)`])));
      } else if (type === 'hbar') {
        const max = Math.max(1, ...items.flatMap(vals)), left = 80, barH = multi ? Math.max(6, Math.floor(18 / S)) : 18, rowH = barH * S + 8;
        H = n * rowH + 10;
        marks = items.flatMap((d, i) => [h('text', { x: String(left - 6), y: String(i * rowH + 8 + (barH * S) / 2 + 4), 'text-anchor': 'end', class: 'cluub-chart-label' }, [d.label.slice(0, 12)]),
          ...vals(d).flatMap((v, j) => {
            const w = Math.max(0, (Math.max(0, v) / max) * (W - left - 40)), top = i * rowH + 8 + j * barH;
            return [h('rect', { x: String(left), y: String(top), width: String(w), height: String(barH - (multi ? 1 : 0)), class: `cluub-chart-bar${sc(j)}` }, [tip(d, j)]),
              ...(multi && barH < 12 ? [] : [h('text', { x: String(left + w + 4), y: String(top + barH / 2 + 4), class: 'cluub-chart-label' }, [String(v)])])];
          })]);
      } else {
        const pad = 20, bottom = 22, max = Math.max(1, ...items.flatMap(vals));
        const y = (v) => H - bottom - (Math.max(0, v) / max) * (H - bottom - pad);
        const slot = (W - 2 * pad) / n;
        const cxOf = (i) => (type === 'bar' ? pad + i * slot + slot / 2 : pad + (n > 1 ? (i * (W - 2 * pad)) / (n - 1) : (W - 2 * pad) / 2));
        if (type === 'bar') {
          const bw = Math.max(2, (slot - 6) / S);
          marks = items.flatMap((d, i) => vals(d).map((v, j) => h('rect', { x: String(pad + i * slot + 3 + j * bw), y: String(y(v)), width: String(multi ? bw : Math.max(4, slot - 6)), height: String(H - bottom - y(v)), class: `cluub-chart-bar${sc(j)}` }, [tip(d, j)])));
        } else {
          for (let j = 0; j < S; j++) {
            const pts = items.map((d, i) => `${cxOf(i)},${y(vals(d)[j])}`);
            if (type === 'area') marks.push(h('polygon', { points: [`${cxOf(0)},${H - bottom}`, ...pts, `${cxOf(n - 1)},${H - bottom}`].join(' '), class: `cluub-chart-area${sc(j)}` }, []));
            marks.push(h('polyline', { points: pts.join(' '), fill: 'none', class: `cluub-chart-line${sc(j)}` }, []));
            marks.push(...items.map((d, i) => h('circle', { cx: String(cxOf(i)), cy: String(y(vals(d)[j])), r: '3', class: `cluub-chart-dot${sc(j)}` }, [tip(d, j)])));
          }
        }
        // Labels under the points or bars, when they fit.
        if (n <= 12) marks.push(...items.map((d, i) => h('text', { x: String(cxOf(i)), y: String(H - 6), 'text-anchor': 'middle', class: 'cluub-chart-label' }, [d.label.slice(0, 8)])));
      }
      if (multi && !legend) legend = h('ul', { class: 'cluub-chart-legend' }, names.map((k, j) => h('li', {}, [h('span', { class: `cluub-swatch ${color(j)}` }, []), k])));
      return [h('figure', { class: cls('cluub-chart', o) }, [
        h('svg', { viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': summary, class: `cluub-chart-is-${type}` }, marks),
        legend,
        o.label ? h('figcaption', {}, [String(o.label)]) : null,
      ].filter(Boolean))];
    },

    // combobox city, options cities: pick one option from a list that filters as you type
    combobox(value, o) {
      const opts = Array.isArray(o.options) ? o.options : [];
      const st = $.local(o.key, () => ({ id: `cluub-cb-${nextId()}`, text: null, open: false, active: 0 }));
      const shown = st.text === null ? cellText(value) : st.text;
      const q = (st.text || '').toLowerCase();
      const list = st.text === null ? opts : opts.filter((x) => cellText(x).toLowerCase().includes(q));
      const active = Math.min(st.active, Math.max(0, list.length - 1));
      const pick = (x) => { st.text = null; st.open = false; st.active = 0; o.set?.(x); };
      const key = (e) => {
        if (e.key === 'ArrowDown') { e.preventDefault?.(); st.open = true; st.active = Math.min(active + 1, list.length - 1); }
        else if (e.key === 'ArrowUp') { e.preventDefault?.(); st.active = Math.max(active - 1, 0); }
        else if (e.key === 'Enter' && st.open && list[active] !== undefined) { e.preventDefault?.(); pick(list[active]); }
        else if (e.key === 'Escape') { st.open = false; st.text = null; }
      };
      return [h('div', { class: cls('cluub-combobox', o) }, [
        h('input', { type: 'text', role: 'combobox', id: st.id, value: shown, placeholder: o.placeholder || o.label, 'aria-label': o.label || 'Choose', autocomplete: 'off',
          'aria-expanded': st.open ? 'true' : 'false', 'aria-controls': `${st.id}-list`, 'aria-autocomplete': 'list',
          'aria-activedescendant': st.open && list.length ? `${st.id}-o${active}` : null,
          oninput: (e) => { st.text = e.target.value; st.open = true; st.active = 0; },
          onfocus: () => { st.open = true; },
          onblur: () => setTimeout(() => { st.open = false; st.text = null; }, 150), // keep what was picked, drop half-typed text
          onkeydown: key }, []),
        st.open ? h('div', { role: 'listbox', id: `${st.id}-list`, 'aria-label': o.label || 'Options' },
          list.length ? list.map((x, i) => h('button', { type: 'button', role: 'option', id: `${st.id}-o${i}`, tabindex: '-1', 'aria-selected': i === active ? 'true' : 'false',
            onmousedown: (e) => e.preventDefault?.(), onclick: () => pick(x) }, [cellText(x)]))
            : [h('p', { class: 'cluub-empty' }, ['No matches'])]) : null,
      ].filter(Boolean))];
    },

    // date due, min "2026-01-01", max ...
    date(value, o) {
      return [h('input', { type: 'date', class: o.class, value: value ? String(value).slice(0, 10) : '', min: o.min, max: o.max, 'aria-label': o.label || 'Date', oninput: (e) => o.set?.(e.target.value || null) }, [])];
    },

    // autocomplete city, options cities: a text input that suggests from a list
    autocomplete(value, o) {
      const st = $.local(o.key, () => ({ id: `cluub-ac-${nextId()}` }));
      return [h('input', { type: 'text', class: o.class, value: value ?? '', list: st.id, placeholder: o.placeholder, 'aria-label': o.label || o.placeholder || 'Search', autocomplete: 'off', oninput: (e) => o.set?.(e.target.value) }, []),
        h('datalist', { id: st.id }, (Array.isArray(o.options) ? o.options : []).map((x) => h('option', { value: cellText(x) }, [])))];
    },

    // field title, label "Title": label, input and the server's message for this field
    field(value, o) {
      const err = $.errors[o.name];
      const id = `cluub-f-${o.key.replace(/[^\w-]/g, '_')}`;
      const input = o.type === 'multiline'
        ? h('textarea', { id, value: value ?? '', placeholder: o.placeholder, 'aria-invalid': err ? 'true' : null, 'aria-describedby': err ? `${id}-err` : null, oninput: (e) => { delete $.errors[o.name]; o.set?.(e.target.value); } }, [])
        : h('input', { id, type: o.type || 'text', value: value ?? '', placeholder: o.placeholder, 'aria-invalid': err ? 'true' : null, 'aria-describedby': err ? `${id}-err` : null,
          oninput: (e) => { delete $.errors[o.name]; o.set?.(o.type === 'number' ? toNumber(e.target.value) : e.target.value); } }, []);
      return [h('div', { class: cls('cluub-field', o) }, [
        h('label', { for: id }, [String(o.label ?? humanize(o.name))]), input,
        err ? h('p', { id: `${id}-err`, class: 'cluub-field-error', role: 'alert' }, [err]) : null,
      ].filter(Boolean))];
    },

    // fields draft, type Order: one labelled input per field of the model, chosen by the field's type.
    fields(value, o) {
      const def = o.type?.def;
      if (!def) return [];
      const only = Array.isArray(o.columns) ? o.columns.map(String) : null;
      const plain = (x) => (x && typeof x === 'object' ? (x.toJSON ? x.toJSON() : x) : {});
      const cur = plain(value);
      // Two boxes can change before the next draw: each change is added to what the state holds by then.
      const set = (name, v) => { delete $.errors[name]; o.set?.({ ...(o.get ? plain(o.get()) : cur), [name]: v }); };
      const out = [];
      for (const f of def.fields) {
        if (only && !only.includes(f.name)) continue;
        const t = f.type?.name;
        if (t === 'list' || t === 'any' || t === 'file' || ($.models && $.models[t])) continue; // not a simple input
        const id = `cluub-f-${o.key.replace(/[^\w-]/g, '_')}-${f.name}`;
        const err = $.errors[f.name];
        // A field the user emptied stays empty; only a field never set shows the model's default.
        let v = f.name in cur ? cur[f.name] ?? '' : f.default ? f.default() : t === 'bool' ? false : '';
        if (t === 'date' && typeof v === 'string') v = v.slice(0, 10); // a date box can't show a time
        const common = { id, 'aria-invalid': err ? 'true' : null, 'aria-describedby': err ? `${id}-err` : null, 'aria-required': f.required ? 'true' : null };
        let input;
        if (t === 'bool') input = h('input', { ...common, type: 'checkbox', checked: !!v, onchange: (e) => set(f.name, e.target.checked) }, []);
        else if (Array.isArray(f.oneOf)) input = h('select', { ...common, value: String(v ?? ''), onchange: (e) => set(f.name, e.target.value === '' ? null : f.oneOf.find((x) => String(x) === e.target.value) ?? e.target.value) },
          [...(f.required ? [] : [h('option', { value: '' }, [''])]), ...f.oneOf.map((x) => h('option', { value: String(x) }, [String(x)]))]);
        else input = h('input', { ...common, type: { number: 'number', email: 'email', url: 'url', date: 'date' }[t] || 'text', value: v ?? '',
          oninput: (e) => set(f.name, t === 'number' ? toNumber(e.target.value) : e.target.value) }, []);
        out.push(h('div', { class: t === 'bool' ? 'cluub-field cluub-field-check' : 'cluub-field' }, [
          h('label', { for: id }, [humanize(f.name)]), input,
          err ? h('p', { id: `${id}-err`, class: 'cluub-field-error', role: 'alert' }, [err]) : null,
        ].filter(Boolean)));
      }
      return [h('div', { class: cls('cluub-fields', o) }, out)];
    },

    // modal editing, label "Edit order": shown while the state is true; Escape, the × or the backdrop close it
    modal(open, o, children) { return this.dialog(open, o, children, 'cluub-modal'); },
    drawer(open, o, children) { return this.dialog(open, o, children, 'cluub-drawer'); },
    dialog(open, o, children, kind) {
      const st = $.local(o.key, () => ({ wasOpen: false }));
      // Only write state when it changes: every write schedules a redraw.
      if (!open) { if (st.wasOpen) st.wasOpen = false; return []; }
      if (!st.wasOpen) { st.wasOpen = true; if (!headless) focus(`.${kind} [data-autofocus]`); }
      const close = () => o.set?.(false);
      return [h('div', { class: 'cluub-overlay', onclick: (e) => { if (e.target === e.currentTarget) close(); } }, [
        h('div', { class: cls(kind, o), role: 'dialog', 'aria-modal': 'true', 'aria-label': String(o.label || 'Dialog'), onkeydown: (e) => { if (e.key === 'Escape') close(); } }, [
          h('div', { class: 'cluub-dialog-head' }, [o.label ? h('h2', {}, [String(o.label)]) : null, h('button', { type: 'button', class: 'ghost', 'data-autofocus': 'true', onclick: close }, ['Close'])].filter(Boolean)),
          ...children,
        ]),
      ])];
    },

    // tabs with `tab "Name"` children; arrow keys move between tabs
    tab(label, o, children) { return [{ tab: true, label: String(label), children }]; },
    tabs(_, o, children) {
      const tabs = children.flat(Infinity).filter((c) => c && c.tab);
      const st = $.local(o.key, () => ({ active: 0, id: `cluub-tabs-${nextId()}` }));
      const active = Math.min(st.active, Math.max(0, tabs.length - 1));
      const pick = (i) => { st.active = (i + tabs.length) % tabs.length; if (!headless) focus(`#${st.id}-t${st.active}`); };
      return [h('div', { class: cls('cluub-tabs', o) }, [
        h('div', { role: 'tablist', 'aria-label': o.label ? String(o.label) : null, onkeydown: (e) => { if (e.key === 'ArrowRight') pick(active + 1); if (e.key === 'ArrowLeft') pick(active - 1); } },
          tabs.map((t, i) => h('button', { type: 'button', role: 'tab', id: `${st.id}-t${i}`, 'aria-selected': i === active ? 'true' : 'false', 'aria-controls': `${st.id}-p`, tabindex: i === active ? '0' : '-1', onclick: () => { st.active = i; } }, [t.label]))),
        h('div', { role: 'tabpanel', id: `${st.id}-p`, 'aria-labelledby': `${st.id}-t${active}`, class: 'cluub-tabpanel' }, tabs[active]?.children || []),
      ])];
    },

    // menu "Actions" with buttons or links as children
    menu(label, o, children) {
      const st = $.local(o.key, () => ({ open: false }));
      return [h('div', { class: cls('cluub-menu', o), onkeydown: (e) => { if (e.key === 'Escape') st.open = false; } }, [
        h('button', { type: 'button', 'aria-haspopup': 'menu', 'aria-expanded': st.open ? 'true' : 'false', onclick: () => { st.open = !st.open; } }, [String(label ?? 'Menu')]),
        st.open ? h('div', { role: 'menu', onclick: () => { st.open = false; } }, children) : null,
      ].filter(Boolean))];
    },
  };
}

// ---------- the app ----------
export function createFrontend(prog, { request, root = null, doc = globalThis.document, headless = false, strict = false, onNavigate, dev = false, sourceMapUrl = '/_cluub/app.client.js.map', live = null, loadPage = null, loadParts = null,
  theme: startTheme = null, quiet = false, onRedirect = null, turn = null, preloaded = null,
  leave = (to, replace) => { if (replace) location.replace(to); else location.assign(to); } } = {}) {
  installKeyStore(headless);
  const keyForm = { provider: 'claude', key: '', remember: false };
  // preloaded: what the server sent with the page: { html: it drew the first view, answers: [[url, status, body]],
  // the answers of the get calls it made for that }. The page's own calls take those answers, and nothing is drawn
  // until they did, so the visitor never sees the page go back to its empty state.
  let answers = preloaded?.answers || [], adopting = !!preloaded?.html, holding = !!preloaded;
  // Calls the server was still waiting for when it sent the page (preloaded.late): their answers come in the rest of the
  // page (preloaded.more), each with the calls it waits for after that. One it no longer waits for is asked for as usual.
  let late = (preloaded?.more && preloaded.late) || [], waits = [];
  const listen = () => { if (late.length) preloaded.more((m) => {
    answers.push(...(m?.answers || [])); late = m?.late || [];
    const now = waits; waits = [];
    for (const w of now) w();
    if (!late.length) setTimeout(() => { if (!holding) answers = []; }, 0);
  }); };
  const ask = (method, url, ...more) => {
    const i = method === 'GET' ? answers.findIndex((a) => a[0] === url) : -1;
    if (i < 0 && method === 'GET' && late.includes(url)) return new Promise((go) => { waits.push(() => go(ask(method, url, ...more))); });
    if (i < 0) return request(method, url, ...more);
    const [[, status, body]] = answers.splice(i, 1);
    return Promise.resolve({ status, body });
  };
  // The page is open: its loads have started and used the sent answers before the next task runs.
  const release = () => { if (holding) setTimeout(() => { if (!holding) return; holding = false; answers = []; render(); listen(); }, 0); }; // the first draw is the one the server sent, so late answers come after it
  let ids = 0, stopped = false; // stopped: the server is done with this page
  // Lists that are kept between draws ($.memo): `epoch` grows with every change in place, which no state notices;
  // while code that makes such changes runs, nothing is kept.
  let epoch = 0, changing = 0;
  let page = null, tree = [], path = '/', renderQueued = false, toast = null, pending = 0, crash = null;
  // The theme: the one this browser chose last, else the app's `theme` setting.
  let theme = startTheme;
  // A name this app doesn't have (a removed theme, or another app on the same host) doesn't count.
  const known = (name) => !!name && (!prog.themes || prog.themes.includes(name));
  try { if (!headless) { const saved = localStorage.getItem('cluub-theme'); theme = known(saved) ? saved : null; } if (theme) rememberTheme(theme); } catch { /* private mode */ }
  theme ||= prog.app?.settings?.theme || null;
  if (!headless && doc?.documentElement?.dataset) { if (theme) doc.documentElement.dataset.theme = theme; else delete doc.documentElement.dataset.theme; }

  // The server reads the theme from a cookie, so the page arrives in the right colours.
  function rememberTheme(name) {
    if (typeof doc?.cookie === 'string') doc.cookie = `cluub_theme=${encodeURIComponent(name)}; Path=/; Max-Age=31536000; SameSite=Lax`;
  }

  // The api client, rebuilt in place when a hot update brings a new program (pages keep the same object).
  const api = {};
  function buildApi() {
  for (const k of Object.keys(api)) delete api[k];
  for (const [name, routes] of Object.entries(prog.apiSpec)) {
    api[name] = {};
    for (const [rname, r] of Object.entries(routes)) {
      api[name][rname] = async (...args) => {
        let url = r.path; const q = new URLSearchParams(); let body = null;
        r.params.forEach((p, i) => {
          const v = args[i];
          if (v === undefined) return;
          if (p.from === 'path') url = url.replace(`{${p.name}}`, encodeURIComponent(v));
          else if (p.from === 'query') { if (v !== null) q.set(p.name, typeof v === 'object' ? JSON.stringify(v) : v); }
          else (body ||= {})[p.name] = v;
        });
        if (q.toString()) url += `?${q}`;
        const res = await ask(r.method, url, body, aiKeyHeaders());
        if (res.status >= 400) throw new ApiError(res.body?.error?.message || `Request failed (${res.status})`, res.status, res.body);
        return res.stream || res.body; // a streamed reply (stream ai) is an async iterable of text pieces
      };
    }
  }
  }
  buildApi();

  const matchersOf = (pages) => pages.map((p) => ({ p, path: p.path.replace(/\/$/, '') || '/' })).sort(bySpecificity).map(({ p, path }) => ({ p, re: pathRegex(path) }));
  let matchers = matchersOf(prog.pages);
  // Path values arrive encoded in the address (/users/Ann%20Lee): pages get them decoded, as the server does.
  const decode = (v) => { try { return decodeURIComponent(v); } catch { return v; } };
  function match(to) {
    // Letters outside English arrive encoded (/caf%C3%A9): compared as they are written in the page's path.
    const full = to.split('#')[0], q = full.indexOf('?');
    const clean = ((q < 0 ? full : full.slice(0, q)).replace(/\/+$/, '') || '/').replace(/(?:%[89A-F][0-9A-F])+/gi, decode);
    // The query string (?page=2&q=tea) is readable in the page as `query`.
    const query = Object.fromEntries(new URLSearchParams(q < 0 ? '' : full.slice(q + 1)));
    for (const { p, re } of matchers) { const m = clean.match(re); if (m) return { p, params: Object.fromEntries(Object.entries(m.groups || {}).map(([k, v]) => [k, decode(v)])), query }; }
    return null;
  }

  function schedule() {
    if (renderQueued || stopped) return;
    renderQueued = true;
    queueMicrotask(() => { renderQueued = false; render(); });
  }

  // Development: find the .clb line of a program error through the source map, for the toast and console.
  let mapPromise = null;
  async function clbAt(e) {
    const m = /app\.client\.js(?:\?[^:]*)?:(\d+):(\d+)/.exec(String(e?.stack || ''));
    if (!dev || headless || !m) return null;
    mapPromise ||= fetch(sourceMapUrl).then((r) => (r.ok ? r.json() : null)).catch(() => null);
    const map = await mapPromise;
    return map ? sourceMapLocation(map, Number(m[1]), Number(m[2])) : null;
  }

  // Whether the visitor left the page an action belongs to. An action that went to another page itself may go on;
  // `by` is its run where the program knows it, else any action of the page counts.
  const left = ($, by = null) => !!$?.gone && visit !== (by || $).went;
  const LEFT = { message: 'left the page', leaving: true }; // no `catch` of a program gets it
  function showError(e, $ = null) {
    release();
    const known = e instanceof CluubRuntimeError;
    // An error of a page that is gone means nothing on the one that is open now.
    if (left($)) { if (!known) { if (!quiet) console.error(e); if (strict) crash = crash || e; } return; }
    if (!known) {
      if (!quiet) console.error(e);
      if (strict) crash = crash || e;
    }
    // A validation error about one field also shows under that `field`.
    if (e?.field && page?.$?.errors) { page.$.errors[e.field] = e.message; for (const o of page.parents || []) if (o.$?.errors) o.$.errors[e.field] = e.message; }
    const t = toast = { message: known ? e.message : `Something went wrong: ${e.message}`, at: Date.now() };
    if (!known) clbAt(e).then((at) => { if (at && toast === t) { t.message += ` (at ${at})`; console.error(`Cluub: the error above happened at ${at}`); schedule(); } });
    if (!headless) setTimeout(() => { if (toast && Date.now() - toast.at >= 4900) { toast = null; schedule(); } }, 5000);
  }

  async function run(fn, e, $ = null) {
    pending++;
    try {
      if ($) $.run = {}; // the actions that start before the first wait take it as theirs
      let work; try { work = fn(e); } finally { if ($) $.run = null; }
      await work;
    } catch (err) { if (err !== LEFT) showError(err, $); } finally {
      pending--; schedule();
    }
  }

  // The code of the parts of a page that never change (P.still.js).
  const partsOf = (def) => (def.loadingParts ||= loadParts(def.lazy).then((l) => { for (const n of l) n.key = n.mark = n.props['data-part']; return (def.partNodes = l); }).catch((e) => { def.loadingParts = null; throw e; }));
  // The part with this mark. A newer build of the app has other parts: the page is loaded again, as a whole.
  const partOf = (def, l, mark) => { const n = l.find((x) => x.mark === mark); if (!n && !headless) leave(path, true); return n; };

  function makeDollar(params, query = {}, def = null) {
    const parts = [];
    const versions = {}; // state name → how often it was set
    const localStates = new Map(); // key → { state, names }
    // After a hot update: the component states to compare with the new program's (kept when a component
    // at the same place still has the same state names, else started again).
    let recheck = null;
    const $d = {
      api, params, query, C: prog.components,
      errors: {}, // field errors from the last failed api call, shown by `field` and `fields`
      models: prog.models,
      state(init) {
        return new Proxy(init, { set(t, k, v) { t[k] = v; versions[k] = (versions[k] || 0) + 1; schedule(); return true; } });
      },
      // A list of the view: drawn again only when a state it shows (`names`) was set or something may have changed
      // in place, and then only the rows with another item, unless a state the rows show (`rowNames`) was set.
      memo() {
        const kept = new Map(), stamp = (names) => names.map((n) => versions[n] || 0).join();
        return (site, names, rowNames, list, draw) => {
          const old = changing ? null : kept.get(site), at = `${epoch}|${stamp(names)}`, rowsAt = `${epoch}|${stamp(rowNames)}`;
          if (old?.at === at) return old.nodes;
          const rows = new Map(), nodes = [], reuse = old?.rowsAt === rowsAt ? old.rows : null;
          list().forEach((item, i) => {
            const id = $d.rowId(item, i), was = reuse?.get(id);
            const row = was && was.item === item ? was : { item, nodes: $d.row(id, draw(item, id)) };
            rows.set(id, row);
            for (const n of row.nodes) nodes.push(n);
          });
          if (!changing) kept.set(site, { at, rowsAt, rows, nodes });
          return nodes;
        };
      },
      // Part `i` of the page that never changes: always the same object, so it is never compared again. When the server
      // drew it, only its place is known here, and its element is left alone.
      part: (i, tag, mark) => (parts[i] ||= (def.partNodes && partOf(def, def.partNodes, mark)) || { tag, mark, key: mark, props: {}, children: [], drawn: (def.drawn ||= {}), failed: showError, part: () => partsOf(def).then((l) => partOf(def, l, mark)) }),
      changing: (fn) => async (...x) => { changing++; try { return await fn(...x); } finally { changing--; epoch++; } },
      // One row of a list: by the item's id when it has one (store items do), so its elements and the state of the
      // components inside stay with the item when the list changes, else by position.
      rowId: (x, i) => (x !== null && typeof x === 'object' && (typeof x.id === 'string' || typeof x.id === 'number') ? `#${x.id}` : i),
      row(id, nodes, shared = false) {
        const out = norm(nodes);
        if (typeof id === 'string') out.forEach((n, i) => { const key = `${id}/${n.key ?? i}`; if (shared) out[i] = { ...n, key }; else n.key = key; });
        return out;
      },
      on: (fn) => (e) => run(fn, e, $d),
      // The built-in `aikey` element: lets the end user add or forget their own AI key.
      aiKeyForm() {
        const saved = aiKeyStore.get();
        if (saved) {
          return [h('div', { class: 'card cluub-aikey' }, [
            h('p', {}, [`Using your own ${PROVIDER_NAMES[saved.provider] || saved.provider} key (ending ${saved.key.slice(-4)}).`]),
            h('button', { type: 'button', class: 'ghost', onclick: () => { aiKeyStore.clear(); schedule(); } }, ['Forget my key']),
          ])];
        }
        return [h('div', { class: 'card cluub-aikey' }, [
          h('p', {}, ['Use your own AI key. It stays in this browser and is sent only with your requests to this app.']),
          h('div', { class: 'row' }, [
            h('select', { 'aria-label': 'AI provider', value: keyForm.provider, onchange: (e) => { keyForm.provider = e.target.value; schedule(); } },
              Object.entries(PROVIDER_NAMES).map(([v, label]) => h('option', { value: v }, [label]))),
            h('input', { type: 'password', placeholder: 'Paste your API key', 'aria-label': 'Your API key', autocomplete: 'off', value: keyForm.key, oninput: (e) => { keyForm.key = e.target.value; schedule(); } }),
          ]),
          h('label', {}, [h('input', { type: 'checkbox', checked: keyForm.remember, onchange: (e) => { keyForm.remember = e.target.checked; schedule(); } }), ' Remember on this device']),
          h('button', { type: 'button', class: 'primary', disabled: !keyForm.key.trim(), onclick: () => {
            aiKeyStore.set({ provider: keyForm.provider, key: keyForm.key.trim() }, keyForm.remember);
            keyForm.key = ''; schedule();
          } }, ['Save key']),
        ])];
      },
      // Every round of a `while` in page code passes here: the server stops one that keeps it busy.
      // An endless one (`while yes`, nothing comes after it) ends when the visitor has left the page.
      turn(endless = false) { turn?.(); if (endless && $d.gone) throw LEFT; },
      touch() { epoch++; schedule(); },
      // `use theme "Dark"`: switches the theme and remembers it in this browser.
      useTheme(name) {
        theme = String(name);
        if (!headless && doc?.documentElement) doc.documentElement.dataset.theme = theme;
        try { if (!headless) { localStorage.setItem('cluub-theme', theme); rememberTheme(theme); } } catch { /* private mode */ }
        schedule();
      },
      theme: () => theme,
      // Component state, one copy per place on the page (kept until the visitor leaves the page).
      local(key, init) {
        let kept = localStates.get(key);
        if (kept && recheck?.has(key)) {
          recheck.delete(key);
          const fresh = init();
          if (Object.keys(fresh).join() !== kept.names) kept = null;
        }
        if (!kept) {
          const t = init();
          kept = { state: new Proxy(t, { set(o, k, v) { o[k] = v; schedule(); return true; } }), names: Object.keys(t).join() };
          localStates.set(key, kept);
        }
        return kept.state;
      },
      // A hot update: the next draw checks each component's state against the new program.
      hot(p) { $d.C = p.components; $d.models = p.models; recheck = new Set(localStates.keys()); },
      // `upload`: sends the chosen file to the server and returns the stored file value.
      async upload(f) {
        const bytes = new Uint8Array(await f.arrayBuffer());
        const res = await request('UPLOAD', UPLOAD_PATH, { name: f.name, type: f.type, bytes }, {});
        if (res.status >= 400) throw new ApiError(res.body?.error?.message || `Upload failed (${res.status})`, res.status, res.body);
        return res.body;
      },
      key: (k, handler) => (e) => { if (e.key === k) { e.preventDefault?.(); handler(e); } },
      submit: (handler) => (e) => { e.preventDefault?.(); if (handler) handler(e); },
      // Links to a page stay in the app; anything else (another site, an api route such as a sign-in
      // with Google) is a normal browser visit.
      // A link with `#` (`#top`) is the browser's too, which also scrolls.
      link: (href, also = null) => (e) => {
        also?.(e);
        if (href === null || href === undefined) { e.preventDefault?.(); return; }
        const to = String(href);
        if (e.metaKey || e.ctrlKey || /^https?:/.test(to) || (to.includes('#') && (!headless || to[0] === '#')) || (!headless && !match(to))) return;
        e.preventDefault?.(); go(to);
      },
      // An action of a page the visitor has left no longer takes them anywhere.
      go: (to, by = null) => { if (left($d, by)) return; go(to); $d.went = visit; if (by) by.went = visit; },
    };
    $d.kit = uiKit($d, { headless, nextId: () => ++ids, focus: (sel) => queueMicrotask(() => root?.querySelector(sel)?.focus?.()) });
    return $d;
  }

  let visit = 0;
  function go(to, replace = false, stay = false) {
    if (stopped) return;
    const m = match(to);
    // The server sends a page without anything to run as plain HTML: visited as a page of its own. (Shown here
    // instead, it would share this page's entry in the history, and after a reload Back could not leave it.)
    if (preloaded && !dev && !stay && m?.p.still) { leave(to, replace); return; }
    path = to;
    if (page?.$) page.$.gone = true;
    if (m) goneOuter(staying(m, outerPages(m.p)));
    if (!headless && globalThis.history && !onNavigate) { if (replace) history.replaceState({}, '', to); else history.pushState({}, '', to); }
    onNavigate?.(to);
    if (stopped) return;
    toast = null;
    const mine = ++visit;
    if (!m) { goneOuter(); page = { notFound: true }; render(); release(); return; }
    // A guarded page asks the server who is signed in before it draws anything. This is for the
    // visitor's convenience; the api guards are what actually protect the data.
    // The nearest guard: the page's own, else the closest outer page's.
    const guard = [m.p, ...outerPages(m.p).reverse()].find((d) => d.guard)?.guard || null;
    if (guard) {
      page = { checking: true, parents: page?.parents }; render(); // keep the outer pages for open()
      run(async () => {
        const res = await ask('GET', ME_PATH, null, {});
        if (mine !== visit) return; // the visitor already went somewhere else
        const access = pageAccess(guard, res.status < 400 ? res.body?.user : null);
        if (access === 'ok') return open(m);
        if (access === 'signin' && guard.redirect) return onRedirect ? onRedirect(guard.redirect) : go(guard.redirect, true);
        goneOuter(); page = { blocked: access }; render(); release();
      });
      return;
    }
    open(m, replace);
  }

  // The open outer pages that stay when the visitor goes to the page of `m`: as long as every page further out stays
  // too and its path parameters are the same.
  function staying(m, chain) {
    const old = page?.parents || [], out = [];
    for (const [i, def] of chain.entries()) { const o = old[i]; if (!o || o.def !== def || !def.params.every((k) => o.$.params[k] === m.params[k])) break; out.push(o); }
    return out;
  }
  // The outer pages of the last page are not shown any more, except those in `kept`.
  function goneOuter(kept = []) { for (const o of page?.parents || []) if (!kept.some((k) => k.$ === o.$)) o.$.gone = true; }

  // Live updates: one subscription for the app, opened by the first page with `when "x" changes`.
  // Bursts of changes are folded into one run per name; "*" (after a reconnect) runs them all.
  let liveOff = null;
  const liveTimers = {};
  function onLive(name) {
    const p = page;
    const handlers = Object.assign({}, ...(p?.parents || []).map((o) => o.inst.changed || {}), p?.inst?.changed || {});
    for (const n of name === '*' ? Object.keys(handlers) : [name]) {
      if (!handlers[n]) continue;
      const owner = p.inst?.changed?.[n] ? p.$ : (p.parents || []).findLast((o) => o.inst.changed?.[n])?.$;
      if (headless) { run(() => handlers[n](), null, owner); continue; }
      clearTimeout(liveTimers[n]);
      liveTimers[n] = setTimeout(() => { if (page === p) run(() => handlers[n](), null, owner); }, 50);
    }
  }

  let byName = Object.fromEntries(prog.pages.map((p) => [p.name, p]));
  // The pages a page is `inside`, outermost first (Settings, then Account, for a page inside Account inside Settings).
  function outerPages(d) {
    const out = [];
    for (let p = d.parent ? byName[d.parent] : null; p && !out.includes(p); p = p.parent ? byName[p.parent] : null) out.unshift(p);
    return out;
  }
  function open(m, replace = true) {
    if (stopped) return;
    const mine = visit;
    const chain = outerPages(m.p);
    // Pages built into their own files (cluub build) are loaded on the first visit.
    // Parts of them that never change came as HTML when the server drew this page; else their code is needed too.
    const drawn = adopting && visit === 1, needs = (d) => d.apart && !d.partNodes && !drawn && Object.keys(d.drawn || {}).length < d.apart;
    const missing = [...chain, m.p].filter((d) => !d.create || needs(d));
    if (missing.length) {
      page = { checking: true, parents: page?.parents }; render(); // keep the outer pages for open()
      run(async () => {
        await Promise.all(missing.map(async (d) => {
          if (!loadPage || !d.lazy) throw new Error(`Page ${d.name} is not loaded.`);
          await Promise.all([needs(d) && partsOf(d), d.create || loadPage(d.lazy).then((code) => Object.assign(d, code))]);
        }));
        if (mine === visit) open(m, replace);
      });
      return;
    }
    // Pages `inside` other pages: each outer page stays (with its state) while the visitor moves between the
    // pages inside it.
    const old = staying(m, chain);
    const parents = chain.map((def, i) => {
      if (old[i]) { old[i].$.gone = false; return { ...old[i], fresh: false }; } // back before it was really left
      const $p = makeDollar(m.params, m.query, def);
      return { def, $: $p, inst: def.create($p), fresh: true };
    });
    const $ = makeDollar(m.params, m.query, m.p);
    goneOuter(parents);
    page = { def: m.p, $, inst: m.p.create($), parents, parent: parents[parents.length - 1] || null };
    if (live && !liveOff && [page, ...parents].some((x) => Object.keys(x.inst.changed || {}).length)) liveOff = live(onLive);
    render();
    if (!replace && !headless) queueMicrotask(() => { const main = root?.querySelector('main'); if (main) { main.setAttribute('tabindex', '-1'); main.focus({ preventScroll: false }); } });
    for (const o of parents) if (o.fresh) run(() => o.inst.load(), null, o.$);
    const inst = page.inst;
    run(() => inst.load(), null, $);
    release();
  }

  function view() {
    if (!page) return [];
    if (page.checking) return [h('main', { class: 'cluub-page', 'aria-busy': 'true' }, [])];
    if (page.blocked) return [h('main', { class: 'cluub-page' }, page.blocked === 'signin'
      ? [h('h1', {}, ['Please sign in']), h('p', {}, ['You need to sign in to see this page.'])]
      : [h('h1', {}, ['Not allowed']), h('p', {}, ["Your account doesn't have access to this page."]), h('a', { href: '/', onclick: makeDollar({}).link('/') }, ['Go home'])])];
    if (page.notFound) return [h('main', { class: 'cluub-page' }, [h('h1', {}, ['Page not found']), h('p', {}, [`Nothing lives at ${path}.`]), h('a', { href: '/', onclick: makeDollar({}).link('/') }, ['Go home'])])];
    let out;
    try {
      // Drawn from the inside out: each outer page shows the one inside it in its `slot`.
      let body = page.inst.view();
      for (const o of [...(page.parents || [])].reverse()) body = o.inst.view(body);
      const outer = page.parents?.[0]?.def || page.def;
      const L = outer.layout && prog.layouts[outer.layout];
      out = L ? L([h('main', { class: 'cluub-page' }, [body])], page.$) : [h('main', { class: 'cluub-page' }, [body])];
    } catch (e) {
      if (strict) crash = crash || e;
      if (page.drawError !== e.message) { page.drawError = e.message; if (!quiet) console.error(e); clbAt(e).then((at) => { if (at && page?.drawError === e.message) { page.drawAt = at; console.error(`Cluub: the error above happened at ${at}`); schedule(); } }); }
      out = [h('main', { class: 'cluub-page' }, [h('div', { class: 'cluub-crash', role: 'alert' }, [`This page hit an error while drawing: ${e.message}${page.drawAt ? ` (at ${page.drawAt})` : ''}`])])];
    }
    if (toast) out = [...norm([out]), h('div', { class: 'cluub-toast', role: 'alert', onclick: () => { toast = null; schedule(); } }, [toast.message])];
    return norm([out]);
  }

  function render() {
    if (holding || stopped) return;
    const next = view(), typed = [];
    if (!headless && root) {
      if (adopting) { adopting = false; adoptChildren(doc, root, next, typed); }
      else patchChildren(doc, root, tree, next);
      try { const t = page?.inst?.title?.(); if (t) doc.title = `${t}`; } catch { /* title errors are non-fatal */ }
    }
    tree = next;
    // What was typed before the scripts ran reaches the page's state now, as if typed just now.
    for (const el of typed) { const e = { target: el, preventDefault() {} }; el.oninput?.(e); el.onchange?.(e); }
  }

  const app = {
    api, go,
    get tree() { return tree; },
    get toast() { return toast; },
    get crash() { return crash; },
    // The page needs no script: nothing on it changes or listens (the compiler marks it).
    get still() { return !!page?.def?.still; },
    // The files the browser loads for this page, outer pages first.
    get parts() { return page?.def ? [...outerPages(page.def), page.def].map((d) => d.name) : []; },
    get title() { try { return page?.inst?.title?.() || null; } catch { return null; } },
    draw: render,
    stop() { stopped = true; },
    async settle() {
      for (let i = 0; i < 500; i++) {
        await new Promise((r) => setTimeout(r, 0));
        if (!pending && !renderQueued) return;
      }
    },
    start(initial) {
      if (!headless && globalThis.addEventListener && !onNavigate) addEventListener('popstate', () => {
        // A link to `#a-place` on the open page is not another visit: what was typed stays.
        const to = location.pathname + location.search, here = new URL(path, location.href);
        if (to !== here.pathname + here.search || !page) go(to, true, true); else path = to + location.hash;
      });
      go(initial ?? (globalThis.location ? location.pathname + location.search : '/'), true, true);
      return app;
    },
    // A hot update (`cluub dev`): swap in a new program and draw again, keeping the open page. Each open
    // page (and the pages it is inside) keeps the values of its states that still exist, by name; new states
    // start from their initial values, and `on load` doesn't run again. Component state stays where the
    // component at that place has the same states. Returns false when the open page can't be kept (it was
    // removed, or the address now opens another page): the address is then opened again from scratch.
    replace(next) {
      prog = next;
      buildApi();
      matchers = matchersOf(prog.pages);
      byName = Object.fromEntries(prog.pages.map((p) => [p.name, p]));
      const reopen = (kept) => { go(path, true); return kept; };
      if (!page?.def) return reopen(true); // not found, blocked or still checking: nothing to keep
      const m = match(path);
      const chain = m ? outerPages(m.p) : [];
      const old = page.parents || [];
      if (!m || m.p.name !== page.def.name || chain.length !== old.length || chain.some((d, i) => d.name !== old[i].def.name) || [...chain, m.p].some((d) => !d.create)) return reopen(false);
      const swap = (o, def) => {
        o.$.hot(prog);
        const inst = def.create(o.$);
        // A kept value must still be the same kind as the new starting value (`state n = 0` changed to "zero" starts over).
        const same = (a, b) => a == null || b == null || (Array.isArray(a) === Array.isArray(b) && typeof a === typeof b);
        for (const k of Object.keys(inst.s)) if (k in o.inst.s && same(inst.s[k], o.inst.s[k])) inst.s[k] = o.inst.s[k];
        return { ...o, def, inst };
      };
      const parents = chain.map((def, i) => swap(old[i], def));
      page = { ...swap(page, m.p), parents, parent: parents[parents.length - 1] || null, drawError: null, drawAt: null };
      if (live && !liveOff && [page, ...parents].some((x) => Object.keys(x.inst.changed || {}).length)) liveOff = live(onLive);
      render();
      return true;
    },
  };
  return app;
}

// Accepts the generated program as a function (browser module) or as source text (playground).
export function bootClient(program, opts) {
  const R = makeR({ h });
  const load = (p) => { const out = typeof p === 'function' ? p(R) : instantiate(p, R); R.models = out.models; return out; };
  let prog = load(program);
  // pageModule(name) imports a page built into its own file; it gets R and the shared models.
  const loadPage = opts?.pageModule ? async (name) => (await opts.pageModule(name)).default(R, prog) : null;
  const loadParts = opts?.pageModule ? async (name) => (await opts.pageModule(`${name}.still`)).default(R) : null;
  const fe = createFrontend(prog, { ...opts, loadPage, loadParts });
  // A hot update takes the new program as a function (browser module) or source text, like bootClient.
  const replace = fe.replace;
  fe.replace = (program) => replace((prog = load(program)));
  return fe;
}

export { makeR, instantiate };
