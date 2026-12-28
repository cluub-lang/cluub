// Static types: infers a type for every expression after names are resolved (checker.js sets
// `ref`), and reports what is certainly wrong. `any`, unknown values and client results stay
// permissive: a check only fires when both sides are known.
//   E109 field that the model doesn't have      E134 return value of the wrong type / missing return
//   E135 value of the wrong type (state, property, argument, field)   E136 operator on the wrong type
//   W110 `is` between unrelated types           W111 a value that may be `nothing` used as if present
// Browser-safe, no dependencies.
import { suggest } from './diagnostics.js';
import { tooMany } from './checker.js';

const ANY = { k: 'any' };
const NOTHING = { k: 'nothing' };
const OBJ = { k: 'obj' };
const TEXTISH = new Set(['text', 'email', 'url', 'date', 'id']);
const prim = (name) => ({ k: 'prim', name });
const TEXT = prim('text'), NUMBER = prim('number'), BOOL = prim('bool');
const list = (of) => ({ k: 'list', of: of || ANY });
const opt = (t) => (t.k === 'any' || t.k === 'nothing' || t.opt ? t : { ...t, opt: true });
const req = (t) => (t.opt ? { ...t, opt: false } : t);
const SPECIAL = new Set(['count', 'first', 'last']);
// Methods that are safe on `nothing` (they return 0, nothing or []).
// Methods that drop values beyond these. `take`, `skip`, `sortBy` and `reversed` are checked for every value (checker.js).
const LIST_TAKES = { __proto__: null, where: 1, map: 1, count: 0, first: 0, last: 0 }, TEXT_TAKES = { __proto__: null, upper: 0, lower: 0, trim: 0, count: 0, first: 0, last: 0 };
const NULL_SAFE = new Set(['count', 'first', 'last', 'sortBy', 'take', 'skip', 'reversed']);
const BUILTIN_RESULT = {
  now: TEXT, today: prim('date'), round: NUMBER, text: TEXT, number: NUMBER, uuid: TEXT, json: TEXT, random: NUMBER,
  hasAiKey: BOOL, hashPassword: TEXT, checkPassword: BOOL, makeToken: TEXT, checkToken: opt(TEXT), tokenId: TEXT, sampleFile: prim('file'),
};

export function show(t) {
  if (!t || t.k === 'any') return 'any value';
  const base = t.k === 'nothing' ? 'nothing' : t.k === 'obj' ? 'an object' : t.k === 'model' ? t.decl.name : t.k === 'list' ? `list of ${show(t.of)}` : t.name;
  return t.opt ? `${base}?` : base;
}
const known = (t) => t && t.k !== 'any' && t.k !== 'nothing' && t.k !== 'fn';

// Could a value of type s be used where d is expected? False only when it certainly can't.
export function fits(s, d) {
  if (!known(s) || !known(d)) return true;
  if (d.k === 'prim') {
    if (s.k === 'obj') return d.name === 'file';
    if (s.k !== 'prim') return false;
    if (TEXTISH.has(d.name)) return TEXTISH.has(s.name);
    return s.name === d.name;
  }
  if (d.k === 'model') return s.k === 'obj' || (s.k === 'model' && s.decl === d.decl);
  if (d.k === 'list') return s.k === 'list' && fits(s.of, d.of);
  return true;
}
// Could two values ever be equal? (`a is b`)
function related(a, b) {
  if (!known(a) || !known(b)) return true;
  if (a.k === 'obj' || b.k === 'obj') return a.k !== 'prim' && b.k !== 'prim';
  if (a.k !== b.k) return false;
  if (a.k === 'prim') return a.name === b.name || (TEXTISH.has(a.name) && TEXTISH.has(b.name));
  if (a.k === 'model') return a.decl === b.decl;
  return true;
}
const same = (a, b) => a.k === b.k && (a.k !== 'prim' || a.name === b.name) && (a.k !== 'model' || a.decl === b.decl) && (a.k !== 'list' || same(a.of, b.of));

