// Code generation: checked AST -> two plain JavaScript programs.
//   server program: models, stores, clients, services, apis, tests
//   client program: models, pages, components, layouts, api spec
// Each program is a function body that receives the runtime object `R`,
// so the same output runs in Node, in the browser and in the playground.
import { routeParams, pathParams, cacheMs, ASYNC_BUILTINS } from './checker.js';
import { scopeCss } from './css.js';
import { createEffects, settingText, REDRAWN } from './effects.js';

const RESERVED = new Set(('break case catch class const continue debugger default delete do else enum export extends false finally for function if import in instanceof new null return super switch this throw true try typeof var void while with yield let static implements interface package private protected public await arguments eval undefined s a p d T api params slot C R B models h k slots shared components layouts pages apiSpec stores clients services apis tests').split(' '));
const id = (n) => (RESERVED.has(n) ? `${n}_` : n);
const S = JSON.stringify;
const METHOD_MAP = { __proto__: null, add: 'push', contains: 'includes', where: 'filter', upper: 'toUpperCase', lower: 'toLowerCase', startsWith: 'startsWith', endsWith: 'endsWith' };
const EVENT_MAP = { __proto__: null, click: 'onclick', change: 'onchange', input: 'oninput', submit: 'onsubmit', blur: 'onblur', focus: 'onfocus', enter: 'onkeydown' };

export function genType(t) {
  if (!t) return 'null';
  return `{name:${S(t.name)}${t.of ? `,of:${genType(t.of)}` : ''}${t.optional ? ',optional:true' : ''}}`;
}

// Whether an expression reads any of these names (a local created by an earlier line).
function usesAny(e, names) {
  if (!names.size) return false;
  const walk = (n) => {
    if (!n || typeof n !== 'object') return false;
    if (Array.isArray(n)) return n.some(walk);
    if (n.kind === 'Name' && names.has(n.name)) return true;
    if (n.kind === 'Str') return n.parts.some((p) => p.expr !== undefined && walk(p.expr));
    return Object.entries(n).some(([k, v]) => k !== 'ref' && k !== 'decl' && k !== 'resolved' && walk(v));
  };
  return walk(e);
}

// Automatic indexes: for each store, the fields the code looks rows up by (`where` / `list` conditions of the
// form `x.field is value` or `x.field one of [...]`, joined with `and`) and sorts by (`sortBy: o => o.field`).
// A field already first in an `index on` or `unique on` needs none. `autoIndexes "off"` in the app turns this off.
const INDEXABLE_TYPES = ['text', 'id', 'email', 'url', 'date', 'number', 'bool'];
export function autoIndexes(decls) {
  const app = decls.find((d) => d.kind === 'App');
  const off = app?.settings?.autoIndexes;
  if (off?.kind === 'Str' && off.parts.map((p) => p.text ?? '').join('').trim().toLowerCase() === 'off') return new Map();
  const found = new Map();
  const add = (store, f) => { if (!found.has(store)) found.set(store, new Set()); found.get(store).add(f); };
  const fieldOf = (e, p) => (e?.kind === 'Member' && e.obj.kind === 'Name' && e.obj.name === p ? e.prop : null);
  const eqFields = (e, p, out) => {
    if (!e) return out;
    if (e.kind === 'Binary' && e.op === 'and') { eqFields(e.left, p, out); eqFields(e.right, p, out); }
    else if (e.kind === 'Binary' && (e.op === 'is' || e.op === 'oneOf')) { const f = fieldOf(e.left, p); if (f) out.push(f); }
    return out;
  };
  const walk = (n) => {
    if (!n || typeof n !== 'object') return;
    if (Array.isArray(n)) { n.forEach(walk); return; }
    if (n.kind === 'Call' && n.callee?.kind === 'Member' && ['where', 'list'].includes(n.callee.prop) && n.callee.obj?.ref?.decl?.kind === 'Store') {
      const store = n.callee.obj.ref.decl.name;
      const args = n.resolved?.filled || [];
      const w = args[0]?.value, sb = n.callee.prop === 'list' ? args[1]?.value : null;
      if (w?.kind === 'Lambda' && w.params.length === 1) for (const f of eqFields(w.body, w.params[0], [])) add(store, f);
      if (sb?.kind === 'Lambda' && sb.params.length === 1) { const f = fieldOf(sb.body, sb.params[0]); if (f) add(store, f); }
    }
    for (const [k, v] of Object.entries(n)) if (k !== 'ref' && k !== 'decl' && k !== 'resolved') walk(v);
    if (n.resolved?.filled) walk(n.resolved.filled.map((a) => a?.value));
  };
  walk(decls.filter((d) => d.kind !== 'Store'));
  const out = new Map();
  for (const d of decls.filter((x) => x.kind === 'Store')) {
    const model = decls.find((x) => x.kind === 'Model' && x.name === d.holds);
    const covered = new Set([...(d.indexes || []).map((ix) => ix[0]?.name), ...(d.unique || []).map((f) => f.name), 'id']);
    const fields = [...(found.get(d.name) || [])].filter((f) => !covered.has(f) && INDEXABLE_TYPES.includes(model?.fields.find((x) => x.name === f)?.type?.name));
    if (fields.length) out.set(d.name, fields);
  }
  return out;
}

class Gen {
  constructor(decls) {
    this.decls = decls; this.autoIdx = autoIndexes(decls);
    this.effects = createEffects(decls);
    this.autoCache = settingText(decls, 'autoCache') !== 'off';
  }

  // ---------- expressions ----------
  // The object of a `.member`: a number literal gets parentheses (`9.x` is not JavaScript, `(9).x` is).
  objExpr(o, cx) { const js = this.expr(o, cx); return o.kind === 'Num' ? `(${js})` : js; }

  // The left of `=` (or a binding the page writes to): a plain member, so a model field named
  // `count`, `first` or `last` is assigned rather than read through __count/__first/__last.
  target(e, cx) {
    cx = { ...cx, safe: false };
    if (e.kind === 'Member' && !e.env && ['count', 'first', 'last'].includes(e.prop)) return `${this.objExpr(e.obj, cx)}.${e.prop}`;
    return this.expr(e, cx);
  }

