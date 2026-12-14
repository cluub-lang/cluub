# Cluub for VS Code

Language support for [Cluub](https://cluub-lang.github.io/) `.clb` files:

- syntax highlighting
- inline errors and warnings while you type, for the whole project, with a link to each error code
- completion: declarations, view elements and properties, built-ins, your models, stores, services, apis and pages, and members after `Orders.` or `OrderService.`
- hover docs, go to definition, find references and rename (project-wide)
- formatting (`cluub fmt`) and quick fixes (`cluub fix`), including fix on save
- breakpoints in `.clb` files for `cluub dev --inspect`

The extension runs the project's own Cluub (`node_modules/.bin/cluub lsp`), so the checks always match the Cluub version of the project. Without a local install it tries `npx --no-install cluub lsp`; set `cluub.server.path` to use another `cluub`.

## Fix and format on save

Add this to your settings (or `.vscode/settings.json`):

```json
"[cluub]": {
  "editor.formatOnSave": true,
  "editor.codeActionsOnSave": { "source.fixAll.cluub": "explicit" }
}
```

See the [editors guide](https://cluub-lang.github.io/guide/editors) for more.