// The path a narrowing talks about: `order`, `order.customer`, `orders.first`.
function key(e) {
  if (e?.kind === 'Name') return e.name;
  if (e?.kind === 'Member') { const k = key(e.obj); return k && `${k}.${e.prop}`; }
  return null;
}
const isLiteral = (e) => ['Str', 'Num', 'Bool', 'List'].includes(e?.kind);
// Paths known not to be `nothing` when e is truthy (positive) or falsy.
function facts(e, positive) {
  if (!e) return [];
  switch (e.kind) {
    case 'Unary': return e.op === 'not' ? facts(e.expr, !positive) : [];
    // A list that is not empty has a first and a last item.
    case 'IsEmpty': { const k = key(e.expr); return positive || !k ? [] : [k, `${k}.first`, `${k}.last`]; }
    case 'Name': case 'Member': return positive ? [key(e)].filter(Boolean) : [];
    case 'Binary': {
      const { op, left: l, right: r } = e;
      if (op === 'is') {
        // `xs.count is 0` false (or `xs.count is 3` true): xs has a first and a last item.
        if (l.kind === 'Member' && l.prop === 'count' && r.kind === 'Num' && (positive ? r.value >= 1 : r.value === 0)) {
          const k = key(l.obj);
          return k ? [k, `${k}.first`, `${k}.last`] : [];
        }
        if (r.kind === 'Nothing' || l.kind === 'Nothing') return positive ? [] : [key(r.kind === 'Nothing' ? l : r)].filter(Boolean);
        if (!positive) return [];
        return [isLiteral(r) && key(l), isLiteral(l) && key(r)].filter(Boolean);
      }
      if (op === 'has') return positive ? [key(l)].filter(Boolean) : [];
      // `xs.count > 0`, `xs.count >= 1`: xs has a first and a last item.
      if (positive && l.kind === 'Member' && l.prop === 'count' && r.kind === 'Num' && ((op === '>' && r.value >= 0) || (op === '>=' && r.value >= 1))) {
        const k = key(l.obj);
        return k ? [k, `${k}.first`, `${k}.last`] : [];
      }
      if (op === 'and') return positive ? [...facts(l, true), ...facts(r, true)] : [];
      if (op === 'or') {
        if (!positive) return [...facts(l, false), ...facts(r, false)];
        const b = new Set(facts(r, true));
        return facts(l, true).filter((k) => b.has(k));
      }
      return [];
    }
  }
  return [];
}
const intersect = (a, b) => new Set([...a].filter((k) => b.has(k)));
const without = (set, k) => new Set([...set].filter((x) => x !== k && !x.startsWith(k + '.')));

export function checkTypes(decls, rep, all = [...decls.values()]) {
  const T = new Typer(decls, rep);
  const order = ['Service', 'Api', 'Page', 'Component', 'Layout', 'Test'];
  for (const kind of order) for (const d of all) if (d.kind === kind) T.decl(d);
}

class Typer {
  constructor(decls, rep) { this.decls = decls; this.rep = rep; }

  err(code, message, hint, at, length) { this.rep.error({ code, message, hint, file: at.file || this.file, line: at.line, col: at.col, length }); }
  warn(code, message, hint, at, length) { this.rep.warn({ code, message, hint, file: at.file || this.file, line: at.line, col: at.col, length }); }

  type(ty) {
    if (!ty) return ANY;
    let t;
    if (ty.name === 'list') t = list(this.type(ty.of));
    else if (ty.name === 'any' || ty.name === 'action') return ANY;
    else if (TEXTISH.has(ty.name) || ['number', 'bool', 'file'].includes(ty.name)) t = prim(ty.name);
    else if (this.decls.get(ty.name)?.kind === 'Model') t = { k: 'model', decl: this.decls.get(ty.name) };
    else return ANY;
    return ty.optional ? opt(t) : t;
  }

  cx(d, extra = {}) {
    return { owner: d, kind: d.kind, scopes: [new Map()], facts: new Set(), view: false, states: new Map(), ret: null, rets: null, userPresent: false, ...extra };
  }

