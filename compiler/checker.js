// Checker: resolves every name, enforces the layer architecture and naming rules,
// and produces suggestions (SOLID lints). It annotates the AST for code generation:
//   Name.ref      -> what the name refers to
//   Call.resolved -> parameter order, so named arguments become positional
import { suggest } from './diagnostics.js';
import { scopeCss } from './css.js';
import { checkTypes } from './types.js';

export const BUILTIN_TYPES = ['text', 'number', 'bool', 'email', 'date', 'id', 'any', 'list', 'action', 'url', 'file'];
export const STORE_METHODS = {
  __proto__: null,
  all: [], find: ['id'], get: ['id'], add: ['item'], update: ['id', 'changes'], remove: ['id'],
  where: ['test'], count: [], clear: [],
  // all named and optional: Orders.list(where: o => ..., sortBy: o => o.total, descending: yes, skip: 20, take: 10)
  list: ['where?', 'sortBy?', 'descending?', 'skip?', 'take?'],
};
export const BUILTINS = {
  __proto__: null,
  now: { fn: true }, today: { fn: true }, round: { fn: true }, text: { fn: true }, number: { fn: true },
  uuid: { fn: true }, json: { fn: true }, random: { fn: true }, sleep: { fn: true }, hasAiKey: { fn: true },
  hashPassword: { fn: true, backend: true }, checkPassword: { fn: true, backend: true }, user: { backend: true },
  makeToken: { fn: true, backend: true }, checkToken: { fn: true, backend: true }, tokenId: { fn: true, backend: true }, appUrl: { backend: true },
  query: { page: true }, currentTheme: {}, env: { backend: true }, screen: { test: true }, sentEmails: { test: true }, sampleFile: { fn: true, test: true }, app: {},
};
// What the built-in functions take, by their documented names.
const BUILTIN_PARAMS = { now: [], today: [], uuid: [], hasAiKey: [], round: ['x', 'digits'], text: ['x'], number: ['x'], json: ['x'], random: ['min', 'max'], sleep: ['ms'],
  hashPassword: ['p'], checkPassword: ['p', 'hash'], makeToken: ['purpose', 'id', 'minutes', 'bind'], checkToken: ['token', 'purpose', 'bind'], tokenId: ['token'], sampleFile: ['name', 'text'] };
// Which layer may depend on which (Dependency Inversion: the arrows point inward).
export const LAYERS = {
  Service: ['Store', 'Client', 'Service'],
  Api: ['Service'],
  Page: ['Api'],
  Component: [], Layout: [],
};
const STORE_OPS = ['read', 'add', 'update', 'remove'];
const LAYER_WORD = { Store: 'data', Client: 'network', Service: 'service', Api: 'backend', Page: 'UI', Component: 'UI', Layout: 'UI', Model: 'model' };
const an = (w) => (/^[aeiou]/i.test(w) && !/^(ui|u[bcdfgklmnprstv][aeiou])/i.test(w) ? `an ${w}` : `a ${w}`); // "a UI page", "an api"
// Design tokens and the CSS variables they set.
export const THEME_TOKENS = { __proto__: null, background: '--bg', surface: '--surface', text: '--text', muted: '--muted', border: '--border', controlBorder: '--control-border',
  primary: '--primary', primaryText: '--primary-text', danger: '--danger', success: '--success', radius: '--radius', gap: '--gap', font: '--font', mode: 'color-scheme' };
export const CHART_TYPES = ['bar', 'hbar', 'line', 'area', 'pie', 'donut'];
export const OAUTH_PROVIDERS = ['google', 'github', 'microsoft', 'okta', 'saml'];
export const INDEXABLE = ['text', 'id', 'email', 'url', 'date', 'number', 'bool'];
export const APP_SETTINGS = ['about', 'port', 'ai', 'aiModel', 'aiKeys', 'lang', 'rateLimit', 'aiLimit', 'aiBudget', 'maxUpload', 'theme', 'loginLimit', 'timeout', 'cors', 'files', 'aiCache', 'aiFast', 'autoIndexes', 'autoCache', 'serverRender'];
// `every "..."` schedules (UTC) and `cache "..."` times. The runtime reads the same forms (runtime/core.js parseSchedule).
export const SCHEDULE_RE = /^\s*(?:(\d+)\s*(seconds?|minutes?|hours?|days?)|(?:an?|one)?\s*(second|minute|hour|day)|(day|sunday|monday|tuesday|wednesday|thursday|friday|saturday) at ([01]?\d|2[0-3]):([0-5]\d))\s*$/i;
export function cacheMs(text) {
  const m = /^\s*(\d+(?:\.\d+)?)\s*(seconds?|minutes?|hours?)\s*$/i.exec(String(text ?? ''));
  return m && Number(m[1]) > 0 ? Math.round(Number(m[1]) * { s: 1e3, m: 6e4, h: 36e5 }[m[2][0].toLowerCase()]) : null;
}
const fixedText = (e) => (e?.kind === 'Str' && e.parts.every((p) => p.text !== undefined) ? e.parts.map((p) => p.text).join('') : null);
export const FOLDERS = {
  App: '', Model: 'models', Store: 'data', Client: 'network', Service: 'services', Api: 'api',
  Page: 'ui/pages', Component: 'ui/components', Layout: 'ui/layouts', Theme: 'ui/themes', Test: 'tests',
};
const UI = ['Page', 'Component', 'Layout'];
const PARAM_DEFAULT = ['the default of a parameter', 'Make the parameter optional (`n: number?`) and work the value out in the body when it is empty.'];
// Built-ins the generated code awaits (codegen.js uses the same list).
export const ASYNC_BUILTINS = ['sleep', 'hashPassword', 'checkPassword', 'makeToken', 'checkToken', 'sampleFile'];
const SECRET = /(sk-ant-[A-Za-z0-9_-]{8,}|sk-[A-Za-z0-9_-]{20,}|AIza[0-9A-Za-z_-]{20,}|ghp_[A-Za-z0-9]{20,}|xox[bp]-[A-Za-z0-9-]{10,})/;
const PASCAL = /^[A-Z][A-Za-z0-9]*$/;
const CAMEL = /^[a-z][A-Za-z0-9]*$/;

export const tooMany = (label, n) => (n ? `${label} takes ${n} value${n === 1 ? '' : 's'} but got more.` : `${label} takes no values.`);

export function pathParams(text) { return [...(text || '').matchAll(/\{([A-Za-z_][A-Za-z0-9_]*)\}/g)].map((m) => m[1]); }

// Full parameter list of a route: path params first, then `with` params.
export function routeParams(route, base = '') {
  const names = pathParams(base + route.pathText);
  const out = names.map((n) => route.params.find((p) => p.name === n) || { name: n, type: { name: 'text' }, from: 'path' });
  out.forEach((p) => { p.from = 'path'; });
  for (const p of route.params) if (!names.includes(p.name)) { p.from = ['GET', 'DELETE'].includes(route.method) ? 'query' : 'body'; out.push(p); }
  return out;
}

export function check(programs, rep, opts = {}) {
  const decls = new Map();
  const all = programs.flatMap((p) => p.decls);
  for (const d of all) {
    if (d.kind === 'Test') continue;
    if (d.kind === 'App') { if (!PASCAL.test(d.name)) rep.error({ code: 'E102', message: `"${d.name}" should be PascalCase (start with a capital letter, no underscores).`, hint: `Rename it to "${pascal(d.name)}".`, file: d.file, line: d.line, col: d.col }); continue; }
    if (decls.has(d.name)) {
      const prev = decls.get(d.name);
      rep.error({ code: 'E101', message: `"${d.name}" is declared twice (first as a ${prev.kind.toLowerCase()} in ${prev.file}:${prev.line}).`,
        hint: 'Give each declaration a unique name.', file: d.file, line: d.line, col: d.col, length: d.name.length });
    } else decls.set(d.name, d);
    if (!PASCAL.test(d.name)) rep.error({ code: 'E102', message: `"${d.name}" should be PascalCase (start with a capital letter, no underscores).`,
      hint: `Rename it to "${pascal(d.name)}".`, file: d.file, line: d.line, col: d.col });
  }
  if (opts.enforceFolders) for (const d of all) {
    const want = FOLDERS[d.kind];
    const ok = d.kind === 'App' ? !d.file.includes('/') : d.file.startsWith(want + '/');
    if (!ok) rep.error({ code: 'E301', message: `${an(d.kind.toLowerCase())[0].toUpperCase()}${an(d.kind.toLowerCase()).slice(1)} belongs in the "${want || 'project root (app.clb)'}" folder, but "${d.kind === 'Test' ? d.title : d.name}" is in ${d.file}.`,
      hint: `Move it to ${want ? want + '/' : ''}${d.kind === 'App' ? 'app.clb' : (kebab((d.kind === 'Test' ? d.title : d.name) || '') || 'my') + (d.kind === 'Test' ? '.test' : '') + '.clb'}. Every Cluub project has the same layout so anyone can find anything.`,
      file: d.file, line: d.line, col: d.col });
  }

  const C = new Checker(decls, rep, opts);
  for (const d of all) C.decl(d);
  for (const s of C.pendingOAuth || []) if (!C.oauthProviders?.has(s.provider))
    C.err('E125', `No api has an \`oauth ${s.provider}\` route to sign in with.`, `Add one, e.g. \`oauth ${s.provider} at "/${s.provider}"\` in your auth api.`, s.providerAt, s.provider.length);
  C.cycles();
  checkTypes(decls, rep, all);
  return { decls };
}

function kebab(s) { return String(s).replace(/([a-z0-9])([A-Z])/g, '$1-$2').replace(/[^A-Za-z0-9]+/g, '-').replace(/^-|-$/g, '').toLowerCase(); }
function pascal(s) { return s.replace(/(^|_)([a-z])/g, (_, __, c) => c.toUpperCase()).replace(/_/g, ''); }
function camel(s) { const p = pascal(s); return p[0].toLowerCase() + p.slice(1); }

class Checker {
  constructor(decls, rep, opts) { this.decls = decls; this.rep = rep; this.opts = opts; }

  err(code, message, hint, at, length) { this.rep.error({ code, message, hint, file: at.file || this.file, line: at.line, col: at.col, length }); }
  warn(code, message, hint, at, length) { this.rep.warn({ code, message, hint, file: at.file || this.file, line: at.line, col: at.col, length }); }
  info(code, message, hint, at) { this.rep.hint({ code, message, hint, file: at.file || this.file, line: at.line, col: at.col }); }

