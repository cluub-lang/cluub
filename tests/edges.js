// Edges of the language: small programs that once compiled to something else than they say, or that stopped the
// compiler. Each is a program (its tests must pass), an error it must give, or text the formatter must keep.
import { compile, format, fix, generateTests, formatAll } from '../compiler/index.js';
import { rename } from '../compiler/fix.js';
import { runMutation } from '../compiler/mutate.js';
import { scopeCss } from '../compiler/css.js';
import { runTests } from '../runtime/testing.js';

const T = (body) => `test "t"\n${body.split('\n').map((l) => `  ${l}`).join('\n')}\n`;

// These compile, and their tests pass.
const WORKS = {
  'the variable of a for loop and the error of a catch can be changed': T('let out = []\nfor x in [1, 2]\n  x = x + 1\n  out.add(x)\ntry\n  fail "no"\ncatch problem\n  problem = "changed"\n  out.add(problem)\nexpect out is [2, 3, "changed"]'),
  'a component state starts from an earlier state': 'component C\n  takes n: number\n  state a = n + 1\n  state b = a * 2\n  view\n    text "b={b}"\n\npage P at "/"\n  view\n    C n: 1\n\n' + T('render P\nexpect screen has "b=4"'),
  'sortBy puts nothing last': T('let xs = [{n: 3}, {n: nothing}, {n: 1}, {n: 2}, {n: nothing}]\nexpect xs.sortBy(x => x.n).map(x => x.n) is [1, 2, 3, nothing, nothing]\nexpect [{n: "b"}, {n: nothing}, {n: "a"}].sortBy(x => x.n).map(x => x.n) is ["a", "b", nothing]'),
  'email, url and date fields left out are nothing': 'model A\n  t: text\n  e: email\n  u: url\n  d: date\n\n' + T('let a = A()\nexpect a.t is ""\nexpect a.e is nothing\nexpect a.u is nothing\nexpect a.d is nothing'),
  'a fake answers with an action': 'client C at "http://x.test"\n  get f at "/f"\n\nservice S\n  action one() -> number\n    return 1\n\n' + T('fake C.f returns S.one()\nexpect C.f() is 1'),
  'methods and names that JavaScript objects have too': 'model A\n  toString: text\n\nservice S\n  action hasOwnProperty(valueOf: number) -> number\n    return valueOf\n\n' + T('expect A(toString: "x").toString is "x"\nexpect S.hasOwnProperty(3) is 3\nlet n = 5\nexpect n.toString() is "5"'),
  'an object can have the key __proto__': T('let o = {"__proto__": 1, b: 2}\nexpect json(o) has "__proto__"\nexpect o.b is 2'),
  'a local can change its type': 'service S\n  action a(x: text) -> number\n    x = number(x)\n    return x - 1\n  action b() -> number\n    let x = ""\n    let last = 0\n    for i in [1, 2]\n      if i > 1\n        last = x * 2\n      x = i\n    return last\n\n' + T('expect S.a("3") is 2\nexpect S.b() is 2'),
  'a schedule runs an action whose values are optional': 'service S\n  every "1 hour" run clean\n  action clean(n: number?)\n    log "clean"\n',
  'let in an event may reuse the name of the loop': 'page P at "/"\n  state got = 0\n  view\n    for row in [1]\n      button "Go"\n        on click\n          let row = 5\n          got = row\n    text "got {got}"\n\n' + T('render P\nclick "Go"\nexpect screen has "got 5"'),
  'an input can be bound to an item of a list': 'page P at "/"\n  state xs = ["a", "b"]\n  view\n    input xs[1], placeholder "Second"\n    text xs.join("+")\n\n' + T('render P\ntype "z" into "Second"\nexpect screen has "a+z"'),
  'a line break after a backslash at the end of a text': T('let a = """\n  foo\\\n"""\nexpect a is "foo"'),
  'stream ai can pass a value it waits for': 'service S\n  action name() -> text\n    return "n"\n  action keep(who: text, reply: text)\n    log who\n  action go()\n    return stream ai "hi" then keep(name())\n\n' + T('expect S.name() is "n"'),
  'a file that starts with a byte order mark': '\uFEFF' + T('expect yes'),
  'an api refuses nothing in a list of values': 'api A at "/a"\n  post x at "/x" with tags: list of text, others: list of text?\n    return tags.count\n\n' + T('let good = request post "/a/x" with {tags: ["a", "b"], others: [nothing]}\nlet gap = request post "/a/x" with {tags: ["a", nothing], others: []}\nexpect good.status is 200\nexpect gap.status is 400'),
  'a button is found by the words on it': 'page P at "/"\n  state n = 0\n  view\n    button "  Add   one ", on click add\n    text "n={n}"\n  action add()\n    n = n + 1\n\n' + T('render P\nclick "  Add   one "\nexpect screen has "n=1"'),
};