  decl(d) {
    this.file = d.file;
    if (d.kind === 'Service') for (const a of d.actions) this.action(a, this.cx(d));
    if (d.kind === 'Api') for (const r of d.routes) {
      const cx = this.cx(d, { userPresent: !!(r.guard || d.guard), ret: r.returns ? this.type(r.returns) : null, rets: [] });
      const scope = cx.scopes[0];
      for (const p of r.allParams || []) scope.set(p.name, p.type ? this.type(p.type) : TEXT);
      if (r.method === 'OAUTH') scope.set('profile', ANY);
      const end = this.block(r.body || [], cx);
      if (cx.ret) this.missingReturn(end, cx, r);
      // A route without `-> T` answers with what it returns, when every return agrees.
      r.inferred = r.returns ? cx.ret : unify(cx.rets);
    }
    if (['Page', 'Component', 'Layout'].includes(d.kind)) {
      const cx = this.cx(d);
      for (const s of d.states || []) {
        const init = this.expr(s.init, cx);
        cx.states.set(s.name, s.type ? this.type(s.type) : init.k === 'nothing' ? ANY : req(init));
        if (s.type && !fits(init, this.type(s.type)))
          this.err('E135', `State "${s.name}" is ${show(this.type(s.type))}, but it starts as ${show(init)}.`, 'Change the starting value or the type.', s.init);
      }
      for (const p of d.takes || []) cx.scopes[0].set(p.name, p.type ? this.type(p.type) : p.default ? req(this.expr(p.default, cx)) : ANY);
      for (const n of (d.kind === 'Page' ? (d.pathText.match(/\{(\w+)\}/g) || []) : [])) cx.scopes[0].set(n.slice(1, -1), TEXT);
      for (const a of d.actions || []) this.action(a, { ...cx, scopes: [...cx.scopes], facts: new Set() });
      if (d.onLoad) this.block(d.onLoad, { ...cx, facts: new Set() });
      for (const w of d.onChange || []) this.block(w.body, { ...cx, facts: new Set() });
      if (d.title) this.expr(d.title, { ...cx, view: true });
      if (d.view) this.view(d.view, { ...cx, view: true, scopes: [...cx.scopes, new Map()] });
    }
    if (d.kind === 'Test') this.block(d.body, this.cx(d, { test: true }));
  }

  action(a, cx) {
    const scope = new Map();
    for (const p of a.params) scope.set(p.name, p.type ? this.type(p.type) : p.default ? req(this.expr(p.default, cx)) : ANY);
    const ret = a.returns ? this.type(a.returns) : null;
    const inner = { ...cx, scopes: [...cx.scopes, scope], ret, rets: [], facts: new Set() };
    const end = this.block(a.body, inner);
    if (ret) this.missingReturn(end, inner, a);
  }

  missingReturn(end, cx, at) {
    if (end.term || !known(cx.ret) || cx.ret.opt) return;
    this.err('E134', `${at.name} says it returns ${show(cx.ret)}, but it can reach its end without a \`return\`.`, 'Return a value on every path, or `fail` when there is nothing to return.', at.nameAt || at, at.name.length);
  }

  // ---- statements: return { term } (true when the block always returns or fails) ----
  block(stmts, cx) {
    cx.scopes = [...cx.scopes, new Map()];
    let term = false;
    for (const s of stmts) { if (this.stmt(s, cx)) term = true; }
    cx.scopes = cx.scopes.slice(0, -1);
    return { term };
  }

  branch(stmts, cx, factsIn) {
    const sub = { ...cx, facts: new Set(factsIn) };
    const r = this.block(stmts || [], sub);
    return { term: r.term, facts: sub.facts };
  }

  // What still holds at the start of every round of a loop: a check made before the loop is forgotten
  // when the body assigns the value again (a later round sees that value). Works the body out quietly
  // until nothing more is forgotten; only bodies that assign a checked value need this.
  loopFacts(body, cx, start, run) {
    const assigned = [];
    const walk = (n) => {
      if (!n || typeof n !== 'object') return;
      if (Array.isArray(n)) { n.forEach(walk); return; }
      if (n.kind === 'Assign') { const k = key(n.target); if (k) assigned.push(k); }
      if (n.kind === 'Let') assigned.push(n.name);
      for (const [k, v] of Object.entries(n)) if (k !== 'ref' && k !== 'decl' && k !== 'resolved') walk(v);
    };
    walk(body);
    // What a later line of the loop puts in a local holds at the top of the next round.
    if (assigned.some((k) => known(this.lookup(k, cx) || ANY))) this.quietly(cx, () => run(start));
    if (![...start].some((f) => assigned.some((k) => f === k || f.startsWith(k + '.')))) return start;
    this.quietly(cx, () => {
      for (let i = 0; i < 4; i++) {
        const next = intersect(start, run(start));
        if (next.size === start.size) break;
        start = next;
      }
    });
    return start;
  }

