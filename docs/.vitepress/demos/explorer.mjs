// Writes a small Cluub page for an example that has none, so that readers can use it: a form for a model, a table and
// a form for a store, inputs and a Run button for every action of a service, a Send button for every api route, live
// values for a component, and so on. The page is ordinary Cluub, checked and run like any other program.
import { lit } from '../../../compiler/testgen.js';

// Friendly values to start with, by the name of a field or parameter: one for each of two sample items.
const WORDS = {
  title: ['Buy milk', 'Water the plants'], name: ['Ada Lovelace', 'Grace Hopper'], subject: ['App crashes on login', 'Dark mode, please'],
  body: ['It closes right after I sign in.', 'A dark theme would be easier on my eyes.'], message: ['The export button crashes', 'How do I change my plan?'],
  text: ['Ship it on Friday.', 'Ask Grace about the demo.'], note: ['Leave it at the door', 'Gift wrap, please'], notes: ['Ada writes the docs. Grace tests the release.', 'Nothing new.'],
  question: ['What is Cluub?', 'Is it free?'], topic: ['tea', 'coffee'], report: ['The app closes when I log in', 'Please add a dark theme'],
  item: ['Tea', 'Coffee'], city: ['Berlin', 'Lisbon'], country: ['DE', 'PT'], street: ['Main Street 1', 'Harbour Road 7'], place: ['Berlin, Germany', 'Lisbon, Portugal'],
  company: ['Analytical Engines', 'Compilers Ltd'], author: ['Frank Herbert', 'Andy Weir'], password: ['correct-horse-battery', 'correct-horse-battery'],
  currency: ['USD', 'GBP'], owner: ['1', '2'], plan: ['pro', 'free'], role: ['user', 'user'], summary: ['A short summary.', 'Another summary.'],
  emailText: ["Hi, I'm Ada from Analytical Engines. We'd like 20 licences, budget 5000 EUR.", 'Hello'], article: ['Tea is a drink made by pouring hot water over leaves.', 'Coffee is brewed from roasted beans.'],
  raw: ['3', '4'], caption: ['to do', 'done'], label: ['Save', 'Send'], size: ['large', 'small'], department: ['Ops', 'Sales'], comment: ['Great', 'Fine'], customer: ['Ada', 'Grace'],
  zip: ['10115', '1100'], slug: ['buy-milk', 'water-the-plants'], pattern: ['yyyy-MM-dd', 'dd.MM.yyyy'],
  email: ['ada@example.com', 'grace@example.com'], customerName: ['Ada Lovelace', 'Grace Hopper'], ownerName: ['Ada Lovelace', 'Grace Hopper'], content: ['Hello! What do you sell?', 'We sell books about computers.'], status: ['open', 'done'], priority: ['normal', 'urgent'],
  category: ['question', 'bug'], passwordHash: ['(a hash)', '(a hash)'], source: ['Name: Ada Lovelace, email ada@example.com', 'Name: Grace Hopper'], phone: ['+49 30 1234567', '+351 21 7654321'], problem: ['The lamp flickers', 'The zip is stuck'],
  details: ['It started last week.', 'It is urgent.'], reply: ['Thanks, we are on it.', 'It is fixed now.'], task: ['Write the docs', 'Test the release'], search: ['tea', ''], query: ['tea', 'coffee'], first: ['Ada', 'Grace'], last: ['Lovelace', 'Hopper'], from: ['EUR', 'USD'], to: ['USD', 'EUR'],
};
const NUMBERS = { amount: [20, 40], total: [20, 45], price: [12, 40], age: [36, 45], stars: [5, 4], seats: [2, 1], capacity: [20, 8], booked: [3, 0], balance: [100, 20], credits: [10, 0], year: [1965, 2021], n: [10, 20], latitude: [52.52, 38.72], longitude: [13.41, -9.14], lat: [52.52, 38.72], lon: [13.41, -9.14], start: [5, 3], a: [10, 9], b: [4, 3], value: [3, 5], count: [2, 3], score: [700, 640], temperature: [21.5, 15.8], tasks: [3, 0] };
const LONG = ['body', 'message', 'text', 'note', 'notes', 'article', 'emailText', 'source', 'report', 'emailBody'];