  camelName(name, what, at) {
    // Fields, actions and routes become members of a JavaScript class, where these names mean something else.
    if (['field', 'action', 'route'].includes(what) && (name === 'constructor' || (what === 'field' && name === 'toJSON'))) this.err('E103', `"${name}" can't be the name of ${an(what)}.`, 'JavaScript keeps this name for itself. Pick another one.', at, name.length);
    if (!CAMEL.test(name)) this.err('E103', `The ${what} "${name}" should be camelCase (start lowercase, no underscores).`, `Rename it to "${camel(name)}".`, at, name.length);
  }

  // Two parameters with one name: the second would hide the first.
  twiceNamed(params, what, at) {
    const seen = new Set();
    for (const p of params) {
      const name = p.name ?? p;
      if (seen.has(name)) this.err('E115', `There are two ${what} called "${name}".`, 'Give each its own name.', p.name ? p : at, name.length);
      seen.add(name);
    }
  }

  // `ask ai ... with tools Service.action, ...`: each tool is an action of a service this declaration uses.
  aiTools(e, ctx) {
    if (e.oneOf) this.err('E119', '`as one of` cannot be combined with `with tools`.', 'Ask for a model with `-> Model`, or plain text, when the AI uses tools.', e);
    const seen = new Set();
    for (const t of e.tools) {
      const d = this.decls.get(t.dep);
      if (!d || d.kind !== 'Service') {
        const s = suggest(t.dep, [...ctx.deps].filter((n) => this.decls.get(n)?.kind === 'Service'));
        this.err('E122', `AI tools must be service actions, but "${t.dep}" is ${d ? `a ${d.kind.toLowerCase()}` : 'not declared'}.`, s ? `Did you mean "${s}"?` : 'Put the work in a service action and list it as `with tools MyService.action`.', t, t.dep.length);
        continue;
      }
      if (!ctx.deps.has(t.dep)) { this.err('E106', `${ctx.owner.name} uses ${t.dep} as an AI tool but doesn't declare it.`, `Add \`uses ${t.dep}\` at the top of ${ctx.owner.name}.`, t, t.dep.length); continue; }
      ctx.used.add(t.dep);
      const a = d.actions.find((x) => x.name === t.action);
      if (!a) { const s = suggest(t.action, d.actions.map((x) => x.name)); this.err('E107', `${d.name} has no action "${t.action}".`, s ? `Did you mean "${s}"?` : `Available: ${d.actions.map((x) => x.name).join(', ') || 'none yet'}.`, t, t.dep.length + t.action.length + 1); continue; }
      if (seen.has(`${t.dep}.${t.action}`)) this.err('E101', `${t.dep}.${t.action} is listed twice as a tool.`, undefined, t);
      seen.add(`${t.dep}.${t.action}`);
      t.decl = a;
    }
  }

  // `ask ai ... -> Model` and `-> list of Model` must name a model, so the reply can be validated.
  aiResultType(ty) {
    const inner = ty.name === 'list' ? ty.of : ty;
    const d = inner && this.decls.get(inner.name);
    if (d?.kind === 'Model') return;
    const name = inner?.name ?? ty.name;
    const models = [...this.decls.values()].filter((x) => x.kind === 'Model').map((x) => x.name);
    const s = suggest(name, models);
    const builtin = BUILTIN_TYPES.includes(name);
    this.err('E118', builtin ? `\`-> ${name}\` needs a model, but "${name}" is a built-in type.` : `\`-> ${name}\`: "${name}" is not a model.`,
      builtin ? 'Typed AI returns a model. Declare `model Answer` with the fields you want, or use `as ' + name + '` for a plain value.'
        : s ? `Did you mean "${s}"?` : `Declare it with \`model ${name}\`${models.length ? `, or use one of: ${models.join(', ')}` : ''}.`, inner || ty, name.length);
  }

  checkType(ty) {
    if (!ty) return;
    if (!BUILTIN_TYPES.includes(ty.name) && !(this.decls.get(ty.name)?.kind === 'Model')) {
      const s = suggest(ty.name, [...BUILTIN_TYPES, ...[...this.decls.values()].filter((d) => d.kind === 'Model').map((d) => d.name)]);
      this.err('E105', `Unknown type "${ty.name}".`, s ? `Did you mean "${s}"?` : `Types are: ${BUILTIN_TYPES.join(', ')} or a model name.`, ty, ty.name.length);
    }
    if (ty.of) this.checkType(ty.of);
  }

  decl(d) {
    this.file = d.file;
    const fn = this[`d${d.kind}`];
    if (fn) fn.call(this, d);
    if (['Service', 'Api', 'Page'].includes(d.kind) && !d.about)
      this.info('W104', `Add an \`about\` line describing what ${d.name} does.`, 'It powers `cluub explain` for product owners, BAs and QAs.', d);
  }

  usesCheck(d) {
    const allowed = LAYERS[d.kind];
    const seen = new Set();
    for (const u of d.uses) {
      if (seen.has(u.name)) this.warn('W101', `"${u.name}" is listed twice in \`uses\`.`, 'Remove the duplicate.', u);
      seen.add(u.name);
      const target = this.decls.get(u.name);
      if (!target) {
        const s = suggest(u.name, [...this.decls.keys()]);
        this.err('E104', `Unknown dependency "${u.name}".`, s ? `Did you mean "${s}"?` : 'Declare it first, or check the spelling.', u, u.name.length);
      } else if (!allowed.includes(target.kind)) {
        this.err('E201', layerMessage(d, target), layerHint(d, target), u, u.name.length);
      }
    }
  }

  dModel(d) {
    const names = new Set();
    for (const f of d.fields) {
      this.camelName(f.name, 'field', f);
      if (names.has(f.name)) this.err('E115', `Field "${f.name}" appears twice.`, undefined, f);
      names.add(f.name);
      this.checkType(f.type);
      if (f.default) this.fixed(f.default, this.ctx(d, 'Model'), [], 'the default of a field', 'Work the value out in a service, then pass it when you make the model.');
      for (const c of f.constraints) for (const e of [c.value, c.message]) if (e) {
        this.fixed(e, this.ctx(d, 'Model'), [], 'the rule of a field', 'Use a fixed value, or check it in a service with `require`.');
        this.sameEverywhere(e);
      }
    }
  }

  // The rules of a field are worked out once, on the server and in the browser: a secret or the visitor can't be in them.
  sameEverywhere(e) {
    if (!e || typeof e !== 'object') return;
    if (Array.isArray(e)) { e.forEach((x) => this.sameEverywhere(x)); return; }
    if (e.kind === 'Name' && e.ref?.kind === 'builtin' && (BUILTINS[e.name].backend || e.name === 'currentTheme')) this.err('E141', `\`${e.name}\` can't be used in the rule of a field.`, 'Use a fixed value, or check it in a service with `require`.', e, e.name.length);
    for (const [k, v] of Object.entries(e)) if (k !== 'ref' && k !== 'decl' && k !== 'resolved') this.sameEverywhere(v);
  }

  dStore(d) {
    const m = this.decls.get(d.holds);
    if (!m || m.kind !== 'Model') this.err('E105', `Store ${d.name} holds "${d.holds}", which is not a model.`,
      suggest(d.holds, [...this.decls.values()].filter((x) => x.kind === 'Model').map((x) => x.name)) ? `Did you mean "${suggest(d.holds, [...this.decls.values()].filter((x) => x.kind === 'Model').map((x) => x.name))}"?` : 'Declare the model first: `model Name`.', d.holdsAt);
    if (d.savedIn) this.fixed(d.savedIn, this.ctx(d, 'Store'));
    for (const item of d.seed || []) {
      this.fixed(item, this.ctx(d, 'Store'), [], 'a seed line', 'Add the item with a service action instead.');
      if (!(item.kind === 'Call' && item.isModel && item.callee.name === d.holds) && item.kind !== 'Object')
        this.err('E127', `Each seed line is one ${d.holds}, like \`${d.holds}(name: "Free")\`.`, undefined, item);
    }
    if (m?.kind === 'Model') for (const f of [...(d.indexes || []).flat(), ...(d.unique || [])]) {
      const field = f.name === 'id' ? { type: { name: 'id' } } : m.fields.find((x) => x.name === f.name);
      if (!field) { const s = suggest(f.name, m.fields.map((x) => x.name)); this.err('E109', `${m.name} has no field "${f.name}".`, s ? `Did you mean "${s}"?` : `Fields: ${m.fields.map((x) => x.name).join(', ')}.`, f, f.name.length); }
      else if (!INDEXABLE.includes(field.type?.name)) this.err('E126', `"${f.name}" is a ${field.type?.name || 'value'}, which can't be indexed.`, 'Index text, number, bool, email, url, date or id fields.', f, f.name.length);
    }
    if (d.upgrades?.length) this.upgrades(d, m?.kind === 'Model' ? m : null);
    if (d.allow?.length) this.permissions(d, m?.kind === 'Model' ? m : null);
    if (['postgres', 'mysql', 'mongo'].includes(d.engine) && d.savedIn?.kind === 'Str') {
      const text = d.savedIn.parts.map((p) => p.text ?? '').join('');
      const label = { postgres: 'PostgreSQL', mysql: 'MySQL', mongo: 'MongoDB' }[d.engine];
      if (/:\/\/[^/@\s]*:[^/@\s]+@/.test(text)) this.err('E401', `This ${label} address has a password written directly in the code.`, `Put the address in .env as DATABASE_URL and write \`saved in ${d.engine} env.DATABASE_URL\`.`, d.savedIn);
    }
  }

  // `allow read, update when item.ownerId is user.id`: known operations, each once; the condition may use
  // the item's fields (nested model fields too) and the signed-in user's id and role.
  permissions(d, m) {
    const seen = new Set();
    for (const rule of d.allow) {
      for (const op of rule.ops) {
        if (!STORE_OPS.includes(op.name)) { const s = suggest(op.name, STORE_OPS); this.err('E131', `\`${op.name}\` is not something a store allows.`, s ? `Did you mean \`${s}\`?` : `Write one or more of ${STORE_OPS.join(', ')}, like \`allow read, update when ...\`.`, op, op.name.length); }
        else if (seen.has(op.name)) this.err('E131', `\`${op.name}\` is already allowed in ${d.name}.`, 'Join the conditions into one line with `or`, like `allow read when a or b`.', op, op.name.length);
        seen.add(op.name);
      }
      if (!rule.cond) continue;
      // Inside a quick function (`item.members.where(x => x is user.email)`) too, unless its parameter
      // takes the name `user` or `item`.
      const walk = (e, shadow = new Set()) => {
        if (!e || typeof e !== 'object') return;
        if (Array.isArray(e)) { e.forEach((x) => walk(x, shadow)); return; }
        if (e.kind === 'Lambda') { walk(e.body, new Set([...shadow, ...e.params])); return; }
        if (e.kind === 'Member' && this.permissionMember(e, m, shadow)) return;
        for (const [k, v] of Object.entries(e)) if (k !== 'ref' && k !== 'decl' && k !== 'resolved') walk(v, shadow);
      };
      walk(rule.cond);
      // A function is a value of its own, and any value but false, 0 and nothing counts as true: everyone would be allowed.
      const fnIn = (e) => (!e ? null : e.kind === 'Lambda' ? e : ['Binary', 'Unary', 'Ternary', 'IfElse'].includes(e.kind) ? [e.left, e.right, e.expr, e.then, e.else].map(fnIn).find(Boolean) || null : null);
      const fn = fnIn(rule.cond);
      if (fn) this.err('E131', 'A permission is a condition, not a function: this one would allow everyone.', 'The item is called `item`: write `allow read when item.ownerId is user.id`.', fn);
      this.fixed(rule.cond, this.ctx(d, 'Store'), [new Map([['item', { kind: 'local' }]])], 'a store permission', 'Keep what you need on the item, and compare it with `user.id` or `user.role`.');
    }
  }

