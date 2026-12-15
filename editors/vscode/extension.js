// Cluub for VS Code: starts `cluub lsp` and connects it to VS Code with a small LSP client.
// No dependencies: Node built-ins and the `vscode` API only (no vscode-languageclient).
// Tested without VS Code by tests/vscode.js, which loads this file with a fake `vscode` module.
'use strict';
const vscode = require('vscode');
const cp = require('child_process');
const fs = require('fs');
const path = require('path');

const MAX_CRASHES = 5; // restarts within CRASH_WINDOW before giving up (as vscode-languageclient does)
const CRASH_WINDOW = 3 * 60 * 1000;

let server = null; // the running Connection, or null
let output = null;
let diagnostics = null;
let crashes = [];

function activate(context) {
  output = vscode.window.createOutputChannel('Cluub');
  diagnostics = vscode.languages.createDiagnosticCollection('cluub');
  context.subscriptions.push(output, diagnostics, registerProviders());
  context.subscriptions.push(vscode.commands.registerCommand('cluub.restartServer', () => restart()));
  context.subscriptions.push(vscode.workspace.onDidOpenTextDocument((d) => server?.open(d)));
  context.subscriptions.push(vscode.workspace.onDidChangeTextDocument((e) => server?.change(e.document)));
  context.subscriptions.push(vscode.workspace.onDidSaveTextDocument((d) => server?.save(d)));
  context.subscriptions.push(vscode.workspace.onDidCloseTextDocument((d) => server?.close(d)));
  context.subscriptions.push(vscode.workspace.onDidChangeConfiguration((e) => { if (e.affectsConfiguration('cluub.server')) restart(); }));
  context.subscriptions.push(vscode.workspace.onDidChangeWorkspaceFolders(() => restart()));
  // Files created, changed or deleted outside the editor (git checkout, `cluub fix`, a new file in the explorer).
  const watcher = vscode.workspace.createFileSystemWatcher('**/*.clb');
  const changed = (type) => (uri) => server?.notify('workspace/didChangeWatchedFiles', { changes: [{ uri: uri.toString(), type }] });
  context.subscriptions.push(watcher, watcher.onDidCreate(changed(1)), watcher.onDidChange(changed(2)), watcher.onDidDelete(changed(3)));
  start();
}

function deactivate() { return stop(); }

async function restart() { await stop(); crashes = []; start(); }

// ---------- the server process ----------
// Where `cluub` is: the setting, else the project's own node_modules/.bin/cluub (looked for from every
// workspace folder and every open .clb file, up through the parent folders, so a project inside a bigger
// repository is found too), else `cluub` on the PATH (a global install), else `npx --no-install cluub`.
function command() {
  const configured = vscode.workspace.getConfiguration('cluub').get('server.path');
  const cwd = projectFolder();
  if (configured) return [{ cmd: configured, args: ['lsp'], cwd }];
  const win = process.platform === 'win32';
  const bin = win ? 'cluub.cmd' : 'cluub';
  const starts = [];
  for (const d of vscode.workspace.textDocuments) if (isCluub(d)) starts.push(path.dirname(d.uri.fsPath));
  for (const f of vscode.workspace.workspaceFolders || []) starts.push(f.uri.fsPath);
  const seen = new Set();
  for (const s of starts) {
    for (let dir = s; !seen.has(dir); dir = path.dirname(dir)) {
      seen.add(dir);
      const local = path.join(dir, 'node_modules', '.bin', bin);
      if (fs.existsSync(local)) return [{ cmd: local, args: ['lsp'], cwd: dir }];
      if (path.dirname(dir) === dir) break;
    }
  }
  return [{ cmd: bin, args: ['lsp'], cwd }, { cmd: win ? 'npx.cmd' : 'npx', args: ['--no-install', 'cluub', 'lsp'], cwd }];
}
// The folder the server starts in: the first workspace folder with app.clb, else the first folder.
function projectFolder() {
  const folders = (vscode.workspace.workspaceFolders || []).map((f) => f.uri.fsPath);
  return folders.find((f) => fs.existsSync(path.join(f, 'app.clb'))) || folders[0] || process.cwd();
}
const isCluub = (d) => d.languageId === 'cluub' && d.uri.scheme === 'file';