  // Goes through code without reporting anything or noting what it returns.
  quietly(cx, fn) {
    const rep = this.rep, n = cx.rets?.length;
    this.rep = { error() {}, warn() {} };
    try { fn(); } finally { this.rep = rep; if (cx.rets) cx.rets.length = n; }
  }

  lookup(name, cx) { for (let i = cx.scopes.length - 1; i >= 0; i--) if (cx.scopes[i].has(name)) return cx.scopes[i].get(name); return null; }

  // A local that gets a value of another type (`x = number(x)`) can be either from here on.
  widen(name, vt, cx) {
    const scope = cx.scopes.findLast((s) => s.has(name));
    if (scope && !fits(vt, scope.get(name))) scope.set(name, ANY);
  }

  forget(cx, k) { cx.facts = without(cx.facts, k); }

  stmt(s, cx) {
    const E = (e) => this.expr(e, cx);
    switch (s.kind) {
      case 'Let': {
        const t = E(s.value);
        cx.scopes[cx.scopes.length - 1].set(s.name, t.k === 'nothing' ? ANY : t);
        this.forget(cx, s.name);
        return false;
      }
      case 'Assign': {
        const vt = E(s.value);
        const tg = s.target;
        if (tg.kind === 'Name') {
          if (tg.ref?.kind === 'state' && cx.states.has(tg.name) && !this.lookup(tg.name, cx)) {
            const st = cx.states.get(tg.name);
            if (!fits(vt, st)) this.err('E135', `State "${tg.name}" holds ${show(st)}, but this assigns ${show(vt)}.`, 'Assign a value of the same type, or change the state\'s starting value or type.', s.value);
          } else this.widen(tg.name, vt, cx);
        } else {
          const dt = this.expr(tg, cx);
          if (tg.kind === 'Member' && !fits(vt, dt)) this.err('E135', `"${tg.prop}" is ${show(dt)}, but this assigns ${show(vt)}.`, 'Assign a value of the field\'s type.', s.value);
        }
        const k = key(tg);
        if (k) { this.forget(cx, k); if (known(vt) && !vt.opt) cx.facts.add(k); }
        return false;
      }
      case 'Return': {
        const t = s.value ? E(s.value) : NOTHING;
        cx.rets?.push(t);
        const who = cx.owner.kind === 'Api' ? 'the route' : 'the action';
        if (cx.ret && s.value && t.k === 'nothing' && known(cx.ret) && !cx.ret.opt)
          this.err('E134', `This returns nothing, but ${who} says it returns ${show(cx.ret)}.`, `Return a value, \`fail\` with a message, or make the type optional: \`-> ${show(cx.ret)}?\`.`, s.value);
        else if (cx.ret && s.value && !fits(t, cx.ret))
          this.err('E134', `This returns ${show(t)}, but ${who} says it returns ${show(cx.ret)}.`, 'Return a value of the declared type, or change the type after `->`.', s.value);
        else if (cx.ret && s.value && known(cx.ret) && !cx.ret.opt) this.maybeNothing(t, s.value, cx, `${who} says it returns ${show(cx.ret)}`);
        else if (cx.ret && !s.value && known(cx.ret) && !cx.ret.opt)
          this.err('E134', `This \`return\` gives back nothing, but the ${cx.owner.kind === 'Api' ? 'route' : 'action'} says it returns ${show(cx.ret)}.`, 'Return a value, or `fail` with a message.', s);
        return true;
      }
      case 'Fail': E(s.message); if (s.status) E(s.status); return true;
      case 'Require':
        E(s.cond); E(s.message);
        for (const k of facts(s.cond, true)) cx.facts.add(k);
        return false;
      case 'If': {
        E(s.cond);
        const a = this.branch(s.then, cx, [...cx.facts, ...facts(s.cond, true)]);
        const b = this.branch(s.else, cx, [...cx.facts, ...facts(s.cond, false)]);
        cx.facts = a.term ? b.facts : b.term ? a.facts : intersect(a.facts, b.facts);
        return a.term && b.term;
      }
      case 'For': {
        const it = E(s.iter);
        const scopes = [...cx.scopes, new Map([[s.var, it.k === 'list' ? it.of : it.k === 'prim' && TEXTISH.has(it.name) ? TEXT : ANY]])];
        const run = (start) => { const sub = { ...cx, facts: without(start, s.var), scopes }; this.block(s.body, sub); return sub.facts; };
        const end = run(this.loopFacts(s.body, cx, cx.facts, run));
        cx.facts = intersect(cx.facts, end);
        return false;
      }
      case 'While': {
        E(s.cond);
        const run = (start) => this.branch(s.body, cx, [...start, ...facts(s.cond, true)]).facts;
        const start = this.loopFacts(s.body, cx, cx.facts, run);
        if (start.size !== cx.facts.size) this.expr(s.cond, { ...cx, facts: start }); // later rounds check the condition again
        const end = run(start);
        cx.facts = new Set([...intersect(cx.facts, end), ...facts(s.cond, false)]); // after the loop its condition is false
        return false;
      }
      case 'Try': {
        const a = this.branch(s.body, cx, cx.facts);
        // The handler may start anywhere in the body: keep only what held before it and still holds after it.
        const sub = { ...cx, facts: intersect(cx.facts, a.facts), scopes: [...cx.scopes, new Map([[s.errName, ANY]])] };
        const b = this.block(s.handler, sub);
        cx.facts = a.term ? sub.facts : b.term ? a.facts : intersect(a.facts, sub.facts);
        return a.term && b.term;
      }
      case 'Transaction': {
        const r = this.block(s.body, cx);
        return r.term;
      }
      case 'SignIn': if (s.value) E(s.value); if (s.kind === 'SignIn') cx.facts.add('user'); return false;
      case 'SignOut': this.forget(cx, 'user'); return false;
      case 'ExprStmt': E(s.expr); return false;
      case 'Log': E(s.value); return false;
      case 'Notify': E(s.channel); return false;
      case 'SendEmail': E(s.to); E(s.subject); E(s.text); return false;
      case 'StreamInto': E(s.call); return false;
      case 'SignInWith': E(s.profile); return false;
      case 'Expect': E(s.expr); return false;
      case 'ExpectFails': E(s.expr); if (s.message) E(s.message); return false;
      case 'Click': E(s.label); return false;
      case 'FakeClient': E(s.value); return false;
      case 'UploadInto': case 'TypeInto': E(s.value); E(s.target); return false;
      case 'GoTo': E(s.path); return false;
      case 'UseTheme': E(s.theme); return false;
    }
    return false;
  }

