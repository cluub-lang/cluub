# CLI

| Command | What it does |
|---|---|
| `cluub new <name> [--template\|-t app\|ai-chat\|blank\|showcase]` | Create a project (`showcase` is a tour of most features) |
| `cluub dev [--port 3000]` | Build, run and watch files. Shows errors and suggestions on every save. Only changed files are parsed again, and it prints the rebuild time (`✓ Rebuilt in 17ms (compiled in 4.7ms, parsed 1 of 20 files · hot update, page state kept)`). A change to pages, components, layouts, themes or CSS is a **hot update**: open browsers swap in the new client program and each open page keeps its `state` values (by page and state name; removed states are dropped, new ones start from their initial values; `when loaded` does not run again), its URL and its scroll position. Component state is kept where the component at that place has the same states, else it starts again. A change to models, stores, services, apis, app settings or `.env` restarts the server, then hot-updates the browsers. A save with errors changes nothing in the browser: open pages keep running the last build that compiled and show the errors in a panel at the bottom; once the errors are fixed, the change is a hot update like any other (a `.env` or CSS change made meanwhile is applied too). Visitors stay signed in across server restarts. The page reloads only when the change can't be applied (the open page was removed or now matches another address) |
| `cluub dev --inspect[=9229]` | Also open the Node debugger on `127.0.0.1` (port 9229 by default), so VS Code or Chrome DevTools can attach and stop at breakpoints in `.clb` files. See [Debugging](/guide/debugging) |
| `cluub dev --fix` | Like `cluub dev`, and on every save (and at start) first makes the safe fixes of `cluub fix` and formats the files it changed. It prints each fix; its own writes don't trigger another rebuild. Editors that run `cluub dev --fix` get fix-on-save |
| `cluub check` | Errors, warnings and suggestions without running anything |
| `cluub fix [--dry-run]` | Make the fixes that are certain, print each as `file:line CODE what changed`, then format the changed files (a file with `\r\n` line endings keeps them). `--dry-run` only lists them. See [Automatic fixes](/guide/errors#automatic-fixes) |
| `cluub fmt [file\|folder ...] [--check]` | Format `.clb` files in the one Cluub style (all files in the project when no path is given; never `tests/generated/`). Prints the files it changed. `--check` writes nothing, lists the files that would change and exits with 1 (for CI). A file with `\r\n` line endings (a Windows checkout) keeps them, and `--check` accepts it when it is otherwise formatted. A file with a syntax error is never formatted |
| `cluub new <name> --fix` | The new project's `npm run dev` runs `cluub dev --fix`. `npm create cluub` asks |
| `cluub test [filter] [--no-generate]` | Regenerate tests in `tests/generated/` and run all tests. Replays recorded AI replies from `tests/ai-replies.json` when it exists |
| `cluub new <name> --db json\|sqlite\|postgres\|mysql\|mongo` | Choose where the template's stores keep their data. `postgres`, `mysql` and `mongo` also write `DATABASE_URL` in `.env.example` and `db.compose.yml` to run that database locally (`docker compose -f db.compose.yml up -d`; a Compose project of its own, `<name>-dev-db`, apart from the one of `cluub build --docker`). `npm create cluub` asks. |
| `cluub backup [--out folder]` | Save every saved store as JSON (one file per store) plus uploaded files on disk, in `backups/<date>/` by default. See [Backups](/reference/store#backups). |
| `cluub restore <folder> [--replace]` | Load a backup into the stores. Refuses to add to stores that have items, unless `--replace` empties them first. |
| `cluub migrate [--dry-run]` | Rewrite every deprecated form (warning W109) to its current spelling, then check the project. See the [specification](/reference/specification#migrating-code-cluub-migrate). |
| `cluub ci [--gitlab \| --azure] [--deploy]` | Write a CI pipeline that runs `cluub check`, `cluub test` and `cluub build` on every push to `main` and every pull request: `.github/workflows/cluub.yml`, `.gitlab-ci.yml` with `--gitlab`, or `azure-pipelines.yml` with `--azure`. With a `Dockerfile` it also builds the image; `--deploy` pushes it to the provider's registry on `main` and calls `DEPLOY_HOOK_URL` ([Deploying](/guide/deployment#continuous-integration)). Files you edited (without the generated comment) are kept |
| `cluub build --docker` | Build, then write a `Dockerfile`, `docker-compose.yml` and `.dockerignore` in the project root ([Docker](/guide/deployment#docker)) |
| `cluub test --inspect[=9229] [filter]` | Open the debugger, wait until one attaches, then run the tests, so breakpoints in tests, services and apis stop ([Debugging](/guide/debugging#breakpoints-in-tests)) |
| `cluub test --coverage` | Run the tests and report which backend `.clb` lines (services, apis, ...) ran: a table per file (lines covered / coverable, %, the lines that never ran), and `coverage/lcov.info` (LCOV with `.clb` paths) for CI tools. A line is coverable when it holds a statement ([Coverage](/guide/testing-strategy#coverage)) |
| `cluub test --mutate[=N] [filter] [--min-score X]` | Mutation testing: make small changes to service and api code (flip `is`/`is not`, `<`/`>=`, `and`/`or`, `+`/`-`, `true`/`false`, drop a `require`, return `nothing`), run the generated and your own tests against each, and list every change no test noticed with its `.clb` file and line, plus a mutation score. `=N` tries at most N changes; a filter runs only the tests whose name contains it against each change. Exits with 0 (a report) unless `--min-score X` is given and the score is below X % ([Mutation testing](/guide/testing-strategy#mutation-testing)) |
| `cluub test --record-ai` | Run the tests against the real AI provider and save every reply in `tests/ai-replies.json` ([recorded replies](/reference/ask-ai#recorded-replies-deterministic-ai-tests)) |
| `cluub explain [--for po\|ba\|qa\|dev] [--out file]` | Plain-English overview of the project (`--out` creates the file's folder when needed) |
| `cluub lsp` | Run the language server for editors (LSP 3.17 over stdin/stdout): inline errors, completion, hover, go to definition, references, rename, formatting, quick fixes and fix all (`source.fixAll.cluub`). The VS Code extension starts it for you. See [Editors](/guide/editors) |
| `cluub make "<request>" [--using claude\|openai\|gemini\|ollama]` | AI writes or changes code; files are written only if the project compiles |
| `cluub build` | Compile to `dist/` (`dist/server.js` + `dist/public/`) |
| `cluub start [--port 3000]` | Run the built app (`PORT` env var also works). A `--port` that is not a number from 0 to 65535 is an error |
| `cluub errors [CODE]` | List error codes or explain one (an unknown code exits with 1) |
| `cluub ai` | Show which AI provider keys are set (masked), the default provider and the `aiKeys` mode |
| `cluub ai set <claude\|openai\|gemini>` | Save a key in `.env` with hidden input; `.env` gets mode 600 and is added to `.gitignore` |
| `cluub ai use <provider[:model]>` | Set the default provider (`CLUUB_AI` in `.env`) |
| `cluub ai test [provider]` | Send one tiny request to check a key works |
| `cluub ai remove <provider>` | Delete a key from `.env` |
| `cluub version`, `cluub help` | Also `cluub --version` / `-v` and `cluub --help` / `-h`. `cluub <command> --help` (or `-h`) prints that command's options and does nothing else |

**Options.** An option the command line does not know (`cluub test --verbose`) is an error with exit code 1, and so is an option that needs a value but has none (`--template`, `--port`, `--out`, ...). A switch such as `--fix` or `--check` never takes the next word. Put `--` before arguments that start with a dash.

## `cluub ai`

Cluub is bring-your-own-key: these commands manage *your* provider keys for one project. Nothing is sent anywhere except `cluub ai test`, which makes one tiny request to the provider you name. See [Your own AI keys](/guide/ai-keys) for end-user keys.

```bash
cluub ai set claude      # paste the key when asked (hidden)
cluub ai test claude     # ✓ The key works. Reply: "OK"
cluub ai use openai:gpt-4.1-mini
cluub ai remove claude
```

## What `cluub build` produces

```text
dist/
├── server.js                 # your backend as plain JavaScript
├── server.js.map             # its source map with the .clb text: stack traces name .clb lines (never served)
├── server.mjs, client.mjs    # the server and the pages as modules: what `cluub start` runs after a build (+ .map)
├── start.mjs                 # runs the app with plain Node: node dist/start.mjs
├── runtime/…                 # the server runtime (no third-party code)
└── public/
    ├── index.html
    └── _cluub/
        ├── app.client.js     # your pages and components as plain JavaScript
        ├── app.client.js.map # source map back to the .clb files (lines only after `cluub build`)
        ├── pages/…           # one file per page, loaded on first visit (apps with more than one page)
        ├── boot.js
        ├── theme.css
        ├── themes.css
        └── runtime/…         # the ~2,000-line browser runtime (no third-party code)
```

Deploy anywhere Node 18+ runs: copy the project and run `cluub start`.

## Environment variables

| Variable | |
|---|---|
| `PORT` | server port |
| `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `GEMINI_API_KEY` | AI providers |
| `CLUUB_AI` | default provider, e.g. `ollama` or `claude:claude-sonnet-5-5` |
| `CLUUB_<PROVIDER>_MODEL` | default model for a provider |
| `OLLAMA_HOST` | Ollama address (default `http://localhost:11434`) |
| `NO_COLOR` | plain terminal output |