  // Checks `item.a.b` against the model and `user.x` against id / role. True when the chain was handled.
  permissionMember(e, m, shadow = new Set()) {
    const chain = [];
    let x = e;
    while (x.kind === 'Member') { chain.unshift(x); x = x.obj; }
    if (x.kind !== 'Name') return false;
    if (shadow.has(x.name)) return false;
    if (x.name === 'user') {
      const p = chain[0];
      if (!['id', 'role'].includes(p.prop)) this.err('E131', `A permission can use \`user.id\` and \`user.role\`, not \`user.${p.prop}\`.`, 'Store what you need on the item (like `ownerId`) and compare it with `user.id`.', p);
      return true;
    }
    if (x.name !== 'item' || !m) return false;
    let model = m;
    for (const p of chain) {
      if (!model) break;
      const field = p.prop === 'id' ? { type: { name: 'id' } } : model.fields.find((f) => f.name === p.prop);
      if (!field) { const names = ['id', ...model.fields.map((f) => f.name)], s = suggest(p.prop, names); this.err('E109', `${model.name} has no field "${p.prop}".`, s ? `Did you mean "${s}"?` : `Fields: ${names.join(', ')}.`, p); return true; }
      const next = this.decls.get(field.type?.name);
      model = next?.kind === 'Model' ? next : null;
    }
    return true;
  }

  // `upgrade N` blocks: only for saved stores, numbered upwards, and every field they write is in the model.
  upgrades(d, m) {
    if (!d.savedIn) this.err('E124', `Store ${d.name} keeps nothing between runs, so it has nothing to upgrade.`, 'Add `saved in "storage/x.json"`, or remove the `upgrade` blocks.', d.upgrades[0]);
    let last = 0;
    const ctx = this.ctx(d, 'Store');
    const fields = m ? new Set(['id', ...m.fields.map((f) => f.name)]) : null;
    const known = (name, at) => {
      if (!fields || fields.has(name)) return;
      const s = suggest(name, [...fields]);
      this.err('E109', `${m.name} has no field "${name}".`, s ? `Did you mean "${s}"?` : `Fields: ${[...fields].join(', ')}.`, at, name.length);
    };
    for (const u of d.upgrades) {
      if (u.version <= last) this.err('E124', `\`upgrade ${u.version}\` comes after \`upgrade ${last}\`.`, 'Number upgrades 1, 2, 3, ... and add new ones at the end; never renumber one that has run.', u.versionAt);
      last = Math.max(last, u.version);
      if (!u.steps.length) this.err('E124', `\`upgrade ${u.version}\` has no steps.`, 'Add steps such as `rename state to status`.', u);
      for (const s of u.steps) {
        if (s.op === 'rename') known(s.to, s.toAt);
        if (s.op === 'fill') { known(s.field, s.fieldAt); this.fixed(s.value, ctx, [], 'an upgrade step', 'Change the items with a service action instead.'); }
        if (s.op === 'change') {
          known(s.field, s.fieldAt);
          if (s.fn.kind !== 'Lambda' || s.fn.params.length !== 1) this.err('E124', '`change` takes a quick function of the old value, like `change total with t => number(t)`.', undefined, s.fn);
          else this.expr(s.fn, ctx);
        }
      }
    }
  }

  dClient(d) {
    const ctx = this.ctx(d, 'Client');
    if (d.base) this.fixed(d.base, ctx);
    for (const h of d.headers) { this.fixed(h.name, ctx); this.fixed(h.value, ctx); }
    const http = d.routes.filter((r) => r.method !== 'EXTERN');
    this.routes(d, d.routes, '');
    if (!d.base && (http.length || !d.imports.length))
      this.err('E121', http.length ? `${d.name} has web routes but no address.` : `${d.name} has no address and imports no npm package.`,
        http.length ? `Add the address: \`client ${d.name} at "https://api.example.com"\`.` : `Add \`at "https://..."\` for a web api, or \`import name from npm "package"\` for an npm package.`, d, d.name.length);
    this.npmImports(d);
  }

  // `import x from npm "pkg"` + `extern f(...) -> T [from x]`: each extern calls the import itself
  // (when it has the import's name) or a function exported by it.
  npmImports(d) {
    const names = new Map();
    for (const imp of d.imports) {
      this.camelName(imp.name, 'import', imp);
      if (names.has(imp.name)) this.err('E101', `"${imp.name}" is imported twice in ${d.name}.`, 'Give each import its own name.', imp, imp.name.length);
      names.set(imp.name, imp);
    }
    for (const r of d.routes.filter((x) => x.method === 'EXTERN')) {
      r.allParams = r.params.map((p) => ({ ...p, from: 'arg' }));
      if (r.returns) this.checkType(r.returns);
      let imp = null;
      if (r.from) {
        imp = names.get(r.from);
        if (!imp) { const s = suggest(r.from, [...names.keys()]); this.err('E105', `${d.name} doesn't import "${r.from}".`, s ? `Did you mean "${s}"?` : `Add \`import ${r.from} from npm "package"\` to ${d.name}.`, r.fromAt, r.from.length); continue; }
      } else imp = names.get(r.name) || (names.size === 1 ? [...names.values()][0] : null);
      if (!imp) {
        if (names.size) this.err('E105', `${d.name} imports several packages, so \`extern ${r.name}\` must say which one.`, `Add \`from ${[...names.keys()][0]}\` (or another import) at the end of the line.`, r, r.name.length);
        else this.err('E121', `\`extern ${r.name}\` needs an npm import in ${d.name}.`, `Add \`import ${r.name} from npm "package"\` above it.`, r, r.name.length);
        continue;
      }
      r.pkg = imp.pkg;
      r.prop = r.name === imp.name ? null : r.name;
      r.importName = imp.name;
    }
  }

  // A page guard runs in the browser, so the role is fixed text and the redirect a fixed path.
  pageGuard(d) {
    const g = d.guard, plain = (e) => e?.kind === 'Str' && e.parts.every((p) => p.text !== undefined);
    if (g.role && !(plain(g.role) || (g.role.kind === 'List' && g.role.items.length && g.role.items.every(plain))))
      this.err('E123', 'A page guard needs a fixed role, like `for role "admin"` or `for role ["admin", "staff"]`.', 'Check roles that depend on data in the api route instead.', g.role);
    if (g.redirect) {
      const to = plain(g.redirect) ? g.redirect.parts.map((p) => p.text).join('') : null;
      if (to === null || !to.startsWith('/')) this.err('E123', '`else go to` needs a fixed path, like `else go to "/signin"`.', undefined, g.redirectAt);
      else if (to.split('?')[0] === d.pathText) this.err('E123', `Page ${d.name} would send visitors back to itself.`, 'Point `else go to` at your sign-in page.', g.redirectAt);
    }
  }
  guardExpr(g, d) { if (g?.role) this.fixed(g.role, this.ctx(d, d.kind), [], 'a role guard', 'Check it at the start of the route instead: `if not S.mayRead(user)`, then `fail "Not allowed" status 403`.'); }

  routes(d, routes, base) {
    const names = new Set();
    for (const r of routes) {
      this.camelName(r.name, 'route', r.nameAt || r);
      if (names.has(r.name)) this.err('E115', `Route "${r.name}" is defined twice in ${d.name}.`, 'Each route needs its own name.', r.nameAt || r, r.name.length);
      names.add(r.name);
      if (r.method === 'OAUTH') this.oauthRoute(d, r, base);
      const sig = `${r.method === 'OAUTH' ? 'GET' : r.method} ${(base + r.pathText).replace(/\{\w+\}/g, '{}').replace(/\/$/, '')}`;
      (this.sigs ||= new Map());
      if (d.kind !== 'Api') { /* client routes call other servers */ }
      else if (this.sigs.has(sig)) this.err('E115', `${d.name}.${r.name} has the same method and path as ${this.sigs.get(sig)} (${sig}).`, 'Only one route can answer a request; change the path or the method.', r.nameAt || r, r.name.length);
      else this.sigs.set(sig, `${d.name}.${r.name}`);
      r.allParams = routeParams(r, base);
      this.twiceNamed(r.allParams.length < r.params.length ? r.params : r.allParams, 'parameters', r);
      if (d.kind === 'Client') for (const p of r.params) if (p.default) this.fixed(p.default, this.ctx(d, 'Client'), [], ...PARAM_DEFAULT);
      if (r.guard) this.guardExpr(r.guard, d);
      for (const p of r.params) this.checkType(p.type);
      // A get/delete route reads its values from the query string, which holds only plain text.
      if (d.kind === 'Api') for (const p of r.allParams.filter((x) => x.from === 'query' && x.type)) {
        const what = p.type.name === 'list' ? 'a list' : p.type.name === 'file' ? 'a file' : this.decls.get(p.type.name)?.kind === 'Model' ? `a ${p.type.name}` : null;
        if (what) this.err('E140', `${d.name}.${r.name} is a \`${r.method.toLowerCase()}\` route, so "${p.name}" comes from the address, which can't hold ${what}.`, `Use \`post\` (or \`put\`/\`patch\`) to send ${what}, or take plain values such as text and numbers.`, p, p.name.length);
      }
      if (r.cache) {
        if (d.kind !== 'Api' || r.method !== 'GET') this.err('E138', `\`cache\` keeps answers of api \`get\` routes; ${d.name}.${r.name} is ${d.kind === 'Api' ? `a ${r.method.toLowerCase()} route` : 'a call to another server'}.`, 'Only reading routes can be cached: move `cache` to a `get` route of an api, or remove it.', r.cacheAt, 5);
        else if (fixedText(r.cache) === null || cacheMs(fixedText(r.cache)) === null) this.warn('W112', `cache must look like "30 seconds"${fixedText(r.cache) !== null ? `, not "${fixedText(r.cache)}"` : ''}; the route will not be cached.`, 'Use a number followed by seconds, minutes or hours, like `cache "5 minutes"`.', r.cache);
      }
    }
  }