const fixed = (e) => (!e ? undefined : e.kind === 'Num' || e.kind === 'Bool' ? e.value : e.kind === 'Str' && e.parts.every((p) => p.text !== undefined) ? e.parts.map((p) => p.text).join('')
  : e.kind === 'List' ? (e.items.map(fixed).includes(undefined) ? undefined : e.items.map(fixed)) : undefined);
const rule = (f, name) => f.constraints?.find((c) => c.name === name);

// The i-th sample value (0 or 1) of a field or parameter.
export function sample(f, models, i = 0, inside = []) {
  const t = f.type?.name || 'any', options = fixed(rule(f, 'one')?.value ?? rule(f, 'one of')?.value ?? rule(f, 'oneOf')?.value);
  if (options?.length) return options[i % options.length];
  const min = fixed(rule(f, 'min')?.value), max = fixed(rule(f, 'max')?.value);
  if (t === 'bool') return i === 1;
  if (t === 'number') { const v = NUMBERS[f.name]?.[i] ?? 20 + 15 * i; return Math.min(max ?? Infinity, Math.max(min ?? -Infinity, v)); }
  if (t === 'email') return ['ada@example.com', 'grace@example.com'][i];
  if (t === 'url') return ['https://example.com', 'https://example.com/guide'][i];
  if (t === 'date') return ['2026-12-01', '2026-12-24'][i];
  if (t === 'id' || /^id$|Id$/.test(f.name)) return String(i + 1);
  if (t === 'text') { const v = WORDS[f.name]?.[i] ?? (/photo|image|picture/i.test(f.name) || f.name === 'url' ? '/photos/sample.jpg' : [`Sample ${words(f.name)}`, `Another ${words(f.name)}`][i]); return max && v.length > max ? v.slice(0, max) : v; }
  if (t === 'list') return f.type.of && (f.type.of.name === 'any' || (models[f.type.of.name] && inside.includes(f.type.of.name))) ? [] : [0, 1].map((k) => sample({ name: singular(f.name), type: f.type.of || { name: 'text' } }, models, k, inside));
  if (models[t]) return inside.includes(t) ? null : sampleItem(models[t], models, i, inside);
  return t === 'file' ? null : {};
}
export function sampleItem(model, models, i = 0, inside = [], withId = false) {
  const out = withId ? { id: String(i + 1) } : {};
  for (const f of model.fields) {
    const d = fixed(f.default);
    // The first item keeps the defaults the model gives; a default that is worked out (today()) is left to the model.
    if (f.default && (d === undefined || (i === 0 && f.type.name !== 'number') || d === '' || Array.isArray(d))) { if (d !== undefined) out[f.name] = d; continue; }
    const v = sample(f, models, i, [...inside, model.name]);
    if (v !== null) out[f.name] = v;
  }
  return out;
}
const words = (name) => name.replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase();
const singular = (name) => name.replace(/s$/, '');
const pascal = (name) => name[0].toUpperCase() + name.slice(1);
const camel = (name) => name[0].toLowerCase() + name.slice(1);
const typeText = (t) => (!t ? 'any' : `${t.name === 'list' ? `list of ${typeText(t.of)}` : t.name}`);
const quote = (s) => lit(String(s));
const usesStream = (a) => { let found = false; JSON.stringify(a.body, (k, v) => { if (v && typeof v === 'object' && /^Stream/.test(v.kind || '')) found = true; if (k === 'stream' && v === true) found = true; return k === 'ref' || k === 'resolved' ? undefined : v; }); return found; };

