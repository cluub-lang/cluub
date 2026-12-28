// A small document for tests: parses the HTML the server renders and behaves like a browser's DOM where
// runtime/client.js uses it (attributes against properties, <select>, default values, one text node per run).
const VOID = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'source', 'track', 'wbr']);
const text = (s) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&');

class TextNode { constructor(v) { this.nodeType = 3; this.nodeValue = v; this.parentNode = null; }
  splitText(at) { const rest = new TextNode(this.nodeValue.slice(at)); this.nodeValue = this.nodeValue.slice(0, at); this.parentNode.insertBefore(rest, this.nextSibling); return rest; } }
class Element {
  constructor(tag, ns = 'http://www.w3.org/1999/xhtml') { Object.assign(this, { nodeType: 1, tagName: tag.toUpperCase(), namespaceURI: ns, childNodes: [], attrs: {}, parentNode: null, own: null, ownChecked: null }); }
  get firstChild() { return this.childNodes[0] || null; }
  get options() { return this.all('option'); }
  insertBefore(n, ref) { n.parentNode?.removeChild(n); const i = ref ? this.childNodes.indexOf(ref) : this.childNodes.length; this.childNodes.splice(i, 0, n); n.parentNode = this; return n; }
  appendChild(n) { return this.insertBefore(n, null); }
  removeChild(n) { this.childNodes.splice(this.childNodes.indexOf(n), 1); n.parentNode = null; return n; }
  replaceChild(n, old) { this.insertBefore(n, old); this.removeChild(old); return old; }
  getAttribute(k) { return this.attrs[k] ?? null; }
  setAttribute(k, v) { this.attrs[k] = String(v); }
  getAttributeNames() { return Object.keys(this.attrs); }
  removeAttribute(k) { delete this.attrs[k]; }
  get className() { return this.attrs.class ?? ''; } set className(v) { this.attrs.class = v; }
  get type() { return this.attrs.type ?? (this.tagName === 'INPUT' ? 'text' : ''); }
  get disabled() { return 'disabled' in this.attrs; } set disabled(v) { if (v) this.attrs.disabled = ''; else delete this.attrs.disabled; }
  get defaultChecked() { return 'checked' in this.attrs; }
  get checked() { return this.ownChecked ?? this.defaultChecked; } set checked(v) { this.ownChecked = v; }
  get defaultSelected() { return 'selected' in this.attrs; }
  get defaultValue() { return this.tagName === 'TEXTAREA' ? this.textContent : this.attrs.value ?? ''; }
  get selectedIndex() { const l = this.options; if (this.own !== null) return l.findIndex((o) => o.value === this.own); return Math.max(0, l.map((o) => o.defaultSelected).lastIndexOf(true)); }
  get value() { if (this.tagName === 'SELECT') return this.options[this.selectedIndex]?.value ?? ''; const v = this.own ?? this.defaultValue; return this.tagName !== 'INPUT' ? v : this.type === 'date' && !/^\d{4}-\d\d-\d\d$/.test(v) ? '' : this.type === 'color' && !/^#[0-9a-f]{6}$/i.test(v) ? '#000000' : v.replace(/[\r\n]/g, ''); }
  set value(v) { this.own = String(v); }
  get textContent() { return this.childNodes.map((c) => c.nodeValue ?? c.textContent).join(''); }
  all(tag, out = []) { for (const c of this.childNodes) if (c.nodeType === 1) { if (tag === '*' || c.tagName === tag.toUpperCase()) out.push(c); c.all(tag, out); } return out; }
  querySelector() { return null; }
  cloneNode() { const el = new Element(this.tagName, this.namespaceURI); Object.assign(el.attrs, this.attrs); for (const c of this.childNodes) el.appendChild(c.nodeType === 3 ? new TextNode(c.nodeValue) : c.cloneNode(true)); return el; }
  focus() {}
}
for (const C of [TextNode, Element]) Object.defineProperty(C.prototype, 'nextSibling', { get() { const l = this.parentNode?.childNodes; return l?.[l.indexOf(this) + 1] || null; } });

export function parseHtml(html, root = new Element('div')) {
  let at = root;
  for (const [, close, tag, attrs, run] of html.matchAll(/<(\/?)([A-Za-z][\w:-]*)((?:\s+[\w:-]+(?:="[^"]*")?)*)\s*>|([^<]+)/g)) {
    if (run !== undefined) { at.appendChild(new TextNode(text(at.tagName === 'TEXTAREA' ? run.replace(/^\n/, '') : run))); continue; }
    if (close) { if (at.tagName !== tag.toUpperCase()) throw new Error(`</${tag}> closes <${at.tagName}>`); at = at.parentNode; continue; }
    const el = new Element(tag, tag === 'svg' || at.namespaceURI.endsWith('svg') ? 'http://www.w3.org/2000/svg' : undefined);
    for (const [, k, v] of attrs.matchAll(/([\w:-]+)(?:="([^"]*)")?/g)) el.attrs[k] = text(v ?? '');
    at.appendChild(el);
    if (!VOID.has(tag)) at = el;
  }
  if (at !== root) throw new Error(`<${at.tagName}> was never closed`);
  return root;
}
export const testDocument = () => ({ createElement: (t) => new Element(t), createElementNS: (ns, t) => new Element(t, ns), createTextNode: (v) => new TextNode(v), documentElement: { dataset: {} } });
