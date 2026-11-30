# Roadmap

Cluub 0.1 is in **beta**. This page lists only the work that is **not done** or **only partly done**. When something ships, it moves to the [changelog](/changelog) and leaves this page. For what works today, see [What you get in the box](/guide/introduction#what-you-get-in-the-box) and the [reference](/reference/language).

## Partly done

| Area | Works today | Still to do |
|---|---|---|
| **Type checking** | Names, dependencies, fields in model calls, call arguments and layers are checked at compile time; values are checked when a model is created, an api receives parameters and a store saves. | A full static checker with inference: wrong field access, return types (`-> Todo`), page state, component properties and `nothing`-safety caught at compile time. |
| **Source maps** | The browser bundle has a source map; server messages, logs and failed tests name the `.clb` file and line. | Node's own stack traces still name `cluub-program-N.js`. |
| **MySQL and MongoDB stores** | `saved in mysql ...` and `saved in mongo ...`, with queries, sorting and paging in the database. | Offering them in `npm create cluub` / `cluub new --db` (today: JSON, SQLite, PostgreSQL); `index on` in MySQL (`unique on` is checked by the app, not an index); MongoDB in `transaction` blocks; `mongodb+srv://` addresses. |
| **Sign-in and permissions** | Passwords, sessions, reset links, Google, GitHub, Microsoft and Okta sign-in, `for signed in` / `for role` on apis and pages. | SAML single sign-on, permissions declared in the language, a separate stricter limit for the login route. |
| **Request protection** | `rateLimit`, `aiLimit`, `aiBudget`, request and upload size limits; JSON-only bodies block cross-site requests. | CSRF tokens for cookie sessions, request timeout settings, configurable CORS. |
| **Uploads** | `file` and `upload` on disk or S3-compatible storage (round trip tested against a fake). | Testing against a real AWS S3, Cloudflare R2 or MinIO bucket; cleaning up files that are uploaded but never saved; private files (today anyone with a file's address can open it). |
| **AI** | Claude, OpenAI, Gemini and Ollama; typed answers, tools, streaming, limits; recorded replies for tests. All checked with the fake AI. | End-to-end tests against each live provider; caching of repeated questions, running independent `ask ai` calls in parallel, and model routing (simple tasks to a fast, cheap model). |
| **Charts** | `chart` with bar, horizontal bar, line, area, pie and donut. | Several series in one chart. |
| **CI/CD** | `cluub ci` writes GitHub Actions and GitLab CI pipelines. | Azure Pipelines and a deploy step. |
| **Observability** | The `/health` route. | Structured logs, a readiness route, metrics (Prometheus / OpenTelemetry) and tracing. |
| **Scaling** | Streaming AI and live updates over WebSockets. Rate limits, live updates and JSON / SQLite stores work within one server process. | Clustering (with rate limits and live updates shared across processes), caching, background jobs and scheduled tasks. |
| **Indexes** | `index on` and `unique on`, written by hand. | Indexes created from the queries in the code, and batching of several small api calls from one page into one round trip. |
| **Tests** | Generated tests for models, services, apis, pages and buttons; headless full-stack UI tests. | Faking a `client` answer in tests (today client calls return `nothing`); fuzz and property tests for the compiler, a conformance suite, mutation testing of generated tests and coverage reports. |
| **Supply chain** | No runtime dependencies; signed commits and release tags. | npm provenance, an SBOM, a threat model and an independent security audit. |
| **Editor support** | Syntax highlighting (TextMate grammar in `editors/`); `cluub dev` re-checks on every save. | A language server and VS Code extension with inline errors, completion, hover docs and rename. |
| **Dev loop** | `cluub dev` rebuilds and reloads the page on every save. | Incremental compilation and hot updates that keep page state. |

## Not started

### Tools
1. **Formatter**: `cluub fmt`.
2. **Auto-correct**: `cluub fix` applies safe fixes for diagnostics (spelling suggestions, missing `uses`, naming, layer moves); `cluub dev --fix`, fix on save in the editor, and an "auto-fix on save" choice when creating an app.
3. **Step debugger** integration.
4. **Stable language specification**, deprecation policy and a migration tool (`cluub migrate`).

### Security and operations
5. **Secrets from cloud vaults** (AWS Secrets Manager, Azure Key Vault, GCP Secret Manager) and **audit logging**.
6. **Cloud deploy**: `cluub deploy` for AWS, Azure, Google Cloud, Vercel, Fly.io and Kubernetes (Helm chart), plus static and serverless targets (today `cluub start` serves the pages and the api from one Node process).

### Speed
Cluub's compiler sees the whole app (pages, apis, data and AI) at once, so it can optimise across the frontend and the backend in ways separate frameworks can't.

7. **Automatic data preloading**: the server starts the queries a page needs while it sends the page, or embeds the data in it.
8. **Server rendering by default**: the first view arrives as ready HTML.
9. **Compiled reactivity**: code that updates exactly the DOM nodes that depend on each piece of state, instead of the virtual DOM.
10. **Zero JavaScript for static content**: sections without state or actions ship as plain HTML.
11. **Automatic caching**: read-only service actions are cached and cleared when the stores they read change.
12. **More runtimes**: Bun, Deno and edge platforms such as Cloudflare Workers; later an optional native backend through WebAssembly.
13. **Public benchmarks**: js-framework-benchmark, TechEmpower and a "same app" comparison with Next.js, NestJS + React and SvelteKit, run in CI on every release.

## Known limits that stay by design

* Component state is kept per position on the page and resets when the visitor leaves the page.
* The server speaks plain HTTP and has no automatic restart or compression: run it behind a reverse proxy and a process manager ([Deployment](/guide/deployment)).
