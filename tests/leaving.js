// Pages while the visitor leaves them, and the commands that change a project's files: nothing acts on a page that is
// gone, and no command loses a file or stored data. Part of `node tests/run.js faults`.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, execFile } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { compile, formatAll } from '../compiler/index.js';
import { bootClient, textOf } from '../runtime/client.js';
import { dockerFiles } from '../cli/docker.js';
import { testDocument, parseHtml } from './dom.js';

const MAIN = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'cli', 'main.js');
const wait = (ms = 5) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms = 10000) => { for (const end = Date.now() + ms; Date.now() < end; await wait(20)) if (await fn()) return true; return false; };

function boot(src, { request = async () => ({ status: 200, body: null }), start = '/' } = {}) {
  const r = compile({ 'main.clb': src });
  if (!r.ok) throw new Error(formatAll(r.diagnostics.filter((d) => d.severity === 'error'), r.sources));
  const root = parseHtml(''), nav = [], app = bootClient(r.client, { root, doc: testDocument(), request, onNavigate: (to) => nav.push(to) }).start(start);
  return { app, root, nav, text: () => textOf(app.tree) };
}
const API = `service S
  action rows() -> list of text
    return ["a"]

api A at "/a"
  uses S
  get rows at "/rows"
    return S.rows()
  post save at "/save" with name: text
    return S.rows()

page Other at "/other"
  state name = ""
  view
    text "other {query.next} {query.tab}"
    field name

`;

function folder(files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cluub-leaving-'));
  for (const [f, text] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), text); }
  return dir;
}
const cli = (dir, ...args) => new Promise((resolve) => execFile(process.execPath, [MAIN, ...args], { cwd: dir }, (e, out, err) => resolve({ code: e ? e.code : 0, out: out + err })));