  // ---- expressions ----
  maybeNothing(t, e, cx, what) {
    if (!t?.opt || cx.view || cx.test) return;
    const k = key(e);
    const name = k || 'This value';
    this.warn('W111', `${k ? `"${k}"` : name} may be \`nothing\` here, but ${what}.`,
      k ? `Check it first: \`if ${k} is not nothing\`, \`require ${k} is not nothing, "..."\` or \`if ${k} is nothing\` then \`return\`/\`fail\`.` : 'Store it with `let`, then check it with `if ... is not nothing` before using it.', e);
  }

  expr(e, cx) {
    if (!e) return ANY;
    const t = this.infer(e, cx);
    // A narrowed path (`if order is not nothing`) is present.
    if (t.opt && (e.kind === 'Name' || e.kind === 'Member')) { const k = key(e); if (k && cx.facts.has(k)) return req(t); }
    return t;
  }

  infer(e, cx) {
    const E = (x) => this.expr(x, cx);
    switch (e.kind) {
      case 'Num': return NUMBER;
      case 'Bool': return BOOL;
      case 'Nothing': return NOTHING;
      case 'Str': for (const p of e.parts) if (p.expr) E(p.expr); return TEXT;
      case 'List': {
        const items = e.items.map(E);
        return list(items.length && items.every((x) => known(x) && same(x, items[0])) ? req(items[0]) : ANY);
      }
      case 'Obj': e.entries.forEach((x) => E(x.value)); return OBJ;
      case 'Unary': {
        const t = E(e.expr);
        if (e.op === 'not') return BOOL;
        this.arith(t, e.expr, '-', e, cx);
        return NUMBER;
      }
      case 'IsEmpty': E(e.expr); return BOOL;
      case 'Binary': return this.binary(e, cx);
      case 'Index': {
        const t = E(e.obj); E(e.index);
        if (t.k === 'list') return t.of;
        if (t.k === 'prim' && TEXTISH.has(t.name)) return TEXT;
        return ANY;
      }
      case 'Lambda': return this.lambda(e, [], cx);
      case 'AskAi':
        for (const x of [e.prompt, e.oneOf, e.using, e.system]) if (x) E(x);
        if (e.oneOf) return TEXT;
        return e.as ? this.type(e.as) : TEXT;
      case 'StreamAi':
        for (const x of [e.prompt, e.using, e.system]) if (x) E(x);
        (e.then?.args || []).forEach(E);
        return ANY;
      case 'Request': E(e.path); if (e.body) E(e.body); return ANY;
      case 'Name': return this.name(e, cx);
      case 'Member': return this.member(e, cx);
      case 'Call': return this.call(e, cx);
    }
    return ANY;
  }

