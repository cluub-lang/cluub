# Status & roadmap

Cluub 0.1 is in **beta**. Here is exactly what exists today and what comes next.

## Working today

| Area | Status |
|---|---|
| Lexer, parser, checker, code generator, runtime and CLI (zero dependencies, ~7,900 lines) | ✅ |
| Models with validation, stores (memory, JSON file, SQLite, PostgreSQL, MySQL, MongoDB), clients | ✅ |
| Services, typed and validated APIs, dependency injection | ✅ |
| Pages, components (with their own state and slots), layouts, reactive state, routing, toasts | ✅ |
| Enforced folder structure, layer rules, naming rules | ✅ |
| `ask ai`, typed `-> Model` with validated retries, `as one of`; Claude, OpenAI, Gemini, Ollama | ✅ (verified offline with the fake AI; live provider calls not yet tested end to end) |
| AI tools: `ask ai ... with tools Service.action` | ✅ |
| Streaming AI: `stream ai`, `stream Api.route(...) into state` | ✅ |
| Sign-in: password hashing, signed sessions, `for signed in` / `for role` api guards | ✅ |
| Limits: `rateLimit`, `aiLimit`, `aiBudget` (429 + Retry-After) | ✅ |
| Sign-in with Google, GitHub, Microsoft and Okta: `oauth google at "/google"` | ✅ |
| Page guards: `page Admin ... for role "admin" else go to "/login"` | ✅ |
| Recorded AI replies for deterministic tests (`cluub test --record-ai`) | ✅ |
| npm packages in clients with typed `extern` functions | ✅ |
| `cluub ci` (GitHub Actions, GitLab CI) | ✅ |
| `cluub build --docker` (two-stage, non-root image, Compose file), `/health` route | ✅ |
| Generated tests for models, services, apis, pages and buttons | ✅ |
| Headless full-stack UI tests | ✅ |
| `cluub explain` for PO / BA / QA / dev | ✅ |
| `where` in SQL, `index on`, `unique on`; sorting and paging in SQL with `list` | ✅ |
| `transaction` blocks; PostgreSQL connection pool | ✅ |
| `send email` (Resend, Postmark, SMTP); link tokens and password reset | ✅ |
| File uploads: `file` type, `upload` element, disk or S3 storage | ✅ |
| Live updates: `when "Orders" changes`, `notify`, WebSocket | ✅ |
| Routing: pages `inside` pages, `query`, code splitting in builds | ✅ |
| Themes: `theme` tokens, `use theme`, utility classes; scoped component styles (`css`) | ✅ |
| UI kit: `table`, `modal`, `drawer`, `tabs`, `menu`, `date`, `autocomplete`, `chart`, `field` | ✅ |
| Database choice in `npm create cluub` / `cluub new --db` (JSON, SQLite, PostgreSQL) | ✅ |
| PostgreSQL stores: `saved in postgres env.DATABASE_URL` | ✅ |
| MySQL and MongoDB stores: `saved in mysql ...`, `saved in mongo ...` | ✅ (no `index on` in MySQL; no transactions in MongoDB) |
| `seed` blocks; `cluub backup` / `cluub restore` | ✅ |
| Store upgrades: `upgrade N` with rename / remove / fill / change | ✅ |
| Source maps: `.clb` lines in server errors, tests and the browser bundle | ✅ |
| `cluub make` (AI writes code, compiler-checked repair loop) | ✅ (built; needs an AI key to run) |
| CLI: new, dev (live reload), check, test, build, start, errors, explain, ai, make, ci | ✅ |
| Docs with playground: every compiling sample opens in it; examples include a full "Team board" app (the `showcase` template) and streaming AI | ✅ |
| `showcase` template: one app that uses most of the language, with 44 tests | ✅ |

## Known limits

* **Type checking is partial.** Names, dependencies, fields in model construction, call arguments and layers are checked at compile time; values are checked at runtime boundaries (models, apis). Full type inference is next.
* **Source maps** cover the browser bundle; the server shows `.clb` lines in messages and logs but Node's own stack traces still name `cluub-program-N.js`.
* Stores are memory, JSON files, SQLite, PostgreSQL, MySQL or MongoDB. JSON and SQLite stores (and rate limits and live updates) assume one server process. MySQL stores don't create indexes yet and check `unique on` in the app; MongoDB stores can't be used in `transaction` blocks and don't support `mongodb+srv://` addresses.
* Component state is kept per position on the page and resets when the visitor leaves the page.
* Auth covers passwords, Google, GitHub, Microsoft and Okta sign-in, sessions and role guards on apis and pages; no SAML yet. Uploaded files can be opened by anyone with their address.

## Road to 1.0 (enterprise-ready)