function start(candidates = command()) {
  if (!vscode.workspace.getConfiguration('cluub').get('server.enabled', true)) return;
  const [{ cmd, args, cwd }, ...rest] = candidates;
  output.appendLine(`Starting ${cmd} ${args.join(' ')} in ${cwd}`);
  let child;
  try {
    // .cmd files need a shell on Windows; quote the path in case it has spaces.
    child = process.platform === 'win32'
      ? cp.spawn(/\s/.test(cmd) ? `"${cmd}"` : cmd, args, { cwd, stdio: 'pipe', shell: true })
      : cp.spawn(cmd, args, { cwd, stdio: 'pipe' });
  } catch (e) { output.appendLine(`Could not start the Cluub language server: ${e.message}`); return; }
  const conn = new Connection(child);
  server = conn;
  conn.onMissing = () => {
    if (rest.length) { output.appendLine(`${cmd} was not found; trying ${rest[0].cmd}.`); if (server === conn) server = null; start(rest); return; }
    output.appendLine('The Cluub language server could not start. Install Cluub in the project (npm install @cluub-lang/cluub) or set cluub.server.path.');
  };
  conn.onCrash = () => {
    if (server !== conn) return; // stopped on purpose, or replaced
    server = null;
    diagnostics?.clear();
    const now = Date.now();
    crashes = crashes.filter((t) => now - t < CRASH_WINDOW).concat(now);
    if (crashes.length > MAX_CRASHES) {
      output.appendLine(`The Cluub language server stopped ${MAX_CRASHES + 1} times in 3 minutes; not restarting it. Run "Cluub: Restart Language Server" to try again.`);
      vscode.window.showErrorMessage?.('The Cluub language server keeps stopping. See the Cluub output panel.');
      return;
    }
    output.appendLine('Restarting the Cluub language server.');
    start();
  };
  conn.ready = conn.request('initialize', {
    processId: process.pid,
    clientInfo: { name: 'Cluub for VS Code' },
    rootUri: vscode.workspace.workspaceFolders?.[0]?.uri.toString() ?? null,
    workspaceFolders: (vscode.workspace.workspaceFolders || []).map((f) => ({ uri: f.uri.toString(), name: f.name })),
    capabilities: {
      general: { positionEncodings: ['utf-16'] },
      workspace: { workspaceEdit: { documentChanges: true, resourceOperations: ['rename'] }, didChangeWatchedFiles: { dynamicRegistration: false } },
      textDocument: {
        synchronization: { didSave: true },
        publishDiagnostics: { codeDescriptionSupport: true },
        rename: { prepareSupport: true },
        codeAction: { codeActionLiteralSupport: { codeActionKind: { valueSet: ['quickfix', 'source.fixAll.cluub'] } }, isPreferredSupport: true },
      },
    },
  }).then(() => {
    conn.notify('initialized', {});
    conn.initialized = true;
    // Documents opened before the server was ready (and the ones open at start) are sent now.
    for (const d of vscode.workspace.textDocuments) conn.open(d);
  }, (e) => output.appendLine(`initialize failed: ${e.message}`));
  conn.ready.catch(() => {});
}

async function stop() {
  const s = server;
  server = null;
  diagnostics?.clear();
  if (!s || s.dead) return;
  try { await Promise.race([s.request('shutdown', null), new Promise((r) => setTimeout(r, 1000))]); s.notify('exit', null); } catch { /* already gone */ }
  await new Promise((r) => { if (s.dead) return r(); const t = setTimeout(() => { s.child.kill(); r(); }, 500); s.child.once('exit', () => { clearTimeout(t); r(); }); });
}

