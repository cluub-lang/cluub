// What a service action or an api route does besides answering, worked out from the code of the whole app.
//   safe:  it changes nothing and calls nothing outside the app, so running it early (while the server sends the
//          page) is the same as running it when the page asks.
//   reads: the stores a pure one reads. Pure: the answer depends only on the arguments and on those stores, so it
//          can be kept until one of them changes. Null when it is not pure.
// Anything this file doesn't know counts as not safe and not pure.
import { ASYNC_BUILTINS } from './checker.js';

const PURE_BUILTINS = ['round', 'text', 'number', 'json'];
const SAFE_BUILTINS = [...PURE_BUILTINS, 'now', 'today', 'uuid', 'random', 'user', 'env', 'appUrl', 'tokenId'];
// Methods of texts, numbers and lists. Those that change a list are fine too: every list an action can reach is
// its own copy (stores and kept answers hand out copies).
const METHODS = new Set(('add contains where upper lower startsWith endsWith count first last sortBy take skip reversed '
  + 'map filter concat slice join split trim trimStart trimEnd replace replaceAll includes indexOf lastIndexOf find findIndex some every reduce flatMap flat '
  + 'toFixed toString padStart padEnd repeat charAt at toUpperCase toLowerCase push pop shift unshift splice sort reverse').split(' '));
// The ones above that change the list they are called on.
const CHANGING = new Set(['add', 'push', 'pop', 'shift', 'unshift', 'splice', 'sort', 'reverse']);
const READS = ['all', 'find', 'get', 'where', 'list', 'count'];
const STATEMENTS = new Set(['About', 'Let', 'Assign', 'Return', 'Require', 'Fail', 'If', 'For', 'While', 'Try', 'ExprStmt', 'Log']);
const EXPRESSIONS = new Set(['Num', 'Bool', 'Nothing', 'Str', 'List', 'Obj', 'Name', 'Member', 'Index', 'Binary', 'Unary', 'IsEmpty', 'Lambda', 'Call']);
// Elements with a value of their own or drawn by the runtime: they are put back to the state on every draw.
export const REDRAWN = new Set(['input', 'checkbox', 'select', 'upload', 'form', 'aikey', 'table', 'chart', 'date', 'autocomplete', 'combobox', 'field', 'fields', 'modal', 'drawer', 'tabs', 'tab', 'menu']);
const PLAIN_TYPES = new Set(['text', 'id', 'email', 'url', 'date', 'number', 'bool']);
const SKIP = new Set(['ref', 'decl', 'resolved', 'owner', 'type', 'types']);

