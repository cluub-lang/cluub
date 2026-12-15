---
name: cluub-security
description: Security review for Cluub apps - secrets and AI keys, input validation, error leakage, auth gaps, data storage and HTTP exposure. Use before releases, for security questions, or when reviewing sensitive features.
---

# Security review

Check each item and report findings with severity and a fix.

- **Uploads**: files that are personal (ids, invoices, medical) need `files "private"` in `app.clb` and guarded apis; public uploads are readable by anyone with the address.
- **Secrets**: no keys or tokens in `.clb` files (E401) or in git history; `.env` is git-ignored; production keys come from real environment variables.
- **AI keys**: `aiKeys` mode is intentional. With `"user"`/`"either"`, the app is served over HTTPS and no proxy logs request headers.
- **Input**: every api parameter is typed; model rules bound lengths (`max`) and values (`one of`, `min`); no unbounded lists.
- **Data permissions**: stores holding per-user or private data have `allow` lines (`allow read, update, remove when item.ownerId is user.id`, `allow add when user is not nothing`); once a store has one, everything not allowed is refused. Check each operation is listed only for who needs it, that `ownerId` is set from `user.id` in the service (never from api input), and that tests sign in as two users and see only their own items.
- **Business rules** that protect data (ownership, state transitions) are enforced in services with `require`/`fail`, never only in the UI.
- **Errors**: `fail` messages are user-facing and contain no internals; unexpected errors stay generic in production.
- **Email and tokens**: reset or confirmation links use `makeToken` / `checkToken` (never a raw id), bound to something that changes after use; a reset request answers the same whether or not the address exists. Email keys and `SMTP_URL` live in `.env`.
- **Uploads**: anyone with a file's address can open it, so never use uploads for private documents. Check `file.type` and `file.size` in the service when they matter; `accept` is only a browser hint. Set `maxUpload` to what the app needs.
- **Limits**: an app that calls AI with the server key sets `aiLimit` (per user) and `aiBudget` (whole app) in `app.clb`; public apps set `rateLimit`; `loginLimit` (default 10 a minute) slows password guessing, `timeout` caps slow requests, and `cors` lists the only other sites allowed to call the api (never `"*"` for apis that use sign-in). Behind a proxy set `CLUUB_TRUST_PROXY=1` only if the proxy writes `X-Forwarded-For` (the last address is used; with N proxies in a row set `CLUUB_TRUST_PROXY=N`).
- **Auth**: every api route returning private data needs `for signed in` or `for role "..."`; services that read `user` must handle `nothing`. Passwords only via `hashPassword` / `checkPassword`, never returned by an api. `CLUUB_SECRET` must be set (32+ random characters) and never committed. Pages that only signed-in users should see get the same guard (`page Admin at "/admin" for role "admin"`, optionally `else go to "/login"`), but the page guard is only a browser check: the api guard is the protection. Google / GitHub / Microsoft / Okta sign-in uses `oauth google at "/google"` routes (set `MICROSOFT_TENANT` to your directory for company-only sign-in): match accounts on `profile.id` (not email), keep `GOOGLE_CLIENT_SECRET` in `.env`, and set `CLUUB_URL` in production. SAML single sign-on is `oauth saml at "/saml"` with `SAML_IDP_SSO_URL`, `SAML_IDP_CERT` and `SAML_IDP_ENTITY_ID` in the environment (never in code); the identity provider must sign responses or assertions and not encrypt them.
- **Data**: JSON file stores live in `storage/` (git-ignored, backed up); no personal data in logs.
- **HTTP**: keep the default headers (CSP, X-Frame-Options, nosniff); bodies must be JSON; serve behind HTTPS.
- **Dependencies**: Cluub apps have none; flag any added outside scripts or assets.

Finish with a short risk summary and the top three actions.
