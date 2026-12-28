# Deployment

This page covers running a Cluub app outside your laptop: what `cluub build` produces, how to start it, where configuration and data live, and how to put it behind a reverse proxy, a process manager or a container. Cluub 0.1 is a prototype, so the last section lists the limits you should know before you deploy anything people depend on.

## What `cluub build` produces

`cluub build` compiles the project, stops with exit code 1 if there is any error, and writes a fresh `dist/` folder (the old one is deleted first). This is the real output for the `app` template:

```text
dist/
├── start.mjs                      entry point: node dist/start.mjs
├── server.js                      your models, stores, services and apis
├── server.mjs                     the same as a module: this is what runs (+ .map)
├── client.mjs                     your pages, for drawing the first view on the server (+ .map)
├── runtime/                       node.js, client.js, render.js, base.js, core.js, ai.js, errors.js, messages.js, email.js,
│                                  files.js, saml.js, postgres.js, mysql.js, mongo.js
├── compiler/suggest.js            "did you mean" hints used by the runtime
└── public/                        everything the browser can download
    ├── index.html                 page shell (no inline script)
    ├── assets/                    copy of your assets/ folder and theme.css (if present)
    └── _cluub/
        ├── boot.js                starts the client
        ├── app.client.js          models, components, layouts, api client (+ .map)
        ├── pages/                 one file per page, loaded when it is opened (+ .map)
        ├── theme.css, themes.css  the built-in theme and your `theme` declarations
        ├── runtime/               client.js, base.js, errors.js, messages.js
        └── compiler/suggest.js
```

Next to each text file in `public/` lie smaller copies, `X.cluub-br` and `X.cluub-gz`, which the server sends to browsers that can read them.