class Connection {
  constructor(child) {
    this.child = child;
    this.nextId = 1;
    this.pending = new Map();
    this.buf = Buffer.alloc(0);
    this.dead = false;
    this.initialized = false;
    this.opened = new Set(); // uris sent with didOpen
    child.stdout.on('data', (c) => this.read(c));
    child.stderr.on('data', (c) => output.append(String(c)));
    child.stdin.on('error', () => { /* the process is gone; 'exit' reports it */ });
    child.on('error', (e) => {
      if (this.dead) return;
      this.fail();
      if (e.code === 'ENOENT') this.onMissing?.(); else { output.appendLine(`Cluub language server error: ${e.message}`); this.onCrash?.(); }
    });
    child.on('exit', (code, signal) => {
      if (this.dead) return;
      output.appendLine(`Cluub language server stopped (${signal || code}).`);
      this.fail();
      // A process that stops before answering anything never started (a missing command run through a
      // shell, `npx --no-install` without Cluub): try the next way to start it instead of restarting.
      if (!this.answered) this.onMissing?.(); else this.onCrash?.();
    });
  }
  fail() { this.dead = true; for (const p of this.pending.values()) p.reject(new Error('The Cluub language server stopped.')); this.pending.clear(); }
  read(chunk) {
    this.buf = Buffer.concat([this.buf, chunk]);
    for (;;) {
      const end = this.buf.indexOf('\r\n\r\n');
      if (end < 0) return;
      const len = Number((this.buf.subarray(0, end).toString('ascii').match(/Content-Length:\s*(\d+)/i) || [])[1]);
      if (!Number.isFinite(len)) { this.buf = this.buf.subarray(end + 4); continue; }
      if (this.buf.length < end + 4 + len) return;
      const body = this.buf.subarray(end + 4, end + 4 + len).toString('utf8');
      this.buf = this.buf.subarray(end + 4 + len);
      let msg; try { msg = JSON.parse(body); } catch { continue; }
      this.answered = true;
      if (msg.method) {
        if (msg.method === 'textDocument/publishDiagnostics') { if (server === this) showDiagnostics(msg.params); }
        else if (msg.method === 'window/logMessage' || msg.method === 'window/showMessage') output.appendLine(String(msg.params?.message ?? ''));
        // Requests from the server: none are needed; answer so it never waits.
        if (msg.id !== undefined) this.write(msg.method === 'workspace/configuration' ? { id: msg.id, result: (msg.params?.items || []).map(() => null) } : { id: msg.id, result: null });
      } else if (msg.id !== undefined && this.pending.has(msg.id)) {
        const p = this.pending.get(msg.id); this.pending.delete(msg.id);
        if (msg.error) p.reject(Object.assign(new Error(msg.error.message), { code: msg.error.code })); else p.resolve(msg.result);
      }
    }
  }
  write(msg) {
    if (this.dead) return;
    const json = JSON.stringify({ jsonrpc: '2.0', ...msg });
    this.child.stdin.write(`Content-Length: ${Buffer.byteLength(json, 'utf8')}\r\n\r\n${json}`);
  }
  request(method, params) {
    if (this.dead) return Promise.reject(new Error('The Cluub language server is not running.'));
    const id = this.nextId++;
    return new Promise((resolve, reject) => { this.pending.set(id, { resolve, reject }); this.write({ id, method, params }); });
  }
  notify(method, params) { this.write({ method, params }); }
  // Document notifications wait for `initialized` (the LSP forbids them before); the documents open by
  // then are sent at that point, so nothing is lost, and nothing is opened twice.
  open(d) {
    if (!this.initialized || !isCluub(d)) return;
    const uri = d.uri.toString();
    if (this.opened.has(uri)) return;
    this.opened.add(uri);
    this.notify('textDocument/didOpen', { textDocument: { uri, languageId: 'cluub', version: d.version, text: d.getText() } });
  }
  change(d) {
    if (!this.initialized || !isCluub(d)) return;
    if (!this.opened.has(d.uri.toString())) return this.open(d);
    this.notify('textDocument/didChange', { textDocument: { uri: d.uri.toString(), version: d.version }, contentChanges: [{ text: d.getText() }] });
  }
  save(d) { if (this.initialized && isCluub(d) && this.opened.has(d.uri.toString())) this.notify('textDocument/didSave', { textDocument: { uri: d.uri.toString() } }); }
  close(d) {
    if (!this.initialized || !isCluub(d) || !this.opened.delete(d.uri.toString())) return;
    this.notify('textDocument/didClose', { textDocument: { uri: d.uri.toString() } });
  }
}

