# Threat model

This page lists what a Cluub app protects, who might attack it, how, and what stops them. It covers the parts Cluub provides: the compiler, the CLI, the runtime server, the browser runtime and the packages on npm. Your own app logic (who may see which order) is yours to model; the [Security guide](/guide/security) shows how to express it.

## What is worth protecting

| Asset | Where it lives |
|---|---|
| App data in stores | JSON or SQLite files in `storage/`, or PostgreSQL, MySQL, MongoDB |
| Sessions and sign-in | the `cluub_session` cookie, signed with `CLUUB_SECRET`; password hashes (PBKDF2-SHA256, 210,000 rounds) |
| AI keys | the server's keys in `.env` or the environment; end users' own keys in their browser and in request headers |
| Other secrets | `CLUUB_SECRET`, database addresses, OAuth and SAML settings, S3 keys, email provider keys |
| Uploaded files | `storage/uploads/` or an S3 bucket |
| AI spending | the provider bill for calls paid with the server key |
| The code people install | the `@cluub-lang/cluub` and `create-cluub` packages, the templates and skills they copy |

## Trust boundaries

1. **Browser ↔ server.** Everything from the browser is untrusted: bodies, query strings, headers, cookies, uploaded files, file names.
2. **Server ↔ outside services.** AI providers, `client` apis, OAuth and SAML identity providers, email providers, S3: their answers are untrusted input too (an AI answer can be wrong or hostile).
3. **App ↔ database.** Trusted, reached with credentials from the environment.
4. **Developer machine ↔ npm.** Cluub's own packages and the npm packages an app imports with `extern`.
5. **The AI assistant ↔ the project.** `cluub make` and assistants that edit `.clb` files: their output is code to review.

## Threats and what stops them

| Threat (STRIDE) | Example | Mitigation | Where |
|---|---|---|---|
| **Spoofing** a user | forged or tampered session cookie | HMAC-SHA256 signed sessions, `HttpOnly`, `SameSite=Lax`, `Secure` over HTTPS; production refuses to start without a 32+ character `CLUUB_SECRET` | runtime/core.js, runtime/node.js |
| Spoofing via sign-in providers | stolen OAuth code, replayed SAML assertion | OAuth state + PKCE in a short-lived cookie, profiles read from the provider over TLS (emails only when verified); SAML signature, audience, time and replay checks | runtime/core.js |
| Password guessing | many login attempts | `loginLimit` (10 a minute per address by default), slow password hashing | runtime/node.js |
| **Tampering** with data | a request sets fields it shouldn't, or the wrong type | api parameters and models are validated at runtime (types, `required`, `min`/`max`, patterns); unknown body fields are ignored | runtime/core.js |
| Injection into databases | `' OR 1=1` in a search | every query value is a bound parameter (PostgreSQL, MySQL, SQLite) or a BSON value (MongoDB); field names come from the compiled program, never from requests | runtime/*.js |
| Cross-site request forgery | another site posts to your api with the visitor's cookie | JSON-only bodies (a cross-site form can't send them), CSRF token header required for signed-in changes, CORS only for listed origins | runtime/node.js |
| Cross-site scripting | a name containing `<script>` | the view never inserts HTML: text is always text, also in pages the server draws (text, attributes and the data sent with the page are escaped); a strict Content-Security-Policy without `unsafe-inline`; uploaded files are served with a sandboxing CSP and non-images as downloads | runtime/client.js, runtime/render.js, runtime/node.js |
| **Repudiation** | "I never changed that" | request logs (JSON with `CLUUB_LOG=json`) with route, status, time and trace id; no audit log of data changes yet (see the [roadmap](/reference/roadmap)) | runtime/observe.js |
| **Information disclosure**: secrets in code | an API key committed in a `.clb` file | the compiler rejects literal keys and passwords in addresses (E401); `.env` is git-ignored in new projects | compiler/checker.js |
| Secrets in logs | keys or cookies printed | logs hold method, route, status and ids only, never headers, bodies or keys; production error messages hide AI and network details | runtime/node.js, runtime/core.js |
| Other users' files | guessing file addresses | 192-bit random ids; with `files "private"`, addresses carry a one-hour key bound to the user | runtime/core.js |
| End users' AI keys | a key leaking to another user | each request runs in its own context; keys travel only in headers to this app, are never stored on the server or logged | runtime/core.js |
| **Denial of service** | huge bodies, floods, slow requests | 1 MB body limit, `maxUpload`, `rateLimit`, `timeout`, WebSocket connection and frame limits | runtime/node.js |
| AI cost abuse | a script calls the AI endpoint in a loop | `aiLimit` per user, `aiBudget` for the whole app, `aiKeys "user"` to make users pay | runtime/core.js |
| **Elevation of privilege** | a user calls an admin api | `for role "admin"` guards on apis and routes, checked on the server for every request; page guards only decide what is shown | runtime/core.js |
| Layer bypass | a page reads the database directly | the compiler's layer rules (E201–E205): pages reach data only through apis | compiler/checker.js |
| **Supply chain**: a compromised dependency | a malicious transitive npm package | Cluub has no runtime dependencies; signed commits and tags; npm provenance and a CycloneDX SBOM for each release | package.json, .github/workflows/release.yml |
| Hostile AI output | the AI returns instructions or wrong data | typed answers (`as Model`) are validated before use; AI tools run only the service actions you list, with their arguments validated | runtime/ai.js, runtime/core.js |

## What the app developer must still do

* Decide who may see what, and put `for signed in` / `for role` on every api that needs it. Guards are the only access control for data.
* Run behind HTTPS (a reverse proxy or the platform), and set `CLUUB_TRUST_PROXY=1` only when the proxy sets `X-Forwarded-For` (the address it adds, the last one, is used; with several proxies set their number).
* Keep `CLUUB_SECRET` and keys in the environment, rotate them if they leak, and set a spending limit with each AI provider.
* Review code an AI assistant writes, like any other change.
* Back up the data (`cluub backup`, or the database's own backups).

## Known gaps

* Limits and live updates are counted per server process (no shared counters across a cluster yet).
* No audit log of data changes, no secrets from cloud vaults yet.
* No independent security audit has been done yet.

## Reporting a vulnerability

See [SECURITY.md](https://github.com/cluub-lang/cluub/blob/main/SECURITY.md): report privately through GitHub's security advisories.
