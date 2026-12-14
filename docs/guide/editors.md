# Editors

Cluub comes with a language server, `cluub lsp`, and a VS Code extension that uses it. While you type you get:

- **Inline errors and warnings** for the whole project (every `.clb` file under the folder with `app.clb`, with your unsaved changes), each with its code and a link to [Errors](/reference/errors).
- **Completion**: declarations at the start of a line, view elements and properties inside `view`, built-ins, your models, stores, services, apis and pages, the members after `Orders.` (store methods), `OrderService.` (actions) or `OrderApi.` (routes), the fields of a model when the code says which model a name holds, and the settings inside `app`.
- **Hover docs**: a short description and a link to the reference for keywords, view elements and built-ins; for your own declarations their kind, `about` text and actions with their parameters and return type.
- **Go to definition** and **find references** for declarations and actions.
- **Rename** across the project. A rename that would clash with a name already in use, or give an invalid name (declarations are PascalCase, actions camelCase), is refused.
- **Formatting** with [`cluub fmt`](/reference/cli), and **quick fixes**: every fix [`cluub fix`](/guide/errors#automatic-fixes) would make for the problem under the cursor, plus **Fix all**, which also gives you fix on save.

The server always runs the Cluub of your project (`node_modules/.bin/cluub`), so the editor reports exactly what `cluub check` reports.

## VS Code

The extension is in [`editors/vscode/`](https://github.com/cluub-lang/cluub/tree/main/editors/vscode) of the Cluub repository and has no dependencies. Build the `.vsix` package and install it:

```bash
git clone https://github.com/cluub-lang/cluub.git
node cluub/editors/vscode/package.mjs          # writes cluub/editors/vscode/cluub-0.1.0.vsix
code --install-extension cluub/editors/vscode/cluub-0.1.0.vsix
```

(Or in VS Code: **Extensions** → **…** → **Install from VSIX…**.) Open a Cluub project and edit a `.clb` file: the **Cluub** output panel shows the server starting.

The extension also sets 2-space indentation for `.clb` files, makes Cluub the formatter for them, and lets you set breakpoints in `.clb` files for [`cluub dev --inspect`](/guide/debugging) without `debug.allowBreakpointsEverywhere`.

### Fix and format on save

Add this to your user settings or the project's `.vscode/settings.json`:

```json
{
  "[cluub]": {
    "editor.formatOnSave": true,
    "editor.codeActionsOnSave": { "source.fixAll.cluub": "explicit" }
  }
}
```

On every save VS Code then makes the safe fixes (the same as `cluub fix`) and formats the file. A fix that renames a badly cased name also changes the other files that use it.

### Settings

| Setting | Default | What it does |
|---|---|---|
| `cluub.server.enabled` | `true` | Run the language server. Highlighting works without it |
| `cluub.server.path` | empty | The `cluub` command to run. Empty: the project's `node_modules/.bin/cluub`, else `npx --no-install cluub` (a global install) |

Run **Cluub: Restart Language Server** from the command palette after updating Cluub.

## Other editors

Any editor with a language server client can use `cluub lsp`. It talks LSP 3.17 over stdin and stdout, and logs only to stderr. Start it in the project folder (or anywhere inside it) and make `.clb` files use it. For highlighting, most editors can load the TextMate grammar in [`editors/cluub.tmLanguage.json`](https://github.com/cluub-lang/cluub/blob/main/editors/cluub.tmLanguage.json).

### Neovim (0.11+)

```lua
vim.filetype.add({ extension = { clb = 'cluub' } })
vim.lsp.config('cluub', {
  cmd = { 'npx', '--no-install', 'cluub', 'lsp' },
  filetypes = { 'cluub' },
  root_markers = { 'app.clb' },
})
vim.lsp.enable('cluub')
-- Fix all on save:
vim.api.nvim_create_autocmd('BufWritePre', {
  pattern = '*.clb',
  callback = function()
    vim.lsp.buf.code_action({ context = { only = { 'source.fixAll.cluub' } }, apply = true })
    vim.lsp.buf.format()
  end,
})
```

### Helix

In `languages.toml`:

```toml
[language-server.cluub]
command = "npx"
args = ["--no-install", "cluub", "lsp"]

[[language]]
name = "cluub"
scope = "source.cluub"
file-types = ["clb"]
roots = ["app.clb"]
comment-token = "#"
indent = { tab-width = 2, unit = "  " }
language-servers = ["cluub"]
auto-format = true
```

### Zed

Zed starts language servers only for languages that an extension defines, so `.clb` files need a small Zed language extension (not published yet). Once the language exists, point it at the server in `settings.json`:

```json
{
  "lsp": {
    "cluub": { "binary": { "path": "npx", "arguments": ["--no-install", "cluub", "lsp"] } }
  },
  "languages": {
    "Cluub": { "tab_size": 2, "code_actions_on_format": { "source.fixAll.cluub": true } }
  }
}
```

## Without an editor integration

`cluub dev` prints errors and suggestions on every save, and `cluub dev --fix` makes the safe fixes and formats the files it changed, whatever editor you use.
