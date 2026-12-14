# Install & first app

You need **Node.js 18 or newer** (check with `node --version`); SQLite stores need Node 22.13 or newer. Cluub has no other dependencies.

## Create a project

Run one command in a terminal, just like `npm create vite` or `ng new`:

::: code-group

```bash [npm]
npm create cluub@latest my-app
```

```bash [pnpm]
pnpm create cluub my-app
```

```bash [yarn]
yarn create cluub my-app
```

```bash [bun]
bun create cluub my-app
```

:::

It asks for a project name and a template (or pass them: `npm create cluub@latest my-app -- --template ai-chat`), then prints the next steps:

```bash
cd my-app
npm install
npm run dev
```

Open <http://localhost:3000>. You have a working full-stack todo app with a layout, an about page, validation, a JSON-file database, an AI summary button and tests. Edit `ui/pages/home.clb`, change the heading, save, and the browser shows the change at once, keeping what you typed on the page.

**Choosing a database.** `npm create cluub` asks where the data should live: JSON files (the default), SQLite, PostgreSQL, MySQL or MongoDB. With PostgreSQL, MySQL or MongoDB, start a local database with `docker compose -f db.compose.yml up -d` and copy `.env.example` to `.env` before `npm run dev`. The same choice is `--db sqlite`, `--db postgres`, `--db mysql` or `--db mongo` on `cluub new`. You can change it later by editing the `saved in` line of each store.

Every project has these scripts:

| Script | Runs | Does |
|---|---|---|
| `npm run dev` | `cluub dev` | Build, run and update the browser on save (keeping page state) |
| `npm test` | `cluub test` | Generate and run all tests |
| `npm run check` | `cluub check` | Errors and suggestions, without running |
| `npm run build` | `cluub build` | Compile to `dist/` |
| `npm start` | `cluub start` | Run the built app |

## Or install the `cluub` command globally

```bash
npm install -g @cluub-lang/cluub
cluub new my-app
cd my-app
cluub dev
```

With the global command you can skip `npm install` in each project; inside a project, `npx cluub …` also works.

Both packages are on npm: [`@cluub-lang/cluub`](https://www.npmjs.com/package/@cluub-lang/cluub) (the compiler, runtime and `cluub` command) and [`create-cluub`](https://www.npmjs.com/package/create-cluub) (used by `npm create cluub`).

::: tip Working on Cluub itself
To try a local copy of the compiler, run `npm link` inside the `cluub` repository folder, then use `cluub new my-app`.
:::

## Templates

| Template | What it gives you |
|---|---|
| `app` (default) | Full-stack todos: layout, components, file storage, AI summary, tests |
| `ai-chat` | A chat assistant with conversation memory and structured AI output |
| `blank` | The folder structure and one page |
| `showcase` | A team task board that uses most of Cluub: sign-in and guards, seeded and indexed stores, paging, a transaction, typed AI, the UI kit, a component with state, slots and scoped styles, nested settings pages, two themes and live updates. Try it first in the [playground](/playground) ("Team board"). |

```bash
cluub new support-bot --template ai-chat
```

## Turning on AI

Cluub is **bring-your-own-key**: it never provides or proxies an AI key. Add yours with:

```bash
cluub ai set claude      # or openai / gemini; the key is asked for privately
cluub ai test claude
```

The rest of this section shows the `.env` file that command writes. To let your app's *users* bring their own keys instead, see [Your own AI keys](/guide/ai-keys).

### The .env file

Copy `.env.example` to `.env` and set **one** key:

```bash
ANTHROPIC_API_KEY=...      # Claude
# OPENAI_API_KEY=...
# GEMINI_API_KEY=...
# CLUUB_AI=ollama           # local models, no key needed
```

## Editor support

Install the VS Code extension (in `editors/vscode/`) for highlighting, inline errors, completion, hover docs, go to definition, rename, formatting and fix on save. Other editors (Neovim, Helix, Zed, ...) use the same language server, `cluub lsp`, and the TextMate grammar in `editors/cluub.tmLanguage.json`. See [Editors](/guide/editors). Without an editor integration, `cluub dev` prints errors and suggestions on every save.