// A page under construction.
class Page {
  constructor() { this.uses = new Set(); this.states = []; this.loaded = []; this.changes = []; this.actions = []; this.view = []; this.extra = []; this.layout = null; }
  toString() {
    const lines = ['page DemoPage at "/"'];
    if (this.layout) lines.push(`  layout ${this.layout}`);
    if (this.uses.size) lines.push(`  uses ${[...this.uses].join(', ')}`);
    lines.push(...this.states.map((s) => `  state ${s}`));
    if (this.loaded.length) lines.push('', '  when loaded', ...this.loaded.map((l) => `    ${l}`));
    for (const c of this.changes) lines.push('', ...c.map((l) => `  ${l}`));
    for (const a of this.actions) lines.push('', ...a.map((l) => `  ${l}`));
    lines.push('', '  view', ...this.view.map((l) => `    ${l}`));
    return `${[...this.extra, lines.join('\n')].join('\n\n')}\n`;
  }
}

// The input for one value: its state and the lines that draw it. Null for a value readers can't type (it is shown).
function control(page, state, f, models, value) {
  const t = f.type?.name || 'any', label = quote(words(f.name));
  if (t === 'file') { page.states.push(`${state} = nothing`); return [`upload ${state}, label ${label}`]; }
  page.states.push(`${state} = ${lit(value)}`);
  if (models[t]) return [`fields ${state}, type ${t}`];
  if (t === 'bool') return [`label ${label}`, `  checkbox ${state}`];
  if (t === 'list' || t === 'any') return [`text ${quote(`${words(f.name)}: `).slice(0, -1)}{json(${state})}", style muted, class "demo-value"`];
  const long = LONG.includes(f.name) ? ', multiline' : '';
  const kind = { number: 'number', email: 'email' }[t];
  return [`field ${state}, label ${label}${kind ? `, type "${kind}"` : ''}${long && !kind ? long : ''}`];
}

// One thing to run: inputs, a button and what came back. call: { title, note, button, params, run(args), stream }
function runCard(page, i, call, models) {
  const id = `call${i + 1}`, got = `answer${i + 1}`, failed = `failure${i + 1}`, states = call.params.map((p) => `${id}${pascal(p.name)}`);
  const inputs = call.params.flatMap((p, k) => control(page, states[k], p, models, call.value(p)));
  page.states.push(`answer${i + 1} = ""`, `failure${i + 1} = ""`);
  const args = states.join(', ');
  page.actions.push([`action run${pascal(id)}()`, `  ${failed} = ""`, `  ${got} = ""`, '  try',
    ...(call.stream ? [`    stream ${call.target}(${args}) into ${got}`] : [`    let answer = ${call.target}(${args})`, '    if answer is nothing', `      ${got} = "Done. It returned nothing."`, '    else', `      ${got} = json(answer)`]),
    '  catch problem', `    ${failed} = "{problem.status}: {problem.message}"`]);
  page.view.push('card', `  text ${quote(call.title)}, class "demo-call"`, ...inputs.map((l) => `  ${l}`), `  button ${quote(call.button)}, on click run${pascal(id)}, style primary`,
    `  if ${failed} is not empty`, `    text ${failed}, class "demo-problem"`, `  if ${got} is not empty`, `    text ${got}, class "demo-answer"`);
}

const startValue = (p, models) => { const d = fixed(p.default); return d !== undefined && d !== null && d !== '' ? d : sample(p, models); };
const signature = (p) => { const d = fixed(p.default); return `${p.name}: ${typeText(p.type)}${d !== undefined ? ` = ${lit(d)}` : p.type?.optional || p.default || !p.type ? '?' : ''}`; };