// ---------- LSP <-> vscode conversions (LSP and VS Code both count characters in UTF-16 code units) ----------
const toRange = (r) => new vscode.Range(r.start.line, r.start.character, r.end.line, r.end.character);
const toLocation = (l) => (l.targetUri ? new vscode.Location(vscode.Uri.parse(l.targetUri), toRange(l.targetSelectionRange || l.targetRange)) : new vscode.Location(vscode.Uri.parse(l.uri), toRange(l.range)));
const pos = (p) => ({ line: p.line, character: p.character });
const docParams = (doc, p) => ({ textDocument: { uri: doc.uri.toString() }, position: pos(p) });
const SEVERITY = { 1: vscode.DiagnosticSeverity.Error, 2: vscode.DiagnosticSeverity.Warning, 3: vscode.DiagnosticSeverity.Information, 4: vscode.DiagnosticSeverity.Hint };

function toDiagnostic(d) {
  const out = new vscode.Diagnostic(toRange(d.range), d.message, SEVERITY[d.severity] ?? vscode.DiagnosticSeverity.Error);
  out.source = d.source;
  if (d.code !== undefined) out.code = d.codeDescription ? { value: d.code, target: vscode.Uri.parse(d.codeDescription.href) } : d.code;
  out.lsp = d;
  return out;
}
function showDiagnostics({ uri, diagnostics: list }) { diagnostics.set(vscode.Uri.parse(uri), (list || []).map(toDiagnostic)); }
const codeOf = (d) => (d.code !== null && typeof d.code === 'object' ? d.code.value : d.code);
function fromDiagnostic(d) {
  if (d.lsp) return d.lsp;
  return { range: { start: pos(d.range.start), end: pos(d.range.end) }, message: d.message, source: d.source, code: codeOf(d) };
}
function toEdit(we) {
  const edit = new vscode.WorkspaceEdit();
  if (!we) return edit;
  for (const [uri, edits] of Object.entries(we.changes || {})) for (const e of edits) edit.replace(vscode.Uri.parse(uri), toRange(e.range), e.newText);
  for (const c of we.documentChanges || []) {
    if (c.kind === 'rename') edit.renameFile(vscode.Uri.parse(c.oldUri), vscode.Uri.parse(c.newUri), c.options);
    else if (c.kind === 'create') edit.createFile(vscode.Uri.parse(c.uri), c.options);
    else if (c.kind === 'delete') edit.deleteFile(vscode.Uri.parse(c.uri), c.options);
    else if (c.textDocument) for (const e of c.edits) edit.replace(vscode.Uri.parse(c.textDocument.uri), toRange(e.range), e.newText);
  }
  return edit;
}
// Hover contents: MarkupContent, a MarkedString or a list of them.
function toMarkdown(c) {
  if (c === null || c === undefined) return [];
  if (Array.isArray(c)) return c.flatMap(toMarkdown);
  if (typeof c === 'string') return [new vscode.MarkdownString(c)];
  if (c.kind === 'plaintext') { const m = new vscode.MarkdownString(); m.appendText(c.value); return [m]; }
  if (c.language) { const m = new vscode.MarkdownString(); m.appendCodeblock(c.value, c.language); return [m]; }
  return [new vscode.MarkdownString(c.value ?? '')];
}
const KIND = { 2: vscode.CompletionItemKind.Method, 3: vscode.CompletionItemKind.Function, 5: vscode.CompletionItemKind.Field, 6: vscode.CompletionItemKind.Variable, 7: vscode.CompletionItemKind.Class,
  9: vscode.CompletionItemKind.Module, 10: vscode.CompletionItemKind.Property, 14: vscode.CompletionItemKind.Keyword, 21: vscode.CompletionItemKind.Constant, 22: vscode.CompletionItemKind.Struct };

// A request to the server once it is ready; null when it isn't running.
async function ask(method, params) {
  const s = server;
  if (!s || s.dead) return null;
  await s.ready;
  if (s.dead) return null;
  return s.request(method, params);
}

