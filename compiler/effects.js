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
const READS = ['all', 'find', 'get', 'where', 'list', 'count'];
const STATEMENTS = new Set(['About', 'Let', 'Assign', 'Return', 'Require', 'Fail', 'If', 'For', 'While', 'Try', 'ExprStmt', 'Log']);
const EXPRESSIONS = new Set(['Num', 'Bool', 'Nothing', 'Str', 'List', 'Obj', 'Name', 'Member', 'Index', 'Binary', 'Unary', 'IsEmpty', 'Lambda', 'Call']);
const SKIP = new Set(['ref', 'decl', 'resolved', 'owner', 'type', 'types']);

export function createEffects(decls) {
  const byName = (kind, name) => decls.find((d) => d.kind === kind && d.name === name);
  const done = new Map(), models = new Map();
  const NONE = { safe: false, pure: false, reads: new Set(), lists: false };

  // Making a model runs the defaults of its fields (and of the models inside it).
  function model(name, out) {
    if (!models.has(name)) {
      const own = { safe: true, pure: true, reads: new Set(), lists: false };
      models.set(name, own);
      const types = (t) => { if (!t) return; if (byName('Model', t.name)) model(t.name, own); types(t.of); };
      for (const f of byName('Model', name)?.fields || []) { walk(f.default, own, null); types(f.type); }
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

  const result = (o) => ({ safe: o.safe, lists: o.lists, reads: o.pure && o.safe && o.reads.size ? [...o.reads].sort() : null });
  return {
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