export function leavingTests(test, same) {
  test('pages: what a page still does after the visitor left it changes nothing on the next one', async () => {
    let calls = 0, status = 200;
    const request = async () => { calls++; await wait(30); return { status, body: status < 400 ? [] : { error: { message: 'name is wrong', field: 'name' } } }; };
    const got = [];
    const slow = boot(`${API}page Slow at "/"\n  uses A\n  state x = []\n  when loaded\n    x = A.rows()\n    go to "/done"\n  view\n    text "slow"\n`, { request });
    await wait(5); slow.app.go('/other'); await wait(80); got.push(slow.nav.at(-1));
    const save = boot(`${API}page Save at "/"\n  uses A\n  action save()\n    A.save("x")\n  view\n    button "Save", on click save\n`, { request });
    status = 400; await wait(5); save.root.all('button')[0].onclick({}); await wait(5); save.app.go('/other'); await wait(80); got.push(save.text().trim(), save.app.toast);
    status = 200;
    const poll = boot(`${API}page Poll at "/"\n  uses A\n  state x = []\n  when loaded\n    while yes\n      x = A.rows()\n      sleep(5)\n  view\n    text "poll"\n`, { request });
    await wait(80); const before = calls; poll.app.go('/other'); await wait(60); const after = calls; await wait(150);
    got.push(before > 1, calls - after);
    // An action that goes somewhere itself carries on.
    const own = boot(`${API}page Own at "/"\n  uses A\n  action save()\n    go to "/other"\n    A.save("x")\n    go to "/other?tab=saved"\n  view\n    button "Save", on click save\n`, { request });
    await wait(5); own.root.all('button')[0].onclick({}); await wait(80); got.push(own.nav.at(-1));
    return same(got, ['/other', 'other Name', null, true, 0, '/other?tab=saved']);
  });
  test('pages: addresses with `#` and a second `?`', () => {
    const at = (to) => { const { app, text } = boot(API + 'page P at "/"\n  view\n    text "home"\n'); app.go(to); return text().trim(); };
    return same(['/other#top', '/other?tab=a#top', '/other?next=/list?page=2&tab=x'].map(at), ['other Name', 'other a Name', 'other /list?page=2 x Name']);
  });
  test('pages: a link runs its own action too, and a link to nothing does nothing', async () => {
    const { root, nav, text } = boot('page P at "/"\n  state away = nothing\n  state n = 0\n  action count()\n    n = n + 1\n  view\n    link "A" to away, on click count\n    text "n {n}"\n');
    const seen = []; root.all('a')[0].onclick({ preventDefault() { seen.push('kept'); } }); await wait();
    return same([seen, nav, text()], [['kept'], ['/'], 'A n 1']);
  });
  test('pages: a bound input shows every digit of a number, a text shows two decimals', async () => {
    const { root } = boot('page P at "/"\n  state n = 0.125\n  view\n    input n, type "number"\n    select n, options [0.125, 0.25]\n    text n\n');
    await wait(); const [a] = root.all('input'), seen = [a.value];
    a.value = '0.1255'; a.oninput({ target: a }); await wait();
    return same([...seen, a.value, root.all('p')[0].textContent, root.all('option').map((o) => o.value)], ['0.125', '0.1255', '0.13', ['0.125', '0.25']]);
  });

  const APP = 'app Demo\n  about "x"\n', NOTE = (rule = '') => `model Note\n  title: text${rule}\n`;
  test('cluub fix: a file moves to the right folder, also where big and small letters are the same', async () => {
    const dir = folder({ 'app.clb': APP, 'Services/note-service.clb': 'service NoteService\n  action one() -> number\n    return 1\n' });
    try {
      const { code } = await cli(dir, 'fix');
      return same([code, fs.readdirSync(dir).filter((n) => /services/i.test(n) && fs.readdirSync(path.join(dir, n)).length), fs.readdirSync(path.join(dir, 'services'))], [0, ['services'], ['note-service.clb']]);
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  });
  test('cluub restore --replace: a backup that does not fit leaves the stores as they were', async () => {
    const store = (n) => `store ${n} holds Note saved in "storage/${n}.json"\n  unique on title\n`;
    const old = '[{"id":"n1","title":"new1"}]', put = (dir, f, text) => { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), text); };
    const dir = folder({ 'app.clb': APP, 'models/note.clb': NOTE(', max 5'), 'data/a.clb': store('As'), 'data/b.clb': store('Bs'), 'storage/As.json': old, 'storage/Bs.json': old, 'bk/backup.json': '{}', 'bk/As.json': '[{"id":"1","title":"ok"}]' });
    try {
      const got = [];
      for (const bad of ['[{"id":"1","title":"far too long"}]', '[{"id":"1","ti', '[{"id":"1","title":"a"},{"id":"2","title":"a"}]']) {
        put(dir, 'bk/Bs.json', bad);
        const { code } = await cli(dir, 'restore', 'bk', '--replace');
        got.push([code, ...['As', 'Bs'].map((n) => JSON.parse(fs.readFileSync(path.join(dir, `storage/${n}.json`), 'utf8')).map((r) => r.title).join())]);
      }
      put(dir, 'bk/Bs.json', '[{"id":"1","title":"b"}]');
      const { code } = await cli(dir, 'restore', 'bk', '--replace');
      got.push([code, ...['As', 'Bs'].map((n) => JSON.parse(fs.readFileSync(path.join(dir, `storage/${n}.json`), 'utf8')).map((r) => r.title).join())]);
      return same(got, [[1, 'new1', 'new1'], [1, 'new1', 'new1'], [1, 'new1', 'new1'], [0, 'ok', 'b']]);
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  });
  test('cluub dev: after a server that could not start, the next save that fixes it starts it', async () => {
    const page = (t) => `page P at "/"\n  view\n    text "${t}"\n`;
    const dir = folder({ 'app.clb': APP, 'models/note.clb': NOTE(), 'data/notes.clb': 'store Notes holds Note\n', 'ui/pages/p.clb': page('one') });
    const port = 34000 + (process.pid % 900), child = spawn(process.execPath, [MAIN, 'dev', '--port', String(port)], { cwd: dir, stdio: ['ignore', 'pipe', 'pipe'] });
    let log = ''; child.stdout.on('data', (d) => { log += d; }); child.stderr.on('data', (d) => { log += d; });
    const shows = (t) => until(async () => (await fetch(`http://127.0.0.1:${port}/`).then((r) => r.text(), () => '')).includes(t));
    try {
      const got = [await shows('one')];
      await wait(300); // the watcher is ready
      fs.writeFileSync(path.join(dir, 'data/notes.clb'), 'store Notes holds Note saved in postgres env.NOPE_URL\n'); got.push(await until(() => /address is empty/.test(log)));
      fs.writeFileSync(path.join(dir, 'data/notes.clb'), 'store Notes holds Note\n'); fs.writeFileSync(path.join(dir, 'ui/pages/p.clb'), page('two'));
      got.push(await shows('two'));
      return same(got, [true, true, true]) === true || log;
    } finally { child.kill('SIGKILL'); await wait(50); fs.rmSync(dir, { recursive: true, force: true }); }
  });
  test('cluub build --docker: a volume for every folder the app writes to', () => {
    const f = dockerFiles({ storage: ['data/db', 'storage'] });
    return same([/mkdir -p data\/db storage && chown node:node data\/db storage/.test(f.Dockerfile), /VOLUME \["\/app\/data\/db", "\/app\/storage"\]/.test(f.Dockerfile), f['docker-compose.yml'].includes('      - data-db:/app/data/db\n      - storage:/app/storage\n'), /\nvolumes:\n  data-db:\n  storage:\n/.test(f['docker-compose.yml']), /\ndata\/db\nbackups\n/.test(f['.dockerignore'])], [true, true, true, true, true]);
  });
  test('cluub lsp: renaming a state leaves parameters, named values, keys and words of the language alone', async () => {
    const src = 'page P at "/"\n  uses A\n  state label = "x"\n  action place(n: text)\n    A.save(label: label)\n    let o = {label: label}\n    log o\n  view\n    input label, label label\n    text "{label}"\n    button "Go", on click place(label)\n';
    const dir = folder({ 'app.clb': APP, 'api/a.clb': 'api A at "/a"\n  post save at "/s" with label: text\n    return label\n', 'ui/pages/p.clb': src });
    const child = spawn(process.execPath, [MAIN, 'lsp'], { cwd: dir, stdio: ['pipe', 'pipe', 'ignore'] });
    let buf = Buffer.alloc(0), id = 0; const waiting = new Map();
    child.stdout.on('data', (d) => { buf = Buffer.concat([buf, d]); for (;;) { const e = buf.indexOf('\r\n\r\n'); if (e < 0) return; const n = Number(/(\d+)/.exec(buf.subarray(0, e))[1]); if (buf.length < e + 4 + n) return; const m = JSON.parse(buf.subarray(e + 4, e + 4 + n)); buf = buf.subarray(e + 4 + n); waiting.get(m.id)?.(m); } });
    const send = (m) => { const j = JSON.stringify({ jsonrpc: '2.0', ...m }); child.stdin.write(`Content-Length: ${Buffer.byteLength(j)}\r\n\r\n${j}`); };
    const ask = (method, params) => new Promise((r) => { waiting.set(++id, r); send({ id, method, params }); });
    try {
      await ask('initialize', { capabilities: {} });
      const uri = pathToFileURL(path.join(fs.realpathSync(dir), 'ui/pages/p.clb')).href;
      send({ method: 'textDocument/didOpen', params: { textDocument: { uri, text: src } } });
      const r = await ask('textDocument/rename', { textDocument: { uri }, position: { line: 2, character: 9 }, newName: 'caption' });
      const lines = src.split('\n');
      for (const e of Object.values(r.result?.changes || {}).flat().sort((a, b) => b.range.start.character - a.range.start.character)) { const { line, character } = e.range.start; lines[line] = lines[line].slice(0, character) + e.newText + lines[line].slice(e.range.end.character); }
      return same(lines.join('\n'), src.replace('state label', 'state caption').replace('label: label)', 'label: caption)').replace('{label: label}', '{label: caption}').replace('input label, label label', 'input caption, label caption').replace('"{label}"', '"{caption}"').replace('place(label)', 'place(caption)'));
    } finally { child.kill(); fs.rmSync(dir, { recursive: true, force: true }); }
  });
}