export function createEffects(decls) {
  const byName = (kind, name) => decls.find((d) => d.kind === kind && d.name === name);
  const done = new Map(), models = new Map();
  const NONE = { safe: false, pure: false, reads: new Set(), lists: false };

  // Making a model runs the defaults of its fields, and of every model that can be inside it.
  function model(name, out) {
    if (!models.has(name)) {
      const own = { safe: true, pure: true, reads: new Set(), lists: false }, all = new Set();
      const reach = (t) => { if (!t) return; if (byName('Model', t.name) && !all.has(t.name)) { all.add(t.name); for (const f of byName('Model', t.name).fields) reach(f.type); } reach(t.of); };
      reach({ name });
      models.set(name, NONE); // while its defaults are read: one that makes this model again is not worked out
      for (const m of all) for (const f of byName('Model', m).fields) walk(f.default, own, null);
      models.set(name, own);
    }
    merge(out, models.get(name));
  }
  const merge = (out, x) => { out.safe &&= x.safe; out.pure &&= x.pure; out.lists ||= x.lists; for (const r of x.reads) out.reads.add(r); };

  function action(service, name) {
    const key = `${service}.${name}`;
    if (done.has(key)) return done.get(key);
    done.set(key, NONE); // an action that calls itself: not worked out
    const svc = byName('Service', service), a = svc?.actions.find((x) => x.name === name);
    if (!a) return NONE;
    const out = { safe: true, pure: true, reads: new Set(), lists: false };
    for (const p of a.params) walk(p.default, out, svc);
    walk(a.body, out, svc);
    done.set(key, out);
    return out;
  }

  function walk(n, out, svc) {
    if (!n || typeof n !== 'object') return;
    if (Array.isArray(n)) { for (const x of n) walk(x, out, svc); return; }
    if (n.kind && !STATEMENTS.has(n.kind) && !EXPRESSIONS.has(n.kind)) { out.safe = out.pure = false; return; }
    if (n.kind === 'Log') out.pure = false;
    if (n.kind === 'Member' && n.env) { out.pure = false; return; }
    if (n.kind === 'Name') name(n, out);
    if (n.kind === 'Call' && call(n, out, svc)) return;
    for (const [k, v] of Object.entries(n)) if (!SKIP.has(k)) walk(v, out, svc);
  }

  function name(n, out) {
    const r = n.ref?.kind;
    if (r === 'local' || r === 'param' || r === 'model') return;
    if (r === 'builtin') {
      if (!PURE_BUILTINS.includes(n.name)) out.pure = false;
      if (!SAFE_BUILTINS.includes(n.name) || ASYNC_BUILTINS.includes(n.name)) out.safe = false;
      return;
    }
    out.safe = out.pure = false; // a store, client or service on its own, or a name this file doesn't know
  }

  // Whether an action never waits: no store, client, AI or async built-in, also in the actions it calls. Such an
  // action also gets a form that is not async (codegen.js), which other actions and api routes call directly.
  // Actions may call each other in a circle, so all are looked at first; then waiting spreads from callee to caller.
  let waiting = null, circular = null;
  function neverWaits(service, name) {
    if (!waiting) {
      waiting = new Set(); circular = new Set();
      const callers = new Map(), todo = [];
      // A value of an npm package may be (or hold) a promise, which only an async action resolves on its way out. It
      // can reach any parameter, also one with a type, so then only actions without parameters count.
      const plain = (t) => PLAIN_TYPES.has(t?.name) || (t?.name === 'list' && PLAIN_TYPES.has(t.of?.name));
      const npm = decls.some((d) => d.kind === 'Client' && d.routes.some((r) => r.method === 'EXTERN' && !plain(r.returns)));
      const callees = new Map();
      for (const d of decls) if (d.kind === 'Service') for (const a of d.actions) {
        const key = `${d.name}.${a.name}`;
        const calls = (s, n) => { const k = `${s}.${n}`; if (!callers.has(k)) callers.set(k, []); callers.get(k).push(key); callees.get(key).add(k); return false; };
        callees.set(key, new Set());
        if ((npm && a.params.length) || waits([a.params.map((p) => p.default), a.body], d.name, calls)) { waiting.add(key); todo.push(key); }
      }
      // An action that calls itself, also through others, and calls something else too: each `await` of that other call
      // empties the stack, so it can go much deeper than a plain function. It stays async, and awaits all its calls.
      const reach = (from) => { const seen = new Set(), next = [from]; while (next.length) for (const k of callees.get(next.pop()) || []) if (!seen.has(k)) { seen.add(k); next.push(k); } return seen; };
      for (const [key, own] of callees) {
        if (!own.size || !reach(key).has(key)) continue;
        circular.add(key);
        if (!waiting.has(key) && [...own].some((k) => !reach(k).has(key))) { waiting.add(key); todo.push(key); }
      }
      while (todo.length) for (const k of callers.get(todo.pop()) || []) if (!waiting.has(k)) { waiting.add(k); todo.push(k); }
    }
    return !!byName('Service', service)?.actions.some((a) => a.name === name) && !waiting.has(`${service}.${name}`);
  }
  // An async action that calls itself, also through others.
  const deep = (service, name) => !neverWaits(service, name) && circular.has(`${service}.${name}`);
  function waits(n, svc, calls) {
    if (!n || typeof n !== 'object') return false;
    if (Array.isArray(n)) return n.map((x) => waits(x, svc, calls)).some(Boolean); // all of them: `calls` hears of every call
    if (n.kind && !STATEMENTS.has(n.kind) && !EXPRESSIONS.has(n.kind)) { waits(Object.entries(n).filter(([k]) => !SKIP.has(k)).map(([, v]) => v), svc, calls); return true; }
    if (n.kind === 'Name') return !(['local', 'param', 'model'].includes(n.ref?.kind) || (n.ref?.kind === 'builtin' && SAFE_BUILTINS.includes(n.name) && !ASYNC_BUILTINS.includes(n.name)));
    if (n.kind === 'Call') {
      const c = n.callee, args = waits(n.args.map((a) => a.value), svc, calls);
      if (n.isModel) return args;
      if (c.kind === 'Name') return (c.ref?.kind === 'action' ? calls(svc, c.name) : c.ref?.kind !== 'builtin' || waits(c, svc, calls)) || args;
      if (c.kind !== 'Member') { waits(c, svc, calls); return true; }
      if (c.obj.kind === 'Name' && c.obj.ref?.kind === 'dep') return byName('Service', c.obj.name) ? calls(c.obj.name, c.prop) || args : true;
      return waits(c.obj, svc, calls) || !METHODS.has(c.prop) || args;
    }
    return Object.entries(n).filter(([k]) => !SKIP.has(k)).map(([, v]) => waits(v, svc, calls)).some(Boolean);
  }

  // True when the callee was dealt with here: only the arguments are left to read.
  function call(n, out, svc) {
    const c = n.callee, args = () => { for (const a of n.args) walk(a.value, out, svc); return true; };
    if (n.isModel) { model(c.name, out); return args(); }
    if (c.kind === 'Name' && c.ref?.kind === 'action') { if (svc) merge(out, action(svc.name, c.name)); else out.safe = out.pure = false; return args(); }
    if (c.kind === 'Name' && c.ref?.kind === 'local') { out.safe = out.pure = false; return args(); } // a function in a variable
    if (c.kind !== 'Member') return false;
    const dep = c.obj.kind === 'Name' && c.obj.ref?.kind === 'dep' ? c.obj.name : null;
    if (!dep) { if (!METHODS.has(c.prop)) out.safe = out.pure = false; walk(c.obj, out, svc); return args(); }
    const store = byName('Store', dep);
    if (store && READS.includes(c.prop)) {
      out.reads.add(dep);
      if (['all', 'where', 'list'].includes(c.prop)) out.lists = true;
      // With permissions, the answer depends on who asks. A database server may be changed by other programs.
      if (store.allow?.length || ['postgres', 'mysql', 'mongo'].includes(store.engine)) out.pure = false;
      return args();
    }
    if (byName('Service', dep)) { merge(out, action(dep, c.prop)); return args(); }
    out.safe = out.pure = false; // a store change or a call to another server
    return args();
  }

  // Whether page or component code may change a list or an object in place (`rows.add(x)`, `todo.done = true`), or
  // calls something this file doesn't know. Setting a whole state (`rows = ...`) is not in place. Actions, callbacks
  // and api calls are left to themselves: an action is looked at where it is written, and an api gets copies.
  function changesInPlace(n, own = new Set(), names = declared(n)) {
    if (!n || typeof n !== 'object') return false;
    if (Array.isArray(n)) {
      // A list the block makes itself counts as its own after its `let`, and only when nothing else in the code has that name.
      const lists = n.some((s) => s?.kind === 'Let') ? ownLists(n).filter((l) => names.get(l.name) === 1) : [];
      return n.some((x, i) => changesInPlace(x, lists.length ? new Set([...own, ...lists.filter((l) => l.at < i).map((l) => l.name)]) : own, names));
    }
    const mine = (e) => e.kind === 'Name' && e.ref?.kind === 'local' && own.has(e.name);
    if (n.kind && !STATEMENTS.has(n.kind) && !EXPRESSIONS.has(n.kind) && !['GoTo', 'UseTheme', 'StreamInto'].includes(n.kind)) return true;
    if (n.kind === 'Assign' && n.target.kind !== 'Name' && !mine(n.target.obj)) return true;
    if (n.kind === 'Call') {
      const c = n.callee;
      if (c.kind === 'Name' && !n.isModel && !['action', 'builtin', 'prop'].includes(c.ref?.kind)) return true;
      if (c.kind === 'Member' && !(c.obj.kind === 'Name' && c.obj.ref?.kind === 'dep') && (!METHODS.has(c.prop) || (CHANGING.has(c.prop) && !mine(c.obj)))) return true;
      if (!['Name', 'Member'].includes(c.kind)) return true;
    }
    return Object.entries(n).some(([k, v]) => !SKIP.has(k) && changesInPlace(v, own, names));
  }
  // How often each name is declared (let, for, catch, x => ...) in a piece of code.
  function declared(n, out = new Map()) {
    if (!n || typeof n !== 'object') return out;
    const add = (x) => out.set(x, (out.get(x) || 0) + 1);
    if (n.kind === 'Let') add(n.name); else if (n.kind === 'For') add(n.var); else if (n.kind === 'Try') add(n.errName); else if (n.kind === 'Lambda') n.params.forEach(add);
    for (const [k, v] of Object.entries(n)) if (!SKIP.has(k)) declared(v, out);
    return out;
  }
  // The lists a block makes itself (`let out = []`, `let copy = rows.slice(0)`) and only fills before it uses them
  // for anything else: changing one of those changes nothing that is on the page.
  function ownLists(block) {
    const out = [];
    block.forEach((s, at) => {
      if (s.kind !== 'Let') return;
      const v = s.value, made = v.kind === 'List' || (v.kind === 'Call' && v.callee.kind === 'Member' && ['slice', 'concat'].includes(v.callee.prop) && !(v.callee.obj.kind === 'Name' && v.callee.obj.ref?.kind === 'dep'));
      if (!made) return;
      let lastChange = -1, firstUse = Infinity, clear = true;
      const look = (n, i) => {
        if (!n || typeof n !== 'object') return;
        if (Array.isArray(n)) { for (const x of n) look(x, i); return; }
        const is = (e) => e?.kind === 'Name' && e.name === s.name;
        if ((n.kind === 'Let' && n.name === s.name) || (n.kind === 'For' && n.var === s.name) || (n.kind === 'Try' && n.errName === s.name) || (n.kind === 'Lambda' && n.params.includes(s.name)) || (n.kind === 'Assign' && is(n.target))) { clear = false; return; }
        if (is(n)) { firstUse = Math.min(firstUse, i); return; }
        if (n.kind === 'Assign' && is(n.target.obj)) { lastChange = Math.max(lastChange, i); look(n.target.index, i); look(n.value, i); return; }
        if (n.kind === 'ExprStmt' && n.expr.kind === 'Call' && n.expr.callee.kind === 'Member' && is(n.expr.callee.obj) && ['sort', 'reverse'].includes(n.expr.callee.prop)) {
          lastChange = Math.max(lastChange, i); look(n.expr.args, i); return; // on a line of its own: the result goes nowhere
        }
        if (n.kind === 'Call' && n.callee.kind === 'Member' && is(n.callee.obj)) {
          if (CHANGING.has(n.callee.prop)) lastChange = Math.max(lastChange, i);
          if (['sort', 'reverse'].includes(n.callee.prop)) firstUse = Math.min(firstUse, i); // gives the list itself back
          look(n.args, i); return;
        }
        if ((n.kind === 'Index' || n.kind === 'Member') && is(n.obj)) { look(n.index, i); return; }
        for (const [k, x] of Object.entries(n)) if (!SKIP.has(k)) look(x, i);
      };
      for (let i = at + 1; i < block.length; i++) look(block[i], i);
      if (clear && firstUse > lastChange) out.push({ name: s.name, at });
    });
    return out;
  }

  // The page states a part of a view shows, or null when it may also depend on something else (component state,
  // the time, the theme, what the visitor typed into an element): then it is drawn every time.
  function shows(nodes) {
    const states = new Set(), inside = new Set();
    let depth = 0; // inside a component's own view, whose slot shows what the page gave it (looked at there)
    const value = (e) => {
      if (!e || typeof e !== 'object') return true;
      if (Array.isArray(e)) return e.every(value);
      if (e.kind && !EXPRESSIONS.has(e.kind)) return false;
      if (e.kind === 'Name') {
        const r = e.ref?.kind;
        if (r === 'state') { states.add(e.name); return true; }
        return r === 'local' || r === 'param' || r === 'prop' || (r === 'builtin' && PURE_BUILTINS.includes(e.name));
      }
      if (e.kind === 'Call' && (e.isModel || changesInPlace(e))) return false;
      return Object.entries(e).every(([k, v]) => SKIP.has(k) || value(v));
    };
    const quiet = (d) => {
      if (!d) return false;
      if (inside.has(d)) return true;
      inside.add(d);
      return !d.states?.length && !d.actions?.length && (d.takes || []).every((t) => value(t.default)) && own(d);
    };
    const own = (d) => { depth++; const ok = (d.view || []).every(node); depth--; return ok; };
    const node = (n) => {
      if (n.kind === 'On') return true;
      if (n.kind === 'Slot') return n.children ? n.children.every(node) : depth > 0; // a page's slot shows another page
      if (n.kind === 'El' && REDRAWN.has(n.tag)) return false;
      if (n.kind === 'Comp') {
        const isAction = (a) => n.decl?.takes?.find((t) => t.name === a.name)?.type?.name === 'action';
        if (!quiet(n.decl) || !n.args.every((a) => isAction(a) || value(a.value))) return false;
      } else if (!['El', 'VFor', 'VIf'].includes(n.kind)) return false;
      if (![n.arg, n.iter, n.cond].every(value) || !(n.props || []).every((p) => p.name === 'on' || value(p.value))) return false;
      return [n.children, n.then, n.else].every((l) => (l || []).every(node));
    };
    return nodes.every(node) ? [...states].sort() : null;
  }
  // Every expression a view works out while it is drawn (not its event handlers).
  const drawn = (nodes) => (nodes || []).filter((n) => n.kind !== 'On').flatMap((n) => [n.arg, n.iter, n.cond, ...(n.props || []).filter((p) => p.name !== 'on').map((p) => p.value),
    ...(n.args || []).filter((a) => n.decl?.takes?.find((t) => t.name === a.name)?.type?.name !== 'action').map((a) => a.value), ...drawn(n.children), ...drawn(n.then), ...drawn(n.else)]);

  const result = (o) => ({ safe: o.safe, lists: o.lists, reads: o.pure && o.safe && o.reads.size ? [...o.reads].sort() : null });
  return {
    changesInPlace, shows, neverWaits, deep,
    viewChanges: (d) => changesInPlace([drawn(d.view), d.title, (d.takes || []).map((t) => t.default), d.kind === 'Component' ? d.states.map((x) => x.init) : null]),
    action: (service, name) => result(action(service, name)),
    route(r) {
      const out = { safe: true, pure: true, reads: new Set(), lists: false };
      for (const p of r.allParams || []) walk(p.default, out, null);
      walk(r.body, out, null);
      return result(out);
    },
  };
}

// The text of an app setting written as plain text, in lower case.
export function settingText(decls, name) {
  const v = decls.find((d) => d.kind === 'App')?.settings?.[name];
  return v?.kind === 'Str' ? v.parts.map((p) => p.text ?? '').join('').trim().toLowerCase() : null;
}