// Tables with what the stores hold, kept up to date by the live updates of the app itself.
function storeTables(page, stores, models, { edit = false } = {}) {
  if (!stores.length) return;
  const service = ['service DemoStoreService', `  uses ${stores.map((s) => s.name).join(', ')}`], api = ['api DemoStoreApi at "/demo-stores"', '  uses DemoStoreService'];
  page.uses.add('DemoStoreApi');
  for (const s of stores) {
    const v = `rows${s.name}`, model = models[s.holds], columns = model.fields.filter((f) => !['list', 'file'].includes(f.type.name) && !models[f.type.name]).map((f) => f.name);
    service.push('', `  action all${s.name}() -> any`, `    return ${s.name}.all()`);
    api.push('', `  get all${s.name} at "/${s.name}"`, `    return DemoStoreService.all${s.name}()`);
    page.states.push(`${v} = []`);
    page.loaded.push(`${v} = DemoStoreApi.all${s.name}()`);
    page.changes.push([`when "${s.name}" changes`, `  ${v} = DemoStoreApi.all${s.name}()`]);
    if (edit) {
      const draft = `draft${s.name}`, item = sampleItem(model, models, 0); // the table starts with the second sample item, so this one is new
      service.push('', `  action add${s.name}(item: ${s.holds}) -> any`, `    return ${s.name}.add(item)`, '', `  action remove${s.name}(id: text)`, `    ${s.name}.remove(id)`);
      api.push('', `  post add${s.name} at "/${s.name}" with item: ${s.holds}`, `    return DemoStoreService.add${s.name}(item)`, '', `  delete remove${s.name} at "/${s.name}/{id}"`, `    DemoStoreService.remove${s.name}(id)`);
      page.states.push(`${draft} = ${lit(item)}`);
      page.actions.push([`action add${s.name}()`, `  DemoStoreApi.add${s.name}(${draft})`], [`action remove${s.name}(id: text)`, `  DemoStoreApi.remove${s.name}(id)`]);
      page.view.push('card', `  text "${s.name}.add({s.holds}(...))", class "demo-call"`.replace('{s.holds}', s.holds), `  fields ${draft}, type ${s.holds}`, `  button "Add", on click add${s.name}, style primary`);
    }
    page.view.push(`table ${v}, columns ${lit(['id', ...columns])}, label "${s.name} holds"`);
    if (edit) page.view.push(`for item in ${v}`, `  button "Remove {item.id}", on click remove${s.name}(item.id), style ghost`);
  }
  page.extra.push(service.join('\n'), api.join('\n'));
}