  oauthRoute(d, r, base) {
    const plain = (e) => e?.kind === 'Str' && e.parts.every((p) => p.text !== undefined);
    if (!OAUTH_PROVIDERS.includes(r.provider)) {
      const s = suggest(r.provider, OAUTH_PROVIDERS);
      this.err('E125', `Cluub can't sign in with "${r.provider}" yet.`, s ? `Did you mean "${s}"?` : `Providers: ${OAUTH_PROVIDERS.join(', ')}.`, r.providerAt, r.provider.length);
    }
    if (pathParams(base + r.pathText).length) this.err('E125', 'An oauth route has a fixed path, without {parameters}.', `Write \`oauth ${r.provider} at "/${r.provider}"\`.`, r);
    if (r.redirect && !(plain(r.redirect) && r.redirect.parts.map((p) => p.text).join('').startsWith('/'))) this.err('E125', '`then go to` needs a fixed path in this app, like `then go to "/account"`.', 'Sending visitors to a computed address after sign-in would let others redirect them anywhere.', r.redirectAt);
    if (d.guard) this.err('E125', `${d.name} is guarded, so visitors could never reach its sign-in route.`, 'Put `oauth` routes in an api without `for signed in` / `for role`.', r);
    (this.oauthProviders ||= new Set()).add(r.provider);
    // The callback path is taken too (SAML: a POST, plus GET .../metadata).
    const at = (base + r.pathText).replace(/\/$/, '');
    const taken = r.provider === 'saml' ? [`POST ${at}/callback`, `GET ${at}/metadata`] : [`GET ${at}/callback`];
    (this.sigs ||= new Map());
    for (const cb of taken) {
      if (this.sigs.has(cb)) this.err('E115', `${d.name}.${r.name} needs ${cb.slice(cb.indexOf(' ') + 1)} for the provider, but ${this.sigs.get(cb)} already uses it.`, 'Change one of the paths.', r.nameAt || r, r.name.length);
      else this.sigs.set(cb, `${d.name}.${r.name}`);
    }
  }

  dService(d) {
    this.usesCheck(d);
    const ctx = this.ctx(d, 'Service');
    this.actions(d, d.actions, ctx);
    for (const sc of d.schedules || []) {
      const text = fixedText(sc.when);
      if (text === null || !SCHEDULE_RE.test(text) || /^\s*0+\s/.test(text) || /^\s*\d+\s*ms/i.test(text))
        this.err('E137', `${text === null ? 'A schedule must be fixed text' : `"${text}" is not a schedule Cluub understands`}.`, 'Write a time between runs, like `every "15 minutes"` or `every "1 hour"`, or a time of day in UTC, like `every "day at 06:00"` or `every "monday at 09:30"`.', sc.whenAt);
      if (sc.action) {
        const a = d.actions.find((x) => x.name === sc.action);
        if (!a) { const x = suggest(sc.action, d.actions.map((y) => y.name)); this.err('E137', `${d.name} has no action "${sc.action}" to run on schedule.`, x ? `Did you mean "${x}"?` : 'Name an action of this service, or put the steps indented below `every`.', sc.actionAt, sc.action.length); }
        else if (a.params.some((p) => !p.type?.optional && !p.default)) this.err('E137', `${d.name}.${sc.action} needs values, but a schedule calls it with none.`, 'Give its parameters defaults, or write a small action without parameters for the schedule.', sc.actionAt, sc.action.length);
      } else this.block(sc.body, ctx, new Map());
    }
    if (d.actions.length > 8) this.warn('W103', `${d.name} has ${d.actions.length} actions. Large services are hard to test and change.`,
      'Split it into smaller services with one responsibility each (Single Responsibility Principle).', d);
    this.unused(d, ctx);
  }

  actions(d, actions, ctx) {
    const names = new Set();
    for (const a of actions) {
      this.camelName(a.name, 'action', a.nameAt || a);
      if (names.has(a.name)) this.err('E115', `Action "${a.name}" is defined twice in ${d.name}.`, undefined, a.nameAt || a, a.name.length);
      names.add(a.name);
      for (const p of a.params) { this.camelName(p.name, 'parameter', p); this.checkType(p.type); }
      this.twiceNamed(a.params, 'parameters', a);
      this.checkType(a.returns);
      const scope = new Map(a.params.map((p) => [p.name, { kind: 'local' }]));
      for (const p of a.params) if (p.default) this.fixed(p.default, ctx, [scope], ...PARAM_DEFAULT);
      this.block(a.body, ctx, scope);
      const size = countStatements(a.body);
      if (size > 25) this.warn('W102', `Action "${a.name}" has ${size} statements.`,
        'Split it into smaller actions that each do one thing (Single Responsibility Principle).', a.nameAt || a, a.name.length);
    }
  }

  dApi(d) {
    this.usesCheck(d);
    const ctx = this.ctx(d, 'Api');
    if (d.guard) this.guardExpr(d.guard, d);
    this.routes(d, d.routes, d.baseText);
    for (const r of d.routes) {
      const scope = new Map(r.allParams.map((p) => [p.name, { kind: 'local' }]));
      for (const p of r.allParams) if (p.default) this.fixed(p.default, ctx, [], ...PARAM_DEFAULT);
      if (r.method === 'OAUTH') scope.set('profile', { kind: 'local' });
      this.block(r.body, ctx, scope);
    }
    this.unused(d, ctx);
  }

  // True when following `inside` from d comes back to d.
  insideItself(d) {
    const seen = new Set();
    for (let p = this.decls.get(d.parent.name); p?.kind === 'Page' && p.parent; p = this.decls.get(p.parent.name)) {
      if (p === d) return true;
      if (seen.has(p)) return false;
      seen.add(p);
    }
    return this.decls.get(d.parent.name) === d;
  }

  dPage(d) {
    this.usesCheck(d);
    const ctx = this.ctx(d, 'Page');
    if (d.parent) {
      const p = this.decls.get(d.parent.name);
      if (!p || p.kind !== 'Page') this.err('E105', `"${d.parent.name}" is not a page.`, 'Write `inside` and the name of the page this one is drawn in.', d.parent, d.parent.name.length);
      else if (this.insideItself(d)) this.err('E128', `Page ${d.name} can't be inside itself.`, 'Follow the `inside` names: one of the outer pages is inside this one.', d.parent, d.parent.name.length);
      else if (!(d.pathText === p.pathText || d.pathText.startsWith(p.pathText.replace(/\/$/, '') + '/'))) this.err('E128', `Page ${d.name} is inside ${p.name}, so its path must start with "${p.pathText}".`, `For example \`at "${p.pathText.replace(/\/$/, '')}/${d.name.toLowerCase()}"\`.`, d);
    }
    // Pages with pages inside them draw those in a `slot`.
    ctx.isParent = [...this.decls.values()].some((x) => x.kind === 'Page' && x.parent?.name === d.name);
    if (ctx.isParent && !JSON.stringify(d.view || [], (k, v) => (k === 'ref' || k === 'decl' ? undefined : v)).includes('"kind":"Slot"'))
      this.err('E128', `Pages are drawn inside ${d.name}, but its view has no \`slot\` to show them.`, 'Add a `slot` line where the inner page should go.', d);
    if (d.guard) this.pageGuard(d);
    this.stateInits(d, ctx);
    if (d.layout) {
      const l = this.decls.get(d.layout.name);
      if (!l || l.kind !== 'Layout') this.err('E116', `Unknown layout "${d.layout.name}".`,
        suggest(d.layout.name, [...this.decls.values()].filter((x) => x.kind === 'Layout').map((x) => x.name)) ? `Did you mean "${suggest(d.layout.name, [...this.decls.values()].filter((x) => x.kind === 'Layout').map((x) => x.name))}"?` : 'Declare it with `layout Main`.', d.layout);
    }
    if (d.title) this.viewExpr(d.title, ctx);
    this.actions(d, d.actions, ctx);
    if (d.onLoad) this.block(d.onLoad, ctx, new Map());
    for (const w of d.onChange || []) this.block(w.body, ctx, new Map());
    if (d.view) this.view(d.view, ctx, new Map());
    else this.warn('W106', `Page ${d.name} has no \`view\`, so it will be blank.`, 'Add a `view` block.', d);
    for (const s of d.states) if (!ctx.usedStates.has(s.name))
      this.warn('W105', `State "${s.name}" is never used.`, 'Remove it, or show it in the view.', s);
    this.unused(d, ctx);
  }

  dComponent(d) {
    if (d.uses?.length) this.err('E203', 'Components cannot use dependencies.', 'Pass data in with `takes` (pages own data, components display it).', d);
    for (const p of d.takes) { this.camelName(p.name, 'property', p); this.checkType(p.type); }
    this.twiceNamed(d.takes, 'properties', d);
    const ctx = this.ctx(d, 'Component');
    for (const p of d.takes) if (p.default) this.fixed(p.default, ctx, [], 'the default of a property', 'Load the value in the page and pass it to the component.');
    this.stateInits(d, ctx);
    this.actions(d, d.actions, ctx);
    if (d.view) this.view(d.view, ctx, new Map());
    if (d.css) {
      const v = d.css.value;
      const text = v.kind === 'Str' && v.parts.every((p) => p.text !== undefined) ? v.parts.map((p) => p.text).join('') : null;
      if (text === null) this.err('E130', 'Component styles are fixed text in triple quotes.', 'Write `css """` on its own line, the CSS rules indented below it, and `"""` to close.', d.css);
      else { try { scopeCss(d.name, text); } catch (e) { this.err('E130', e.message, 'Component styles are ordinary CSS rules, such as `.title { color: var(--primary) }`.', d.css); } }
    }
  }

  // Tokens are fixed text; each becomes a CSS variable of the theme.
  dTheme(d) {
    for (const tk of d.tokens) {
      if (!THEME_TOKENS[tk.key]) { const s = suggest(tk.key, Object.keys(THEME_TOKENS)); this.err('E129', `"${tk.key}" is not a design token.`, s ? `Did you mean "${s}"?` : `Tokens: ${Object.keys(THEME_TOKENS).join(', ')}.`, tk, tk.key.length); continue; }
      const text = tk.value.kind === 'Str' && tk.value.parts.every((p) => p.text !== undefined) ? tk.value.parts.map((p) => p.text).join('') : null;
      if (text === null || /[;{}<>]/.test(text)) this.err('E129', `\`${tk.key}\` needs fixed text like "#7c3aed" or "12px".`, 'Theme values are CSS values written as plain text.', tk.value);
      else if (tk.key === 'mode' && !['light', 'dark'].includes(text)) this.err('E129', '`mode` is "light" or "dark".', undefined, tk.value);
    }
  }

