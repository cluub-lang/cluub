// Tests of the VS Code extension's own client code (editors/vscode/extension.js) without VS Code:
// the extension is loaded with a fake `vscode` module (the part of the API it uses, recording what
// it is given) and talks to a real `cluub lsp` child process, started the way VS Code would start it
// (the project's node_modules/.bin/cluub). Each provider is then called as VS Code calls it.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const EXT = path.join(ROOT, 'editors/vscode/extension.js');
const require = createRequire(import.meta.url);
const Module = require('node:module');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------- the fake vscode API ----------
export function fakeVscode({ folders = [], config = {} } = {}) {
  const listeners = {};
  const on = (name) => (cb) => { (listeners[name] ||= []).push(cb); return new Disposable(() => {}); };
  const fire = (name, arg) => (listeners[name] || []).forEach((cb) => cb(arg));
  class Disposable { constructor(f) { this.f = f; } dispose() { this.f?.(); } static from(...d) { return new Disposable(() => d.forEach((x) => x?.dispose?.())); } }
  class Uri {
    constructor(scheme, p, raw) { this.scheme = scheme; this.fsPath = p; this.raw = raw; }
    static file(p) { return new Uri('file', p, pathToFileURL(p).href); }
    static parse(s) { return s.startsWith('file:') ? new Uri('file', fileURLToPath(s), pathToFileURL(fileURLToPath(s)).href) : new Uri(s.split(':')[0], '', s); }
    toString() { return this.raw; }
  }
  class Position { constructor(line, character) { this.line = line; this.character = character; } }
  class Range { constructor(a, b, c, d) { this.start = new Position(a, b); this.end = new Position(c, d); } }
  class Location { constructor(uri, range) { this.uri = uri; this.range = range; } }
  const DiagnosticSeverity = { Error: 0, Warning: 1, Information: 2, Hint: 3 };
  class Diagnostic { constructor(range, message, severity) { this.range = range; this.message = message; this.severity = severity; } }
  const CompletionItemKind = { Text: 0, Method: 1, Function: 2, Field: 4, Variable: 5, Class: 6, Module: 8, Property: 9, Keyword: 13, Constant: 20, Struct: 21 };
  class CompletionItem { constructor(label, kind) { this.label = label; this.kind = kind; } }
  class MarkdownString { constructor(v = '') { this.value = v; } appendText(t) { this.value += t; return this; } appendCodeblock(c, l) { this.value += `\n\`\`\`${l}\n${c}\n\`\`\`\n`; return this; } }
  class Hover { constructor(contents, range) { this.contents = Array.isArray(contents) ? contents : [contents]; this.range = range; } }
  class TextEdit { constructor(range, newText) { this.range = range; this.newText = newText; } static replace(r, t) { return new TextEdit(r, t); } }
  class WorkspaceEdit {
    constructor() { this.ops = []; }
    replace(uri, range, newText) { this.ops.push({ op: 'replace', uri, range, newText }); }
    renameFile(from, to) { this.ops.push({ op: 'rename', from, to }); }
    createFile(uri) { this.ops.push({ op: 'create', uri }); }
    deleteFile(uri) { this.ops.push({ op: 'delete', uri }); }
    get size() { return this.ops.length; }
  }
  class CodeActionKind {
    constructor(value) { this.value = value; }
    append(p) { return new CodeActionKind(this.value ? `${this.value}.${p}` : p); }
    contains(o) { return o.value === this.value || o.value.startsWith(this.value + '.'); }
  }
  CodeActionKind.Empty = new CodeActionKind('');
  CodeActionKind.QuickFix = new CodeActionKind('quickfix');
  CodeActionKind.SourceFixAll = new CodeActionKind('source.fixAll');
  class CodeAction { constructor(title, kind) { this.title = title; this.kind = kind; } }

  const state = { output: [], diagnostics: new Map(), providers: {}, commands: {}, errors: [], watchers: [], documents: [] };
  const collection = {
    set(uri, list) { list.length ? state.diagnostics.set(uri.toString(), list) : state.diagnostics.delete(uri.toString()); },
    clear() { state.diagnostics.clear(); }, get(uri) { return state.diagnostics.get(uri.toString()) || []; }, dispose() {},
  };
  const reg = (kind) => (sel, provider, ...rest) => { state.providers[kind] = { sel, provider, rest }; return new Disposable(() => {}); };
  const api = {
    Disposable, Uri, Position, Range, Location, Diagnostic, DiagnosticSeverity, CompletionItem, CompletionItemKind, MarkdownString, Hover, TextEdit, WorkspaceEdit, CodeAction, CodeActionKind,
    window: {
      createOutputChannel: () => ({ append: (t) => state.output.push(t), appendLine: (t) => state.output.push(t + '\n'), dispose() {} }),
      showErrorMessage: (m) => { state.errors.push(m); return Promise.resolve(); },
    },
    languages: {
      createDiagnosticCollection: () => collection,
      registerCompletionItemProvider: reg('completion'), registerHoverProvider: reg('hover'), registerDefinitionProvider: reg('definition'),
      registerReferenceProvider: reg('references'), registerRenameProvider: reg('rename'), registerDocumentFormattingEditProvider: reg('formatting'),
      registerCodeActionsProvider: reg('codeActions'),
    },
    commands: { registerCommand: (id, f) => { state.commands[id] = f; return new Disposable(() => {}); } },
    workspace: {
      get workspaceFolders() { return folders.map((f, index) => ({ uri: Uri.file(f), name: path.basename(f), index })); },
      get textDocuments() { return state.documents; },
      getConfiguration: (section) => ({ get: (key, dflt) => (config[`${section}.${key}`] ?? dflt) }),
      onDidOpenTextDocument: on('open'), onDidChangeTextDocument: on('change'), onDidSaveTextDocument: on('save'), onDidCloseTextDocument: on('close'),
      onDidChangeConfiguration: on('config'), onDidChangeWorkspaceFolders: on('folders'),
      createFileSystemWatcher: (glob) => { const w = { glob, onDidCreate: on('fsCreate'), onDidChange: on('fsChange'), onDidDelete: on('fsDelete'), dispose() {} }; state.watchers.push(w); return w; },
    },
  };
  // A text document as VS Code gives it to providers; edit() changes it and fires the change event.
  const lines = (t) => t.split('\n');
  function doc(file, text = fs.readFileSync(file, 'utf8'), languageId = 'cluub') {
    const d = {
      uri: Uri.file(file), fileName: file, languageId, version: 1, text,
      getText(r) {
        if (!r) return this.text;
        const ls = lines(this.text), at = (p) => ls.slice(0, p.line).reduce((o, l) => o + l.length + 1, 0) + p.character;
        return this.text.slice(at(r.start), at(r.end));
      },
    };
    return d;
  }
  const helpers = {
    open(file, text, languageId) { const d = doc(file, text, languageId); state.documents.push(d); fire('open', d); return d; },
    edit(d, text) { d.text = text; d.version++; fire('change', { document: d, contentChanges: [] }); },
    save(d) { fire('save', d); },
    close(d) { state.documents.splice(state.documents.indexOf(d), 1); fire('close', d); },
    fsEvent(kind, file) { fire(kind, Uri.file(file)); },
    configChanged(section) { fire('config', { affectsConfiguration: (s) => s === section || section.startsWith(s + '.') }); },
    doc,
  };
  return { api, state, ...helpers };
}

