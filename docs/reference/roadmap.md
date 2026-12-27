# Roadmap

Cluub 0.1 is in **beta**. This page lists only the work that is **not done** or **only partly done**. When something ships, it moves to the [changelog](/changelog) and leaves this page. For what works today, see [What you get in the box](/guide/introduction#what-you-get-in-the-box) and the [reference](/reference/language).

## Partly done

| Area | Works today | Still to do |
|---|---|---|
| **Uploads** | `file` and `upload` on disk or S3-compatible storage (round trip and listing tested against a fake), private files, cleanup of files nothing saved. | Testing against a real AWS S3, Cloudflare R2 or MinIO bucket (needs a bucket and keys). |
| **Compiled reactivity** | The compiler knows which page states each list shows: untouched lists and rows are not drawn again, and rows move with their items. | Code that updates exactly the elements that depend on each state, without the virtual DOM; the same for lists inside lists and for everything outside lists. |
| **AI** | Claude, OpenAI, Gemini and Ollama; typed answers, tools, streaming, limits; recorded replies for tests; caching, parallel calls and a fast model for simple questions. All checked with the fake AI. | End-to-end tests against each live provider (needs API keys). |
| **Supply chain** | No runtime dependencies; signed commits and release tags; a release workflow with npm provenance; a CycloneDX SBOM per package; a [threat model](/guide/threat-model). | The first release published with provenance (needs npm trusted publishing set up for both packages); an independent security audit. |

## Not started

### Security and operations
1. **Secrets from cloud vaults** (AWS Secrets Manager, Azure Key Vault, GCP Secret Manager) and **audit logging**.
2. **Cloud deploy**: `cluub deploy` for AWS, Azure, Google Cloud, Vercel, Fly.io and Kubernetes (Helm chart), plus static and serverless targets (today `cluub start` serves the pages and the api from one Node process).

### Speed
Cluub's compiler sees the whole app (pages, apis, data and AI) at once, so it can optimise across the frontend and the backend in ways separate frameworks can't.

3. **Static sections of interactive pages**: ship them as HTML without their code (pages with nothing to run already ship without JavaScript).
4. **More runtimes**: Bun, Deno and edge platforms such as Cloudflare Workers; later an optional native backend through WebAssembly.
5. **Public benchmarks**: js-framework-benchmark, TechEmpower and a "same app" comparison with Next.js, NestJS + React and SvelteKit, run in CI on every release.

## Known limits that stay by design

* Component state is kept per position on the page and resets when the visitor leaves the page.
* The server speaks plain HTTP and has no automatic restart or compression: run it behind a reverse proxy and a process manager ([Deployment](/guide/deployment)).