  name(e, cx) {
    const ref = e.ref;
    if (!ref) return ANY;
    if (ref.kind === 'local' || ref.kind === 'prop' || ref.kind === 'param') return this.lookup(e.name, cx) || ANY;
    if (ref.kind === 'state') return this.lookup(e.name, cx) || cx.states.get(e.name) || ANY;
    if (ref.kind === 'builtin' && e.name === 'user') return cx.userPresent ? ANY : { k: 'any', opt: true };
    if (ref.kind === 'builtin' && e.name === 'currentTheme') return TEXT;
    return ANY;
  }

  member(e, cx) {
    const t = this.expr(e.obj, cx);
    if (e.env) return ANY;
    if (!SPECIAL.has(e.prop)) this.maybeNothing(t, e.obj, cx, `\`.${e.prop}\` reads a field of it`);
    return this.field(t, e.prop, e);
  }

  field(t, prop, at) {
    if (t.k === 'model') {
      const m = t.decl;
      if (prop === 'id') return prim('id');
      const f = m.fields.find((x) => x.name === prop);
      if (f) return this.type(f.type);
      if (prop === 'count') return NUMBER;
      if (SPECIAL.has(prop)) return ANY;
      const s = suggest(prop, ['id', ...m.fields.map((x) => x.name)]);
      this.err('E109', `${m.name} has no field "${prop}".`, s ? `Did you mean "${s}"?` : `Fields: ${['id', ...m.fields.map((x) => x.name)].join(', ')}.`, at, prop.length);
      return ANY;
    }
    if (t.k === 'list' || (t.k === 'prim' && TEXTISH.has(t.name))) {
      if (prop === 'count') return NUMBER;
      if (prop === 'first' || prop === 'last') return opt(t.k === 'list' ? t.of : TEXT);
    }
    if (t.k === 'prim' && t.name === 'file') return ({ id: prim('id'), name: TEXT, type: TEXT, size: NUMBER, url: prim('url') })[prop] || ANY;
    return ANY;
  }

  lambda(e, params, cx) {
    const sc = new Map(e.params.map((p, i) => [p, params[i] || ANY]));
    const body = this.expr(e.body, { ...cx, scopes: [...cx.scopes, sc], facts: e.params.reduce(without, cx.facts) });
    return { k: 'fn', ret: body };
  }

  arith(t, at, op, e, cx) {
    if (known(t) && !(t.k === 'prim' && t.name === 'number'))
      this.err('E136', `\`${op}\` needs numbers, but this is ${show(t)}.`, t.k === 'prim' && TEXTISH.has(t.name) ? 'Convert it first with `number(...)`.' : 'Use a number here.', at);
    else this.maybeNothing(t, at, cx, `\`${op}\` does arithmetic with it`);
  }