// Loads a fresh copy of extension.js with `fake` as its `vscode` module.
function loadExtension(fake) {
  delete require.cache[EXT];
  const orig = Module._load;
  Module._load = function (req, ...rest) { return req === 'vscode' ? fake.api : orig.call(this, req, ...rest); };
  try { return require(EXT); } finally { Module._load = orig; }
}

// Applies the "replace" operations of a fake WorkspaceEdit (or a list of TextEdits) to a text.
function apply(text, edits) {
  const at = (p) => text.split('\n').slice(0, p.line).reduce((o, l) => o + l.length + 1, 0) + p.character;
  return edits.map((e) => [at(e.range.start), at(e.range.end), e.newText]).sort((a, b) => b[0] - a[0]).reduce((t, [s, e, n]) => t.slice(0, s) + n + t.slice(e), text);
}

export async function runVscodeTests(ok, bad) {
  const expect = (label, got, want) => (JSON.stringify(got) === JSON.stringify(want) ? ok(label) : bad(label, `got  ${JSON.stringify(got)}\nwant ${JSON.stringify(want)}`));
  if (process.platform === 'win32') { ok('vscode client: skipped on Windows (the test starts the server through a shell script)'); return; }
  const until = async (f, ms = 8000) => { const end = Date.now() + ms; for (;;) { const v = await f(); if (v || Date.now() > end) return v; await sleep(25); } };
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cluub-vscode-')));
  const write = (f, t) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, t); };
  // A launcher like npm's node_modules/.bin/cluub.
  const launcher = (f, body) => { write(f, `#!/bin/sh\n${body}\n`); fs.chmodSync(f, 0o755); };
  const exts = [];
  try {
    // Two workspace folders (multi-root): `web` has Cluub installed, `admin` is another project without it.
    const web = path.join(tmp, 'web'), admin = path.join(tmp, 'admin'), loose = path.join(tmp, 'loose');
    const files = {
      'app.clb': 'app Demo\n  about "Demo"\n',
      'models/order.clb': 'model Order\n  about "An order"\n  total: number\n  note: text\n',
      'data/orders.clb': 'store Orders holds Order\n  about "All orders"\n',
      'services/order-service.clb': 'service OrderService\n  about "Order rules"\n  uses Orders\n\n  action place(total: number) -> Order\n    about "Place an order"\n    return Orders.add(Order(total: total, note: "😀 {total}"))\n',
      'api/order-api.clb': 'api OrderApi at "/api/orders"\n  about "Order endpoints"\n  uses OrderService\n\n  post place at "/" with total: number\n    let label = "😀😀 {OrderService.place(total).note}"\n    return OrderService.place(total)\n',
      'services/note-service.clb': 'service NoteService\n  about "Notes"\n\n  action note() -> text\n    let a = "héllo 😀 wörld" + bogusOne\n    return a\n',
      'services/fix-service.clb': 'service FixService\n  about "Fixes"\n\n  action check(total: number) -> bool\n    return total == 1\n',
      'models/thing.clb': 'model Thing\n  about "A thing"\n  size:number\n',
      'models/extra.clb': 'model Extra\n  about "Extra"\n  owner: Nobody\n',
    };
    for (const [f, t] of Object.entries(files)) write(path.join(web, f), t);
    write(path.join(admin, 'app.clb'), 'app Admin\n  about "Admin"\n');
    write(path.join(admin, 'services/admin-service.clb'), 'service AdminService\n  about "Admin"\n\n  action go() -> text\n    return missingThing\n');
    write(path.join(loose, 'note.clb'), 'service Loose\n  about "Loose"\n\n  action go() -> text\n    return nope\n');
    launcher(path.join(web, 'node_modules/.bin/cluub'), `exec "${process.execPath}" "${path.join(ROOT, 'cli/cluub.js')}" "$@"`);
    const at = (f) => path.join(web, f);
    const uri = (f) => pathToFileURL(path.isAbsolute(f) ? f : at(f)).href;

    const fake = fakeVscode({ folders: [admin, web] });
    const ext = loadExtension(fake);
    exts.push([ext, fake]);
    const context = { subscriptions: [] };
    // One document is open when VS Code starts the extension; another opens before the server is ready.
    fake.state.documents.push(fake.doc(at('services/note-service.clb')));
    ext.activate(context);
    const sent = [];
    const s1 = ext._internal.server;
    const origWrite = s1.child.stdin.write.bind(s1.child.stdin);
    s1.child.stdin.write = (chunk, ...r) => { const j = String(chunk).split('\r\n\r\n')[1]; if (j) sent.push(JSON.parse(j)); return origWrite(chunk, ...r); };
    const fixDoc = fake.open(at('services/fix-service.clb'));
    expect('vscode client: finds the project\'s node_modules/.bin/cluub in the second workspace folder',
      [ext._internal.command()[0].cmd, ext._internal.command()[0].cwd, fake.state.output.join('').includes(`Starting ${at('node_modules/.bin/cluub')} lsp`)], [at('node_modules/.bin/cluub'), web, true]);
    await s1.ready;
    const opens = sent.filter((m) => m.method === 'textDocument/didOpen').map((m) => m.params.textDocument.uri.split('/').pop()).sort();
    const firstOpen = sent.findIndex((m) => m.method === 'textDocument/didOpen'), init = sent.findIndex((m) => m.method === 'initialized');
    expect('vscode client: sends documents after `initialized` and opens each once', [opens, init >= 0 && firstOpen > init], [['fix-service.clb', 'note-service.clb'], true]);

    // Diagnostics: ranges in UTF-16 code units after an emoji, severity, code with its link.
    const noteD = await until(() => fake.state.diagnostics.get(uri('services/note-service.clb')));
    const noteText = files['services/note-service.clb'].split('\n')[4];
    expect('vscode client: diagnostics with UTF-16 ranges, severity and a code linking to the docs',
      noteD && [noteD[0].range.start.line, noteD[0].range.start.character, noteD[0].range.end.character, noteD[0].severity, noteD[0].source, noteD[0].code.value, noteD[0].code.target.toString().includes('/reference/errors#')],
      [4, noteText.indexOf('bogusOne'), noteText.indexOf('bogusOne') + 8, fake.api.DiagnosticSeverity.Error, 'cluub', noteD?.[0].code.value, true]);
    // Files that aren't open get their diagnostics too (the whole project is checked).
    const extraD = await until(() => fake.state.diagnostics.get(uri('models/extra.clb')));
    expect('vscode client: diagnostics for files that are not open', !!extraD?.length, true);

    const call = (kind, method, ...args) => fake.state.providers[kind].provider[method](...args);
    const P = (line, ch) => new fake.api.Position(line, ch);
    const docOf = (f) => fake.doc(at(f));
    const apiDoc = docOf('api/order-api.clb'), apiLines = files['api/order-api.clb'].split('\n');

    // Completion after `Orders.`
    const comp = fake.doc(at('services/order-service.clb'), files['services/order-service.clb'] + '    let x = Orders.\n');
    const fresh = fake.open(comp.fileName, comp.text);
    const items = await call('completion', 'provideCompletionItems', fresh, P(7, 19));
    expect('vscode client: completion after `Orders.` lists the store methods as methods',
      [['all', 'add', 'where'].every((m) => items.some((i) => i.label === m)), items.find((i) => i.label === 'add')?.kind, fake.state.providers.completion.rest],
      [true, fake.api.CompletionItemKind.Method, ['.']]);
    fake.edit(fresh, files['services/order-service.clb']);

    // Hover and definition on `OrderService.place` after two emoji on the same line (UTF-16 columns).
    const col = apiLines[5].indexOf('place');
    const hover = await call('hover', 'provideHover', apiDoc, P(5, col + 1));
    expect('vscode client: hover shows the action as Markdown with its range', [hover?.contents[0] instanceof fake.api.MarkdownString, hover?.contents[0].value.includes('place'), hover?.range?.start.character], [true, true, col]);
    const def = await call('definition', 'provideDefinition', apiDoc, P(5, col + 1));
    expect('vscode client: go to definition of an action after emoji', def && [def[0].uri.fsPath, def[0].range.start.line, def[0].range.start.character], [at('services/order-service.clb'), 4, 9]);
    const refs = await call('references', 'provideReferences', apiDoc, P(5, col + 1), { includeDeclaration: true });
    expect('vscode client: find references', refs.map((r) => [path.relative(web, r.uri.fsPath), r.range.start.line]).sort(), [['api/order-api.clb', 5], ['api/order-api.clb', 6], ['services/order-service.clb', 4]]);

    // Rename a service across files; a clash is refused with the server's message.
    const svcCol = apiLines[2].indexOf('OrderService') + 2;
    const prep = await call('rename', 'prepareRename', apiDoc, P(2, svcCol));
    const ren = await call('rename', 'provideRenameEdits', apiDoc, P(2, svcCol), 'OrderRules');
    const byFile = {};
    for (const o of ren.ops) (byFile[path.relative(web, o.uri.fsPath)] ||= []).push(o);
    const renamedApi = apply(files['api/order-api.clb'], byFile['api/order-api.clb'] || []);
    const clash = await call('rename', 'provideRenameEdits', apiDoc, P(2, svcCol), 'NoteService').then(() => null, (e) => e.message);
    const nothing = await call('rename', 'prepareRename', apiDoc, P(0, 0)).then(() => null, (e) => e.message);
    expect('vscode client: rename across files, refusals shown as errors',
      [prep.placeholder, prep.range.start.character, Object.keys(byFile).sort(), renamedApi.includes('uses OrderRules') && renamedApi.includes('{OrderRules.place(total).note}') && renamedApi.includes('return OrderRules.place(total)'), !!clash, !!nothing],
      ['OrderService', svcCol - 2, ['api/order-api.clb', 'services/order-service.clb'], true, true, true]);

    // Formatting.
    const fmt = await call('formatting', 'provideDocumentFormattingEdits', docOf('models/thing.clb'), { tabSize: 2, insertSpaces: true });
    expect('vscode client: formatting', apply(files['models/thing.clb'], fmt), 'model Thing\n  about "A thing"\n  size: number\n');

    // Quick fix for a diagnostic, and fix all (asked as VS Code asks on save: only `source.fixAll`).
    const fixD = await until(() => fake.state.diagnostics.get(uri('services/fix-service.clb')));
    const quick = await call('codeActions', 'provideCodeActions', fixDoc, fixD[0].range, { diagnostics: fixD, only: undefined });
    const qf = quick.find((a) => a.kind.value === 'quickfix');
    const all = await call('codeActions', 'provideCodeActions', fixDoc, new fake.api.Range(0, 0, 0, 0), { diagnostics: [], only: fake.api.CodeActionKind.SourceFixAll });
    expect('vscode client: quick fix linked to its diagnostic, and fix all for fix on save',
      [qf?.isPreferred, qf?.diagnostics.length, qf && apply(files['services/fix-service.clb'], qf.edit.ops).includes('return total is 1'), all.map((a) => a.kind.value), all[0] && apply(files['services/fix-service.clb'], all[0].edit.ops.filter((o) => o.uri.fsPath === at('services/fix-service.clb')))],
      [true, 1, true, ['source.fixAll.cluub'], files['services/fix-service.clb'].replace('==', 'is')]);
    expect('vscode client: declares quick fixes and source.fixAll.cluub', fake.state.providers.codeActions.rest[0].providedCodeActionKinds.map((k) => k.value), ['quickfix', 'source.fixAll.cluub']);

    // Editing a document updates its diagnostics (unsaved text).
    fake.edit(fixDoc, files['services/fix-service.clb'].replace('==', 'is'));
    expect('vscode client: an edit clears fixed problems', await until(() => !fake.state.diagnostics.get(uri('services/fix-service.clb'))), true);

    // A file deleted on disk: its diagnostics go; a new file with an error gets them.
    fs.rmSync(at('models/extra.clb'));
    fake.fsEvent('fsDelete', at('models/extra.clb'));
    const goneOk = await until(() => !fake.state.diagnostics.get(uri('models/extra.clb')));
    write(at('models/late.clb'), 'model Late\n  about "Late"\n  owner: Nobody\n');
    fake.fsEvent('fsCreate', at('models/late.clb'));
    const lateOk = await until(() => fake.state.diagnostics.get(uri('models/late.clb'))?.length);
    expect('vscode client: files deleted or created on disk update the diagnostics', [goneOk, !!lateOk, fake.state.watchers[0].glob], [true, true, '**/*.clb']);

    // Multi-root: the other folder's project, and a file outside any project (checked on its own).
    const adminDoc = fake.open(path.join(admin, 'services/admin-service.clb'));
    const adminD = await until(() => fake.state.diagnostics.get(uri(path.join(admin, 'services/admin-service.clb'))));
    const looseDoc = fake.open(path.join(loose, 'note.clb'));
    const looseD = await until(() => fake.state.diagnostics.get(uri(path.join(loose, 'note.clb'))));
    fake.close(looseDoc);
    const looseGone = await until(() => !fake.state.diagnostics.get(uri(path.join(loose, 'note.clb'))));
    expect('vscode client: a second workspace folder, and a file outside any project', [!!adminD?.length, !!looseD?.length, looseGone], [true, true, true]);
    fake.close(adminDoc);

    // Other languages and other schemes are never sent.
    const before = sent.length;
    fake.open(path.join(web, 'README.md'), '# hi', 'markdown');
    const untitled = fake.doc(at('x.clb'), 'model X\n'); untitled.uri = fake.api.Uri.parse('untitled:Untitled-1'); fake.state.documents.push(untitled);
    expect('vscode client: only file: .clb documents go to the server', sent.slice(before).filter((m) => m.method?.startsWith('textDocument/did')).length, 0);
    fake.state.documents.splice(fake.state.documents.indexOf(untitled), 1);

    // The server crashes: the extension starts it again and the diagnostics come back.
    s1.child.kill('SIGKILL');
    const s2 = await until(() => ext._internal.server !== s1 && ext._internal.server);
    await s2?.ready;
    const back = await until(() => fake.state.diagnostics.get(uri('services/note-service.clb')));
    expect('vscode client: restarts the server after a crash', [!!s2, fake.state.output.join('').includes('Restarting the Cluub language server'), !!back], [true, true, true]);

    // The restart command and a settings change start a new server and stop the old one.
    await fake.state.commands['cluub.restartServer']();
    const s3 = ext._internal.server;
    await s3.ready;
    const s2Exit = await until(() => s2.child.exitCode !== null || s2.child.signalCode !== null);
    fake.configChanged('cluub.server.path');
    const s4 = await until(() => ext._internal.server !== s3 && ext._internal.server);
    await s4?.ready;
    expect('vscode client: restart command and a cluub.server setting change restart the server', [s3 !== s2, s2Exit, !!s4], [true, true, true]);

    // Stale diagnostics from a stopped server never show.
    await fake.state.commands['cluub.restartServer']();
    const s5 = ext._internal.server;
    s4.read(Buffer.from((() => { const j = JSON.stringify({ jsonrpc: '2.0', method: 'textDocument/publishDiagnostics', params: { uri: uri('app.clb'), diagnostics: [{ range: { start: { line: 0, character: 0 }, end: { line: 0, character: 1 } }, message: 'old', severity: 1 }] } }); return `Content-Length: ${Buffer.byteLength(j)}\r\n\r\n${j}`; })()));
    await s5.ready;
    expect('vscode client: diagnostics from a stopped server are ignored', !!fake.state.diagnostics.get(uri('app.clb')), false);

    // deactivate shuts the server down cleanly.
    await ext.deactivate();
    expect('vscode client: deactivate shuts the server down (exit code 0)', await until(() => s5.child.exitCode === 0), true);

    // A missing command: the setting points nowhere; the extension says so and does not loop.
    const fake2 = fakeVscode({ folders: [web], config: { 'cluub.server.path': path.join(tmp, 'no-such-cluub') } });
    const ext2 = loadExtension(fake2); exts.push([ext2, fake2]);
    ext2.activate({ subscriptions: [] });
    const said = await until(() => fake2.state.output.join('').includes('could not start'));
    await sleep(200);
    expect('vscode client: a missing cluub command is reported once, without restarts', [said, fake2.state.output.join('').includes('Restarting')], [true, false]);
    const hover2 = await fake2.state.providers.hover.provider.provideHover(apiDoc, P(5, col + 1));
    expect('vscode client: providers answer nothing while no server runs', hover2, null);

    // A server that keeps crashing is restarted 5 times, then the extension gives up with a message.
    const crashing = path.join(tmp, 'crashing-cluub');
    launcher(crashing, `exec "${process.execPath}" -e "process.stdin.once('data',()=>{const j=JSON.stringify({jsonrpc:'2.0',id:1,result:{capabilities:{}}});process.stdout.write('Content-Length: '+Buffer.byteLength(j)+'\\\\r\\\\n\\\\r\\\\n'+j,()=>process.exit(3))})"`);
    const fake3 = fakeVscode({ folders: [web], config: { 'cluub.server.path': crashing } });
    const ext3 = loadExtension(fake3); exts.push([ext3, fake3]);
    ext3.activate({ subscriptions: [] });
    const gaveUp = await until(() => fake3.state.errors.length, 15000);
    const starts = fake3.state.output.join('').split('Starting ').length - 1;
    expect('vscode client: a server that keeps crashing is restarted 5 times, then reported', [!!gaveUp, starts], [true, 6]);
  } catch (e) {
    bad('vscode client: tests ran', e?.stack || String(e));
  } finally {
    for (const [ext] of exts) { try { await ext.deactivate(); } catch { /* already stopped */ } }
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  let failed = 0;
  await runVscodeTests((m) => console.log(`  ✓ ${m}`), (m, d) => { failed++; console.log(`  ✗ ${m}${d ? '\n' + d.replace(/^/gm, '      ') : ''}`); });
  process.exit(failed ? 1 : 0);
}