### UI and components
Today Cluub renders its built-in elements (`button`, `card`, `row`, `input`…) with a small hand-written virtual DOM and **plain CSS** (one theme file with variables, light/dark mode, the brand palette). There is no Tailwind and no component library yet.
1. **Cluub UI kit**: `table` (sort, search, pages), `modal`, `drawer`, `tabs`, `menu`, `date`, `autocomplete`, `chart`, `upload`, `field` with server errors and `fields` (a whole form from a model) are done; plus more chart types (horizontal bars, area, pie, donut) and a `combobox` with its own list; next charts with several series.
2. ~~**Component state** and slots for custom components~~ ✅ done (`state` and `action` in components, `slot` and named slots).
3. ~~**Styling options**~~ ✅ done: design tokens, multiple themes (`theme Brand`, `use theme "Night"`), utility classes and scoped component styles (`css """..."""`).
4. ~~Routing extras~~ ✅ done: pages inside pages to any depth (`inside Settings`), `query` in pages, code splitting in builds, and route guards.

### Data
5. **Database stores**: SQLite, PostgreSQL (with a connection pool), store upgrades, queries in the database, indexes, transactions, seeding, backups and sorting and paging in SQL (`list`) are done.
6. **Choose a database when creating an app**: done for JSON files, SQLite and PostgreSQL (`npm create cluub` asks; `cluub new --db`), with a Compose file for local PostgreSQL. MySQL and MongoDB stores are done (`saved in mysql` / `saved in mongo`); next offering them in `npm create cluub`, MySQL indexes and MongoDB transactions.

### Robustness
7. **Full static type checker** with inference: wrong field access, wrong return types and nothing-safety caught at compile time.
8. **Source maps**: server and test errors name the `.clb` line, and the browser bundle has a source map (done).
9. **Formatter** (`cluub fmt`), plus a **language server** and **VS Code extension** with inline errors, completion, hover docs and rename.
10. **Auto-correct**: `cluub fix` applies safe fixes for diagnostics (spelling suggestions, missing `uses`, naming, layer moves); `cluub dev --fix` and **fix on save** in the editor extension; a "auto-fix on save" choice when creating an app.
11. Fuzz and property tests for the compiler, a conformance test suite, mutation testing of generated tests, coverage reports.
12. Stable language specification, semantic versioning, deprecation policy and migration tool (`cluub migrate`).

### Security
13. **Authentication and authorization**: sessions, passwords, password reset, api and page guards, and Google, GitHub, Microsoft and Okta sign-in are done; next SAML and permissions declared in the language.
14. CSRF tokens for cookie sessions, request timeout policies and configurable CORS (rate limiting, AI limits and request and upload size limits are done).
15. Secrets from cloud vaults (AWS Secrets Manager, Azure Key Vault, GCP Secret Manager); audit logging.
16. Security hardening: independent security audit, threat model, signed releases and npm provenance, SBOM, dependency-free supply chain kept by policy.

### Operations
17. ~~**Docker**: `cluub build --docker` (multi-stage, non-root image), generated `docker-compose.yml`, and a PostgreSQL service when the app uses it~~ ✅ done.
18. **CI/CD**: `cluub ci` writes GitHub Actions and GitLab CI pipelines (done); next Azure Pipelines and a deploy step.
19. **Cloud deploy**: `cluub deploy` targets for AWS, Azure, Google Cloud, Vercel, Fly.io and Kubernetes (Helm chart).
20. Observability: structured logs, a readiness route, metrics (Prometheus/OpenTelemetry), tracing (the `/health` route is done).
21. Performance: streaming AI replies and live updates over WebSockets are done; next clustering (with live updates across processes), caching, background jobs and scheduled tasks.

### AI
22. AI tools (`with tools`), streaming replies in the UI (`stream ai`, `stream ... into`) and usage limits (`aiLimit`, `aiBudget`, `rateLimit`) are done.


### Speed
Cluub's compiler sees the whole app (pages, APIs, data and AI) at once, so it can optimise across the frontend and the backend in ways separate frameworks can't.

23. **Automatic data preloading**: the compiler knows which APIs each page calls when it opens, so the server starts those queries while it sends the page, or embeds the data in it. No "page, then script, then data" waterfall and no hand-written loaders.
24. **Server rendering by default**: the first view arrives as ready HTML.
25. **Compiled reactivity**: replace the virtual DOM with code that updates exactly the DOM nodes that depend on each piece of state, in the style of Svelte and Solid.
26. **Zero JavaScript for static content**: sections without state or actions ship as plain HTML; only interactive parts load scripts.
27. **Automatic caching**: read-only service actions are cached and the cache is cleared when the stores they read change.
28. **Automatic indexes and request batching**: indexes are created from the queries in the code (today you add them with `index on`), and several small API calls from one page are merged into one round trip.
29. **Fast AI**: streaming replies by default (`stream ai` exists today), caching of repeated questions, independent `ask ai` calls run in parallel, and model routing (simple tasks to a fast, cheap model; hard ones to a larger model).
30. **Fast development loop**: incremental compilation and hot updates that keep page state.
31. **More runtimes**: Bun, Deno and edge platforms such as Cloudflare Workers; later, an optional native backend through WebAssembly.
32. **Public benchmarks**: Cluub in the js-framework-benchmark and TechEmpower benchmarks, and a "same app" comparison with Next.js, NestJS + React and SvelteKit (page load, JavaScript size, requests per second, build time, lines of code), run in CI on every release so speed never silently gets worse.