  binary(e, cx) {
    const { op } = e;
    if (op === 'and' || op === 'or') {
      const l = this.expr(e.left, cx);
      const saved = cx.facts;
      cx.facts = new Set([...saved, ...facts(e.left, op === 'and')]);
      const r = this.expr(e.right, cx);
      cx.facts = saved;
      if (op === 'and') return l.k === 'prim' && l.name === 'bool' && r.k === 'prim' && r.name === 'bool' ? BOOL : ANY;
      if (known(l) && known(r) && same(l, r)) return r.opt ? l : req(l);
      return ANY;
    }
    const l = this.expr(e.left, cx), r = this.expr(e.right, cx);
    switch (op) {
      case '+':
        if ((l.k === 'prim' && TEXTISH.has(l.name)) || (r.k === 'prim' && TEXTISH.has(r.name))) return TEXT;
        if (known(l) && known(r) && (l.k !== 'prim' || r.k !== 'prim' || l.name === 'bool' || r.name === 'bool') && !(l.k === 'list' && r.k === 'list'))
          this.err('E136', `\`+\` can't add ${show(l)} and ${show(r)}.`, 'Add numbers, or join text with `"{a}{b}"`.', e);
        if (l.k === 'list' && r.k === 'list') return ANY;
        for (const [t, at] of [[l, e.left], [r, e.right]]) if (t.k === 'prim' && t.name === 'number') this.maybeNothing(t, at, cx, '`+` does arithmetic with it');
        return l.k === 'prim' && r.k === 'prim' ? NUMBER : ANY;
      case '-': case '*': case '/': case '%':
        this.arith(l, e.left, op, e, cx); this.arith(r, e.right, op, e, cx);
        return NUMBER;
      case 'is':
        if (!related(l, r)) this.warn('W110', `This compares ${show(l)} with ${show(r)}, so it is never true.`, 'Compare values of the same type (convert with `text(...)` or `number(...)`).', e);
        return BOOL;
      case 'has':
        if (l.k === 'prim' && ['number', 'bool'].includes(l.name)) this.err('E136', `\`has\` looks inside text, a list or an object, but this is ${show(l)}.`, 'Compare with `is` instead.', e.left);
        return BOOL;
    }
    return BOOL;
  }

  // Type the arguments of a call, giving quick functions their parameter types.
  argTypes(e, cx, lambdaParams = () => []) {
    return e.args.map((a) => (a.value?.kind === 'Lambda' ? this.lambda(a.value, lambdaParams(a), cx) : this.expr(a.value, cx)));
  }

  checkArgs(e, types, params, label, cx) {
    if (!e.resolved) return;
    params.forEach((p, i) => {
      const a = e.resolved.filled[i];
      if (!a || !p.type) return;
      const t = types[e.args.indexOf(a)], pt = this.type(p.type);
      if (!fits(t, pt)) this.err('E135', `${label} expects "${p.name}" to be ${show(pt)}, but this is ${show(t)}.`, 'Pass a value of the parameter\'s type.', a.value);
      else if (known(pt) && !pt.opt && !p.default) this.maybeNothing(t, a.value, cx, `${label} needs "${p.name}"`);
    });
  }

