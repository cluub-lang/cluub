// Cluub for VS Code: starts `cluub lsp` and connects it to VS Code with a small LSP client.
// No dependencies: Node built-ins and the `vscode` API only (no vscode-languageclient).
'use strict';
const vscode = require('vscode');
const cp = require('child_process');
const fs = require('fs');
const path = require('path');

let server = null;
let output = null;
let diagnostics = null;

function activate(context) {
  output = vscode.window.createOutputChannel('Cluub');
  diagnostics = vscode.languages.createDiagnosticCollection('cluub');
  context.subscriptions.push(output, diagnostics, registerProviders());
  context.subscriptions.push(vscode.commands.registerCommand('cluub.restartServer', async () => { await stop(); start(); }));
  context.subscriptions.push(vscode.workspace.onDidOpenTextDocument((d) => server?.open(d)));
  context.subscriptions.push(vscode.workspace.onDidChangeTextDocument((e) => server?.change(e.document)));
  context.subscriptions.push(vscode.workspace.onDidSaveTextDocument((d) => server?.save(d)));
  context.subscriptions.push(vscode.workspace.onDidCloseTextDocument((d) => server?.close(d)));
  const watcher = vscode.workspace.createFileSystemWatcher('**/*.clb');
  const changed = () => server?.notify('workspace/didChangeWatchedFiles', { changes: [] });
  context.subscriptions.push(watcher, watcher.onDidCreate(changed), watcher.onDidDelete(changed), watcher.onDidChange(changed));
  start();
}

function deactivate() { return stop(); }

// ---------- the server process ----------
function command() {
  const configured = vscode.workspace.getConfiguration('cluub').get('server.path');
  if (configured) return { cmd: configured, args: ['lsp'] };
  const bin = process.platform === 'win32' ? 'cluub.cmd' : 'cluub';
  for (const folder of vscode.workspace.workspaceFolders || []) {
    // The project's own Cluub (also in a parent folder, for a project inside a bigger repository).
    let dir = folder.uri.fsPath;
    for (;;) {
      const local = path.join(dir, 'node_modules', '.bin', bin);
      if (fs.existsSync(local)) return { cmd: local, args: ['lsp'], cwd: folder.uri.fsPath };
      const up = path.dirname(dir);
      if (up === dir) break;
      dir = up;
    }
  }
  return { cmd: process.platform === 'win32' ? 'npx.cmd' : 'npx', args: ['--no-install', 'cluub', 'lsp'] };
}

function start() {
  if (!vscode.workspace.getConfiguration('cluub').get('server.enabled', true)) return;
  const { cmd, args, cwd } = command();
  const folder = cwd || vscode.workspace.workspaceFolders?.[0]?.uri.fsPath || process.cwd();
  output.appendLine(`Starting ${cmd} ${args.join(' ')}`);
  let child;
  try { child = cp.spawn(cmd, args, { cwd: folder, stdio: ['pipe', 'pipe', 'pipe'], shell: process.platform === 'win32' }); } catch (e) { output.appendLine(`Could not start the Cluub language server: ${e.message}`); return; }
  server = new Connection(child);
  server.ready = server.request('initialize', {
    processId: process.pid,
    rootUri: vscode.workspace.workspaceFolders?.[0]?.uri.toString() ?? null,
    capabilities: { workspace: { workspaceEdit: { resourceOperations: ['rename'] } }, textDocument: { rename: { prepareSupport: true } } },
  }).then(() => {
    server.notify('initialized', {});
    for (const d of vscode.workspace.textDocuments) server.open(d);
  }, (e) => output.appendLine(`initialize failed: ${e.message}`));
}

async function stop() {
  const s = server;
  server = null;
  diagnostics?.clear();
  if (!s || s.dead) return;
  try { await Promise.race([s.request('shutdown', null), new Promise((r) => setTimeout(r, 1000))]); s.notify('exit', null); } catch { /* already gone */ }
  setTimeout(() => s.child.kill(), 500);
}