  dLayout(d) {
    if (d.view) this.view(d.view, this.ctx(d, 'Layout'), new Map());
    const slots = JSON.stringify(d.view || [], (k, v) => (k === 'ref' || k === 'decl' ? undefined : v)).split('"kind":"Slot"').length - 1;
    if (slots === 0) this.warn('W107', `Layout ${d.name} has no \`slot\`, so pages that use it will not appear.`, 'Add a `slot` line where the page content should go.', d);
    if (slots > 1) this.warn('W107', `Layout ${d.name} has ${slots} slots, so pages that use it will appear ${slots} times.`, 'Keep exactly one `slot`.', d);
  }

  dTest(d) { this.block(d.body, this.ctx(d, 'Test'), new Map()); }

  dApp(d) {
    for (const [k, v] of Object.entries(d.settings)) {
      this.fixed(v, this.ctx(d, 'App'));
      if (k === 'aiKeys' && !(v.kind === 'Str' && ['server', 'user', 'either'].includes(v.parts.map((p) => p.text ?? '').join('')))) {
        this.warn('W108', 'aiKeys must be "server", "user" or "either".', '"server" uses your key from .env, "user" requires each end user\'s own key, "either" prefers the user\'s key.', v.key || d);
      }
      const literal = v.kind === 'Str' && v.parts.every((p) => p.text !== undefined) ? v.parts.map((p) => p.text).join('') : null;
      if (k === 'timeout' && literal !== null && !/^\s*\d+(\.\d+)?\s*(ms|milliseconds?|s|seconds?|minutes?)\s*$/i.test(literal))
        this.warn('W108', 'timeout must look like "30 seconds"; it will be ignored.', 'Use a number followed by ms, seconds or minutes.', v.key || d);
      if (k === 'aiCache' && literal !== null && !/^\s*\d+(\.\d+)?\s*(seconds?|minutes?|hours?|days?)\s*$/i.test(literal))
        this.warn('W108', 'aiCache must look like "1 hour"; it will be ignored.', 'Use a number followed by seconds, minutes, hours or days.', v.key || d);
      if (k === 'autoCache' && literal !== null && !['on', 'off'].includes(literal.trim().toLowerCase()))
        this.warn('W108', 'autoCache must be "on" or "off".', '"on" (the default) keeps the answers of read-only actions until a store they read changes.', v.key || d);
      if (k === 'serverRender' && literal !== null && !['on', 'off'].includes(literal.trim().toLowerCase()))
        this.warn('W108', 'serverRender must be "on" or "off".', '"on" (the default) sends each page with its first view drawn and its data loaded.', v.key || d);
      if (k === 'autoIndexes' && literal !== null && !['on', 'off'].includes(literal.trim().toLowerCase()))
        this.warn('W108', 'autoIndexes must be "on" or "off".', '"on" (the default) creates an index for each field the code looks rows up by or sorts by.', v.key || d);
      if (k === 'files' && literal !== null && !['private', 'public'].includes(literal.trim().toLowerCase()))
        this.warn('W108', 'files must be "private" or "public".', '"private": a file opens only through the address the server handed out, for one hour, to that user; "public" (the default): anyone with the address.', v.key || d);
      if (k === 'cors' && literal !== null) {
        const bad = literal.split(',').map((x) => x.trim()).filter((o) => o !== '*' && !/^https?:\/\/[^/\s?#]+$/i.test(o));
        if (bad.length || !literal.trim()) this.warn('W108', `cors lists origins like "https://admin.example.com"${bad.length ? `, not "${bad[0]}"` : ''}.`, 'Separate origins with commas; an origin is the scheme and host (and port), with no path. "*" allows every origin without cookies.', v.key || d);
      }
      if (['rateLimit', 'aiLimit', 'aiBudget', 'loginLimit'].includes(k) && v.kind === 'Str' && v.parts.every((p) => p.text !== undefined)
        && !/^\s*[1-9]\d*\s*(?:per|\/)\s*(second|minute|hour|day)s?\s*$/i.test(v.parts.map((p) => p.text).join(''))) {
        this.warn('W108', `${k} must look like "20 per hour"; it will be ignored.`, 'Use a whole number, then "per" and one of second, minute, hour or day.', v.key || d);
      }
      if (k === 'maxUpload' && v.kind === 'Str' && v.parts.every((p) => p.text !== undefined) && !/^\s*\d+(\.\d+)?\s*(KB|MB|GB)\s*$/i.test(v.parts.map((p) => p.text).join('')))
        this.warn('W108', 'maxUpload must look like "10 MB"; it will be ignored.', 'Use a number followed by KB, MB or GB.', v.key || d);
      if (!APP_SETTINGS.includes(k)) {
        const s = suggest(k, APP_SETTINGS);
        this.warn('W108', `Unknown app setting "${k}"; it will be ignored.`, s ? `Did you mean "${s}"?` : `Settings: ${APP_SETTINGS.join(', ')}.`, v.key || d);
      }
    }
  }

  ctx(d, kind) {
    return {
      owner: d, kind,
      deps: new Set((d.uses || []).map((u) => u.name)),
      used: new Set(), usedStates: new Set(),
      actions: new Map((d.actions || []).map((a) => [a.name, a])),
      states: new Map((d.states || []).map((s) => [s.name, s])),
      props: new Map((d.takes || []).map((p) => [p.name, p])),
      params: new Set(kind === 'Page' ? pathParams(d.pathText) : []),
    };
  }

  unused(d, ctx) {
    for (const u of d.uses) if (this.decls.has(u.name) && !ctx.used.has(u.name))
      this.warn('W101', `"${u.name}" is listed in \`uses\` but never used.`, 'Remove it to keep dependencies honest.', u, u.name.length);
  }

  cycles() {
    const state = new Map();
    const visit = (name, stack) => {
      const d = this.decls.get(name);
      if (!d || d.kind !== 'Service') return;
      if (state.get(name) === 1) {
        this.err('E202', `Services depend on each other in a circle: ${[...stack, name].join(' → ')}.`,
          'Move the shared logic into a third service that both can use.', d);
        return;
      }
      if (state.get(name) === 2) return;
      state.set(name, 1);
      for (const u of d.uses) visit(u.name, [...stack, name]);
      state.set(name, 2);
    };
    for (const d of this.decls.values()) visit(d.name, []);
  }

  // ---- statements ----
  block(stmts, ctx, scope) {
    const scopes = [scope];
    for (const s of stmts) this.stmt(s, ctx, scopes);
  }

  // Blocks in between note the use: a later `let` of the same name in one of them would make it mean two things.
  lookupLocal(name, scopes) {
    for (let i = scopes.length - 1; i >= 0; i--) {
      if (!scopes[i].has(name)) continue;
      for (const inner of scopes.slice(i + 1)) (inner.fromOutside ||= new Set()).add(name);
      return scopes[i].get(name);
    }
    return null;
  }

  stmt(s, ctx, scopes) {
    const sub = (body, extra = new Map()) => { const sc = [...scopes, extra]; for (const x of body) this.stmt(x, ctx, sc); };
    const testOnly = () => { if (ctx.kind !== 'Test') this.err('E120', `\`${s.kind === 'ExpectFails' || s.kind === 'Expect' ? 'expect' : s.kind === 'FakeClient' ? 'fake' : s.kind === 'RunSchedule' ? 'run schedule' : s.kind === 'WaitForJobs' ? 'wait for jobs' : s.kind.toLowerCase()}\` can only be used inside a \`test\`.`, 'Move this into a test block in the tests/ folder.', s); };
    switch (s.kind) {
      case 'Let': {
        const top = scopes[scopes.length - 1];
        this.camelName(s.name, 'value', s.nameAt);
        if (top.has(s.name)) this.err('E111', `"${s.name}" was already created in this block.`, `Use \`${s.name} = ...\` to change it.`, s.nameAt, s.name.length);
        this.expr(s.value, ctx, scopes);
        if (top.fromOutside?.has(s.name)) this.err('E111', `"${s.name}" is already used in this block, for the value created outside it.`, `Use \`${s.name} = ...\` to change that value, or give the new one another name.`, s.nameAt, s.name.length);
        top.set(s.name, { kind: 'local' });
        break;
      }
      case 'Assign': {
        this.expr(s.value, ctx, scopes);
        let root = s.target;
        while (root.kind === 'Member' || root.kind === 'Index') root = root.obj;
        if (s.target.kind === 'Name') {
          const local = this.lookupLocal(s.target.name, scopes);
          if (local) { s.target.ref = local; break; }
          if (ctx.states.has(s.target.name)) { s.target.ref = { kind: 'state' }; ctx.usedStates.add(s.target.name); break; }
          this.err('E110', `"${s.target.name}" doesn't exist yet.`, `Create it first with \`let ${s.target.name} = ...\`${ctx.kind === 'Page' ? ', or declare `state ' + s.target.name + ' = ...` on the page' : ''}.`, s.target, s.target.name.length);
          break;
        }
        this.expr(s.target, ctx, scopes);
        break;
      }
      case 'Return': if (s.value) this.expr(s.value, ctx, scopes); break;
      case 'Require': this.expr(s.cond, ctx, scopes); this.expr(s.message, ctx, scopes); break;
      case 'Fail': this.expr(s.message, ctx, scopes); if (s.status) this.expr(s.status, ctx, scopes); break;
      case 'StreamInto':
        if (ctx.kind !== 'Page') this.err('E201', '`stream ... into` fills page state, so it only works in a page.', 'In a service or api, return the `stream ai` value instead.', s);
        else if (!ctx.states.has(s.target)) this.err('E110', `"${s.target}" is not a state of this page.`, `Declare it first: \`state ${s.target} = ""\`.`, s.targetAt, s.target.length);
        else ctx.usedStates.add(s.target);
        this.expr(s.call, ctx, scopes);
        break;
      case 'SignInWith':
        if (ctx.kind !== 'Test') this.err('E120', '`sign in with google as {...}` pretends a provider answered, so it only works in a test.', 'In the app, link to the oauth route instead: `link "Sign in with Google" to "/api/auth/google"`.', s);
        this.expr(s.profile, ctx, scopes);
        this.pendingOAuth ||= []; this.pendingOAuth.push(s);
        break;
      case 'SignIn': case 'SignOut':
        if (UI.includes(ctx.kind)) this.err('E205', `\`sign ${s.kind === 'SignIn' ? 'in' : 'out'}\` only works on the server, not in the UI.`, 'Call an api route that signs the user in or out.', s);
        if (s.value) this.expr(s.value, ctx, scopes);
        break;
      case 'If': this.expr(s.cond, ctx, scopes); sub(s.then); if (s.else) sub(s.else); break;
      case 'For': {
        const list = new Map();
        this.expr(s.iter, ctx, [...scopes, list]);
        if (list.fromOutside?.has(s.var)) this.err('E111', `"${s.var}" is the list, so its items need another name.`, `Write \`for item in ${s.var}\`, for example.`, s, 3);
        sub(s.body, new Map([[s.var, { kind: 'local' }]]));
        break;
      }
      case 'While': this.expr(s.cond, ctx, scopes); sub(s.body); break;
      case 'Try': sub(s.body); sub(s.handler, new Map([[s.errName, { kind: 'local' }]])); break;
      case 'RunLater': {
        if (!['Service', 'Api', 'Test'].includes(ctx.kind)) this.err('E201', '`run ... later` queues a background job on the server, so it belongs in a service, an api route or a test.', 'Call an api route that queues the job.', s);
        this.expr(s.call, ctx, scopes);
        const c = s.call;
        const target = c.kind === 'Call' && c.callee.kind === 'Member' && c.callee.obj.kind === 'Name' ? this.decls.get(c.callee.obj.name) : null;
        const ok = c.kind === 'Call' && c.callee.kind === 'Member' && c.callee.obj.kind === 'Name' && (!target || target.kind === 'Service'); // an unknown name is E105 already
        if (!ok) this.err('E139', '`run ... later` runs a service action in the background.', 'Write `run Mailer.welcome(account) later`, where Mailer is a service the code `uses`.', s);
        break;
      }
      case 'RunSchedule': {
        testOnly();
        const d = this.decls.get(s.service);
        if (!d || d.kind !== 'Service') this.err('E105', `"${s.service}" is not a service.`, 'Write `run schedule Reports` with a service that has `every` schedules.', s.serviceAt, s.service.length);
        else if (!(d.schedules || []).length) this.err('E137', `${s.service} has no \`every\` schedule.`, 'Add one, like `every "1 hour" run cleanup`.', s.serviceAt, s.service.length);
        else if (s.action && !d.schedules.some((sc) => sc.action === s.action)) this.err('E137', `No schedule of ${s.service} runs "${s.action}".`, `Write \`run schedule ${s.service}\` to run all its schedules.`, s.actionAt, s.action.length);
        break;
      }
      case 'WaitForJobs': testOnly(); break;
      case 'Notify':
        if (!['Service', 'Test'].includes(ctx.kind)) this.err('E201', '`notify` tells pages that something changed, so it belongs in a service action.', 'Call a service that notifies.', s);
        this.expr(s.channel, ctx, scopes);
        break;
      case 'SendEmail':
        if (!['Service', 'Test'].includes(ctx.kind)) this.err('E201', '`send email` belongs in a service action.', 'Send it from a service and call the service from here.', s);
        this.expr(s.to, ctx, scopes); this.expr(s.subject, ctx, scopes); this.expr(s.text, ctx, scopes);
        break;
      case 'UseTheme':
        if (!['Page', 'Component'].includes(ctx.kind)) this.err('E201', '`use theme` changes how the page looks, so it belongs in a page or component action.', undefined, s);
        this.expr(s.theme, ctx, scopes);
        if (s.theme.kind === 'Str' && s.theme.parts.every((p) => p.text !== undefined)) {
          const name = s.theme.parts.map((p) => p.text).join('');
          if (!(this.decls.get(name)?.kind === 'Theme')) this.err('E105', `"${name}" is not a theme.`, 'Declare it with `theme ' + name + '`.', s.theme);
        }
        break;
      case 'Transaction':
        if (!['Service', 'Test'].includes(ctx.kind)) this.err('E201', '`transaction` groups store changes, so it belongs in a service action.', 'Move the changes into a service action and call it from here.', s);
        sub(s.body);
        break;
      case 'Log': this.expr(s.value, ctx, scopes); break;
      case 'ExprStmt': this.expr(s.expr, ctx, scopes); break;
      case 'About': break;
      case 'Expect': testOnly(); this.expr(s.expr, ctx, scopes); break;
      case 'ExpectFails': testOnly(); this.expr(s.expr, ctx, scopes); if (s.message) this.expr(s.message, ctx, scopes); break;
      case 'Render': {
        testOnly();
        const p = this.decls.get(s.page);
        if (!p || p.kind !== 'Page') this.err('E105', `"${s.page}" is not a page.`, suggest(s.page, [...this.decls.values()].filter((x) => x.kind === 'Page').map((x) => x.name)) ? `Did you mean "${suggest(s.page, [...this.decls.values()].filter((x) => x.kind === 'Page').map((x) => x.name))}"?` : undefined, s);
        break;
      }
      case 'Click': testOnly(); this.expr(s.label, ctx, scopes); break;
      case 'FakeClient': {
        testOnly();
        const d = this.decls.get(s.client);
        if (!d) this.err('E105', `I don't know what "${s.client}" is.`, (() => { const x = suggest(s.client, [...this.decls.values()].filter((v) => v.kind === 'Client').map((v) => v.name)); return x ? `Did you mean "${x}"?` : 'Name a `client` declared in the project.'; })(), s.clientAt, s.client.length);
        else if (d.kind !== 'Client') this.err('E107', `\`fake\` answers calls to a client, and ${s.client} is a ${d.kind.toLowerCase()}.`, 'Fake the outside service the app calls (a `client`); call services and apis for real in tests.', s.clientAt, s.client.length);
        else if (!d.routes.some((r) => r.name === s.route)) { const x = suggest(s.route, d.routes.map((r) => r.name)); this.err('E107', `${d.name} has no route "${s.route}".`, x ? `Did you mean "${x}"?` : `Available: ${d.routes.map((r) => r.name).join(', ') || 'none yet'}.`, s.routeAt, s.route.length); }
        this.expr(s.value, ctx, scopes);
        break;
      }
      case 'UploadInto': testOnly(); this.expr(s.value, ctx, scopes); this.expr(s.target, ctx, scopes); break;
      case 'TypeInto': testOnly(); this.expr(s.value, ctx, scopes); this.expr(s.target, ctx, scopes); break;
      case 'GoTo':
        if (!['Page', 'Test'].includes(ctx.kind)) this.err('E201', '`go to` navigates between pages, so it only works in pages and tests.', 'Return a value instead and let the page decide where to go.', s);
        this.expr(s.path, ctx, scopes); break;
    }
  }

  // ---- expressions ----
  expr(e, ctx, scopes = [new Map()]) {
    if (!e) return;
    switch (e.kind) {
      case 'Num': case 'Bool': case 'Nothing': return;
      case 'Str':
        for (const p of e.parts) {
          if (p.expr) this.expr(p.expr, ctx, scopes);
          else if (SECRET.test(p.text)) this.err('E401', 'This looks like a secret key written directly in the code.',
            'Put it in the .env file and read it with `env.MY_KEY` (backend only). Never commit keys.', e);
        }
        return;
      case 'List': e.items.forEach((x) => this.expr(x, ctx, scopes)); return;
      case 'Obj': e.entries.forEach((x) => this.expr(x.value, ctx, scopes)); return;
      case 'Binary': this.expr(e.left, ctx, scopes); this.expr(e.right, ctx, scopes); return;
      case 'Unary': this.expr(e.expr, ctx, scopes); return;
      case 'IsEmpty': this.expr(e.expr, ctx, scopes); return;
      case 'Index': this.expr(e.obj, ctx, scopes); this.expr(e.index, ctx, scopes); return;
      case 'Lambda': {
        const sc = new Map(e.params.map((p) => [p, { kind: 'local' }]));
        this.twiceNamed(e.params, 'values', e);
        ctx.inLambda = (ctx.inLambda || 0) + 1;
        this.expr(e.body, ctx, [...scopes, sc]);
        ctx.inLambda--;
        return;
      }
      case 'StreamAi':
        if (UI.includes(ctx.kind)) this.err('E204', 'AI can only be called from a service, not from the UI.', 'Return `stream ai ...` from a service, call it through an api, and use `stream Api.route(...) into state` in the page.', e);
        this.expr(e.prompt, ctx, scopes);
        if (e.using) this.expr(e.using, ctx, scopes);
        if (e.system) this.expr(e.system, ctx, scopes);
        if (e.then) {
          for (const a of e.then.args) this.expr(a, ctx, scopes);
          const act = ctx.kind === 'Service' ? ctx.actions.get(e.then.name) : null;
          if (ctx.kind !== 'Service') this.err('E201', '`stream ai ... then` saves the reply with an action of the same service, so it only works in a service.', 'Move the `stream ai` into a service action.', e.then);
          else if (!act) { const s = suggest(e.then.name, [...ctx.actions.keys()]); this.err('E107', `${ctx.owner.name} has no action "${e.then.name}".`, s ? `Did you mean "${s}"?` : 'Add an action that takes the reply as its last parameter.', e.then, e.then.name.length); }
          else if (act.params.length !== e.then.args.length + 1) this.err('E108', `${e.then.name} must take ${e.then.args.length + 1} parameter${e.then.args.length ? 's' : ''}: ${e.then.args.length ? 'the arguments you pass, then ' : ''}the full reply.`, `For example \`action ${e.then.name}(${e.then.args.length ? '..., ' : ''}reply: text)\`.`, e.then, e.then.name.length);
        }
        return;
      case 'AskAi':
        this.noAwaitInLambda(ctx, '`ask ai`', e);
        if (UI.includes(ctx.kind)) this.err('E204', 'AI can only be called from a service, not from the UI.',
          'Move this into a service action and call it through an api. This keeps your AI keys secret and your UI simple.', e);
        this.expr(e.prompt, ctx, scopes);
        if (e.conflict) this.err('E119', '`ask ai` can only have one result form.', 'Use one of `-> Model`, `as Model` or `as one of [...]`, not several.', e.arrowAt || e);
        if (e.typed) this.aiResultType(e.as);
        else if (e.as) this.checkType(e.as);
        if (e.oneOf) this.expr(e.oneOf, ctx, scopes);
        if (e.using) this.expr(e.using, ctx, scopes);
        if (e.system) this.expr(e.system, ctx, scopes);
        if (e.tools) this.aiTools(e, ctx);
        return;
      case 'Request':
        if (ctx.kind !== 'Test') this.err('E120', '`request` can only be used inside a `test`.', 'Pages call apis by name, e.g. `TodoApi.list()`.', e);
        this.noAwaitInLambda(ctx, '`request`', e);
        this.expr(e.path, ctx, scopes); if (e.body) this.expr(e.body, ctx, scopes); return;
      case 'Name': return this.name(e, ctx, scopes);
      case 'Member': {
        this.expr(e.obj, ctx, scopes);
        if (e.obj.kind === 'Name' && e.obj.ref?.kind === 'builtin' && e.obj.name === 'env') e.env = true;
        return;
      }
      case 'Call': return this.call(e, ctx, scopes);
    }
  }

  // A state's starting value may only use the states declared above it (they are set up in order).
  stateInits(d, ctx) {
    d.states.forEach((s, i) => {
      if (d.states.findIndex((x) => x.name === s.name) < i) this.err('E115', `State "${s.name}" is defined twice in ${d.name}.`, undefined, s);
      this.camelName(s.name, 'state', s); this.checkType(s.type);
      ctx.laterStates = new Set(d.states.slice(i).map((x) => x.name));
      this.fixed(s.init, ctx, [], 'the starting value of a state', 'Start with an empty value and set it in `when loaded` or in an action.');
    });
    ctx.laterStates = null;
  }

  name(e, ctx, scopes) {
    const n = e.name;
    const local = this.lookupLocal(n, scopes);
    if (local) { e.ref = local; return; }
    if (ctx.laterStates?.has(n)) { this.err('E105', `The state "${n}" is not set yet here.`, 'A state can only use the states declared above it. Move this state below it.', e, n.length); return; }
    if (ctx.states.has(n)) { e.ref = { kind: 'state' }; ctx.usedStates.add(n); return; }
    if (ctx.props.has(n)) { e.ref = { kind: 'prop' }; return; }
    if (ctx.params.has(n)) { e.ref = { kind: 'param' }; return; }
    if (ctx.actions.has(n)) { e.ref = { kind: 'action', action: ctx.actions.get(n) }; return; }
    const d = this.decls.get(n);
    if (d) {
      if (d.kind === 'Model') { e.ref = { kind: 'model', decl: d }; return; }
      if (ctx.kind === 'Test' && d.kind !== 'Page' && d.kind !== 'Component' && d.kind !== 'Layout') { e.ref = { kind: 'dep', decl: d }; return; }
      if (ctx.deps.has(n)) { e.ref = { kind: 'dep', decl: d }; ctx.used.add(n); if (this.noWait(ctx, n, e, n.length)) return; if (ctx.inLambda) this.err('E108', `Calls to ${n} can't go inside a quick \`x => ...\` function.`, 'Use a `for` loop instead.', e); return; }
      const allowed = LAYERS[ctx.owner.kind] || [];
      if (allowed.includes(d.kind)) {
        this.err('E106', `${ctx.owner.name} uses ${n} but doesn't declare it.`, `Add \`uses ${n}\` at the top of ${ctx.owner.name}. Declaring dependencies keeps every part testable (Dependency Inversion).`, e, n.length);
      } else this.err('E201', layerMessage(ctx.owner, d), layerHint(ctx.owner, d), e, n.length);
      e.ref = { kind: 'dep', decl: d };
      return;
    }
    const b = BUILTINS[n];
    if (b) {
      if (b.backend && UI.includes(ctx.kind)) this.err('E205', n === 'env' ? '`env` holds server secrets and cannot be read in the UI.' : `\`${n}\` only works on the server, not in the UI.`, 'Read it in a service and send only what the page needs through an api.', e);
      if (b.test && ctx.kind !== 'Test') this.err('E120', `\`${n}\` is only available in tests.`, undefined, e);
      if (b.page && ctx.kind !== 'Page') this.err('E201', `\`${n}\` is the address's query string, so it only works in a page.`, 'Pass the value to the component or api that needs it.', e);
      if (n === 'screen') this.noAwaitInLambda(ctx, '`screen`', e, n.length);
      e.ref = { kind: 'builtin' };
      return;
    }
    const candidates = [...scopes.flatMap((s) => [...s.keys()]), ...ctx.states.keys(), ...ctx.props.keys(), ...ctx.actions.keys(), ...ctx.params, ...this.decls.keys(), ...Object.keys(BUILTINS)];
    const s = suggest(n, candidates);
    this.err('E105', `I don't know what "${n}" is.`, s ? `Did you mean "${s}"?` : `Create it with \`let ${n} = ...\` or check the spelling.`, e, n.length);
    e.ref = { kind: 'unknown' };
  }

  // A value the program works out in one go (a default, a guard's role, a state's starting value, a setting): the
  // same calls can't be in it, and an api's services are not there yet.
  fixed(e, ctx, scopes = [], where = 'a setting', hint = 'Use a fixed value or `env`.') {
    ctx.fixed = { where, hint };
    this.expr(e, ctx, scopes);
    ctx.fixed = null;
  }
  noWait(ctx, what, at, len) {
    if (ctx.fixed) this.err('E141', `${what} can't be called in ${ctx.fixed.where}.`, ctx.fixed.hint, at, len);
    return !!ctx.fixed;
  }

  // Calls the generated code awaits (actions, apis, stores, AI, async built-ins) can't run inside a
  // quick `x => ...` function, which is a plain (not async) JavaScript function.
  noAwaitInLambda(ctx, what, at, len) {
    if (this.noWait(ctx, what, at, len)) return;
    if (ctx.inLambda) this.err('E108', `${what} can't go inside a quick \`x => ...\` function.`, 'Use a `for` loop instead: it can wait for each call.', at, len);
  }

  call(e, ctx, scopes) {
    this.callInner(e, ctx, scopes);
    if (ctx.inLambda || ctx.fixed) {
      const c = e.callee;
      const dep = c.kind === 'Member' && c.obj.kind === 'Name' && c.obj.ref?.kind === 'dep'; // reported by name()
      if (!dep && (e.resolved || (c.kind === 'Name' && (c.ref?.kind === 'prop' || (c.ref?.kind === 'builtin' && ASYNC_BUILTINS.includes(c.name))))))
        if (!this.noWait(ctx, c.kind === 'Name' ? c.name : 'This', e)) this.noAwaitInLambda(ctx, `Calls to ${c.kind === 'Name' ? c.name : 'this'}`, e);
    }
    const awaited = e.resolved || (e.callee.kind === 'Name' && (e.callee.ref?.kind === 'prop' || (e.callee.ref?.kind === 'builtin' && e.callee.name === 'sleep')));
    if (ctx.inView && awaited) this.err('E117', 'A view can\'t call an api or an action while it is being drawn.',
      'Load the data into `state` in `when loaded` or in an action, then show the state in the view.', e);
  }

  viewExpr(e, ctx, scopes) { ctx.inView = (ctx.inView || 0) + 1; this.expr(e, ctx, scopes); ctx.inView--; }

  callInner(e, ctx, scopes) {
    e.args.forEach((a) => this.expr(a.value, ctx, scopes));
    const c = e.callee;
    if (c.kind === 'Member' && c.obj.kind === 'Name') {
      this.expr(c.obj, ctx, scopes);
      const ref = c.obj.ref;
      if (ref?.kind === 'dep') {
        const d = ref.decl;
        let params = null, what = null, names = [];
        if (d.kind === 'Service') { const a = d.actions.find((x) => x.name === c.prop); names = d.actions.map((x) => x.name); what = 'action'; if (a) params = a.params; }
        else if (d.kind === 'Store') { names = Object.keys(STORE_METHODS); what = 'store method'; if (STORE_METHODS[c.prop]) params = STORE_METHODS[c.prop].map((n) => (n.endsWith('?') ? { name: n.slice(0, -1), type: { optional: true } } : { name: n })); }
        else if (d.kind === 'Api' || d.kind === 'Client') {
          names = d.routes.map((x) => x.name); what = 'route';
          const r = d.routes.find((x) => x.name === c.prop);
          if (r) params = r.allParams || routeParams(r, d.kind === 'Api' ? d.baseText : '');
        }
        if (what && !params) {
          const s = suggest(c.prop, names);
          this.err('E107', `${d.name} has no ${what} "${c.prop}".`, s ? `Did you mean "${s}"?` : `Available: ${names.join(', ') || 'none yet'}.`, c, c.prop.length);
          return;
        }
        if (params) { e.resolved = this.args(e, params, `${d.name}.${c.prop}`); e.target = d.kind; }
        return;
      }
      this.methodArgs(e);
      return;
    }
    if (c.kind === 'Name') {
      e.isModel = false; // set on every pass: the incremental compiler reuses syntax trees
      this.expr(c, ctx, scopes);
      const ref = c.ref;
      if (ref?.kind === 'model') {
        const m = ref.decl;
        const fields = [{ name: 'id' }, ...m.fields];
        e.isModel = true;
        let pos = 0;
        const given = new Set();
        for (const a of e.args) {
          if (a.name && !fields.some((f) => f.name === a.name)) {
            const s = suggest(a.name, fields.map((f) => f.name));
            this.err('E109', `${m.name} has no field "${a.name}".`, s ? `Did you mean "${s}"?` : `Fields: ${m.fields.map((f) => f.name).join(', ')}.`, a, a.name.length);
          }
          if (!a.name) { a.field = m.fields[pos]?.name; if (!a.field) this.err('E108', `${m.name} only has ${m.fields.length} fields.`, 'Remove the extra value.', a); pos++; }
          const f = a.name || a.field;
          if (f && given.has(f)) this.err('E108', `${m.name} gets "${f}" twice.`, 'Keep one of the two values.', a);
          given.add(f);
        }
        return;
      }
      if (ref?.kind === 'action') { e.resolved = this.args(e, ref.action.params, c.name); e.target = 'Self'; return; }
      const takes = ref?.kind === 'builtin' && Object.hasOwn(BUILTIN_PARAMS, c.name) ? BUILTIN_PARAMS[c.name] : null;
      e.builtin = takes ? this.args(e, takes.map((name) => ({ name, type: { optional: true } })), c.name).filled : null;
      if (ref?.kind === 'local' || ref?.kind === 'prop') this.noNames(e, c.name);
      return;
    }
    this.expr(c, ctx, scopes);
    if (c.kind === 'Member') this.methodArgs(e);
  }

  // A method of a value (`list.take(3)`) has no parameter names, and what these four don't use would be dropped.
  // Extra values of other methods are reported where the type of the value is known (types.js).
  methodArgs(e) {
    if (e.callee.obj.ref?.kind === 'unknown') return; // reported already
    const m = e.callee.prop, max = { sortBy: 1, take: 1, skip: 1, reversed: 0 };
    if (this.noNames(e, `.${m}`)) return;
    if (Object.hasOwn(max, m) && e.args.length > max[m]) this.err('E108', tooMany(`.${m}`, max[m]), 'Remove the extra value.', e.args[max[m]]);
  }
  noNames(e, label) {
    const a = e.args.find((x) => x.name);
    if (!a) return false;
    this.err('E108', `${label} has no parameter "${a.name}".`, label === '.sortBy' && /^(desc|reverse)/i.test(a.name) ? 'Write `.sortBy(...).reversed()` for the largest first.'
      : `Values are passed to \`${label}\` in order, without names: \`${label}(value)\`.`, a, a.name.length);
    return true;
  }

  args(e, params, label) {
    const order = params.map((p) => p.name);
    const filled = new Array(params.length).fill(null);
    const twice = (i, a) => { if (filled[i]) this.err('E108', `${label} gets "${order[i]}" twice.`, 'Keep one of the two values.', a); };
    let pos = 0;
    for (const a of e.args) {
      if (a.name) {
        const i = order.indexOf(a.name);
        if (i < 0) {
          const s = suggest(a.name, order);
          this.err('E108', `${label} has no parameter "${a.name}".`, s ? `Did you mean "${s}"?` : `Parameters: ${order.join(', ') || 'none'}.`, a, a.name.length);
          continue;
        }
        twice(i, a);
        filled[i] = a;
      } else {
        if (pos >= params.length) { this.err('E108', tooMany(label, params.length), `Parameters: ${order.join(', ') || 'none'}.`, a); continue; }
        twice(pos, a);
        filled[pos++] = a;
      }
    }
    params.forEach((p, i) => {
      if (!filled[i] && !p.default && !p.type?.optional && p.type?.name !== 'action' && params !== STORE_METHODS)
        this.err('E108', `${label} is missing the value for "${p.name}".`, `Pass it like \`${label}(${p.name}: ...)\`.`, e);
    });
    return { order, filled };
  }

  // ---- view ----
  view(nodes, ctx, scope) {
    const scopes = [scope];
    for (const n of nodes) this.vnode(n, ctx, scopes);
  }

  handler(h, ctx, scopes) {
    const target = h.kind === 'Call' ? h.callee : h;
    this.expr(h, ctx, scopes);
    const ok = target.kind === 'Name' && (target.ref?.kind === 'action' || target.ref?.kind === 'prop' || target.ref?.kind === 'local');
    if (!ok) this.err('E113', 'An event must call an action, like `on click save` or `on click remove(todo.id)`.',
      'Define an `action` on the page and call it here.', h);
  }

  vnode(n, ctx, scopes) {
    switch (n.kind) {
      case 'El': {
        if (n.arg) this.viewExpr(n.arg, ctx, scopes);
        // UI kit elements that keep what the user picks need a state to keep it in.
        if (n.tag === 'fields') {
          const t = n.props.find((p) => p.name === 'type')?.value;
          if (!(t?.kind === 'Name' && this.decls.get(t.name)?.kind === 'Model'))
            this.err('E114', '`fields` needs the model to draw, like `fields draft, type Order`.', 'Name a model with `type`.', t || n);
        }
        if (n.tag === 'chart') {
          const t = n.props.find((p) => p.name === 'type')?.value;
          const text = t?.kind === 'Str' && t.parts.every((p) => p.text !== undefined) ? t.parts.map((p) => p.text).join('') : null;
          if (text !== null && !CHART_TYPES.includes(text)) { const s = suggest(text, CHART_TYPES); this.err('E114', `"${text}" is not a chart type.`, s ? `Did you mean "${s}"?` : `Types: ${CHART_TYPES.join(', ')}.`, t); }
          const series = n.props.find((p) => p.name === 'series');
          if (series && (text === 'pie' || text === 'donut')) this.err('E114', `A ${text} chart shows one series, so it can't take \`series\`.`, 'Use type "bar", "hbar", "line" or "area" for several series, or remove `series`.', series.value);
          if (series && series.value.kind === 'List' && !series.value.items.length) this.err('E114', '`series` needs at least one field name, like `series ["sales", "costs"]`.', undefined, series.value);
        }
        if (['modal', 'drawer', 'date', 'autocomplete', 'combobox', 'field', 'fields'].includes(n.tag)) {
          let root = n.arg; while (root && (root.kind === 'Member' || root.kind === 'Index')) root = root.obj;
          if (!n.arg || root?.kind !== 'Name' || root.ref?.kind !== 'state')
            this.err('E112', `\`${n.tag}\` must be bound to a state, like \`${n.tag} ${n.tag === 'modal' || n.tag === 'drawer' ? 'editing' : 'due'}\`.`, n.tag === 'modal' || n.tag === 'drawer' ? 'Declare `state editing = false`; the modal shows while it is true.' : 'Declare the state on the page or component.', n.arg || n);
        }
        if (n.tag === 'tabs' && n.children.some((c) => c.kind === 'El' && c.tag !== 'tab')) this.err('E013', 'Inside `tabs`, each line is a `tab "Name"` with its content indented under it.', undefined, n);
        if (n.tag === 'tab' && !n.arg) this.err('E013', 'A tab needs a name: `tab "Billing"`.', undefined, n);
        if (n.tag === 'upload' && !n.arg) this.err('E112', '`upload` must be bound to page state so it can keep the uploaded file.', 'Declare `state photo = nothing` on the page and write `upload photo`.', n);
        if ((n.tag === 'input' || n.tag === 'checkbox' || n.tag === 'select' || n.tag === 'upload') && n.arg) {
          let root = n.arg;
          while (root.kind === 'Member' || root.kind === 'Index') root = root.obj;
          const hasHandler = n.props.some((p) => p.name === 'on');
          if (!hasHandler && (root.kind !== 'Name' || !['state', 'local'].includes(root.ref?.kind) || !['Page', 'Component'].includes(ctx.kind)))
            this.err('E112', `\`${n.tag}\` must be bound to page state so it can store what the user types.`,
              'Declare `state draft = ""` on the page and write `input draft`.', n.arg);
        }
        for (const p of n.props) {
          if (p.name === 'on') this.handler(p.value, ctx, scopes);
          else this.viewExpr(p.value, ctx, scopes);
        }
        const sc = [...scopes, new Map()];
        for (const c of n.children) this.vnode(c, ctx, sc);
        return;
      }
      case 'On':
        if (n.body) { const inner = [...scopes, new Map()]; for (const s of n.body) this.stmt(s, ctx, inner); }
        else this.handler(n.handler, ctx, scopes);
        return;
      case 'VFor': {
        this.viewExpr(n.iter, ctx, scopes);
        const sc = [...scopes, new Map([[n.var, { kind: 'local' }]])];
        for (const c of n.children) this.vnode(c, ctx, sc);
        return;
      }
      case 'VIf':
        this.viewExpr(n.cond, ctx, scopes);
        for (const c of n.then) this.vnode(c, ctx, scopes);
        if (n.else) for (const c of n.else) this.vnode(c, ctx, scopes);
        return;
      case 'Slot':
        if (n.children) { this.err('E013', `\`slot ${n.name || ''}\` with content only works directly under a component, to fill its \`slot ${n.name || ''}\`.`, undefined, n); return; }
        if (n.name && ctx.kind !== 'Component') { this.err('E013', 'Named slots belong in a component\'s view.', undefined, n); return; }
        if (ctx.kind !== 'Layout' && ctx.kind !== 'Component' && !(ctx.kind === 'Page' && ctx.isParent)) this.err('E013', '`slot` only makes sense inside a layout, a component, or a page that other pages are `inside` (it marks where the content goes).', undefined, n);
        return;
      case 'Comp': {
        const d = this.decls.get(n.name);
        if (!d || d.kind !== 'Component') {
          const s = suggest(n.name, [...this.decls.values()].filter((x) => x.kind === 'Component').map((x) => x.name));
          this.err('E105', `"${n.name}" is not a component.`, s ? `Did you mean "${s}"?` : 'Declare it with `component Name`.', n, n.name.length);
          n.args.forEach((a) => this.expr(a.value, ctx, scopes));
          return;
        }
        n.decl = d;
        if (n.children) for (const c of n.children) {
          if (c.kind === 'Slot' && c.children) {
            // Filling a named slot: the component must have it.
            const slotNames = new Set();
            const walk = (nodes) => { for (const x of nodes || []) { if (x.kind === 'Slot' && x.name) slotNames.add(x.name); walk(x.children); walk(x.then); walk(x.else); } };
            walk(d.view);
            const has = slotNames.has(c.name);
            if (!c.name) this.err('E013', 'Name the slot to fill, like `slot footer`; other lines fill the main `slot`.', undefined, c);
            else if (!has) this.err('E114', `${d.name} has no \`slot ${c.name}\`.`, 'Add `slot ' + c.name + '` to its view, or put these lines directly under the component.', c);
            for (const x of c.children) this.vnode(x, ctx, scopes);
          } else this.vnode(c, ctx, scopes);
        }
        for (const a of n.args) {
          const p = d.takes.find((t) => t.name === a.name);
          if (!p) { const s = suggest(a.name, d.takes.map((t) => t.name)); this.err('E114', `${d.name} doesn't take "${a.name}".`, s ? `Did you mean "${s}"?` : `It takes: ${d.takes.map((t) => t.name).join(', ') || 'nothing'}.`, a); }
          if (p?.type?.name === 'action') this.handler(a.value, ctx, scopes); else this.viewExpr(a.value, ctx, scopes);
        }
        for (const p of d.takes) if (!p.default && !p.type?.optional && !n.args.some((a) => a.name === p.name))
          this.err('E114', `${d.name} needs "${p.name}".`, `Add \`${p.name}: ...\`.`, n);
        return;
      }
    }
  }
}

function countStatements(body) {
  let n = 0;
  for (const s of body || []) { n++; for (const k of ['then', 'else', 'body', 'handler']) if (Array.isArray(s[k])) n += countStatements(s[k]); }
  return n;
}

function layerMessage(from, to) {
  const who = `${LAYER_WORD[from.kind]} ${from.kind.toLowerCase()}`;
  return `${an(who)[0].toUpperCase()}${an(who).slice(1)} (${from.name}) can't use the ${LAYER_WORD[to.kind]} layer directly (${to.name} is ${an(to.kind.toLowerCase())}).`;
}
function layerHint(from, to) {
  const rules = {
    Page: 'Pages talk to the backend only through an `api`. Flow: page → api → service → store/client.',
    Api: 'Apis are thin: they call a `service`, which holds the business logic.',
    Service: 'Services may use stores (data), clients (network) and other services.',
    Component: 'Components only display what they are given with `takes`.',
    Layout: 'Layouts only arrange pages.',
  };
  return rules[from.kind] || `Allowed: ${(LAYERS[from.kind] || []).join(', ') || 'nothing'}.`;
}
