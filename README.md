<p align="center">
  <img src="https://cluub-lang.github.io/logo-full.svg" alt="Cluub logo: the word cluub where the uu are a cat's happy eyes" height="96">
</p>

<p align="center"><b>One structured language that clubs together frontend, backend and AI.</b><br>
Zero dependencies · bring your own AI key · tests that write themselves</p>

<p align="center">
  <a href="https://www.npmjs.com/package/@cluub-lang/cluub"><img src="https://img.shields.io/npm/v/@cluub-lang/cluub?label=npm&color=0072B2" alt="npm version"></a>
  <a href="https://github.com/cluub-lang/cluub/actions/workflows/ci.yml"><img src="https://github.com/cluub-lang/cluub/actions/workflows/ci.yml/badge.svg" alt="CI"></a>
  <a href="https://github.com/cluub-lang/cluub/blob/main/LICENSE"><img src="https://img.shields.io/badge/license-MIT-009E73" alt="MIT licence"></a>
</p>

<p align="center"><a href="https://cluub-lang.github.io/">Documentation</a> · <a href="https://cluub-lang.github.io/guide/tour">10-minute tour</a> · <a href="https://cluub-lang.github.io/guide/full-stack-example">Full-stack example</a> · <a href="https://cluub-lang.github.io/playground">Playground</a> · <a href="https://www.npmjs.com/package/@cluub-lang/cluub">npm</a> · <a href="https://github.com/cluub-lang/cluub/issues">Issues</a></p>

---

```cluub
model Todo
  title: text, required, max 80

store Todos holds Todo saved in "storage/todos.json"

service TodoService
  uses Todos
  action add(title: text) -> Todo
    require title.count >= 3, "Title must be at least 3 characters"
    return Todos.add(Todo(title: title))

api TodoApi at "/api/todos"
  uses TodoService
  post add at "/" with title: text
    return TodoService.add(title)

page Home at "/"
  uses TodoApi
  state draft = ""
  action save()
    TodoApi.add(title: draft)
    draft = ""
  view
    heading "My todos"
    input draft, placeholder "What needs doing?", on enter save
    button "Add", on click save, style primary
```

A validated model, a JSON-file database, business rules, a typed REST endpoint and a reactive page. `cluub test` writes and runs the tests for all of it. `cluub fmt` formats it in one style, and `cluub fix` (or `cluub dev --fix` on every save) fixes the problems that have one safe fix.

## What's built in

No packages to install, for you or for Cluub:

| | |
|---|---|
| **Data** | stores in memory, a JSON file, SQLite, PostgreSQL, MySQL or MongoDB (pick any of them in `npm create cluub`); `where` and `list` (sorting and paging) run in the database, `index on`, `unique on`, `transaction` blocks, `upgrade` steps, `seed` data, `cluub backup` / `restore` |
| **Sign-in** | passwords and sessions, Google, GitHub, Microsoft and Okta sign-in, SAML single sign-on, password reset links, `for signed in` / `for role "admin"` on apis and pages |
| **AI** | `ask ai` with typed answers (`-> Model`), tools (`with tools Service.action`), streaming (`stream ai`), usage limits; Claude, OpenAI, Gemini, Ollama; recorded replies for tests |
| **UI** | a built-in UI kit (`table`, `modal`, `drawer`, `tabs`, `menu`, `date`, `autocomplete`, `combobox`, `chart` (bar, line, area, pie, donut), `field` with server errors), pages inside pages (any depth), query strings, components with their own state, named slots and scoped styles (`css`), `fields` forms from a model, themes with design tokens, utility classes, code splitting in builds |
| **App features** | file uploads (disk or S3), email (Resend, Postmark, SMTP), live updates over WebSockets, npm packages through typed `client` functions |
| **Shipping** | generated tests, `cluub ci` (GitHub Actions, GitLab CI, Azure Pipelines, with an optional deploy step), `cluub build --docker` (with a database service when needed), `/health` and `/ready`, JSON logs, Prometheus metrics, OpenTelemetry traces, rate limits, CORS and CSRF protection, source maps back to `.clb` lines |

## Get started

```bash
npm create cluub@latest my-app
cd my-app
npm install
npm run dev
```

Pick a starter with `--template app | ai-chat | blank | showcase` (`showcase` is a team task board that uses most of Cluub) and a database with `--db json | sqlite | postgres | mysql | mongo`, or answer the questions. See [create-cluub](https://www.npmjs.com/package/create-cluub) for details.

Or install the command globally: `npm install -g @cluub-lang/cluub`, then `cluub new my-app`. Requires Node.js 18+ (22.13+ for SQLite stores).

## Bring your own AI key

Cluub never ships, proxies or charges for AI. Use your own key:

```bash
cluub ai set claude     # or openai / gemini; local Ollama needs no key
cluub ai test claude
```

Or let each user of your app bring theirs: set `aiKeys "user"` and add the built-in `aikey` element. The key stays in their browser and is used only for their requests. See [Your own AI keys](https://cluub-lang.github.io/guide/ai-keys).

## What's in this repository

| Folder | |
|---|---|
| `compiler/` | lexer, parser, checker (layers, naming, SOLID lints), code generator, test generator, explainer |
| `runtime/` | browser and Node runtime: models, stores, dependency injection, api server, virtual DOM, router, AI providers, test runner |
| `cli/` | the `cluub` command |
| `packages/create-cluub/` | the `npm create cluub` package |
| `templates/` | `app`, `ai-chat`, `blank` and `showcase` (a tour of most features) starters |
| `skills/` | Claude skills copied into every new project (feature, backend, frontend, naming, tests, reviews, fixes, security, accessibility, debugging) |
| `.claude/`, `CLAUDE.md` | Claude skills and rules for contributing to Cluub itself |
| `docs/` | the [documentation site](https://cluub-lang.github.io/) (VitePress) with a live playground, and `docs/examples/repair-cafe`, the [full-stack example](https://cluub-lang.github.io/guide/full-stack-example) as a project |
| `editors/` | TextMate grammar for syntax highlighting, and the VS Code extension (`editors/vscode/`) that runs the language server `cluub lsp` ([Editors](https://cluub-lang.github.io/guide/editors)) |
| `LANGUAGE.md` | the complete language reference (also what `cluub make` gives the AI) |
| `tests/` | self-test: templates, examples, every docs sample, regressions (`npm test`) |

## Status

Cluub 0.1 is in beta. The [roadmap](https://cluub-lang.github.io/reference/roadmap) lists what is not done or only partly done, and the [changelog](https://cluub-lang.github.io/changelog) what has shipped. See [Contributing](https://cluub-lang.github.io/contributing) to help.

MIT licensed.