function registerProviders() {
  const sel = { language: 'cluub', scheme: 'file' };
  const fixAll = vscode.CodeActionKind.SourceFixAll.append('cluub');
  return vscode.Disposable.from(
    vscode.languages.registerCompletionItemProvider(sel, {
      async provideCompletionItems(doc, p) {
        const r = await ask('textDocument/completion', docParams(doc, p)).catch(() => null);
        const items = Array.isArray(r) ? r : (r?.items || []);
        return items.map((i) => {
          const item = new vscode.CompletionItem(i.label, KIND[i.kind] ?? vscode.CompletionItemKind.Text);
          if (i.detail) item.detail = i.detail;
          if (i.documentation) item.documentation = typeof i.documentation === 'string' ? new vscode.MarkdownString(i.documentation) : toMarkdown(i.documentation)[0];
          if (i.insertText) item.insertText = i.insertText;
          if (i.sortText) item.sortText = i.sortText;
          if (i.filterText) item.filterText = i.filterText;
          return item;
        });
      },
    }, '.'),
    vscode.languages.registerHoverProvider(sel, {
      async provideHover(doc, p) {
        const r = await ask('textDocument/hover', docParams(doc, p)).catch(() => null);
        return r ? new vscode.Hover(toMarkdown(r.contents), r.range ? toRange(r.range) : undefined) : null;
      },
    }),
    vscode.languages.registerDefinitionProvider(sel, {
      async provideDefinition(doc, p) { const r = await ask('textDocument/definition', docParams(doc, p)).catch(() => null); return r ? (Array.isArray(r) ? r : [r]).map(toLocation) : null; },
    }),
    vscode.languages.registerReferenceProvider(sel, {
      async provideReferences(doc, p, ctx) { const r = await ask('textDocument/references', { ...docParams(doc, p), context: { includeDeclaration: ctx.includeDeclaration } }).catch(() => null); return (r || []).map(toLocation); },
    }),
    vscode.languages.registerRenameProvider(sel, {
      // VS Code shows the message of a thrown error ("This name is already used ...") and cancels the rename.
      async prepareRename(doc, p) {
        if (!server || server.dead) throw new Error('The Cluub language server is not running.');
        const r = await ask('textDocument/prepareRename', docParams(doc, p));
        if (!r) throw new Error('This element cannot be renamed.');
        return r.range ? { range: toRange(r.range), placeholder: r.placeholder ?? doc.getText(toRange(r.range)) } : toRange(r);
      },
      async provideRenameEdits(doc, p, newName) {
        if (!server || server.dead) throw new Error('The Cluub language server is not running.');
        return toEdit(await ask('textDocument/rename', { ...docParams(doc, p), newName }));
      },
    }),
    vscode.languages.registerDocumentFormattingEditProvider(sel, {
      async provideDocumentFormattingEdits(doc, options) {
        const r = await ask('textDocument/formatting', { textDocument: { uri: doc.uri.toString() }, options: { tabSize: options.tabSize, insertSpaces: options.insertSpaces } }).catch(() => null);
        return (r || []).map((e) => vscode.TextEdit.replace(toRange(e.range), e.newText));
      },
    }),
    vscode.languages.registerCodeActionsProvider(sel, {
      async provideCodeActions(doc, range, ctx) {
        // Make sure the server has the newest text before it looks for fixes.
        server?.change(doc);
        const r = await ask('textDocument/codeAction', {
          textDocument: { uri: doc.uri.toString() },
          range: { start: pos(range.start), end: pos(range.end) },
          context: { diagnostics: ctx.diagnostics.filter((d) => d.source === 'cluub').map(fromDiagnostic), ...(ctx.only ? { only: [ctx.only.value] } : {}) },
        }).catch(() => null);
        return (r || []).map((a) => {
          const kind = a.kind === 'quickfix' ? vscode.CodeActionKind.QuickFix : a.kind === 'source.fixAll.cluub' ? fixAll : vscode.CodeActionKind.Empty.append(a.kind || 'cluub');
          const action = new vscode.CodeAction(a.title, kind);
          action.edit = toEdit(a.edit);
          action.isPreferred = !!a.isPreferred;
          action.diagnostics = ctx.diagnostics.filter((d) => (a.diagnostics || []).some((x) => x.code === codeOf(d) && x.range.start.line === d.range.start.line));
          return action;
        });
      },
    }, { providedCodeActionKinds: [vscode.CodeActionKind.QuickFix, fixAll] }),
  );
}

// `_internal` is for tests/vscode.js only.
module.exports = { activate, deactivate, _internal: { command, get server() { return server; }, restart } };
