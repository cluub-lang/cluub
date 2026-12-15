# create-cluub

Create a new [Cluub](https://cluub-lang.github.io/) app: one structured language for frontend, backend and AI, with no dependencies and tests that write themselves.

```bash
npm create cluub@latest my-app
cd my-app
npm install
npm run dev
```

Then open http://localhost:3000. Edit any `.clb` file and the page reloads. Also works with `pnpm create cluub`, `yarn create cluub` and `bun create cluub`.

## Options

Anything you leave out is asked for (or uses the first choice when there is no terminal to ask in). The project name may come before or after the options.

```bash
npm create cluub@latest my-board -- --template showcase --db sqlite
```

| Option | Choices |
|---|---|
| `--template`, `-t` | `app`: full-stack todos with a layout, components, file storage, an AI summary and tests<br>`ai-chat`: an AI chat assistant with memory and structured AI output<br>`blank`: the folder structure and one page<br>`showcase`: a team task board that shows most of Cluub: sign-in, a database, the UI kit, themes, live updates and AI |
| `--fix` | `npm run dev` runs `cluub dev --fix`, which makes the safe fixes of `cluub fix` on every save (default: no; asked when there is a terminal) |
| `--db` | `json`: JSON files in `storage/` (simplest; good for prototypes)<br>`sqlite`: SQLite in `storage/app.db` (built into Node 22.13+)<br>`postgres`: PostgreSQL through `DATABASE_URL`, with a Docker Compose file to run one locally<br>`mysql`: MySQL 8 through `DATABASE_URL`, with a Docker Compose file<br>`mongo`: MongoDB through `DATABASE_URL`, with a Docker Compose file |

With npm, put `--` before the options so npm passes them on.

An unknown option, an option without its value or an invalid project name stops with an error (exit code 1), so a typo never creates a different project. Without a terminal, a project with no name given is called `my-cluub-app`.

## What you get

A project with `models/`, `services/`, `api/`, `ui/` and `tests/` folders, a `CLAUDE.md` and Claude skills for working on it, and these scripts:

| Script | Does |
|---|---|
| `npm run dev` | runs the app with live reload |
| `npm test` | writes and runs the tests for every model, service, api and page |
| `npm run build` | builds `dist/` for production |
| `npm start` | serves the build |
| `npm run check` | checks the code without running it |

AI features use your own key: `npx cluub ai set claude` (or `openai` / `gemini`; local Ollama needs no key).

Requires Node.js 18 or newer. [Documentation](https://cluub-lang.github.io/) · [10-minute tour](https://cluub-lang.github.io/guide/tour) · [Playground](https://cluub-lang.github.io/playground) · [Issues](https://github.com/cluub-lang/cluub/issues)

MIT licensed.
