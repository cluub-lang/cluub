---
name: cluub-backend
description: Backend standards for Cluub apps - models, stores, clients, services, apis, validation, errors and AI (bring your own key). Use when writing or reviewing anything in models/, data/, network/, services/ or api/.
---

# Cluub backend standards

## Models (`models/`)
- One concept per model, singular PascalCase noun (`Order`, not `Orders` or `OrderData`).
- Put every rule the data must obey on the field: `required`, `min`, `max`, `one of`, with a custom message users can act on.
- Use precise types: `email`, `url`, `date`, `number`, `bool`, `list of T`, `T?` for optional.

## Stores (`data/`) and clients (`network/`)
- Persist with `saved in sqlite "storage/app.db"` for anything beyond a small JSON file (`saved in "storage/x.json"`); stores can share one SQLite file. For a database server use `saved in postgres env.DATABASE_URL`, with the address (and password) only in `.env`.
- When a model changes in a way old saved rows don't fit (rename, new required field, new type), add a new `upgrade N` block to the store (`rename`, `remove`, `fill`, `change`); never edit an upgrade that has already run.
- Databases: `saved in sqlite "storage/app.db"`, or `saved in postgres|mysql|mongo env.DATABASE_URL` with the address in `.env` (never in code, E401). MongoDB stores can't be used in `transaction` blocks.
- Filter with `Store.where(x => ...)` on the item's own fields so SQLite/PostgreSQL can run it in SQL; fields you filter or sort on get an index automatically; add `index on a, b` for combined indexes and `unique on email` for values that must not repeat (instead of checking by hand). For sorted pages use `Store.list(where: ..., sortBy: o => o.field, descending: yes, skip: n, take: 20)` rather than `.sortBy` / `.take` on `all()`, so the database sorts and pages.
- AI cost and speed: independent `let x = ask ai ...` lines run in parallel, so don't make them depend on each other without need; set `aiFast` for classification-style questions and `aiCache` when the same questions repeat.
- Changes that must happen together (a transfer, an order plus its stock) go in a `transaction` block in the service. Keep the block short: no AI or client calls inside it.
- Per-user data gets permissions on the store: `allow read, update, remove when item.ownerId is user.id` (add `or user.role is "admin"` for admins) and `allow add when user is not nothing`; the condition may use `item` fields and `user.id` / `user.role` only. Once a store has an `allow` line, other operations are refused (403); reads leave out items the user may not read and `get` answers not found. Seeds and upgrades skip permissions; tests must `sign in` first.
- Slow work that the visitor need not wait for (emails, calls to outside services) goes in a background job: `run Mailer.welcome(account) later` in a service or api route. It runs after the answer, as the same user, with 3 retries; tests run it with `wait for jobs`. Recurring work is a service member `every "1 hour" run cleanup` or `every "day at 06:00"` with an indented body (UTC); tests trigger it with `run schedule Reports`.
- `get` routes whose answer is costly and shared by many requests can add `cache "1 minute"` (kept per user, cleared by any store change). With `cluub start --workers N`, use a database store (`saved in sqlite`, postgres, ...), not memory or JSON files.
- Read-only actions and `get` routes are cached automatically while the answer depends only on the arguments and on stores kept in memory, a JSON file or SQLite (not on `user`, `env`, the time, permissions, AI, clients or `log`); any change to those stores clears them. Keep reads and writes in separate actions so this works; `cache "..."` is for the rest. `autoCache "off"` in the app turns it off.
- Starting data (plans, categories, the first admin) goes in a `seed` block on the store, not in a service; it is added only when the store is empty. Back up with `cluub backup`.
- Store names are plural (`Orders holds Order`). Persist with `saved in "storage/<name>.json"` when data must survive restarts.
- Use `get(id)` when a missing item is an error (404), `find(id)` when it is normal.
- Email: `send email to x, subject "...", text "..."` from a service; links use `"{appUrl}/path/{token}"` with `makeToken` / `checkToken` (bind reset tokens to the password hash so they work once); production needs `CLUUB_URL` when the code uses `appUrl`. Test with `sentEmails`. Never put secrets in a token or an email.
- Social sign-in: `oauth google at "/google" then go to "/account"` (or `github`, `microsoft`, `okta`, `saml` for SAML 2.0 single sign-on with `profile.attributes`) in the auth api calls a service with `profile.id`, `profile.email`, `profile.name`; the service finds or creates the account and signs it in. Test with `sign in with google as {...}`.
- Check values that may be `nothing` before using them (`Store.find`, `.first`, `T?`, `user`): `require order is not nothing, "Not found"` or `if order is nothing` then `fail`; otherwise `cluub check` warns W111. Declare `-> T` on actions so wrong returns and misspelled fields are compile errors (E134, E109).
- Auth: users are your own model + store; hash with `hashPassword`, verify with `checkPassword`, then `sign in account`. Guard routes with `for signed in` / `for role "admin"`; read the current user as `user` (services/apis only).
- npm packages are imported only in a client (`import x from npm "pkg"` plus typed `extern f(...) -> T`); never in services or pages (E201). Declare only the functions you use, with narrow types, and add the package to `package.json`.
- Clients wrap outside APIs only; never call `fetch`-like logic from services directly. Handle `NetworkError` in the service (`try ... catch problem`) when a fallback makes sense.

## Services (`services/`)
- All business rules live here. Express them as `require <condition>, "<message>"` at the top of the action.
- Use `fail "<message>" status 403|404|409` for rule violations that are not input validation. These messages are shown to users, even in production: never include secrets or internals.
- One responsibility per service; split when it passes ~8 actions (W103) or an action passes ~25 statements (W102).
- AI: `ask ai` only in services. Prefer typed output (`-> Model`, `-> list of Model`, `as one of [...]`); it is validated and retried. For chat-style answers return `stream ai "..." then saveTurn(question)` from the service and api (pages use `stream Api.route(...) into state`); save the reply in the `then` action, never from the page. Give the AI only the service actions it needs with `with tools Service.action` (validated arguments, never stores directly). Record real replies for tests with `cluub test --record-ai` (replayed from `tests/ai-replies.json`). Never hard-code keys; developers use `cluub ai set <provider>`, apps that bill users set `aiKeys "user"`.

## Apis (`api/`)
- Thin: validate shape with typed `with` parameters, then call one service action. No business logic.
- REST naming: `get list at "/"`, `get one at "/{id}"`, `post create at "/"`, `put update at "/{id}"`, `delete remove at "/{id}"`.
- Static paths are matched before `{params}`; do not declare two routes with the same method and path (E115).

## Errors
- Validation → 400, `fail` → its status, missing item → 404, AI/network → 502 (generic message in production), bugs → 500.
- Don't swallow errors with an empty `catch`; log context with `log` and fail or fall back deliberately.

## Checklist before finishing
`cluub check` clean · every rule has a test · `about` on services, apis and actions · no `env` reads outside services/clients.