class Connection {
  constructor(child) {
    this.child = child;
    this.nextId = 1;
    this.pending = new Map();
    this.buf = Buffer.alloc(0);
    this.dead = false;
    child.stdout.on('data', (c) => this.read(c));
    child.stderr.on('data', (c) => output.append(String(c)));
    child.on('error', (e) => { output.appendLine(`Cluub language server error: ${e.message}. Install Cluub in the project (npm install @cluub-lang/cluub) or set cluub.server.path.`); this.fail(); });
    child.on('exit', (code) => { output.appendLine(`Cluub language server stopped (${code}).`); this.fail(); });
  }
  fail() { this.dead = true; for (const p of this.pending.values()) p.reject(new Error('server stopped')); this.pending.clear(); }
  read(chunk) {
    this.buf = Buffer.concat([this.buf, chunk]);
    for (;;) {
      const end = this.buf.indexOf('\r\n\r\n');
      if (end < 0) return;
      const len = Number((this.buf.subarray(0, end).toString('ascii').match(/Content-Length:\s*(\d+)/i) || [])[1]);
      if (this.buf.length < end + 4 + len) return;
      const body = this.buf.subarray(end + 4, end + 4 + len).toString('utf8');
      this.buf = this.buf.subarray(end + 4 + len);
      let msg; try { msg = JSON.parse(body); } catch { continue; }
      if (msg.method === 'textDocument/publishDiagnostics') showDiagnostics(msg.params);
      else if (msg.method && msg.id !== undefined) this.write({ id: msg.id, result: null }); // requests from the server: nothing to do
      else if (msg.id !== undefined && this.pending.has(msg.id)) {
        const p = this.pending.get(msg.id); this.pending.delete(msg.id);
        if (msg.error) p.reject(new Error(msg.error.message)); else p.resolve(msg.result);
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
  open(d) { if (d.languageId === 'cluub' && d.uri.scheme === 'file') this.notify('textDocument/didOpen', { textDocument: { uri: d.uri.toString(), languageId: 'cluub', version: d.version, text: d.getText() } }); }
  change(d) { if (d.languageId === 'cluub' && d.uri.scheme === 'file') this.notify('textDocument/didChange', { textDocument: { uri: d.uri.toString(), version: d.version }, contentChanges: [{ text: d.getText() }] }); }
  save(d) { if (d.languageId === 'cluub' && d.uri.scheme === 'file') this.notify('textDocument/didSave', { textDocument: { uri: d.uri.toString() } }); }
  close(d) { if (d.languageId === 'cluub' && d.uri.scheme === 'file') this.notify('textDocument/didClose', { textDocument: { uri: d.uri.toString() } }); }
}

// ---------- LSP <-> vscode conversions ----------
const toRange = (r) => new vscode.Range(r.start.line, r.start.character, r.end.line, r.end.character);
const toLocation = (l) => new vscode.Location(vscode.Uri.parse(l.uri), toRange(l.range));
const pos = (p) => ({ line: p.line, character: p.character });
const docParams = (doc, p) => ({ textDocument: { uri: doc.uri.toString() }, position: pos(p) });
const SEVERITY = { 1: vscode.DiagnosticSeverity.Error, 2: vscode.DiagnosticSeverity.Warning, 3: vscode.DiagnosticSeverity.Information, 4: vscode.DiagnosticSeverity.Hint };

function toDiagnostic(d) {
  const out = new vscode.Diagnostic(toRange(d.range), d.message, SEVERITY[d.severity] ?? vscode.DiagnosticSeverity.Error);
  out.source = d.source;
  out.code = d.codeDescription ? { value: d.code, target: vscode.Uri.parse(d.codeDescription.href) } : d.code;
  out.lsp = d;
  return out;
}
function showDiagnostics({ uri, diagnostics: list }) { diagnostics.set(vscode.Uri.parse(uri), list.map(toDiagnostic)); }
function fromDiagnostic(d) {
  if (d.lsp) return d.lsp;
  return { range: { start: pos(d.range.start), end: pos(d.range.end) }, message: d.message, source: d.source, code: typeof d.code === 'object' ? d.code.value : d.code };
}
function toEdit(we) {
  const edit = new vscode.WorkspaceEdit();
  if (!we) return edit;
  for (const [uri, edits] of Object.entries(we.changes || {})) for (const e of edits) edit.replace(vscode.Uri.parse(uri), toRange(e.range), e.newText);
  for (const c of we.documentChanges || []) {
    if (c.kind === 'rename') edit.renameFile(vscode.Uri.parse(c.oldUri), vscode.Uri.parse(c.newUri));
    else if (c.textDocument) for (const e of c.edits) edit.replace(vscode.Uri.parse(c.textDocument.uri), toRange(e.range), e.newText);
  }
  return edit;
}
const KIND = { 2: vscode.CompletionItemKind.Method, 3: vscode.CompletionItemKind.Function, 5: vscode.CompletionItemKind.Field, 6: vscode.CompletionItemKind.Variable, 7: vscode.CompletionItemKind.Class,
  9: vscode.CompletionItemKind.Module, 10: vscode.CompletionItemKind.Property, 14: vscode.CompletionItemKind.Keyword, 21: vscode.CompletionItemKind.Constant, 22: vscode.CompletionItemKind.Struct };

async function ask(method, params) {
  if (!server || server.dead) return null;
  await server.ready;
  return server.request(method, params);
}

function registerProviders() {
  const sel = { language: 'cluub', scheme: 'file' };
  const fixAll = vscode.CodeActionKind.SourceFixAll.append('cluub');
  return vscode.Disposable.from(
    vscode.languages.registerCompletionItemProvider(sel, {
      async provideCompletionItems(doc, p) {
        const r = await ask('textDocument/completion', docParams(doc, p)).catch(() => null);
        return (r?.items || []).map((i) => {
          const item = new vscode.CompletionItem(i.label, KIND[i.kind] ?? vscode.CompletionItemKind.Text);
          item.detail = i.detail;
          if (i.documentation) item.documentation = new vscode.MarkdownString(i.documentation);
          return item;
        });
      },
    }, '.'),
    vscode.languages.registerHoverProvider(sel, {
      async provideHover(doc, p) {
        const r = await ask('textDocument/hover', docParams(doc, p)).catch(() => null);
        return r ? new vscode.Hover(new vscode.MarkdownString(r.contents.value), r.range && toRange(r.range)) : null;
      },
    }),
    vscode.languages.registerDefinitionProvider(sel, {
      async provideDefinition(doc, p) { const r = await ask('textDocument/definition', docParams(doc, p)).catch(() => null); return r ? (Array.isArray(r) ? r : [r]).map(toLocation) : null; },
    }),
    vscode.languages.registerReferenceProvider(sel, {
      async provideReferences(doc, p, ctx) { const r = await ask('textDocument/references', { ...docParams(doc, p), context: { includeDeclaration: ctx.includeDeclaration } }).catch(() => null); return (r || []).map(toLocation); },
    }),
    vscode.languages.registerRenameProvider(sel, {
      async prepareRename(doc, p) { const r = await ask('textDocument/prepareRename', docParams(doc, p)); return r && { range: toRange(r.range), placeholder: r.placeholder }; },
      async provideRenameEdits(doc, p, newName) { return toEdit(await ask('textDocument/rename', { ...docParams(doc, p), newName })); },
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
          const kind = a.kind === 'quickfix' ? vscode.CodeActionKind.QuickFix : a.kind === 'source.fixAll.cluub' ? fixAll : vscode.CodeActionKind.Empty.append(a.kind);
          const action = new vscode.CodeAction(a.title, kind);
          action.edit = toEdit(a.edit);
          action.isPreferred = !!a.isPreferred;
          action.diagnostics = ctx.diagnostics.filter((d) => (a.diagnostics || []).some((x) => x.code === (typeof d.code === 'object' ? d.code.value : d.code) && x.range.start.line === d.range.start.line));
          return action;
        });
      },
    }, { providedCodeActionKinds: [vscode.CodeActionKind.QuickFix, fixAll] }),
  );
}

module.exports = { activate, deactivate };