  call(e, cx) {
    const c = e.callee;
    if (c.kind === 'Member' && c.obj.kind === 'Name' && c.obj.ref?.kind === 'dep') {
      const d = c.obj.ref.decl;
      if (d.kind === 'Store') {
        const m = this.decls.get(d.holds);
        const M = m?.kind === 'Model' ? { k: 'model', decl: m } : ANY;
        this.argTypes(e, cx, () => [M]);
        switch (c.prop) {
          case 'all': case 'where': case 'list': return list(M);
          case 'find': return opt(M);
          case 'get': case 'add': case 'update': return M;
          case 'count': return NUMBER;
        }
        return ANY;
      }
      const types = this.argTypes(e, cx);
      if (d.kind === 'Service') {
        const a = d.actions.find((x) => x.name === c.prop);
        if (!a) return ANY;
        this.checkArgs(e, types, a.params, `${d.name}.${a.name}`, cx);
        return a.returns ? this.type(a.returns) : ANY;
      }
      if (d.kind === 'Api') {
        const r = d.routes.find((x) => x.name === c.prop);
        return r?.inferred || (r?.returns ? this.type(r.returns) : ANY);
      }
      return ANY; // clients: whatever the other server answers
    }
    if (c.kind === 'Member') {
      const t = this.expr(c.obj, cx);
      const elem = t.k === 'list' ? t.of : ANY;
      const types = this.argTypes(e, cx, () => [elem]);
      if (!NULL_SAFE.has(c.prop)) this.maybeNothing(t, c.obj, cx, `\`.${c.prop}(...)\` is called on it`);
      const max = t.k === 'list' ? LIST_TAKES[c.prop] : t.k === 'prim' && TEXTISH.has(t.name) ? TEXT_TAKES[c.prop] : undefined;
      if (e.args.length > max && !e.args.some((a) => a.name)) this.err('E108', tooMany(`.${c.prop}`, max), 'Remove the extra value.', e.args[max]);
      if (t.k === 'list') {
        switch (c.prop) {
          case 'where': case 'sortBy': case 'take': case 'skip': case 'reversed': return req(t);
          case 'map': return list(types[0]?.k === 'fn' ? req(types[0].ret.k === 'nothing' ? ANY : types[0].ret) : ANY);
          case 'contains': return BOOL;
          case 'add': case 'count': return NUMBER;
          case 'first': case 'last': return opt(t.of);
        }
      }
      if (t.k === 'prim' && TEXTISH.has(t.name)) {
        switch (c.prop) {
          case 'upper': case 'lower': case 'trim': return TEXT;
          case 'startsWith': case 'endsWith': case 'contains': return BOOL;
          case 'split': return list(TEXT);
          case 'count': return NUMBER;
        }
      }
      return ANY;
    }
    const types = this.argTypes(e, cx);
    if (c.kind !== 'Name') { this.expr(c, cx); return ANY; }
    const ref = c.ref;
    if (ref?.kind === 'model') {
      // Model(field: value): each named value must fit the field's type.
      e.args.forEach((a, i) => {
        const f = a.name && ref.decl.fields?.find((x) => x.name === a.name);
        if (!f?.type) return;
        const ft = this.type(f.type);
        // Models convert text to numbers, bools and dates themselves ("12" becomes 12), so text is fine there.
        if (types[i]?.k === 'prim' && types[i].name === 'text') return; // blank text even becomes an empty list
        // ...and numbers to text for `text` and `id` fields (`Item(code: 123)` stores "123").
        if (types[i]?.k === 'prim' && types[i].name === 'number' && ft.k === 'prim' && ['text', 'id'].includes(ft.name)) return;
        if (!fits(types[i], ft)) this.err('E135', `${ref.decl.name} field "${f.name}" is ${show(ft)}, but this is ${show(types[i])}.`, 'Pass a value of the field\'s type.', a.value);
      });
      return { k: 'model', decl: ref.decl };
    }
    if (ref?.kind === 'action') {
      this.checkArgs(e, types, ref.action.params, c.name, cx);
      return ref.action.returns ? this.type(ref.action.returns) : ANY;
    }
    if (ref?.kind === 'builtin') return BUILTIN_RESULT[c.name] || ANY;
    return ANY;
  }

  // ---- view: member access is null-safe here, so only field names and types are checked ----
  view(nodes, cx) { for (const n of nodes || []) this.vnode(n, cx); }

  vnode(n, cx) {
    switch (n.kind) {
      case 'El':
        if (n.arg) this.expr(n.arg, cx);
        for (const p of n.props) this.expr(p.value, cx);
        this.view(n.children, { ...cx, scopes: [...cx.scopes, new Map()] });
        return;
      case 'On':
        if (n.body) this.block(n.body, { ...cx, view: false, facts: new Set() });
        else this.expr(n.handler, cx);
        return;
      case 'VFor': {
        const it = this.expr(n.iter, cx);
        this.view(n.children, { ...cx, scopes: [...cx.scopes, new Map([[n.var, it.k === 'list' ? it.of : ANY]])] });
        return;
      }
      case 'VIf':
        this.expr(n.cond, cx);
        this.view(n.then, cx); this.view(n.else, cx);
        return;
      case 'Slot': this.view(n.children, cx); return;
      case 'Comp': {
        const d = n.decl;
        for (const a of n.args) {
          const t = this.expr(a.value, cx);
          const p = d?.takes.find((x) => x.name === a.name);
          if (p?.type && !fits(t, this.type(p.type)))
            this.err('E135', `${d.name} takes "${p.name}" as ${show(this.type(p.type))}, but this is ${show(t)}.`, 'Pass a value of the property\'s type.', a.value);
        }
        for (const c of n.children || []) this.vnode(c, cx);
        return;
      }
    }
  }
}

function unify(ts) {
  const vals = ts.filter((t) => t.k !== 'nothing');
  if (!vals.length || !vals.every((t) => known(t) && same(t, vals[0]))) return ANY;
  return vals.length < ts.length || vals.some((t) => t.opt) ? opt(vals[0]) : vals[0];
}