// These don't, and say why.
const REFUSED = {
  'two parameters with one name': ['E115', 'service S\n  action a(x: number, x: number)\n    log x\n'],
  'two values of a quick function with one name': ['E115', T('let f = (a, a) => a')],
  'two parameters of a route with one name': ['E115', 'api A at "/a"\n  post x at "/x" with n: number, n: text\n    return n\n'],
  'two properties with one name': ['E115', 'component C\n  takes a: text, a: number\n  view\n    text a\n'],
  'an action called constructor': ['E103', 'service S\n  action constructor()\n    log 1\n'],
  'a field called toJSON': ['E103', 'model A\n  toJSON: text\n'],
  'a word of JavaScript objects is no name': ['E105', T('expect constructor is 1')],
  'a word of JavaScript objects is no store method': ['E107', 'model A\n  n: text\n\nstore As holds A\n\n' + T('As.toString()')],
  'a word of JavaScript objects is no design token': ['E129', 'theme X\n  constructor "red"\n'],
  'an unknown name in the rule of a field': ['E105', 'model A\n  n: number, min smallest\n'],
  'a secret in the rule of a field': ['E141', 'model A\n  n: number, min env.LEAST\n'],
  'a call that waits in a store permission': ['E141', 'model A\n  n: text\n\nstore As holds A\n  allow read when checkPassword(item.n, "x")\n'],
  'a quick function as a store permission': ['E131', 'model A\n  n: text\n\nstore As holds A\n  allow read when a => a.n is user.id\n'],
  'an unknown name in the default of a client route': ['E105', 'client C at "http://x.test"\n  get f at "/f" with n: number = missing\n'],
  'an expression in the name of a value': ['E010', T('let k = "a"\nlet o = {"{k}": 1}')],
  'an element followed by a minus': ['E013', 'page P at "/"\n  view\n    divider\n    - 1\n'],
};

export async function runEdges(ok, bad) {
  const check = async (name, fn) => { let r; try { r = await fn(); } catch (e) { r = e.stack; } if (r === true) ok(name); else bad(name, String(r)); };
  const run = async (files) => {
    const r = compile(files);
    if (!r.ok) return formatAll(r.diagnostics.filter((d) => d.severity === 'error'), r.sources);
    new Function('R', r.server); new Function('R', r.client);
    const log = console.log; console.log = () => {};
    let res; try { res = await runTests({ serverCode: r.server, clientCode: r.client }); } finally { console.log = log; }
    return !res.failed || res.results.filter((t) => t.error || t.ok === false).map((t) => `${t.name}: ${t.error?.message || t.error}`).join('\n');
  };
  for (const [name, src] of Object.entries(WORKS)) await check(name, () => run({ 'main.clb': src }));
  for (const [name, [code, src]] of Object.entries(REFUSED)) await check(`${name}: ${code}`, () => {
    const got = compile({ 'main.clb': src }).diagnostics.filter((d) => d.severity === 'error').map((d) => d.code);
    return got.includes(code) || `got ${got.join(', ') || 'no error'}`;
  });

  await check('the formatter keeps `text max - 1` and `text max -1` apart', () => {
    const src = 'page P at "/"\n  state max = 3\n  view\n    text max - 1\n    text max -1\n    text max-1\n';
    const out = format(src);
    return out === src.replace('max-1', 'max - 1') && format(out) === out || out;
  });
  await check('the formatter keeps what a property word after an element means', () => {
    const wrong = [];
    for (const w of ['to', 'label', 'search', 'type', 'min']) for (const minus of [' - 1', ' -1', '-1']) {
      const src = `page P at "/"\n  state ${w} = 5\n  view\n    text ${w}${minus}\n`, js = (s) => compile({ 'main.clb': s }).client;
      if (js(src) !== js(format(src))) wrong.push(w + minus);
    }
    return wrong.length === 0 || wrong.join(', ');
  });
  await check('cluub fix corrects the first line of a file with a byte order mark', () => {
    const out = fix({ 'main.clb': '\uFEFFstore Notes holds Nte\n\nmodel Note\n  title: text\n' }).files['main.clb'];
    return out?.startsWith('\uFEFFstore Notes holds Note\n') || out || 'not fixed';
  });
  await check('renaming finds names in texts inside texts', () => {
    const src = 'service S\n  action sum(rows: list of any) -> text\n    return """{rows.map(r => "{r.total}")} {rows.count}"""\n';
    return rename({ a: src }, 'total', 'amount')?.files.a === src.replace('r.total', 'r.amount');
  });
  await check('cluub fix names a moved test after its title', () => {
    const moved = fix({ 'a.clb': 'test "Adds a/b"\n  expect yes\n' }, { enforceFolders: true }).moves.map((m) => m.to).join();
    return moved === 'tests/adds-a-b.test.clb' || moved;
  });
  await check('component styles may hold braces and comment marks in quotes', () => {
    const css = scopeCss('K', '.a::before { content: "}{ /* x */" } /* gone } */ .b { color: red }');
    return css === '.a[data-c="K"]::before { content: "}{ /* x */" }\n.b[data-c="K"] { color: red }\n' || css;
  });
  await check('generated tests: models that hold themselves, rules together, odd texts', async () => {
    const files = { 'main.clb': `model Comment
  text: text, required
  replies: list of Comment
  parent: Comment?

model Size
  code: text, one of ["S", "M"], min 1, max 3
  mail: email, one of ["a@b.co", "c@d.co"]

service S
  action a(n: number, xs: list of text) -> number
    require n is not empty, "n"
    require xs.count > 1.5, "more"
    return xs.count

page P at "/"
  view
    text "back \\\\ slash"
    button "One\\nTwo", on click go
  action go()
    log "x"
` };
    const r = compile(files);
    return run({ ...files, ...generateTests(r.decls) });
  });
  await check('cluub test --mutate ends when a change makes a loop endless', async () => {
    const files = { 'services/s.clb': 'service S\n  action next(n: number) -> number\n    return n + 1\n  action count(to: number) -> number\n    let n = 0\n    while n < to\n      n = S2.same(n)\n    return n\n'.replace('S2.same', 'next'), 'tests/a.test.clb': 'test "counts"\n  expect S.count(3) is 3\n' };
    const m = await runMutation({ files, runTests });
    return m.killed >= 2 || JSON.stringify(m);
  });
}
