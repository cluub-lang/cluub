// Service actions that only calculate, as WebAssembly (`cluub build`). An action counts when all its parameters are
// `number`, it returns a `number` or `bool`, it has a loop or calls itself, and it uses nothing but numbers, yes/no
// values and other such actions of its service. Everything else, and anything this file doesn't know, stays JavaScript.
// The results are those of the JavaScript version to the last bit: numbers are 64-bit floats here too.
const NUM = 'number', BOOL = 'bool', F64 = 0x7c, I32 = 0x7f, VOID = 0x40;
const ARITHMETIC = { '+': 0xa0, '-': 0xa1, '*': 0xa2, '/': 0xa3 }, COMPARE = { '<': 0x63, '>': 0x64, '<=': 0x65, '>=': 0x66 };
class No extends Error {} // not an action for this file

const uint = (n) => { const out = []; do { let b = n & 127; n >>>= 7; if (n) b |= 128; out.push(b); } while (n); return out; };
const f64 = (x) => [0x44, ...new Uint8Array(new Float64Array([x]).buffer)]; // little-endian, as on every machine Node runs on
const get = (i) => [0x20, ...uint(i)], set = (i) => [0x21, ...uint(i)], tee = (i) => [0x22, ...uint(i)];
const section = (id, items) => { const body = [...uint(items.length), ...items.flat()]; return [id, ...uint(body.length), ...body]; };
const typeOf = (t) => (t && !t.optional && !t.of && (t.name === NUM || t.name === BOOL) ? t.name : null);

// { ServiceName: { code: base64, actions: { name: [number of parameters, returns yes/no] } } }
export function numberServices(decls) {
  const out = {};
  for (const d of decls) if (d.kind === 'Service') { const m = serviceModule(d); if (m) out[d.name] = m; }
  return out;
}

function serviceModule(d) {
  const actions = new Map(d.actions.map((a) => [a.name, a])), done = new Map();
  for (const [name, a] of actions) {
    try { done.set(name, compileAction(a, actions)); } catch (e) { if (!(e instanceof No)) throw e; }
  }
  // One that calls an action that stays JavaScript stays JavaScript too.
  for (let again = true; again;) { again = false; for (const [n, f] of done) if ([...f.calls].some((c) => !done.has(c))) { done.delete(n); again = true; } }
  const reaches = (from, to, seen = new Set()) => [...done.get(from).calls].some((c) => c === to || (!seen.has(c) && (seen.add(c), reaches(c, to, seen))));
  const busy = (n, seen = new Set()) => done.get(n).loop || reaches(n, n) || [...done.get(n).calls].some((c) => !seen.has(c) && (seen.add(c), busy(c, seen)));
  const names = [...done.keys()], entry = names.filter((n) => busy(n)); // going into WebAssembly costs a little: only for real work
  if (!entry.length) return null;
  const index = new Map(names.map((n, i) => [n, i + 1])); // 0 is the imported `%`
  const fns = names.map((n) => done.get(n)), utf = (s) => { const b = [...new TextEncoder().encode(s)]; return [...uint(b.length), ...b]; };
  const type = (ps, r) => [0x60, ...uint(ps), ...Array(ps).fill(F64), 1, r === BOOL ? I32 : F64];
  const bytes = [0, 0x61, 0x73, 0x6d, 1, 0, 0, 0,
    ...section(1, [type(2, NUM), ...fns.map((f) => type(f.params, f.returns))]),
    ...section(2, [[...utf('m'), ...utf('mod'), 0, 0]]),
    ...section(3, fns.map((f, i) => uint(i + 1))),
    ...section(7, entry.map((n) => [...utf(n), 0, ...uint(index.get(n))])),
    ...section(10, fns.map((f) => {
      const body = [...uint(f.locals.length), ...f.locals.flatMap((t) => [1, t]), ...f.code.flatMap((x) => (typeof x === 'string' ? [0x10, ...uint(index.get(x))] : [x])), 0x0b];
      return [...uint(body.length), ...body];
    }))];
  let text = '';
  for (const b of bytes) text += String.fromCharCode(b);
  return { code: btoa(text), actions: Object.fromEntries(entry.map((n) => [n, [done.get(n).params, done.get(n).returns === BOOL]])) };
}

function compileAction(a, actions) {
  // Which `let`s only ever hold whole numbers (or infinity, or no number)? Suppose all do, and start again without the
  // ones that turn out not to.
  const mixed = new Set();
  for (;;) { const before = mixed.size, f = compileWith(a, actions, mixed); if (mixed.size === before) return f; }
}