  expr(e, cx) {
    switch (e.kind) {
      case 'Num': return String(e.value);
      case 'Bool': return String(e.value);
      case 'Nothing': return 'null';
      case 'Str': {
        if (e.parts.every((p) => p.text !== undefined)) return S(e.parts.map((p) => p.text).join(''));
        return '`' + e.parts.map((p) => p.text !== undefined
          ? p.text.replace(/\\/g, '\\\\').replace(/`/g, '\\`').replace(/\$\{/g, '\\${')
          : '${__t(' + this.expr(p.expr, cx) + ')}').join('') + '`';
      }
      case 'List': return `[${e.items.map((x) => this.expr(x, cx)).join(', ')}]`;
      case 'Obj': return `({${e.entries.map((x) => `${x.key === '__proto__' ? '["__proto__"]' : S(x.key)}: ${this.expr(x.value, cx)}`).join(', ')}})`;
      case 'Name': return this.name(e, cx);
      case 'Member': {
        if (e.env) return `R.env[${S(e.prop)}]`;
        // In a permission, a signed-out user's id and role match nothing (not even an empty field).
        if (cx.perm && e.obj.kind === 'Name' && e.obj.name === 'user' && e.obj.ref?.kind === 'builtin') return `(R.user()?.${e.prop} ?? R.nobody)`;
        const o = this.expr(e.obj, cx);
        if (e.prop === 'count') return `__count(${o})`;
        if (e.prop === 'first') return `__first(${o})`;
        if (e.prop === 'last') return `__last(${o})`;
        // `9.name` is not JavaScript: a number literal before `.` needs parentheses.
        return `${e.obj.kind === 'Num' ? `(${o})` : o}${cx.safe ? '?.' : '.'}${e.prop}`;
      }
      case 'Index': return `${this.expr(e.obj, cx)}${cx.safe ? '?.' : ''}[${this.expr(e.index, cx)}]`;
      case 'Binary': {
        const l = this.expr(e.left, cx), r = this.expr(e.right, cx);
        switch (e.op) {
          case 'is': return `__eq(${l}, ${r})`;
          case 'oneOf': return `__oneOf(${l}, ${r})`;
          case 'has': return `__has(${l}, ${r})`;
          case 'and': return `(${l} && ${r})`;
          case 'or': return `(${l} || ${r})`;
          default: return `(${l} ${e.op} ${r})`;
        }
      }
      case 'Unary': return e.op === 'not' ? `!(${this.expr(e.expr, cx)})` : `(-${this.expr(e.expr, cx)})`;
      case 'IsEmpty': return `__empty(${this.expr(e.expr, cx)})`;
      case 'Lambda': return `((${e.params.map(id).join(', ')}) => ${this.expr(e.body, cx)})`;
      case 'AskAi': {
        const top = cx.noAwait; // only this call skips its await (R.parallel awaits it); calls inside it don't
        cx = { ...cx, noAwait: false };
        const o = [];
        if (e.as) o.push(`as: ${genType(e.as)}`);
        if (e.oneOf) o.push(`oneOf: ${this.expr(e.oneOf, cx)}`);
        if (e.using) o.push(`using: ${this.expr(e.using, cx)}`);
        if (e.system) o.push(`system: ${this.expr(e.system, cx)}`);
        if (e.tools) {
          const tools = e.tools.filter((t) => t.decl).map((t) => {
            const dep = this.name({ kind: 'Name', name: t.dep, ref: { kind: 'dep' } }, cx);
            return `{name:${S(`${t.dep}.${t.action}`)}, about:${t.decl.about ? this.expr(t.decl.about, cx) : 'null'}, params:${this.params(t.decl.params, cx)}, run: (...a) => ${dep}.${t.action}(...a)}`;
          });
          o.push(`tools: [${tools.join(', ')}]`);
        }
        const call = `R.ai.ask(${this.expr(e.prompt, cx)}, {${o.join(', ')}})`;
        return top ? call : `(await ${call})`;
      }
      case 'StreamAi': return `R.ai.stream(${this.expr(e.prompt, cx)}, {${[e.using ? `using: ${this.expr(e.using, cx)}` : '', e.system ? `system: ${this.expr(e.system, cx)}` : '',
        e.then ? `done: async (__reply) => this.${e.then.name}(${[...e.then.args.map((a) => this.expr(a, cx)), '__reply'].join(', ')})` : ''].filter(Boolean).join(', ')}})`;
      case 'Request': return `(await T.request(${S(e.method)}, ${this.expr(e.path, cx)}, ${e.body ? this.expr(e.body, cx) : 'null'}))`;
      case 'Call': return this.call(e, cx);
    }
    throw new Error(`codegen: unknown expression ${e.kind}`);
  }

  name(e, cx) {
    const r = e.ref || {};
    switch (r.kind) {
      case 'local': return id(e.name);
      case 'state': return `s.${e.name}`;
      case 'prop': return `p.${e.name}`;
      case 'param': return `params.${e.name}`;
      case 'action': return cx.mode === 'service' ? `this.${e.name}` : `a.${e.name}`;
      case 'model': return `models.${e.name}`;
      case 'dep':
        if (cx.mode === 'service') return `this.$d.${e.name}`;
        if (cx.mode === 'api') return `d.${e.name}`;
        if (cx.mode === 'page') return `api.${e.name}`;
        if (cx.mode === 'test') return `T.dep(${S(e.name)})`;
        return e.name;
      case 'builtin': return e.name === 'query' ? '$.query' : e.name === 'currentTheme' ? '$.theme()' : e.name === 'env' ? 'R.env' : e.name === 'user' ? 'R.user()' : e.name === 'screen' ? '(await T.screen())' : e.name === 'sentEmails' ? 'T.sentEmails()' : e.name === 'sampleFile' ? 'T.sampleFile'
        : e.name === 'appUrl' ? 'R.appUrl()' : ['makeToken', 'checkToken'].includes(e.name) ? `R.${e.name}` : `B.${e.name}`;
      default: return id(e.name);
    }
  }

  call(e, cx) {
    if (e.isModel) {
      const fields = e.args.map((a) => `${S(a.name || a.field)}: ${this.expr(a.value, cx)}`);
      return `new models.${e.callee.name}({${fields.join(', ')}})`;
    }
    if (e.resolved) {
      const vals = e.resolved.filled.map((a) => (a ? this.expr(a.value, cx) : 'undefined'));
      while (vals.length && vals[vals.length - 1] === 'undefined') vals.pop();
      const callee = e.callee.kind === 'Member' ? `${this.objExpr(e.callee.obj, cx)}.${e.callee.prop}` : this.expr(e.callee, cx);
      // Store.list(where:, sortBy:, ...): one options object; the where condition also goes as a query and a
      // plain `o => o.field` sort as its field name, so database stores can sort and page in SQL.
      if (e.callee.kind === 'Member' && e.callee.prop === 'list' && e.callee.obj.ref?.decl?.kind === 'Store') {
        const names = ['where', 'sortBy', 'descending', 'skip', 'take'];
        const opts = e.resolved.filled.map((a, i) => (a ? `${names[i]}: ${this.expr(a.value, cx)}` : null)).filter(Boolean);
        const w = e.resolved.filled[0]?.value, sb = e.resolved.filled[1]?.value;
        const q = w ? this.queryOf(w, cx) : null;
        if (q) opts.push(`query: ${q}`);
        if (sb?.kind === 'Lambda' && sb.params.length === 1 && sb.body.kind === 'Member' && sb.body.obj.kind === 'Name' && sb.body.obj.name === sb.params[0] && /^[A-Za-z_]\w*$/.test(sb.body.prop)) opts.push(`sortField: ${S(sb.body.prop)}`);
        return `(await ${callee}({${opts.join(', ')}}))`;
      }
      // Store.where(x => ...): also pass the condition as a query, so database stores filter in SQL.
      if (e.callee.kind === 'Member' && e.callee.prop === 'where' && e.callee.obj.ref?.decl?.kind === 'Store') {
        const q = this.queryOf(e.resolved.filled[0]?.value, cx);
        if (q) vals.push(q);
      }
      if (this.direct(e.callee, cx)) return `${callee}$now(${vals.join(', ')})`;
      return `(await ${callee}(${vals.join(', ')}))`;
    }
    // Built-in functions may be given their values by name (`round(x, digits: 2)`).
    const given = e.builtin ? e.builtin.slice(0, e.builtin.findLastIndex(Boolean) + 1) : e.args;
    const args = given.map((a) => (a ? this.expr(a.value, cx) : 'undefined')).join(', ');
    const c = e.callee;
    if (c.kind === 'Member' && METHOD_MAP[c.prop] && !(c.obj.ref?.kind === 'dep')) {
      return `${this.objExpr(c.obj, cx)}${cx.safe ? '?.' : '.'}${METHOD_MAP[c.prop]}(${args})`;
    }
    if (c.kind === 'Member' && ['count', 'first', 'last'].includes(c.prop) && !e.args.length) return `__${c.prop}(${this.expr(c.obj, cx)})`;
    if (c.kind === 'Member' && c.prop === 'sortBy') return `__sortBy(${this.expr(c.obj, cx)}, ${args})`;
    if (c.kind === 'Member' && ['take', 'skip', 'reversed'].includes(c.prop) && !(c.obj.ref?.kind === 'dep')) return `__${c.prop}(${this.expr(c.obj, cx)}${args ? ', ' + args : ''})`;
    const callee = this.expr(c, cx);
    const isAsync = c.kind === 'Name' && (c.ref?.kind === 'prop' || (c.ref?.kind === 'builtin' && ASYNC_BUILTINS.includes(c.name)));
    return isAsync ? `(await ${callee}(${args}))` : `${callee}(${args})`;
  }

  // A call from a service or an api route to an action that never waits: it goes to the action's plain form, `name$now`.
  direct(c, cx) {
    if (cx.action && this.effects.deep(cx.service, cx.action)) return false;
    if (c.kind === 'Name') return cx.mode === 'service' && c.ref?.kind === 'action' && this.effects.neverWaits(cx.service, c.name);
    return ['service', 'api'].includes(cx.mode) && c.kind === 'Member' && c.obj.kind === 'Name' && c.obj.ref?.kind === 'dep' && this.effects.neverWaits(c.obj.name, c.prop);
  }

  // `allow read when ...` lines: allow: {op: (item) => condition | true}, plus the read condition as a query
  // tree (user values filled in when it runs) so database stores filter in SQL.
  allowCode(d) {
    const cx = { mode: 'store', perm: true, safe: true };
    const parts = [], fns = {};
    let read = null;
    for (const rule of d.allow) for (const op of rule.ops) {
      fns[op.name] = rule.cond ? `(item) => !!(${this.expr(rule.cond, cx)})` : 'true';
      if (op.name === 'read' && rule.cond) read = rule.cond;
    }
    for (const [k, v] of Object.entries(fns)) parts.push(`${k}: ${v}`);
    const q = read ? this.queryOf({ kind: 'Lambda', params: ['item'], body: read }, cx, true) : null;
    return `, allow: {${parts.join(', ')}}${q ? `, readQuery: ${q}` : ''}`;
  }

  // `x => x.status is "open" and x.total > 10` as a query tree the stores can turn into SQL, or null.
  // Parts it can't express become null; the store treats them as "keep the row" and the function
  // itself still checks every row that comes back.
  // consts: parts that don't use the item (like `user.role is "admin"`) become {op: "const"}, worked out
  // when the query runs.
  queryOf(fn, cx, consts = false) {
    if (!fn || fn.kind !== 'Lambda' || fn.params.length !== 1) return null;
    const p = fn.params[0];
    const mentions = (e) => !!e && typeof e === 'object' && (Array.isArray(e) ? e.some(mentions)
      : (e.kind === 'Name' && e.name === p) || Object.entries(e).some(([k, v]) => k !== 'ref' && k !== 'decl' && mentions(v)));
    const field = (e) => (e?.kind === 'Member' && e.obj.kind === 'Name' && e.obj.name === p && /^[A-Za-z_]\w*$/.test(e.prop) ? e.prop : null);
    const q = (e) => {
      if (consts && !mentions(e)) { const v = this.expr(e, cx); return v.includes('await') ? null : `{op: "const", value: () => (${v})}`; }
      if (consts && e.kind === 'Binary' && e.op === 'is' && !field(e.left) && field(e.right)) e = { ...e, left: e.right, right: e.left };
      if (e.kind === 'Binary' && (e.op === 'and' || e.op === 'or')) return `{${e.op}: [${q(e.left) || 'null'}, ${q(e.right) || 'null'}]}`;
      if (e.kind === 'Unary' && e.op === 'not') { const inner = q(e.expr); return inner ? `{not: ${inner}}` : null; }
      if (e.kind === 'Binary' && ['is', '<', '>', '<=', '>=', 'has', 'oneOf'].includes(e.op)) {
        const f = field(e.left);
        return f && !mentions(e.right) ? `{field: ${S(f)}, op: ${S(e.op)}, value: () => (${this.expr(e.right, cx)})}` : null;
      }
      const f = field(e);
      return f ? `{field: ${S(f)}, op: "truthy"}` : null;
    };
    return q(fn.body);
  }

  // ---------- statements ----------
  // Consecutive `let x = ask ai ...` lines that don't use each other's results run at the same time
  // (AI calls without tools have no side effects). Errors still surface in line order.
  block(stmts, cx, ind) {
    let out = '';
    for (let i = 0; i < stmts.length; i++) {
      const run = [];
      const names = new Set();
      for (let j = i; j < stmts.length; j++) {
        const s = stmts[j];
        if (!(s.kind === 'Let' && s.value?.kind === 'AskAi' && !s.value.tools && !usesAny(s.value, names) && !names.has(s.name))) break;
        run.push(s); names.add(s.name);
      }
      if (run.length < 2) { out += this.stmt(stmts[i], cx, ind); continue; }
      const pad = '  '.repeat(ind);
      const mark = run[0].file && run[0].line ? `/*@${String(run[0].file).replace(/\*\//g, '')}:${run[0].line}*/ ` : '';
      out += `${pad}${mark}let [${run.map((s) => id(s.name)).join(', ')}] = await R.parallel([${run.map((s) => `async () => ${this.expr(s.value, { ...cx, noAwait: true })}`).join(', ')}]);\n`;
      i += run.length - 1;
    }
    return out;
  }

  // Each statement starts with a /*@file:line*/ marker, so runtime errors can name the .clb line
  // (see clbLocation in runtime/core.js).
  stmt(s, cx, ind) {
    const code = this.stmtCode(s, cx, ind);
    const pad = '  '.repeat(ind);
    if (!code || !s.file || !s.line || !code.startsWith(pad)) return code;
    return `${pad}/*@${String(s.file).replace(/\*\//g, '')}:${s.line}*/ ${code.slice(pad.length)}`;
  }

  stmtCode(s, cx, ind) {
    const pad = '  '.repeat(ind);
    const E = (x) => this.expr(x, cx);
    switch (s.kind) {
      case 'About': return '';
      case 'Let': return `${pad}let ${id(s.name)} = ${E(s.value)};\n`;
      case 'Assign': return `${pad}${this.target(s.target, cx)} = ${E(s.value)};\n`;
      // Inside a transaction block, return hands the value out of the block's function.
      case 'Return': return cx.tx ? `${pad}return { r: ${s.value ? E(s.value) : 'undefined'} };\n` : `${pad}return${s.value ? ' ' + E(s.value) : ''};\n`;
      case 'UseTheme': return `${pad}$.useTheme(${E(s.theme)});\n`;
      case 'Notify': return `${pad}R.notify(${E(s.channel)});\n`;
      // The arguments are worked out now; the call runs later (R.later in runtime/core.js).
      case 'RunLater': {
        const c = s.call;
        const vals = (c.resolved?.filled || []).map((a) => (a ? E(a.value) : 'undefined'));
        while (vals.length && vals[vals.length - 1] === 'undefined') vals.pop();
        return `${pad}R.later(${S(`${c.callee.obj.name}.${c.callee.prop}`)}, ${E(c.callee.obj)}, ${S(c.callee.prop)}, [${vals.join(', ')}]);\n`;
      }
      case 'RunSchedule': return `${pad}await T.schedule(${S(s.service)}, ${s.action ? S(s.action) : 'null'});\n`;
      case 'WaitForJobs': return `${pad}await T.waitForJobs();\n`;
      case 'SendEmail': return `${pad}await R.email({ to: ${E(s.to)}, subject: ${E(s.subject)}, text: ${E(s.text)} });\n`;
      case 'Transaction': {
        const n = `__tx${this.txN = (this.txN || 0) + 1}`;
        const inner = { ...cx, tx: (cx.tx || 0) + 1 };
        return `${pad}const ${n} = await R.transaction(async () => {\n${this.block(s.body, inner, ind + 1)}${pad}});\n${pad}if (${n}) return ${cx.tx ? n : `${n}.r`};\n`;
      }
      case 'Require': return `${pad}if (!(${E(s.cond)})) throw new R.ValidationError(${E(s.message)});\n`;
      case 'StreamInto': return `${pad}s.${s.target} = '';\n${pad}for await (const __piece of R.pieces(${E(s.call)})) { s.${s.target} += __piece; }\n`;
      case 'SignIn': return `${pad}R.signIn(${E(s.value)});\n`;
      case 'SignInWith': return `${pad}await T.oauth(${S(s.provider)}, ${E(s.profile)});\n`;
      case 'SignOut': return `${pad}R.signOut();\n`;
      case 'Fail': return `${pad}throw new R.Fail(${E(s.message)}, ${s.status ? E(s.status) : 400});\n`;
      case 'If': {
        let out = `${pad}if (${E(s.cond)}) {\n${this.block(s.then, cx, ind + 1)}${pad}}`;
        if (s.else) out += ` else {\n${this.block(s.else, cx, ind + 1)}${pad}}`;
        return out + '\n';
      }
      case 'For': return `${pad}for (let ${id(s.var)} of __list(${E(s.iter)})) {\n${this.block(s.body, cx, ind + 1)}${pad}}\n`;
      // A changed program (`cluub test --mutate`) may loop forever: there, a loop ends after a while.
      case 'While': if (this.limitLoops) return `${pad}{ let $n = 0; const $t = Date.now(); while (${E(s.cond)}) { if (++$n > 1e6 || Date.now() - $t > 1e4) throw new Error('This loop does not end.');\n${this.block(s.body, cx, ind + 1)}${pad}} }\n`;
        return `${pad}while (${E(s.cond)}) {${['page', 'component'].includes(cx.mode) ? ` $.turn(${endless(s) ? 'true' : ''});` : ''}\n${this.block(s.body, cx, ind + 1)}${pad}}\n`;
      case 'Try': return `${pad}try {\n${this.block(s.body, cx, ind + 1)}${pad}} catch ($e) {\n${pad}  if ($e?.name === 'TestFailure' || $e?.leaving) throw $e;\n${pad}  let ${id(s.errName)} = R.toError($e);\n${this.block(s.handler, cx, ind + 1)}${pad}}\n`;
      case 'Log': return `${pad}R.log(${E(s.value)});\n`;
      case 'ExprStmt': return `${pad}${E(s.expr)};\n`;
      case 'Expect': {
        const at = S(`${s.file}:${s.line}`);
        const x = s.expr;
        if (x.kind === 'Binary' && ['is', '<', '>', '<=', '>=', 'has', 'oneOf'].includes(x.op))
          return `${pad}T.expectOp(${S(x.op)}, ${E(x.left)}, ${E(x.right)}, ${S(s.src)}, ${at});\n`;
        if (x.kind === 'Unary' && x.op === 'not' && x.expr.kind === 'Binary' && x.expr.op === 'is')
          return `${pad}T.expectOp("is not", ${E(x.expr.left)}, ${E(x.expr.right)}, ${S(s.src)}, ${at});\n`;
        return `${pad}T.expect(${E(x)}, ${S(s.src)}, ${at});\n`;
      }
      case 'ExpectFails': return `${pad}await T.expectFails(async () => { ${E(s.expr)}; }, ${s.message ? E(s.message) : 'null'}, ${S(`${s.file}:${s.line}`)});\n`;
      case 'Render': return `${pad}await T.render(${S(s.page)});\n`;
      case 'Click': return `${pad}await T.click(${E(s.label)}, ${S(`${s.file}:${s.line}`)});\n`;
      case 'FakeClient': return `${pad}T.fake(${S(s.client)}, ${S(s.route)}, ${S(s.mode)}, async () => (${E(s.value)}));\n`;
      case 'UploadInto': return `${pad}await T.upload(${E(s.value)}, ${E(s.target)}, ${S(`${s.file}:${s.line}`)});\n`;
      case 'TypeInto': return `${pad}await T.type(${E(s.value)}, ${E(s.target)}, ${S(`${s.file}:${s.line}`)});\n`;
      case 'GoTo': return cx.mode === 'test' ? `${pad}await T.go(${E(s.path)});\n` : `${pad}$.go(${E(s.path)}${cx.run ? ', $r' : ''});\n`;
    }
    throw new Error(`codegen: unknown statement ${s.kind}`);
  }

  // ---------- declarations shared by both sides ----------
  model(d) {
    const fields = d.fields.map((f) => {
      const parts = [`name:${S(f.name)}`, `type:${genType(f.type)}`];
      for (const c of f.constraints) {
        if (c.name === 'required') parts.push('required:true');
        else parts.push(`${c.name}:${this.expr(c.value, { mode: 'model' })}`);
        if (c.message) parts.push(`${c.name}Message:${this.expr(c.message, { mode: 'model' })}`);
      }
      if (f.default) parts.push(`default:() => ${this.expr(f.default, { mode: 'model' })}`);
      return `{${parts.join(', ')}}`;
    });
    return `models.${d.name} = class extends R.Model {};\nmodels.${d.name}.def = {name:${S(d.name)}, models, fields:[\n  ${fields.join(',\n  ')}\n]};\n`;
  }

  params(list, cx) {
    return `[${list.map((p) => `{name:${S(p.name)}, type:${genType(p.type || { name: 'any' })}, from:${S(p.from || 'body')}${p.default ? `, default:() => ${this.expr(p.default, cx)}` : ''}${p.type?.optional || p.default ? ', optional:true' : ''}}`).join(', ')}]`;
  }

  // ---------- server ----------
  server(decls, app) {
    let out = header();
    out += 'const models = {};\nconst stores = {};\nconst clients = {};\nconst services = {};\nconst apis = [];\nconst tests = [];\n\n';
    for (const d of decls.filter((x) => x.kind === 'Model')) out += this.model(d);
    for (const d of decls) {
      if (d.kind === 'Store') out += `stores.${d.name} = {model: ${S(d.holds)}, file: ${d.savedIn ? this.expr(d.savedIn, { mode: 'store' }) : 'null'}${d.engine ? `, engine: ${S(d.engine)}` : ''}${d.upgrades?.length ? `, upgrades: ${this.upgradesCode(d.upgrades)}` : ''}${d.indexes?.length || this.autoIdx.has(d.name) ? `, indexes: ${S([...(d.indexes || []).map((ix) => ix.map((f) => f.name)), ...(this.autoIdx.get(d.name) || []).map((f) => [f])])}` : ''}${this.autoIdx.has(d.name) ? `, autoIndexes: ${S(this.autoIdx.get(d.name))}` : ''}${d.unique?.length ? `, unique: ${S(d.unique.map((f) => f.name))}` : ''}${d.seed?.length ? `, seed: () => [${d.seed.map((x) => this.expr(x, { mode: 'store' })).join(', ')}]` : ''}${d.allow?.length ? this.allowCode(d) : ''}};\n`;
      if (d.kind === 'Client') out += this.client(d);
      if (d.kind === 'Service') out += this.service(d);
      if (d.kind === 'Api') out += this.api(d);
      if (d.kind === 'Test') out += this.test(d);
    }
    out += `\nreturn { models, stores, clients, services, apis, tests, app: ${this.app(app)} };\n`;
    return out;
  }

  app(app) {
    // files: the app has `file` values or `upload` fields, so the server accepts uploads.
    let files = true;
    try { files = this.decls.some((d) => /"name":"file"|"tag":"upload"/.test(JSON.stringify(d, (k, v) => (k === 'ref' || k === 'decl' || k === 'resolved' ? undefined : v)))); } catch { /* keep uploads on */ }
    if (!app) return `{name:"CluubApp", settings:{}, files:${files}}`;
    const cx = { mode: 'app' };
    return `{name:${S(app.name)}, settings:{${Object.entries(app.settings).map(([k, v]) => `${S(k)}: ${this.expr(v, cx)}`).join(', ')}}, files:${files}}`;
  }

  client(d) {
    const cx = { mode: 'client' };
    const routes = d.routes.map((r) => (r.method === 'EXTERN'
      ? `${S(r.name)}: {method:"EXTERN", pkg:${S(r.pkg)}, importName:${S(r.importName)}, prop:${S(r.prop ?? null)}, returns:${r.returns ? genType(r.returns) : 'null'}, params:${this.params(r.allParams, cx)}}`
      : `${S(r.name)}: {method:${S(r.method)}, path:${S(r.pathText)}, params:${this.params(r.allParams || routeParams(r, ''), cx)}}`));
    return `clients.${d.name} = {name:${S(d.name)}, base:${d.base ? this.expr(d.base, cx) : 'null'}, headers:() => ({${d.headers.map((h) => `[${this.expr(h.name, cx)}]: ${this.expr(h.value, cx)}`).join(', ')}}), routes:{${routes.join(', ')}}};\n`;
  }

  service(d) {
    const cx = { mode: 'service', service: d.name };
    let out = `services.${d.name} = class {\n  constructor(d) { this.$d = d; }\n`;
    for (const a of d.actions) {
      const cx = { mode: 'service', service: d.name, action: a.name };
      const code = `(${a.params.map((p) => id(p.name) + (p.default ? ` = ${this.expr(p.default, cx)}` : '')).join(', ')}) {\n${this.block(a.body, cx, 2)}  }\n`;
      const names = a.params.map((p) => id(p.name)).join(', ');
      out += this.effects.neverWaits(d.name, a.name) ? `  async ${a.name}(${names}) { return this.${a.name}$now(${names}); }\n  ${a.name}$now${code}` : `  async ${a.name}${code}`;
    }
    (d.schedules || []).forEach((sc, i) => { if (sc.body) out += `  async __every${i}() {\n${this.block(sc.body, cx, 2)}  }\n`; });
    out += `};\nservices.${d.name}.uses = ${S(d.uses.map((u) => u.name))};`;
    if (d.schedules?.length) out += `\nservices.${d.name}.schedules = ${S(d.schedules.map((sc, i) => ({ every: sc.when.parts.map((p) => p.text ?? '').join(''), method: sc.action || `__every${i}` })))};`;
    out += `\nservices.${d.name}.actions = ${S(Object.fromEntries(d.actions.map((a) => [a.name, a.params.map((p) => p.name)])))};\n`;
    // Actions whose answer the runtime keeps until a store they read changes (createBackend in runtime/core.js).
    // Only those that go through a whole store: looking up one item is as quick as copying a kept one.
    const kept = this.autoCache ? d.actions.map((a) => [a.name, this.effects.action(d.name, a.name)]).filter(([, e]) => e.reads && e.lists) : [];
    if (kept.length) out += `services.${d.name}.cached = ${S(Object.fromEntries(kept.map(([n, e]) => [n, e.reads])))};\n`;
    return out;
  }

  upgradesCode(ups) {
    const cx = { mode: 'store' };
    const step = (s) => s.op === 'rename' ? `{op: "rename", from: ${S(s.from)}, to: ${S(s.to)}}`
      : s.op === 'remove' ? `{op: "remove", field: ${S(s.field)}}`
      : s.op === 'fill' ? `{op: "fill", field: ${S(s.field)}, value: () => (${this.expr(s.value, cx)})}`
      : `{op: "change", field: ${S(s.field)}, fn: ${this.expr(s.fn, cx)}}`;
    return `[${ups.map((u) => `{version: ${u.version}, steps: [${u.steps.map(step).join(', ')}]}`).join(', ')}]`;
  }

  guard(g, cx) { return g ? `{role: ${g.role ? `() => (${this.expr(g.role, cx)})` : 'null'}}` : 'null'; }

  // A sign-in route: its body, or a service action it calls (directly or through other services),
  // signs someone in or checks a password. The server gives these routes the app's `loginLimit`.
  signsIn(body) {
    const seen = new Set();
    // svc: the service whose action is being read, so `other(x)` (an action of the same service) is followed too.
    const follow = (svc, name) => {
      const action = svc?.actions?.find((x) => x.name === name);
      const key = `${svc?.name}.${name}`;
      if (!action || seen.has(key)) return false;
      seen.add(key);
      return walk(action.body, svc);
    };
    const walk = (n, svc) => {
      if (!n || typeof n !== 'object') return false;
      if (Array.isArray(n)) return n.some((x) => walk(x, svc));
      if (n.kind === 'SignIn' || n.kind === 'SignInWith') return true;
      if (n.kind === 'Call' && n.callee?.kind === 'Name' && n.callee.name === 'checkPassword') return true;
      if (n.kind === 'Call' && n.callee?.kind === 'Name' && svc && follow(svc, n.callee.name)) return true;
      if (n.kind === 'Call' && n.callee?.kind === 'Member' && n.callee.obj?.kind === 'Name'
        && follow(this.decls.find((d) => d.kind === 'Service' && d.name === n.callee.obj.name), n.callee.prop)) return true;
      return Object.entries(n).some(([k, v]) => k !== 'ref' && k !== 'decl' && k !== 'resolved' && k !== 'owner' && walk(v, svc));
    };
    return walk(body, null);
  }

  api(d) {
    const cx = { mode: 'api' };
    const routes = d.routes.map((r) => {
      if (r.method === 'OAUTH') return `  {method:"OAUTH", name:${S(r.name)}, provider:${S(r.provider)}, path:${S(joinPath(d.baseText, r.pathText))}, params:[], guard:null, redirect:${r.redirect ? this.expr(r.redirect, cx) : '"/"'},\n   handler: async (d, {profile}) => {\n${this.block(r.body, cx, 3)}   }}`;
      const ps = r.allParams || routeParams(r, d.baseText);
      const login = this.signsIn(r.body), fx = r.method === 'GET' && !login ? this.effects.route(r) : null;
      return `  {method:${S(r.method)}, name:${S(r.name)}, path:${S(joinPath(d.baseText, r.pathText))}, params:${this.params(ps, cx)}, guard:${this.guard(r.guard, cx)},${login ? ' login:true,' : ''}${fx?.safe ? ' safe:true,' : ''}${fx?.reads && this.autoCache ? ` reads:${S(fx.reads)},` : ''}${r.cache && cacheMs(r.cache.parts?.map((p) => p.text ?? '').join('')) ? ` cache:${cacheMs(r.cache.parts.map((p) => p.text ?? '').join(''))},` : ''}\n   handler: async (d, {${ps.map((p) => p.name === id(p.name) ? p.name : `${p.name}: ${id(p.name)}`).join(', ')}}) => {\n${this.block(r.body, cx, 3)}   }}`;
    });
    return `apis.push({name:${S(d.name)}, base:${S(d.baseText)}, guard:${this.guard(d.guard, cx)}, uses:${S(d.uses.map((u) => u.name))}, routes:[\n${routes.join(',\n')}\n]});\n`;
  }

  test(d) {
    const cx = { mode: 'test' };
    return `tests.push({name:${S(d.nameText)}, file:${S(d.file)}, line:${d.line}, generated:${d.file.includes('generated')}, run: async (T) => {\n${this.block(d.body, cx, 1)}}});\n`;
  }

  // ---------- client ----------
  clientProgram(decls, app) {
    let out = header();
    out += 'const models = {};\nconst components = {};\nconst layouts = {};\nconst pages = [];\nconst apiSpec = {};\n\n';
    for (const d of decls.filter((x) => x.kind === 'Model')) out += this.model(d);
    for (const d of decls) {
      if (d.kind === 'Api') {
        const routes = d.routes.filter((r) => r.method !== 'OAUTH').map((r) => `${S(r.name)}: {method:${S(r.method)}, path:${S(joinPath(d.baseText, r.pathText))}, params:${S((r.allParams || routeParams(r, d.baseText)).map((p) => ({ name: p.name, from: p.from })))}}`);
        out += `apiSpec.${d.name} = {${routes.join(', ')}};\n`;
      }
      if (d.kind === 'Component') out += this.component(d);
      if (d.kind === 'Layout') out += `layouts.${d.name} = (slot, $) => {\n  const C = $.C;\n  return ${this.view(d.view || [], { mode: 'layout', safe: true }, 2)};\n};\n`;
      if (d.kind === 'Page') out += this.page(d);
    }
    out += `\nreturn { models, components, layouts, pages, apiSpec, app: ${this.app(app)}, themes: ${S(decls.filter((x) => x.kind === 'Theme').map((x) => x.name))} };\n`;
    return out;
  }

  // A component is a function of its properties, its content (slot) and its place on the page (k), which
  // keeps its own state between redraws.
  component(d) {
    const cx = { mode: 'component', safe: true, scope: d.css ? d.name : null };
    const acx = { mode: 'component' };
    const defaults = d.takes.filter((t) => t.default).map((t) => `if (p.${t.name} === undefined) p = {...p, ${t.name}: ${this.expr(t.default, cx)}};`).join(' ');
    let out = `components.${d.name} = (p, $, slot = [], k = ${S(d.name)}, slots = {}) => {\n  const C = $.C; ${defaults}\n`;
    if (d.states.length || d.actions.length) {
      // One by one, as in a page: a state may start from an earlier one.
      const first = d.states.length > 1 ? `{ const s = {}; ${d.states.map((st) => `s.${st.name} = ${this.expr(st.init, acx)};`).join(' ')} return s; }` : `({${d.states.map((st) => `${st.name}: ${this.expr(st.init, acx)}`).join('')}})`;
      out += `  const s = $.local(k, () => ${first});\n  const a = {};\n`;
      for (const ac of d.actions) out += `  a.${ac.name} = ${this.changing([ac.params.map((x) => x.default), ac.body], `async (${ac.params.map((pa) => id(pa.name) + (pa.default ? ` = ${this.expr(pa.default, acx)}` : '')).join(', ')}) => {\n${this.steps(ac.body, acx, 2)}  }`)};\n`;
    }
    return `${out}  return ${this.view(d.view || [], cx, 2)};\n};\n`;
  }

  page(d) {
    // Large parts of a page that never change (see fixedPart) are marked in the HTML the server sends. In a build,
    // their code goes to a file of its own (P.still.js), which a browser that got them as HTML never loads.
    const first = this.siteN;
    this.parts = isStill(d, this.decls) ? null : [];
    let out = this.pageCode(d);
    if (this.parts?.length && this.parts.join('').length < 1000) { this.parts = null; this.siteN = first; out = this.pageCode(d); }
    if (this.split && this.parts?.length) this.pageParts[d.name] = `return [\n${this.parts.join(',\n')}\n];\n`;
    this.parts = null;
    return out;
  }

  pageCode(d) {
    const cx = { mode: 'page' };
    const vcx = { mode: 'page', safe: true, part: this.parts ? d.name : null };
    // A view that changes a list while it draws (`rows.sort()`) makes any other part of it look different.
    vcx.memo = !this.effects.viewChanges(d) && !this.decls.some((c) => c.kind === 'Component' && this.effects.viewChanges(c));
    const fixed = (e) => e.kind === 'List' ? e.items.map(fixed) : e.parts.map((p) => p.text).join('');
    const guard = d.guard ? S({ role: d.guard.role ? [fixed(d.guard.role)].flat() : null, redirect: d.guard.redirect ? fixed(d.guard.redirect) : null }) : 'null';
    const meta = `name:${S(d.name)}, path:${S(d.pathText)}, params:${S(pathParams(d.pathText))}, layout:${d.layout ? S(d.layout.name) : 'null'}, guard:${guard}, parent:${d.parent ? S(d.parent.name) : 'null'}${isStill(d, this.decls) ? ', still:true' : ''}`;
    let out = `pages.push({${meta},\n create($) {\n`;
    out += `  const api = $.api, params = $.params, C = $.C, __m = $.memo();\n  const s = $.state({});\n${d.states.map((st) => `  s.${st.name} = ${this.expr(st.init, cx)};\n`).join('')}  const a = {};\n`;
    for (const ac of d.actions) out += `  a.${ac.name} = ${this.changing([ac.params.map((x) => x.default), ac.body], `async (${ac.params.map((p) => id(p.name) + (p.default ? ` = ${this.expr(p.default, cx)}` : '')).join(', ')}) => {\n${this.steps(ac.body, cx, 2)}  }`)};\n`;
    const changed = (d.onChange || []).map((w) => `${S(w.channel)}: ${this.changing(w.body, `async () => {\n${this.steps(w.body, cx, 4)}    }`)}`).join(', ');
    out += `  return { s, a,\n    title: () => ${d.title ? this.expr(d.title, vcx) : S(d.name)},\n    load: ${this.changing(d.onLoad, `async () => {\n${this.steps(d.onLoad || [], cx, 3)}    }`)},\n    changed: {${changed}},\n    view: (slot = []) => ${this.view(d.view || [], vcx, 3)} };\n }});\n`;
    // Code splitting (cluub build): the page's code goes to its own file; the main bundle keeps only
    // what the router needs and loads the rest on the first visit.
    if (this.split) {
      this.pageModules[d.name] = out.replace(`pages.push({${meta},\n create($) {`, 'return {\n create($) {').replace(/\}\}\);\n$/, '}};\n');
      return `pages.push({${meta}, lazy: ${S(d.name)}${this.parts?.length ? `, apart: ${this.parts.length}` : ''}});\n`;
    }
    return out;
  }

  // Code that may change a list or an object in place. Lists drawn before are drawn again while it runs and after.
  // The steps of page code that starts by itself or from an event. With a `go to` in them they keep their run: after the
  // visitor left the page, only the one that went somewhere itself may go on to another page.
  steps(body, cx, ind) { return has('GoTo', body) ? `${'  '.repeat(ind)}const $r = $.run;\n${this.block(body, { ...cx, run: true }, ind)}` : this.block(body, cx, ind); }
  changing(body, code) { return this.effects.changesInPlace(body) ? `$.changing(${code})` : code; }

  // ---------- views ----------
  view(nodes, cx, ind) {
    const pad = '  '.repeat(ind);
    // Each element carries its .clb line, for source maps and error locations.
    const items = nodes.filter((n) => n.kind !== 'On').map((n) => (n.file && n.line ? `/*@${String(n.file).replace(/\*\//g, '')}:${n.line}*/ ` : '') + this.vnode(n, cx, ind + 1));
    return items.length ? `[\n${items.map((i) => pad + '  ' + i).join(',\n')}\n${pad}]` : '[]';
  }

  handler(h, cx) {
    if (h.kind !== 'Name' && this.effects.changesInPlace(h)) return `$.on($.changing(async () => { ${this.expr(h, { ...cx, safe: false })}; }))`;
    if (h.kind === 'Name') return `$.on(async () => { await ${this.name(h, cx)}(); })`;
    return `$.on(async () => { ${this.expr(h, { ...cx, safe: false })}; })`;
  }

  vnode(n, cx, ind) {
    if (cx.part) {
      if (n.kind !== 'El' || !fixedPart(n)) { if (n.kind !== 'El' || !BOXES.has(n.tag)) cx = { ...cx, part: null }; }
      else {
        const code = this.element(n, { ...cx, part: null }, ind);
        if (code.length < 200) return code;
        // The mark names the content too, so parts of another build of the page are never taken for these.
        const mark = `${cx.part}.${this.parts.length}.${shortHash(code)}`, marked = code.replace(/^h\(("[^"]+"), \{(\}?)/, (_, tag, end) => `h(${tag}, {"data-part": ${S(mark)}${end || ', '}`);
        this.parts.push(marked);
        return this.split ? `$.part(${this.parts.length - 1}, ${/^h\(("[^"]+")/.exec(code)[1]}, ${S(mark)})` : marked;
      }
    }
    switch (n.kind) {
      case 'Slot': return n.name ? `(slots[${S(n.name)}] || [])` : 'slot';
      case 'VFor': {
        // Each row becomes part of the place of any component (and kit element) inside, so each row keeps its
        // own state: by the item's id when it has one (store items do), so the state stays with its item when
        // the list changes, else by position.
        const depth = (cx.loops || []).length, i = `__i${depth}`, k = `__k${depth}`, v = id(n.var);
        const list = `__list(${this.expr(n.iter, cx)})`, row = this.view(n.children, { ...cx, loops: [...(cx.loops || []), k] }, ind);
        // A list that shows only page state is kept: it is drawn again when one of those states is set, and then
        // only the rows whose item changed (or all, when a state the rows themselves show was set).
        const states = cx.memo && !depth ? this.effects.shows([n]) : null;
        if (states) return `__m(${this.siteN = (this.siteN || 0) + 1}, ${S(states)}, ${S(this.effects.shows(n.children))}, () => ${list}, (${v}, ${k}) => ${row})`;
        return `${list}.map((${v}, ${i}) => ((${k}) => $.row(${k}, ${row}${hasSlot(n.children) ? ', true' : ''}))($.rowId(${v}, ${i})))`;
      }
      case 'VIf': return `((${this.expr(n.cond, cx)}) ? ${this.view(n.then, cx, ind)} : ${n.else ? this.view(n.else, cx, ind) : '[]'})`;
      case 'Comp': {
        const args = n.args.map((a) => {
          const p = n.decl?.takes.find((t) => t.name === a.name);
          if (p?.type?.name === 'action') {
            if (a.value.kind === 'Name') return `${S(a.name)}: (...x) => ${this.name(a.value, cx)}(...x)`;
            return `${S(a.name)}: ${this.changing(a.value, `async () => { ${this.expr(a.value, { ...cx, safe: false })}; }`)}`;
          }
          return `${S(a.name)}: ${this.expr(a.value, cx)}`;
        });
        const site = `${this.siteN = (this.siteN || 0) + 1}`;
        const key = `${cx.mode === 'component' ? 'k + "/"' : '""'} + ${S(`${n.name}#${site}`)}${(cx.loops || []).map((i) => ` + "." + ${i}`).join('')}`;
        const main = (n.children || []).filter((c) => !(c.kind === 'Slot' && c.children));
        const named = (n.children || []).filter((c) => c.kind === 'Slot' && c.children && c.name);
        const kids = main.length ? this.view(main, cx, ind) : '[]';
        const slotsArg = named.length ? `, {${named.map((c) => `${S(c.name)}: ${this.view(c.children, cx, ind)}`).join(', ')}}` : '';
        return `C.${n.name}({${args.join(', ')}}, $, ${kids}, ${key}${slotsArg})`;
      }
      case 'El': return this.element(n, cx, ind);
    }
    throw new Error(`codegen: unknown view node ${n.kind}`);
  }

  // UI kit elements (table, modal, tabs, ...): drawn by the runtime ($.kit), with their own state per place.
  kit(n, cx, ind) {
    const prop = (name) => n.props.find((p) => p.name === name);
    const opts = [];
    for (const k of ['label', 'columns', 'series', 'pageSize', 'search', 'min', 'max', 'type', 'placeholder', 'options']) {
      const p = prop(k);
      if (!p) continue;
      // `fields draft, type Order` passes the model itself.
      if (n.tag === 'fields' && k === 'type' && p.value.kind === 'Name') opts.push(`type: models.${p.value.name}`);
      else opts.push(`${k}: ${this.expr(p.value, cx)}`);
    }
    const cls = prop('class'); if (cls) opts.push(`class: ${this.expr(cls.value, cx)}`);
    const site = `${this.siteN = (this.siteN || 0) + 1}`;
    opts.push(`key: ${cx.mode === 'component' ? 'k + "/"' : '""'} + ${S(`${n.tag}#${site}`)}${(cx.loops || []).map((i) => ` + "." + ${i}`).join('')}`);
    let root = n.arg; while (root && (root.kind === 'Member' || root.kind === 'Index')) root = root.obj;
    const bound = root?.kind === 'Name' && root.ref?.kind === 'state';
    if (bound) {
      opts.push(`set: ($v) => { ${this.target(n.arg, cx)} = $v; $.touch(); }`);
      if (n.tag === 'fields') opts.push(`get: () => ${this.expr(n.arg, cx)}`);
      opts.push(`name: ${S(n.arg.kind === 'Member' ? n.arg.prop : n.arg.name)}`);
    }
    const kids = n.children.filter((c) => c.kind !== 'On');
    const children = kids.length ? this.view(kids, cx, ind) : '[]';
    const arg = n.arg ? this.expr(n.arg, cx) : 'null';
    return `$.kit.${n.tag}(${arg}, {${opts.join(', ')}}, ${children})`;
  }

  element(n, cx, ind) {
    if (n.tag === 'aikey') return '$.aiKeyForm()';
    if (['table', 'chart', 'date', 'autocomplete', 'combobox', 'field', 'fields', 'modal', 'drawer', 'tabs', 'tab', 'menu'].includes(n.tag)) return this.kit(n, cx, ind);
    const P = {};
    const prop = (name) => n.props.find((p) => p.name === name);
    const classes = [];
    const style = prop('style'); if (style) classes.push(this.expr(style.value, cx));
    const cls = prop('class'); if (cls) classes.push(this.expr(cls.value, cx));
    const events = n.props.filter((p) => p.name === 'on').map((p) => [p.event, this.handler(p.value, cx)]);
    for (const c of n.children.filter((c) => c.kind === 'On')) {
      events.push([c.event, c.body ? `$.on(${this.changing(c.body, `async () => {\n${this.steps(c.body, { ...cx, safe: false }, ind + 2)}${'  '.repeat(ind + 1)}}`)})` : this.handler(c.handler, cx)]);
    }
    for (const k of ['placeholder', 'alt', 'type']) { const p = prop(k); if (p) P[k] = this.expr(p.value, cx); }
    const lbl = prop('label');
    if (lbl) P['"aria-label"'] = this.expr(lbl.value, cx);
    else if (['input', 'select'].includes(n.tag) && P.placeholder) P['"aria-label"'] = P.placeholder;
    if (n.tag === 'spinner') { P.role = '"status"'; P['"aria-label"'] = P['"aria-label"'] || '"Loading"'; }
    if (cx.scope) P['"data-c"'] = S(cx.scope);
    const dis = prop('disabled'); if (dis) P.disabled = `!!(${this.expr(dis.value, cx)})`;
    const arg = n.arg ? this.expr(n.arg, cx) : null;
    const kids = () => this.view(n.children, cx, ind);
    const withKids = (first) => {
      const k = kids();
      return first ? (k === '[]' ? `[${first}]` : `[${first}, ...${k}]`) : k;
    };
    let tag = n.tag;
    const simple = { heading: 'h1', subheading: 'h2', text: 'p', label: 'label', item: 'li', badge: 'span', row: 'div', column: 'div', card: 'div', box: 'div', grid: 'div', list: 'ul', divider: 'hr', spinner: 'div' };
    const autoClass = { badge: 'badge', row: 'row', column: 'col', card: 'card', grid: 'grid', spinner: 'spinner' };
    if (autoClass[tag]) classes.unshift(S(autoClass[tag]));
    let children = arg ? withKids(`__t(${arg})`) : kids();

    for (const [ev, code] of events) {
      if (ev === 'enter') P.onkeydown = `$.key("Enter", ${code})`;
      else if (ev === 'submit') P.onsubmit = `$.submit(${code})`;
      else P[EVENT_MAP[ev] || 'on' + ev] = code;
    }

    if (tag === 'button') { P.type = P.type || '"button"'; }
    if (tag === 'input' || tag === 'checkbox' || tag === 'select') {
      let root = n.arg; while (root && (root.kind === 'Member' || root.kind === 'Index')) root = root.obj;
      const bindable = root?.kind === 'Name' && (root.ref?.kind === 'state' || (root.ref?.kind === 'local' && cx.mode === 'page'));
      const target = n.arg && bindable ? this.target(n.arg, cx) : null;
      // Setting a whole page state redraws by itself; a field of it is a change in place.
      const touch = n.arg?.kind === 'Name' && root.ref?.kind === 'state' ? '' : ' $.touch();';
      children = '[]';
      if (tag === 'checkbox') {
        P.type = '"checkbox"';
        P.checked = `!!(${arg})`;
        const user = P.onchange;
        P.onchange = target ? `$.on(async ($e) => { ${target} = $e.target.checked;${touch}${user ? ` await (${user})($e);` : ''} })` : user;
        tag = 'input';
      } else if (tag === 'select') {
        const opts = prop('options');
        P.value = `__v(${arg})`;
        const user = P.onchange;
        P.onchange = `$.on(async ($e) => { ${target ? `${target} = $e.target.value;${touch}` : ''}${user ? ` await (${user})($e);` : ''} })`;
        children = `__list(${opts ? this.expr(opts.value, cx) : '[]'}).map((o) => h("option", {value: __v(o)}, [__t(o)]))`;
      } else {
        const isNum = P.type === '"number"';
        P.value = `__v(${arg})`;
        const user = P.oninput;
        if (target) P.oninput = `($e) => { ${target} = ${isNum ? "($e.target.value === '' ? null : Number($e.target.value))" : '$e.target.value'};${touch}${user ? ` (${user})($e);` : ''} }`;
        if (prop('multiline')) tag = 'textarea';
      }
    } else if (tag === 'link') {
      const to = prop('to');
      P.href = to ? this.expr(to.value, cx) : '"#"';
      P.onclick = `$.link(${P.href}${P.onclick ? `, ${P.onclick}` : ''})`; // its own `on click` runs too, before the visit
      tag = 'a';
    } else if (tag === 'image') {
      P.src = arg; children = '[]'; tag = 'img';
    } else if (tag === 'upload') {
      // The file goes to /_cluub/upload as soon as it is chosen; the state then holds the stored file.
      let root = n.arg; while (root && (root.kind === 'Member' || root.kind === 'Index')) root = root.obj;
      const target = root?.kind === 'Name' && root.ref?.kind === 'state' ? this.target(n.arg, cx) : null;
      const accept = prop('accept');
      P.type = '"file"';
      if (accept) P.accept = this.expr(accept.value, cx);
      if (!P['"aria-label"']) P['"aria-label"'] = P.placeholder || '"Choose a file"';
      const user = P.onchange;
      P.onchange = `$.on(async ($e) => { const $f = $e.target.files?.[0]; if (!$f) return; ${target ? `${target} = await $.upload($f); $.touch();` : 'await $.upload($f);'}${user ? ` await (${user})($e);` : ''} })`;
      children = '[]'; tag = 'input';
    } else if (tag === 'form') {
      if (!P.onsubmit) P.onsubmit = '$.submit(null)';
    } else tag = simple[tag] || tag;

    if (classes.length) P.class = classes.length === 1 ? classes[0] : `[${classes.join(', ')}].filter(Boolean).join(" ")`;
    const props = Object.entries(P).map(([k, v]) => `${k}: ${v}`).join(', ');
    return `h(${S(tag)}, {${props}}, ${children})`;
  }
}

// A `slot` inside a list puts the same drawn elements into every row.
const hasSlot = (nodes) => (nodes || []).some((n) => n.kind === 'Slot' || hasSlot(n.children) || hasSlot(n.then) || hasSlot(n.else));

function joinPath(base, path) {
  const j = (base.replace(/\/$/, '') + '/' + path.replace(/^\//, '')).replace(/\/$/, '');
  return j || '/';
}

function header() {
  return '"use strict";\nconst { h, B, __t, __v, __eq, __has, __oneOf, __empty, __count, __first, __last, __list, __sortBy, __take, __skip, __reversed } = R;\n';
}

// The server build's npm imports as a real ES module (dist/npm.mjs). The server program
// reaches them through R.npm["package"]; an app without npm imports gets "".
export function npmModule(decls) {
  const pkgs = [...new Set(decls.filter((d) => d.kind === 'Client').flatMap((d) => (d.imports || []).map((i) => i.pkg)))].sort();
  if (!pkgs.length) return '';
  return `// Generated by Cluub: the npm packages imported by clients.\n${pkgs.map((p, i) => `import * as m${i} from ${S(p)};`).join('\n')}\nexport default { ${pkgs.map((p, i) => `${S(p)}: m${i}`).join(', ')} };\n`;
}

// theme declarations as CSS: [data-theme="Brand"] { --primary: ... }
// Each component's `css` block, scoped to its own elements.
export function componentsCss(decls) {
  return decls.filter((d) => d.kind === 'Component' && d.css?.value.kind === 'Str').map((d) => {
    try { return `/* ${d.name} */\n${scopeCss(d.name, d.css.value.parts.map((p) => p.text ?? '').join(''))}`; } catch { return ''; }
  }).join('');
}

export function themesCss(decls) {
  const vars = { background: '--bg', surface: '--surface', text: '--text', muted: '--muted', border: '--border', controlBorder: '--control-border',
    primary: '--primary', primaryText: '--primary-text', danger: '--danger', success: '--success', radius: '--radius', gap: '--gap', font: '--font', mode: 'color-scheme' };
  return decls.filter((d) => d.kind === 'Theme').map((d) => {
    const lines = d.tokens.filter((t) => vars[t.key] && t.value.kind === 'Str').map((t) => `  ${vars[t.key]}: ${t.value.parts.map((p) => p.text ?? '').join('').replace(/[;{}<>]/g, '')};`);
    return `:root[data-theme="${d.name}"] {\n${lines.join('\n')}\n}\n`;
  }).join('');
}

// Whether some of these steps, or the steps inside them, are of this kind.
const has = (kind, steps) => (steps || []).some((s) => s.kind === kind || has(kind, s.then) || has(kind, s.else) || has(kind, s.body) || has(kind, s.handler));
const endless = (loop) => loop.cond.kind === 'Bool' && loop.cond.value && !has('Return', loop.body);

export function generate(decls, app, opts = {}) {
  const g = new Gen(decls); g.limitLoops = !!opts.limitLoops;
  const out = { server: g.server(decls, app), client: g.clientProgram(decls, app), npm: npmModule(decls), themes: themesCss(decls) + componentsCss(decls) };
  // The same client with each page in its own module, for production builds.
  const split = new Gen(decls); split.limitLoops = g.limitLoops; split.split = true; split.pageModules = {}; split.pageParts = {};
  out.clientShell = split.clientProgram(decls, app);
  out.pageModules = Object.fromEntries(Object.entries(split.pageModules).map(([n, code]) => [n, `${header()}const models = shared.models;\n${code}`]));
  out.pageParts = Object.fromEntries(Object.entries(split.pageParts).map(([n, code]) => [n, `${header()}${code}`]));
  return out;
}

// Whether an element and all in it always look the same and do nothing: fixed values, no events, no inputs, and no
// links (a click on one is handled by the page).
// Only boxes and lists may hold other elements: a browser moves, for example, a card inside a `text` out of it.
const BOXES = new Set(['card', 'box', 'row', 'column', 'grid']);
function shortHash(text) { let n = 5381; for (let i = 0; i < text.length; i++) n = (Math.imul(n, 33) ^ text.charCodeAt(i)) >>> 0; return n.toString(36); }
function fixedPart(n) {
  const kids = n.children || [], inside = (tag, own) => (BOXES.has(tag) ? !['item'].includes(own) : tag === 'list' ? own === 'item' : tag === 'item' && own !== 'item');
  if (!kids.every((c) => inside(n.tag, c.tag))) return false;
  const fixed = (e) => !e || ['Num', 'Bool', 'Nothing'].includes(e.kind) || (e.kind === 'Str' && e.parts.every((p) => p.text !== undefined));
  return n.kind === 'El' && n.tag !== 'link' && !REDRAWN.has(n.tag) && fixed(n.arg) && n.props.every((p) => p.name !== 'on' && fixed(p.value)) && kids.every(fixedPart);
}
// Whether a page needs no script in the browser: it, its outer pages, its layout and its components have no
// state, actions or loading, and its view has no event, input or UI kit element. Such a page ships as plain HTML.
function isStill(page, decls) {
  // `layout Main` and `inside Settings` only name their declaration; one that can't be found counts as busy.
  const named = (kind, ref) => decls.find((d) => d.kind === kind && d.name === ref.name);
  const seen = new Set();
  const quiet = (d) => {
    if (!d) return false;
    if (seen.has(d)) return true;
    seen.add(d);
    return !d.states?.length && !d.actions?.length && !d.onLoad?.length && !d.onChange?.length && !readsBrowser(d.title) && !readsBrowser((d.takes || []).map((t) => t.default)) && (d.view || []).every(node);
  };
  const node = (n) => {
    if (n.kind === 'On' || (n.kind === 'El' && (REDRAWN.has(n.tag) || n.props.some((p) => p.name === 'on')))) return false;
    if (n.kind === 'Comp' && (!quiet(n.decl) || n.args.some((a) => n.decl.takes.find((t) => t.name === a.name)?.type?.name === 'action'))) return false;
    if ([n.arg, n.cond, n.iter, ...(n.props || []).map((p) => p.value), ...(n.args || []).map((a) => a.value)].some(readsBrowser)) return false;
    return [...(n.children || []), ...(n.then || []), ...(n.else || [])].every(node);
  };
  for (let p = page; ; p = named('Page', p.parent)) {
    if (!quiet(p) || (p.layout && !quiet(named('Layout', p.layout)))) return false;
    if (!p.parent) return true;
  }
}
// hasAiKey() looks at what this browser saved, so only the browser knows the answer.
function readsBrowser(e) {
  if (!e || typeof e !== 'object') return false;
  if (Array.isArray(e)) return e.some(readsBrowser);
  if (e.kind === 'Name' && e.name === 'hasAiKey') return true;
  return Object.entries(e).some(([k, v]) => k !== 'ref' && k !== 'decl' && k !== 'resolved' && readsBrowser(v));
}