const PARTS = {
  api(page, apis, all) {
    let i = 0;
    for (const a of apis) {
            for (const r of a.routes) {
        const address = `${a.baseText}${r.pathText === '/' ? '' : r.pathText}`;
        if (r.method === 'OAUTH') { page.view.push('card', `  text ${quote(`GET ${address}`)}, class "demo-call"`, `  link "Sign in with ${r.provider}" to ${quote(address)}`); continue; }
        page.uses.add(a.name);
        runCard(page, i++, { title: `${r.method} ${address}`, button: 'Send', params: r.allParams, target: `${a.name}.${r.name}`, value: (p) => startValue(p, all.models), stream: false }, all.models);
      }
    }
  },
  service(page, services, all) {
    const api = ['api DemoApi at "/demo"', `  uses ${services.filter((s) => s.actions.length).map((s) => s.name).join(', ')}`];
    let i = 0;
    for (const s of services) for (const a of s.actions) {
      const stream = usesStream(a);
      api.push('', `  post call${i + 1} at "/${i + 1}"${a.params.length ? ` with ${a.params.map(signature).join(', ')}` : ''}`, `    return ${s.name}.${a.name}(${a.params.map((p) => p.name).join(', ')})`);
      runCard(page, i, { title: all.fragment && s.name === 'Example' ? (a.name === 'example' ? 'These lines' : a.name) : `${s.name}.${a.name}`, button: 'Run', params: a.params, target: `DemoApi.call${i + 1}`, value: (p) => startValue(p, all.models), stream }, all.models);
      i++;
    }
    if (i) { page.uses.add('DemoApi'); page.extra.push(api.join('\n')); }
    else page.view.push(...services.flatMap((s) => [`text "${s.name} uses ${s.uses.map((u) => u.name).join(', ')}."`]));
  },
  client(page, clients, all) {
    const service = ['service DemoCalls', `  uses ${clients.map((c) => c.name).join(', ')}`];
    const actions = [];
    for (const c of clients) for (const r of c.routes) {
      const params = r.allParams.map((p) => ({ ...p, type: p.type?.name === 'any' ? { name: 'any', optional: true } : p.type }));
      actions.push({ name: `${camel(c.name)}${pascal(r.name)}`, params, title: `${c.name}.${r.name}` });
      service.push('', `  action ${camel(c.name)}${pascal(r.name)}(${params.map(signature).join(', ')}) -> any`, `    return ${c.name}.${r.name}(${params.map((p) => p.name).join(', ')})`);
    }
    const api = ['api DemoApi at "/demo"', '  uses DemoCalls'];
    actions.forEach((a, i) => {
      api.push('', `  post call${i + 1} at "/${i + 1}"${a.params.length ? ` with ${a.params.map(signature).join(', ')}` : ''}`, `    return DemoCalls.${a.name}(${a.params.map((p) => p.name).join(', ')})`);
      runCard(page, i, { title: a.title, button: 'Call', params: a.params, target: `DemoApi.call${i + 1}`, value: (p) => startValue(p, all.models) }, all.models);
    });
    page.uses.add('DemoApi');
    page.extra.push(service.join('\n'), api.join('\n'));
  },
  store(page, stores, all) { storeTables(page, stores, all.models, { edit: true }); },
  model(page, list, all) {
    const service = ['service DemoModels'], api = ['api DemoApi at "/demo"', '  uses DemoModels'];
    list.forEach((m, i) => {
      service.push('', `  action make${m.name}(item: ${m.name}) -> any`, '    return item');
      api.push('', `  post make${m.name} at "/${m.name}" with item: ${m.name}`, `    return DemoModels.make${m.name}(item)`);
      const only = { name: 'item', type: { name: m.name } };
      runCard(page, i, { title: `${m.name}(...)`, button: `Create ${m.name}`, params: [only], target: `DemoApi.make${m.name}`, value: () => sampleItem(m, all.models) }, all.models);
    });
    page.uses.add('DemoApi');
    page.extra.push(service.join('\n'), api.join('\n'));
  },
  component(page, list, all) {
    let i = 0, heard = false;
    for (const c of list) {
      const props = [], controls = [];
      for (const p of c.takes) {
        const t = p.type?.name;
        if (t === 'action') { props.push(`${p.name}: heard${pascal(p.name)}`); heard = true;
          if (!page.actions.some((a) => a[0].startsWith(`action heard${pascal(p.name)}(`))) page.actions.push([`action heard${pascal(p.name)}(value: any = nothing)`, '  if value is nothing', `    heard = "${p.name} was called"`, '  else', `    heard = "${p.name} was called with {value}"`]);
          continue; }
        const state = `value${++i}${pascal(p.name)}`, withId = (v) => (all.models[t] ? { id: '1', ...v } : t === 'list' && all.models[p.type.of?.name] ? v.map((x, k) => ({ id: String(k + 1), ...x })) : v);
        const lines = control(page, state, p, all.models, withId(startValue(p, all.models)));
        if (['text', 'number', 'bool'].includes(t) && !String(startValue(p, all.models)).startsWith('/photos/')) controls.push(...lines);
        props.push(`${p.name}: ${state}`);
      }
      if (controls.length) page.view.push('card, class "demo-values"', `  text "Change what ${c.name} takes:", class "demo-call"`, ...controls.map((l) => `  ${l}`));
      page.view.push(`${c.name}${props.length ? ` ${props.join(', ')}` : ''}`);
      if (hasSlot(c)) page.view.push('  text "This text fills the slot."');
    }
    if (heard) { page.states.push('heard = ""'); page.view.push('if heard is not empty', '  text heard, class "demo-answer"'); }
  },
  layout(page, list) {
    const l = list.at(-1);
    page.layout = l.name;
    page.view.push('heading "Home"', `text "This is a page. The layout ${l.name} is around it."`);
    const links = new Set();
    JSON.stringify(l.view ?? l.body ?? l, (k, v) => { if (k !== 'ref' && typeof v === 'string' && /^\/[\w/-]+$/.test(v)) links.add(v); return k === 'ref' || k === 'resolved' ? undefined : v; });
    [...links].filter((x) => !/\.\w+$/.test(x)).forEach((to, i) => page.extra.push(`page DemoInner${i + 1} at "${to}"\n  layout ${l.name}\n\n  view\n    heading "${pascal(to.split('/').pop())}"\n    text "Another page with the same layout."\n    link "Back home" to "/"`));
  },
  theme(page, list) {
    page.states.push('name = "Ada"');
    list.forEach((t) => page.actions.push([`action use${t.name}()`, `  use theme "${t.name}"`]));
    page.view.push('row', ...list.map((t) => `  button "Use ${t.name}", on click use${t.name}`), 'card', '  subheading "Order 7"', '  text "Two cups of tea for {name}"', '  input name, placeholder "Name"', '  row', '    button "Pay", style primary', '    button "Cancel", style ghost', '    badge "open"', 'text "Theme: {currentTheme}", style muted');
  },
  app(page, [app]) {
    const settings = Object.entries(app.settings).map(([k, e]) => [k, fixed(e) ?? `env.${e.prop || e.name || ''}`]).filter(([k]) => k !== 'about');
    page.view.push(`heading "${app.name}"`);
    const about = fixed(app.settings.about) ?? (typeof app.about === 'string' ? app.about : fixed(app.about));
    if (about) page.view.push(`text ${quote(about)}, style muted`);
    if (settings.some(([k]) => k.startsWith('ai'))) {
      page.extra.push('service DemoAi\n  action ask(question: text) -> text\n    return ask ai question', 'api DemoApi at "/demo"\n  uses DemoAi\n\n  post ask at "/" with question: text\n    return DemoAi.ask(question)');
      page.uses.add('DemoApi');
      page.states.push('question = "What is Cluub?"', 'answer = ""', 'asked = 0');
      page.actions.push(['action ask()', '  answer = DemoApi.ask(question)', '  asked = asked + 1']);
      if (settings.some(([k, v]) => k === 'aiKeys' && v !== 'server')) page.view.push('aikey');
      page.view.push('field question, label "Ask the AI"', 'button "Ask", on click ask, style primary', 'if answer is not empty', '  text answer, class "demo-answer"', '  text "Asked {asked} times", style muted');
    }
    page.view.push(...(settings.length ? ['subheading "Settings"', 'list', ...settings.map(([k, v]) => `  item ${quote(`${k}: ${v}`)}`)] : ['text "Every setting has its default."', 'text "This app has no pages yet: add one with `page Home at \\"/\\"`."']));
  },
};
const hasSlot = (c) => { let found = false; JSON.stringify(c, (k, v) => { if (v && v.kind === 'Slot' && !v.name) found = true; return k === 'ref' || k === 'resolved' ? undefined : v; }); return found; };

// The page for the declarations an example shows. The highest layer it has is the one readers use.
export function explore(decls, { shown, fragment = false, old = null }) {
  const page = new Page(), of = (kind) => decls.filter((d) => d.kind === kind && shown.includes(d.name));
  const models = Object.fromEntries(decls.filter((d) => d.kind === 'Model').map((d) => [d.name, d])), all = { models, fragment };
  const kind = ['Component', 'Layout', 'Api', 'Service', 'Client', 'Store', 'Model', 'Theme', 'App'].find((k) => of(k).length);
  if (!kind) throw new Error('There is nothing to show: add a page in the demo marker.');
  if (old) for (const [name, rows] of Object.entries(old)) { page.states.push(`old${name} = ${lit(rows)}`); page.view.push(`text "Saved before the upgrade:", class "demo-call"`, `text json(old${name}), class "demo-answer"`, 'text "After the upgrade:", class "demo-call"'); }
  PARTS[kind.toLowerCase()](page, of(kind), all);
  if (kind === 'Api' || kind === 'Service') storeTables(page, decls.filter((d) => d.kind === 'Store' && models[d.holds]), models);
  return page.toString();
}