The whole `dist/` folder is about 900 KB for the `showcase` template. The first interactive page a visitor opens downloads [about 28 KB](/guide/performance#browser-files), styles included; a [page without anything to run](/guide/performance#pages-without-javascript) downloads none.

**`dist/` is standalone.** It contains its own copy of the runtime, so a server only needs Node.js 18 or newer, not the Cluub toolchain:

```bash
node dist/start.mjs
```

`dist/start.mjs` treats the folder *above* `dist/` as the project root: `.env` and file stores (`storage/...`) are read from there. To ship only the build, copy `dist/` into an empty folder and run it from there. The [Docker example](#docker) does exactly this.

A built app makes no code from text (`eval`, `new Function`), so it also runs where that is forbidden, for example with `node --disallow-code-generation-from-strings dist/start.mjs`.

**Bun and Deno** run a built app too:

```bash
bun dist/start.mjs
deno run -A dist/start.mjs
```

On every push, CI runs Cluub's full test suite on both, with real PostgreSQL, MySQL and MongoDB databases, starts a built app there and checks pages, sign-in, saved data and live updates. The `cluub` command works too (`bun node_modules/@cluub-lang/cluub/cli/cluub.js test`, for example). What differs from Node:

* **Workers on Bun**: `CLUUB_WORKERS` only spreads the work on Linux. On macOS the first worker takes every connection.
* **Coverage on Bun**: `cluub test --coverage` needs Node or Deno.
* **Error messages** name the `.clb` file and line on all three. The stack traces under them show lines of the built program on Bun and Deno. When an error comes from a fixed value (`let x = nothing`), Bun names the line of the `let`.

`cluub dev` writes to the same `dist/` folder, adding hot updates. Run `cluub build` before deploying, so you don't ship a dev build.

## Starting the server

```bash
cluub start                 # inside the project, with the toolchain installed
cluub start --port 8080
PORT=8080 node dist/start.mjs
```

The port comes from `--port` (only for `cluub start`), then the `PORT` environment variable, then the `port` setting in `app.clb`, then 3000. `PORT` must be set in the real process environment; a `PORT` line in `.env` isn't used for the port.

The server:

* answers your api routes (JSON in, JSON out),
* serves files from `dist/public/`,
* returns `index.html` with status 200 for any other path, so client-side routes like `/about` work on reload,
* listens on all network interfaces. There is no option to bind to `127.0.0.1` only, so use a firewall when a proxy sits in front.

Production mode simply means `cluub start` or `node dist/start.mjs` instead of `cluub dev`. `NODE_ENV` isn't used.

On `SIGTERM` (Docker, Kubernetes, systemd) the server stops taking new connections, `/ready` answers 503, and requests in flight and background jobs from `run ... later` get up to 10 seconds to finish before the process exits.

## Several processes: `--workers`

One Node process uses one CPU core. To use more, start several workers that share the port:

```bash
cluub start --workers 4            # or --workers auto: one per CPU core
CLUUB_WORKERS=auto node dist/start.mjs
```

A primary process starts the workers (Node's `cluster`) and hands each new connection to one of them. What is shared, and what isn't:

| | With `--workers N` |
|---|---|
| `rateLimit`, `loginLimit`, `aiLimit`, `aiBudget` | **Shared.** The counters live in the primary, so a visitor gets the same limit whichever worker answers. |
| Live updates (`when "Orders" changes`, `notify`) | **Shared.** A change made through one worker reaches pages connected to every worker. |
| Route caches (`cache "30 seconds"`) | Each worker keeps its own answers, but a store change in any worker clears them all. |
| Schedules (`every "1 hour"`) and the clean-up of unused uploads | Run in **one** worker only (the first; if it stops, its replacement takes over). |
| Background jobs (`run ... later`) | Run in the worker that queued them. |
| Stores `saved in sqlite`, postgres, mysql, mongo | Shared: every worker reads and writes the same database. SQLite opens the file in WAL mode with a 5-second busy timeout, which is safe across processes on one machine. |
| Memory stores and `saved in "file.json"` stores | **Not shared**: each worker has its own copy, so workers would disagree. The server warns at startup; use a database store with workers. |
| SAML replay protection, sign-in sessions | Sessions are signed cookies, so they work on every worker. The list of SAML assertions already used is kept per worker. |

A worker that crashes is started again, after a short wait that grows if it keeps crashing (up to 30 seconds). On `SIGTERM` the primary asks every worker to drain (as above) and exits when they have. Set `CLUUB_WORKER_HEADER=1` to have every answer name the process that gave it in an `x-cluub-worker` header, to check how requests are spread; leave it off in production. Several machines behind a load balancer don't share anything but the database: rate limits and live updates then work per machine.

## Docker with PostgreSQL

When the app's stores are `saved in postgres`, `saved in mysql` or `saved in mongo`, `cluub build --docker` adds a `db` service (PostgreSQL 18, MySQL 8.4 or MongoDB 7, with a health check and its own volume) to `docker-compose.yml` and points the app's `DATABASE_URL` at it (`db:5432`, `db:3306` or `db:27017` inside Compose, with the service's user `app`). The `DATABASE_URL` in `.env` is not used there: `cluub new --db` sets it to the development database on `127.0.0.1` from `db.compose.yml`. Set `POSTGRES_PASSWORD`, `MYSQL_PASSWORD` or `MONGO_PASSWORD` in `.env` before the first `docker compose up`, or set `DOCKER_DATABASE_URL` there to use a managed database instead. `db.compose.yml` is a Compose project of its own (`<name>-dev-db`), so the development database and its volume never mix with the `db` service of `docker-compose.yml`.

## Backups

Run `cluub backup` from the project folder (for example nightly from cron) and copy `backups/` somewhere safe. It reads the stores through the same settings as the app (`.env`, `DATABASE_URL`), so it works for JSON, SQLite and PostgreSQL stores alike, and `cluub restore <folder>` puts the data back. See [Backups](/reference/store#backups).

## Live updates

Pages with `when "Orders" changes` keep a WebSocket open to `/_cluub/live`. Behind a reverse proxy, let it through:

```text
location /_cluub/live {
  proxy_pass http://127.0.0.1:3000;
  proxy_http_version 1.1;
  proxy_set_header Upgrade $http_upgrade;
  proxy_set_header Connection "upgrade";
  proxy_set_header Host $host;
}
```

Changes are announced to every worker of one `cluub start --workers N`. If you run the app on several machines (or several separate `cluub start` processes), a page hears only about changes made through its own machine. See [Live updates](/reference/page#live-updates).

## Uploaded files

Apps with `file` values accept uploads at `POST /_cluub/upload` and serve them at `/_cluub/files/<id>`:

* **Where.** By default in `storage/uploads/` (one file plus a small `.json` with its name and type). Keep `storage/` on a volume. With `S3_BUCKET` set they go to S3 instead: set `S3_ACCESS_KEY_ID` and `S3_SECRET_ACCESS_KEY`, `S3_REGION` (default `us-east-1`), and `S3_ENDPOINT` for S3-compatible storage such as Cloudflare R2 or MinIO. Cluub signs the requests itself (AWS Signature Version 4), so there is nothing to install.
* **Safety.** Ids are 32 random characters. Common image types (PNG, JPEG, GIF, WebP, AVIF) are shown in the page; every other type is sent as a download, with a sandboxing Content-Security-Policy, so an uploaded HTML or SVG file can't run scripts on your site. File names are cleaned of paths and control characters.
* **Who can read them.** By default anyone who has a file's address can open it, as with most "unlisted" links. With `files "private"` in `app.clb`, every file address the server hands out (in an api answer or after an upload) carries a key that works for one hour and only for the user it was given to (or only for signed-out visitors, when nobody was signed in). Without a valid key the file answers **403**, so a file is only as visible as the api answers that contain it: guard those apis with `for signed in` or `for role`. A page open for more than an hour gets fresh addresses when it reloads its data. Private files need `CLUUB_SECRET`, like sessions.
* **Cleanup.** A file that no store item saved within a day of its upload is deleted (the server checks at start and every 6 hours). A file counts as saved once a store `add` or `update` stores it, even if that item is later removed. Files uploaded by Cluub versions before this rule are never deleted.
* **Limits.** `maxUpload` in `app.clb` (default 10 MB) and `rateLimit` apply to uploads.

## Environment variables and `.env`

On startup the server reads `.env` from the project root and merges it with the process environment. **Real environment variables win** over `.env` lines with the same name, so a value set by systemd, Docker or your platform always takes effect. Services read these values with `env.NAME`, and the AI providers use them too.

| Variable | Used for |
|---|---|
| `PORT` | server port (process environment only) |
| `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `GEMINI_API_KEY` | AI providers |
| `CLUUB_AI` | default provider. It beats the `ai` line in `app.clb`, so you can switch providers per environment |
| `CLUUB_CLAUDE_MODEL`, `CLUUB_OPENAI_MODEL`, `CLUUB_GEMINI_MODEL`, `CLUUB_OLLAMA_MODEL` | default model per provider |
| `OLLAMA_HOST` | Ollama address, default `http://localhost:11434` |
| `DATABASE_URL` | PostgreSQL address for stores `saved in postgres env.DATABASE_URL` (any name works; this is the convention) |
| `CLUUB_SECRET` | signs session cookies; required in production when the app signs users in (32+ random characters) |
| `CLUUB_URL` | the app's public address (`https://shop.example.com`); required in production for sign-in with Google, GitHub, Microsoft, Okta or SAML, and when the code uses `appUrl` |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET` | keys of your OAuth apps, for `oauth google` / `oauth github` routes |
| `MICROSOFT_CLIENT_ID`, `MICROSOFT_CLIENT_SECRET`, `MICROSOFT_TENANT` | `oauth microsoft` (tenant id or domain; default `common`) |
| `OKTA_CLIENT_ID`, `OKTA_CLIENT_SECRET`, `OKTA_ISSUER` | `oauth okta` (for example `https://dev-123.okta.com/oauth2/default`) |
| `SAML_IDP_SSO_URL`, `SAML_IDP_CERT`, `SAML_IDP_ENTITY_ID`, `SAML_SP_ENTITY_ID` | `oauth saml`: the identity provider's sign-on address, its signing certificate (PEM or base64), its entity id (recommended) and, optionally, the app's own entity id (default `CLUUB_URL` + route path + `/metadata`). See [SAML single sign-on](/guide/auth#saml-single-sign-on) |
| `EMAIL_FROM`, `RESEND_API_KEY`, `POSTMARK_TOKEN`, `SMTP_URL`, `CLUUB_EMAIL` | sending email (see [`send email`](/reference/statements#send-email)) |
| `S3_BUCKET`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`, `S3_REGION`, `S3_ENDPOINT`, `S3_PREFIX` | keep uploaded files in S3 or S3-compatible storage (R2, MinIO, ...) instead of `storage/uploads/` |
| `CLUUB_UPLOADS` | folder for uploaded files when not using S3 (default `storage/uploads`) |
| `CLUUB_TRUST_PROXY` | `1` to read the visitor address from `X-Forwarded-For` (rate limits; the last address, the one your proxy added) and the scheme from `X-Forwarded-Proto`; with several proxies in a row, their number (`2`) |
| `CLUUB_LOG` | `json`: one JSON line per request and error, for log collectors (see [Logs, metrics and traces](#logs-metrics-and-traces)) |
| `CLUUB_WORKERS` | number of worker processes (`auto`: one per CPU core); the same as `cluub start --workers`. Default 1 |
| `CLUUB_JOB_RETRY_MS` | wait before a failed background job is tried again (default 1000; doubled for each retry) |
| `CLUUB_METRICS_TOKEN` | turns on `GET /metrics` (Prometheus), for requests that send it as `Authorization: Bearer <token>` |
| `OTEL_EXPORTER_OTLP_ENDPOINT`, `OTEL_EXPORTER_OTLP_HEADERS`, `OTEL_SERVICE_NAME` | send a trace span per request to an OpenTelemetry collector (OTLP over HTTP, JSON) |
| `NO_COLOR` | plain output for the CLI and the server log |
| `CLUUB_DEBUG` | print a stack trace when a CLI command fails |

The `.env` format:

```ini
# Lines starting with # are ignored
ANTHROPIC_API_KEY=sk-ant-...
export CLUUB_AI=claude          # "export" is allowed, and so are comments after unquoted values
GREETING="Hello # not a comment"
```

Quotes around a whole value are removed, and everything inside the quotes is kept. In production, prefer real environment variables (systemd `Environment=`, Docker `-e`, your platform's secret store). The templates list `.env` in `.gitignore`.

## Data: file stores and backups

A store declared with `saved in` writes a JSON file **relative to the project root**:

```cluub
store Todos holds Todo saved in "storage/todos.json"
```

How the file store works:

* Every file store is loaded **when the server starts**, and every record is validated against the model. A broken file stops startup with `✗ Could not load storage/todos.json for store Todos: <reason>. Fix the file, or move it away to start empty.` A record that no longer matches the model stops it too, with a hint to add an `upgrade` block to the store.
* All records stay in memory. Every write rewrites the whole file: first to `todos.json.tmp`, then an atomic rename over `todos.json`. A crash can leave a stray `.tmp` file, but never a half-written `todos.json`.
* Changes you make to the file while the server runs are ignored, and the next write overwrites them.

**Backups.** Because writes are atomic renames, copying `storage/*.json` while the server runs gives a consistent snapshot of each file:

```bash
tar czf backup-$(date +%F).tar.gz storage/
```

To restore, stop the server, put the files back, and start it again. Each store is its own file, so a backup across several stores isn't one transaction.

**One process only.** Each server process keeps its own in-memory copy. Two processes writing the same file overwrite each other's changes, so run one instance per data folder.

## Static assets and theme.css

| You add | It is served at |
|---|---|
| `assets/logo.png` | `/assets/logo.png` |
| `theme.css` in the project root | `/assets/theme.css`, linked after the built-in theme |

Reference assets with absolute paths, for example `image "/assets/logo.png", alt "Company logo"`. Content types are set for `.html .js .mjs .css .json .svg .png .jpg .jpeg .gif .ico .webp .woff2`. Other extensions are sent as `application/octet-stream`. A missing file returns `index.html` with status 200, not a 404, so a broken image path shows up as HTML in the network tab.

The page's Content-Security-Policy only allows images from the app itself, `data:` URLs and `https:` URLs, and only styles and scripts from the app itself. Put fonts and stylesheets in `assets/` rather than loading them from a CDN.

Pages ask for Cluub's own files under an address that names their content, `/_cluub/v-HASH/...`. Browsers and CDNs keep those (`immutable`) and ask for them again only after a build that changed something. An address of another build, such as an open tab after a deploy, gets the current file, which isn't kept. Your `assets/` are sent with `cache-control: no-cache` and an `ETag`, so browsers check them on each use (a `304` while unchanged) and pick up a deploy at once. A missing file under `/_cluub/`, or a missing address that ends in a file extension such as `.js`, `.css` or `.png`, is a `404`; any other unknown address gets `index.html`, so the app's own pages can show it. `cluub build` compresses the text files once, with Brotli and gzip, and the server sends the smaller copy. Pages and api answers are made for each visitor and aren't compressed: put gzip in the proxy if yours are large. Browsers accept Brotli only over HTTPS, and get gzip otherwise.

## Continuous integration

`cluub ci` writes a pipeline that installs the project, then runs `cluub check`, `cluub test` and `cluub build` on every push to `main` and every pull request:

```bash
cluub ci            # .github/workflows/cluub.yml (GitHub Actions)
cluub ci --gitlab   # .gitlab-ci.yml
cluub ci --azure    # azure-pipelines.yml (Azure DevOps)
```

When the project has a `Dockerfile` (from `cluub build --docker`), a second job builds the image after the tests pass (in GitLab CI it is called `docker-image`, since `image` is a reserved GitLab keyword). The GitHub workflow only gets read access to the repository. Like the Docker files, the pipeline is refreshed when you run the command again until you remove its `Generated by cluub ci` comment.

**Deploying.** `cluub ci --deploy` (with any provider; it needs the `Dockerfile`) adds a last step that runs only for pushes to `main`, after the tests and the image build pass. It pushes the image, tagged with the commit and `latest`, to the provider's registry, then POSTs to the `DEPLOY_HOOK_URL` secret when you set one: most hosts that run a container (Render, Railway, Coolify, Dokku, a small receiver on your own server) give you such a deploy hook.

| Provider | Image goes to | What you set up |
|---|---|---|
| GitHub Actions | `ghcr.io/<owner>/<repo>` (GitHub Packages) | nothing for the image (the job gets `packages: write`); the `DEPLOY_HOOK_URL` secret |
| GitLab CI | the project's container registry (`$CI_REGISTRY_IMAGE`) | the masked `DEPLOY_HOOK_URL` variable |
| Azure Pipelines | the registry behind a Docker registry service connection named `cluub-registry` (Azure Container Registry, Docker Hub, GHCR) | that service connection and the secret `DEPLOY_HOOK_URL` variable |

## Health checks

The built-in `GET /health` (see [Health check](#health-check) below) only says the process is running, and `GET /ready` also checks that every saved store answers. For a probe with your own checks, add an api route:

```cluub
service HealthService
  about "Tells a load balancer whether the app can read its data"
  uses Todos

  action check() -> any
    let probe = Todos.find("health-check")
    return {status: "ok", time: now(), todos: Todos.count()}
```

```cluub
api HealthApi at "/api/health"
  about "Liveness and readiness probe"
  uses HealthService

  get check at "/"
    return HealthService.check()
```

`GET /api/health` returns 200 with `{"status":"ok", ...}`, and `cluub test` generates a "responds" test for it. A broken data file already stops the server at startup, so the probe failing to connect is also a signal.

## Behind a reverse proxy (nginx)

The Cluub server already sends `X-Content-Type-Options: nosniff`, `Referrer-Policy: same-origin`, `X-Frame-Options: DENY`, and a strict Content-Security-Policy on HTML pages. It doesn't terminate HTTPS or compress pages and api answers, and its own [`rateLimit`](/reference/app#limits) counts per process. A reverse proxy covers those. We checked an earlier version of this configuration with `nginx -t` and ran it in `nginx:1.30-alpine` in front of the app: pages loaded, gzip worked, and the rate limit returned 503s after the burst.

```nginx
# /etc/nginx/conf.d/cluub.conf
limit_req_zone $binary_remote_addr zone=cluub_api:10m rate=10r/s;

upstream cluub_app {
  server 127.0.0.1:3000;
  keepalive 16;
}

server {
  listen 80;                       # add "listen 443 ssl" + certificates for HTTPS
  server_name example.com;

  client_max_body_size 1m;         # Cluub rejects bodies over 1 MB anyway
  gzip on;
  gzip_types text/css text/javascript application/javascript application/json;
  # add_header Strict-Transport-Security "max-age=31536000" always;   # once HTTPS works

  location /api/ {
    limit_req zone=cluub_api burst=20 nodelay;
    proxy_pass http://cluub_app;
    proxy_http_version 1.1;
    proxy_set_header Connection "";
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
  }

  location / {
    proxy_pass http://cluub_app;
    proxy_http_version 1.1;
    proxy_set_header Connection "";
  }
}
```

The rate-limit block assumes your apis live under `/api/`, as in the templates. Cluub serves everything from `/`, so a path prefix like `/myapp/` would need URL rewriting and isn't supported.

## Process managers (systemd)

Neither `cluub start` nor `dist/start.mjs` restarts itself after a crash. Run it under a supervisor. This unit is an **untested example** (we didn't test on a systemd machine). Adjust the paths:

```ini
# /etc/systemd/system/my-app.service
[Unit]
Description=My Cluub app
After=network.target

[Service]
Type=simple
User=cluub
WorkingDirectory=/srv/my-app
ExecStart=/usr/bin/node /srv/my-app/dist/start.mjs
Environment=PORT=3000
Restart=always
RestartSec=2
NoNewPrivileges=true
ProtectSystem=strict
ReadWritePaths=/srv/my-app/storage

[Install]
WantedBy=multi-user.target
```

Build before `systemctl restart my-app` (on a build machine or in CI, then copy `dist/`). `ProtectSystem=strict` makes everything except `storage/` read-only, which works because the server only writes store files.

## Docker

`cluub build --docker` builds the app and writes three files in the project root, next to `dist/`:

```bash
cluub build --docker
docker compose up -d --build
```

| File | What it does |
|---|---|
| `Dockerfile` | **Two stages.** The build stage installs your `package.json` (including `@cluub-lang/cluub`), runs `cluub test` and `cluub build`, then drops dev packages. The run stage copies only `dist/` and production packages (the npm packages your clients import) onto `node:24-alpine` and runs `node dist/start.mjs` as the unprivileged **`node`** user, with a `HEALTHCHECK` on `/health`. A failing test fails the image build. |
| `docker-compose.yml` | One `app` service: the app's port, `init: true` (fast `docker stop`), `restart: unless-stopped`, a **read-only** file system with all capabilities dropped and `no-new-privileges`, `.env` loaded when present, and a named volume for `storage/` when a store is `saved in` a file. |
| `.dockerignore` | Keeps `.env`, `node_modules`, `dist`, `storage` and `.git` out of the build context, so secrets never enter an image. |

The port comes from the app's `port` setting (default 3000). The project needs a `package.json` that lists `@cluub-lang/cluub` (every `cluub new` project has one); the command warns when it doesn't.

Each file carries a `Generated by cluub build --docker` comment. Running the command again refreshes files that still have it; remove the comment once you edit a file by hand, and Cluub keeps your version.

Secrets: put keys in `.env` (read by Compose, never copied into the image) or pass them with `docker run -e ANTHROPIC_API_KEY=...`. With plain Docker:

```bash
docker build -t my-app .
docker run -d --init -p 3000:3000 -v my-app-data:/app/storage --env-file .env my-app
```

In our test with Docker 29.8 the image was about 240 MB, almost all of it the Node base image, and the running container used about 21 MiB. Data written through the api survived removing and recreating the container.

## Health check

Every Cluub server answers `GET /health` (and `HEAD`) with `200` and `{"status": "ok", "uptime": <seconds>}`. It only says the process runs: point a liveness probe or Docker's `HEALTHCHECK` at it. If your app has its own api route at `/health`, that route answers instead.

`GET /ready` also checks the data: each saved store (a JSON or SQLite file, PostgreSQL, MySQL, MongoDB) must answer a lookup within 2 seconds. It answers `200 {"status": "ready"}`, or `503 {"status": "not ready", "reason": "store Orders: Could not reach PostgreSQL ..."}`, and 503 while the server shuts down. Point a Kubernetes `readinessProbe` or a load balancer's health check at it, so traffic only goes to servers that can reach their database.

**Shutdown.** `node dist/start.mjs` and `cluub start` stop cleanly on `SIGTERM` (what Docker, Kubernetes and systemd send) and Ctrl-C: `/ready` turns 503, no new connections are taken, and requests in flight get up to 10 seconds to finish.

## Logs, metrics and traces

**Logs.** By default the server prints one coloured line per api request and error. With `CLUUB_LOG=json` it prints one JSON object per line instead, for Loki, CloudWatch, Datadog or `jq`:

```json
{"time":"2026-12-01T09:30:00.000Z","level":"info","msg":"request","method":"GET","route":"/api/orders/{id}","status":200,"ms":4,"trace_id":"0af7651916cd43dd8448eb211c80319c","span_id":"b7ad6b7169203331"}
{"time":"2026-12-01T09:30:01.000Z","level":"error","msg":"error","where":"OrderApi.add","message":"...","at":"services/orders.clb:12"}
```

Every request is logged in this mode, pages and files included. `route` is the route's pattern, never the address with its ids. Headers, cookies, bodies and AI keys are never logged.

**Metrics.** Set `CLUUB_METRICS_TOKEN` to a long random value and `GET /metrics` answers in the Prometheus text format to requests with `Authorization: Bearer <token>` (others get 401; without the variable there is no `/metrics`). It has `cluub_http_requests_total{method, route, status}`, the `cluub_http_request_duration_seconds` histogram per route, `cluub_ai_calls_total`, `cluub_server_errors_total`, requests in flight, live-update connections, memory and uptime. Prometheus scrapes it with:

```yaml
scrape_configs:
  - job_name: shop
    authorization: { credentials: "<CLUUB_METRICS_TOKEN>" }
    static_configs: [{ targets: ["shop.internal:3000"] }]
```

Counts are per server process, like the limits.

**Traces.** With `OTEL_EXPORTER_OTLP_ENDPOINT=http://collector:4318` each request becomes a server span (`GET /api/orders/{id}`, with method, route and status) sent in batches to `<endpoint>/v1/traces` as OTLP/HTTP JSON, which the OpenTelemetry Collector, Jaeger, Tempo, Honeycomb and others accept. A request that arrives with a W3C `traceparent` header continues that trace. `OTEL_EXPORTER_OTLP_HEADERS=x-honeycomb-team=KEY` adds headers, and `OTEL_SERVICE_NAME` names the service (default: the app's name). Calls the app makes (databases, `client`, AI) are not separate spans yet.

## Limits

| Limit | Detail |
|---|---|
| Request body | 1,000,000 bytes per api request; larger bodies get `413` |
| Body format | JSON only: a body without `Content-Type: application/json` gets `415` |
| Instances | one process per data folder (in-memory file stores) |
| Store size | the whole store is held in memory and rewritten on every write. Reads slow down as it grows: about 650 req/s for 2,100 records, see [Performance](/guide/performance) |
| HTTPS | not built in. Use a proxy |
| Compression | the browser files are compressed by `cluub build`; pages and api answers aren't. Use a proxy for those |
| CORS | `cors` in `app.clb` lists the other sites that may call the api |
| Rate limiting | `rateLimit`, `aiLimit`, `aiBudget` in `app.clb` (per process); a proxy for several processes |
| Authentication | passwords, sessions, Google / GitHub / Microsoft / Okta sign-in, SAML single sign-on and role guards. See [Sign-in and roles](/guide/auth) |
| Outgoing calls | `client` calls time out after 15 s, AI calls after 120 s |
| Graceful shutdown | on `SIGTERM`: `/ready` turns 503 and requests in flight get 10 seconds |
| Logs | api requests and server errors go to stdout/stderr (colored only in a terminal without `NO_COLOR`); `CLUUB_LOG=json` for one JSON line per request |

## See also

* [CLI reference](/reference/cli)
* [Security](/guide/security)
* [Performance](/guide/performance)
* [Troubleshooting](/guide/troubleshooting)
* [Models & data](/guide/data)
* [Roadmap](/reference/roadmap)