function compileWith(a, actions, mixed) {
  const returns = typeOf(a.returns);
  if (!returns || !a.body?.length || a.params.some((p) => typeOf(p.type) !== NUM || p.default || p.optional)) throw new No();
  const f = { params: a.params.length, returns, locals: [], code: [], calls: new Set(), loop: false };
  const add = (t) => f.params + f.locals.push(t) - 1;
  let scope = new Map(a.params.map((p, i) => [p.name, { i, t: NUM, whole: false }]));
  const inner = (fn) => { const outer = scope; scope = Object.assign(new Map(), { outer }); fn(); scope = outer; };
  const find = (n) => { for (let s = scope; s; s = s.outer) if (s.has(n)) return s.get(n); throw new No(); };
  const emit = (...x) => { for (const y of x) f.code.push(y); };
  let whole = false; // is the number worked out last a whole one for sure?
  let spare = null; // two numbers kept aside for `%`

  const expr = (e, want) => { const t = value(e); if (want && t !== want) throw new No(); return t; };
  const value = (e) => {
    switch (e?.kind) {
      case 'Num': { const n = Number(e.value); if (Number.isNaN(n)) throw new No(); emit(...f64(n)); whole = Number.isInteger(n); return NUM; }
      case 'Bool': if (typeof e.value !== 'boolean') throw new No(); emit(0x41, e.value ? 1 : 0); return BOOL;
      case 'Name': { const v = find(e.name); emit(...get(v.i)); whole = v.whole; return v.t; }
      case 'Unary': if (e.op === 'not') { expr(e.expr, BOOL); emit(0x45); return BOOL; } if (e.op !== '-') throw new No(); expr(e.expr, NUM); emit(0x9a); return NUM;
      case 'Binary': {
        if (e.op === 'and' || e.op === 'or') { // the right side only when it matters
          expr(e.left, BOOL); emit(0x04, I32);
          if (e.op === 'and') { expr(e.right, BOOL); emit(0x05, 0x41, 0); } else { emit(0x41, 1, 0x05); expr(e.right, BOOL); }
          emit(0x0b); return BOOL;
        }
        if (e.op === 'is') { const t = expr(e.left); expr(e.right, t); emit(t === NUM ? 0x61 : 0x46); return BOOL; }
        if (e.op === '%') { expr(e.left, NUM); const w = whole; expr(e.right, NUM); modulo(w, whole); whole &&= w; return NUM; }
        const op = ARITHMETIC[e.op] || COMPARE[e.op];
        if (!op) throw new No();
        expr(e.left, NUM); const w = whole; expr(e.right, NUM); emit(op);
        whole = whole && w && e.op !== '/';
        return ARITHMETIC[e.op] ? NUM : BOOL;
      }
      case 'Call': {
        const c = e.callee, args = e.resolved?.filled || [];
        const target = c?.kind === 'Name' && c.ref?.kind === 'action' && actions.get(c.name);
        if (!target || args.length !== target.params.length || args.some((x) => !x) || !typeOf(target.returns)) throw new No();
        // Values given by name are worked out in the order of the parameters, as in the JavaScript version.
        for (const x of args) expr(x.value, NUM);
        f.calls.add(c.name); emit(c.name); whole = false;
        return typeOf(target.returns);
      }
      default: throw new No();
    }
  };
  // WebAssembly has no `%` for floats. For whole numbers from 1 to 2^31 the remainder is worked out from the division,
  // which is exact there; the rest asks JavaScript.
  const modulo = (wx, wy) => {
    spare ||= [add(F64), add(F64)];
    const [x, y] = spare, fits = (v, sure) => [...get(v), ...f64(0), 0x64, ...get(v), ...f64(2 ** 31), 0x65, 0x71, ...(sure ? [] : [...get(v), 0x9d, ...get(v), 0x61, 0x71])];
    emit(...set(y), ...set(x), ...fits(x, wx), ...fits(y, wy), 0x71);
    emit(0x04, F64, ...get(x), ...get(y), ...get(x), ...get(y), 0xa3, 0x9d, 0xa2, 0xa1, 0x05, ...get(x), ...get(y), 0x10, 0, 0x0b);
  };
  // Does this list of statements always end in `return`?
  const block = (list) => { let ends = false; for (const s of list) { if (ends) throw new No(); ends = statement(s); } return ends; };
  const statement = (s) => {
    switch (s.kind) {
      case 'About': return false;
      case 'Let': {
        // A name of an outer block again: the JavaScript version can't read the outer one in this block.
        for (let o = scope; o; o = o.outer) if (o.has(s.name)) throw new No();
        const t = expr(s.value), i = add(t === NUM ? F64 : I32), key = `${s.line}:${i}`;
        if (!whole) mixed.add(key);
        emit(...set(i)); scope.set(s.name, { i, t, key, whole: !mixed.has(key) }); return false;
      }
      case 'Assign': { if (s.target.kind !== 'Name') throw new No(); const v = find(s.target.name); expr(s.value, v.t); if (!whole && v.key) mixed.add(v.key); emit(...set(v.i)); return false; }
      case 'Return': expr(s.value, returns); emit(0x0f); return true;
      case 'If': {
        let a = false, b = false;
        expr(s.cond, BOOL); emit(0x04, VOID);
        inner(() => { a = block(s.then); });
        if (s.else) { emit(0x05); inner(() => { b = block(s.else); }); }
        emit(0x0b);
        return a && b;
      }
      case 'While': f.loop = true; emit(0x02, VOID, 0x03, VOID); expr(s.cond, BOOL); emit(0x45, 0x0d, 1); inner(() => block(s.body)); emit(0x0c, 0, 0x0b, 0x0b); return false;
      default: throw new No();
    }
  };
  // The end of the action: its value is left there, without `return`, which would keep V8 from putting small actions
  // into the ones that call them.
  const ending = (list) => {
    const last = list.at(-1);
    if (!last || block(list.slice(0, -1))) throw new No();
    if (last.kind === 'Return') expr(last.value, returns);
    else if (last.kind === 'If' && last.else) {
      expr(last.cond, BOOL); emit(0x04, returns === BOOL ? I32 : F64);
      inner(() => ending(last.then)); emit(0x05); inner(() => ending(last.else)); emit(0x0b);
    } else throw new No(); // it can end without a value
  };
  ending(a.body);
  return f;
}
