# Changelog

All notable changes to Cluub are documented here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and Cluub uses [Semantic Versioning](https://semver.org/spec/v2.0.0.html). Before 1.0, minor versions may contain breaking changes to the language. Breaking changes will always be listed under **Changed** with a migration note.

## [Unreleased]

## [0.1.0-beta.15] - 2026-12-28

Update soon: this release closes a way into apps that use `oauth saml`, several ways for a visitor to stop the server, and cases where stores lost changes or upgraded items twice.

### Security

- `oauth saml`: the cookie that remembers a started sign-in was also accepted as a session, so anyone could pass `for signed in` without an account. `for role` was not affected, and neither were apps with only other providers.
- A visitor who left while sending a request, an upload whose long name was cut inside an emoji, a refused WebSocket that was reset, `fail` with an impossible status, and `then go to` an address with letters outside English could each stop the server. A request can no longer stop it, whatever goes wrong.
- `oauth saml`: a crafted reply could keep the server busy for half a minute. Replies with more than 100 attributes on an element or 50 prefixes in a list are refused.
- `allow read when o => ...` (a quick function as a store permission) is a compile error ([E131](/reference/errors#e131)). Before, it compiled and allowed everyone.

### Changed

- In a `transaction` with PostgreSQL or MySQL, an item read by id stays as it is until the block ends, so other blocks that want it wait, in PostgreSQL for at most 10 seconds (then **409**). See [Transactions](/reference/store#transactions).
- Automatic ids no longer count ids of more than 15 digits, so a request that brings its own huge id can't stop later `add`s.
- MySQL: indexes on text fields are built again at the next start, under a new name.
- These are compile errors now; before, they broke the built program or were ignored without a word: two parameters with the same name (E115), a field, action or route called `constructor` (E103), an unknown name, `env` or a call that waits in the rules of a field or in `allow ... when` (E105, E141), an unknown name in the default of a client route's parameter (E105), and `{expressions}` in the names of an object's values (E010).
- `sortBy` on a list puts items whose key is `nothing` last, as stores do. Before, they were first or anywhere.
- An `email`, `url` or `date` field that is left out starts as `nothing`, as [documented](/reference/types), not as empty text.
- Parts that a page, component, layout, service, api or app can have only once are now a compile error ([E115](/reference/errors#e115)) when they are there twice: `when loaded`, `view`, `title`, `layout`, `about`, `css`, a state and an app setting. Before, only the last one counted, without a word.
- Creating a value in a block that already used an outer value of the same name (`let x = x + 1`), and `for x in x`, are compile errors ([E111](/reference/errors#e111)). Before, they failed when the app ran.

### Fixed

- PostgreSQL, MySQL and MongoDB: servers that started at the same moment (`--workers`, several containers) each ran a store's upgrades, so `change price with p => p * 100` could multiply more than once. They take turns now; so do `seed` blocks and creating tables.
- PostgreSQL and MySQL: two `transaction` blocks at the same moment could both spend the same balance. In all stores, two updates of different fields of one item at the same moment both count.
- Memory, JSON and SQLite stores: an `add` or `update` that waited for another request's transaction could get an id twice, or be undone with it, after it had answered.
- PostgreSQL and MySQL: a `transaction` that caught a database error answered as if it was saved. It fails now.
- `list(where: ...)` and `where` on a store with `allow read when` ignored conditions the database can't check (`item.title.count > 3`), so other items of the same user came back too. This happened with database stores, not in memory.
- JSON stores: a crash or a full disk in the middle of a change leaves the file and the store as they were, and a `transaction` is written once.
- PostgreSQL and MongoDB: `unique on` and indexes are made after an upgrade, not before it, so the upgrade can make old items fit them.
- MySQL: texts over 255 characters in an indexed field are saved, and stores with items of a megabyte can be sorted. `has` finds Greek words that end in `ς`, and İ in every database.
- Characters a database can't store, ids that are too long and broken `%` codes in addresses answer 400, not 500.
- A state of a component can start from an earlier state, as in a page.
- The variable of a `for` loop and the error of a `catch` can be changed (`x = x + 1`). Before, that stopped the program.
- `fake Weather.today returns Service.action()` and `stream ai ... then save(Service.action())` work.
- A local that gets a value of another type (`x = number(x)`) no longer gives a false type error (E136), nor does `let` in an event of a `for` row (E111), an input bound to `rows[0]` (E112), or a schedule whose action has optional parameters (E137).
- `cluub format` turned `text max - 1` into `text max -1`, which means something else.
- `cluub test`: generated tests work for models that hold themselves (a comment with replies), for `one of` together with `min`, `max` or `email`, and for buttons with line breaks or backslashes. `--mutate` no longer hangs when a change makes a loop endless.
- Names that JavaScript objects have too (`toString`, `constructor`) no longer stop the compiler, and files saved with a byte order mark compile.
- Component styles may hold braces and `/*` in quoted text.
- An api answers 400 when a list of values has an empty place (`tags: ["a", null]`), as for any missing value.
- Renaming a name in the editor or with `cluub fix` also finds it in texts inside texts.
- `send email` over SMTP no longer waits forever, holding up background jobs, when the mail server hangs up or stops answering. A sender name with a comma (`"Shop, Inc." <...>`) keeps its quotes.
- `--workers`: when all workers stop at the same moment, they are started again. Before, the app ended.
- `stream ai`: an error the provider reports part-way through is a failed reply, so `then` doesn't save half an answer. Before, that worked only with Claude. `ask ai ... with tools` asks again when the AI answers with plain text.
- Requests that offer to switch to HTTP/2 (`curl --http2`, some proxies) are answered; one that also sends a body needs Node 24.9 or newer, and gets 400 on older ones. Before, the connection was closed.
- Browser files that caches may keep for everyone no longer carry a visitor's security cookie, the last traces are sent before the server stops, and an address with a broken `%` code answers 400 in a batch too.
- PostgreSQL, MySQL and MongoDB: a server that accepts the connection but never answers no longer makes requests wait forever; they fail after 10 seconds ([`connect_timeout`](/reference/store#postgresql-stores) changes it). A MongoDB host like that no longer keeps the other hosts of a replica set from being tried.
- PostgreSQL and MySQL: a server that stops or restarts (`cluub dev`) lets a transaction that is under way finish instead of cutting its connection.
- Items saved without an `email`, `url` or `date` are found by `is nothing` in SQLite, PostgreSQL, MySQL and MongoDB. Older items are corrected when the app starts.
- A page the visitor has left no longer sends them somewhere, shows its errors on the next page, or keeps asking the server from an endless loop (`while yes`). What it was saving is still saved.
- Bound inputs and selects show every digit of a number; they were rounded to two decimals while typing.
- A link that starts with `#` (`#top`) stays on the page and keeps what was typed. Addresses with `#` or a second `?` open the right page.
- A `link` with `on click` runs it, and a link to `nothing` no longer crashes.
- `cluub fix` no longer deletes a file whose folder differs only in capital letters (macOS, Windows).
- `cluub restore --replace` is all or nothing: a damaged or unfitting backup no longer empties the stores.
- `cluub dev` starts the server again after a save that repairs it.
- `cluub build --docker` adds a volume for every folder the app writes to, uploaded files included, and warns about a store file outside a folder. `backups/` is ignored by Git and Docker.
- Renaming a state or action in an editor leaves parameters, named values and object keys with that name alone, and refuses a rename that would add an error.

## [0.1.0-beta.14] - 2026-12-28

Update if your app uses `transaction` with a PostgreSQL or MySQL store: a lost connection could leave a transaction half saved.

### Changed

- PostgreSQL stores [answer more queries](/guide/performance#postgresql): SQL is prepared once per connection, and queries no longer wait for each other's answers. With 64 at once, finding a row by id is 5 times as fast and changing one 3.4 times; one at a time, both are about 10% faster.

### Fixed

- PostgreSQL and MySQL: when the connection is lost in the middle of a transaction, the whole transaction fails. Before, the rest of it could be saved over a new connection.

## [0.1.0-beta.13] - 2026-12-28

A release about speed: pages load faster, the server does less work per request, and calculations run faster. Your code stays as it is; run `cluub build` again to get all of it.

### Changed

- Service actions that [only calculate](/guide/performance#actions-that-only-calculate) run as WebAssembly in a built app, with the same results: recursive ones about twice as fast, loops with `%` about 20% faster.
- Pages with slow data [arrive in pieces](/guide/performance#server-rendering-and-preloading): the page goes out after 0.05 seconds as it looks then, and the answers follow in the same response. A page whose data takes 0.45 seconds is on the screen after 128 ms instead of 576, and usable after 185 ms instead of 636.
- Lists with `sortBy` from memory and JSON stores [no longer sort everything each time](/guide/performance#reading-stores): the store keeps the order up to date. The first 20 of a group from 5,000 rows, over HTTP and without automatic caching, went from 7,200 to 32,100 requests a second.
- The server answers small requests [about 30% faster](/guide/performance#requests): answers go out in one write with their length, and request logs are written together.
- [Browser files](/guide/performance#browser-files) are compressed at build time, a quarter smaller before that, and kept by browsers until the next build that changes something. The first visit downloads 28 KB instead of 113 KB, and later visits ask for no files.
- CI tests the MySQL and MongoDB stores against real databases, as it did PostgreSQL, on Node, [Bun and Deno](/guide/deployment#what-cluub-build-produces). `bash tests/databases.sh start` starts the same databases for [local tests](/contributing).

### Fixed

- When a line or an element without a key appears above an input, the input keeps its place, its text and the focus.
- A page asked for while `cluub build` replaces the files no longer stops the server.

## [0.1.0-beta.12] - 2026-12-28

Arguments that Cluub used to ignore are now compile errors. This can stop an app from compiling until the calls are corrected; `cluub check` shows each one.

### Changed

- E108: values that Cluub used to ignore are now compile errors: an extra value or an unknown name in a call of a [built-in function or a list or text method](/reference/builtins#methods), and a value given twice. Before, `items.sortBy(o => o.total, descending: true)` compiled and sorted ascending. **To migrate:** run `cluub check` and follow the hints. For the largest first, write `.sortBy(o => o.total).reversed()`; elsewhere, remove the extra value or the name.
- Built-in functions take their values by name too, in any order: `round(price, digits: 2)`, `random(max: 6)`. Before, the names were ignored and only the order counted.

## [0.1.0-beta.11] - 2026-12-28

Faster reads from memory and JSON stores, the full test suite on Bun and Deno, and a clear error where the compiler used to stay silent.

### Added

- Docs: measurements [next to Go and Rust](/guide/performance#next-to-go-and-rust), and of [several workers](/guide/performance#several-workers).

### Changed

- `where` and `list` on memory and JSON stores copy only the rows of the answer, and `all` copies faster: a filtered read of 5,000 rows is [about 27 times faster](/guide/performance#reading-stores).
- Cluub's full test suite passes on [Bun and Deno](/guide/deployment#what-cluub-build-produces), and CI runs it there on every push.
- [Fixed parts of interactive pages](/guide/performance#fixed-parts-of-interactive-pages) come as HTML without their code, when a page has enough of them to matter. The first visit loads less JavaScript.

### Fixed

- `list(take:)` on a database store whose `allow read when` rule can't be turned into a query left rows out: the page came back too short, or empty. No row was ever shown to someone who may not read it.
- A list or object put into an `any` field was still shared with the code that saved it: changing it later changed the stored row in memory and JSON stores.
- On Bun and Deno, error messages name the `.clb` file and line, as on Node, and `cluub test --coverage` on Bun says that it needs Node or Deno.
- E141: a call that waits in a default, a role guard, a state's starting value, a seed line, an upgrade step or a setting is now a compile error. Before, `cluub build` accepted it, and the app then failed to load, or answered 500 when the default or guard was used.

## [0.1.0-beta.10] - 2026-12-28

Faster action calls and page requests, without changes to your code.

### Changed

- Calls to actions that never wait (no store, client, AI or other waiting work, also in the actions they call) are now plain function calls. An action that calls itself many times runs [about 17 times faster](/guide/performance#action-calls), and nothing changes in your code.
- A production server does less work per request: pages are answered [60 to 80 % faster and small api calls about 20 % faster](/guide/performance#requests) in our benchmark.

## [0.1.0-beta.9] - 2026-12-27

Built apps run as real modules, and are checked on Bun and Deno.

### Added

- Docs: a built app [runs on Bun and Deno](/guide/deployment#what-cluub-build-produces), checked in CI.

### Changed

- `cluub build` writes the server program and the pages as real modules (`dist/server.mjs`, `dist/client.mjs`), so a built app makes no code from text and runs where `eval` is forbidden.

## [0.1.0-beta.8] - 2026-12-27

Faster apps without changes to your code: pages arrive as ready HTML with their data, pages with nothing to run send no JavaScript, repeated reads are answered from memory, and lists redraw only what changed.

### Added

- [Automatic caching](/guide/performance#automatic-caching): the answers of service actions and `get` routes that only read stores (in memory, JSON files or SQLite) are kept until one of those stores changes. The compiler decides which ones are safe to keep; answers that depend on the user, permissions, `env`, time, random values, AI or clients are never kept. `autoCache "off"` turns it off.

- [Server rendering and preloading](/guide/performance#server-rendering-and-preloading): a page arrives as ready HTML with its data, made for the visitor who asked, and the browser takes it over without asking again or redrawing. In our benchmark a page with 100 rows shows them after 124 ms instead of 486 ms. `serverRender "off"` turns it off.
- [Pages without JavaScript](/guide/performance#pages-without-javascript): a page with no state, actions, loading, events or UI kit elements is sent as plain HTML and CSS. The compiler decides this per page.

### Changed

- [Lists](/guide/performance#lists): a `for` list is drawn again only when a state it shows was set, and then only its changed rows; elements of items with an `id` move with their item. Removing one of 1,000 rows takes 1.0 ms instead of 6.5 ms, typing beside them 0.2 ms instead of 1.0 ms.
- Browsers download 45% less JavaScript (94 KB instead of 172 KB on our benchmark page): the server's part of the runtime is no longer sent, and all files are requested at once.
- `Store.list(skip:, take:)` without `where` or `sortBy` on a memory or JSON-file store copies only the items of the page.
- A signed-out visitor to a page `for signed in else go to "..."` gets a redirect from the server.
- The chosen theme is also kept in a `cluub_theme` cookie, so pages arrive in the right colours. A theme chosen before this version is used again from the first page with scripts on. A remembered theme the app no longer has is ignored.
- Links and images: `javascript:` addresses hidden with control characters or line breaks are replaced with `#` too.
- [`benchmarks/run.mjs`](https://github.com/cluub-lang/cluub/tree/main/benchmarks) measures requests, first view and list operations; its numbers are attached to every GitHub release.
- `npm test` runs its independent parts at the same time; `node tests/run.js <part>` runs one of them.

### Fixed

- Built-in functions in the defaults of parameters and `takes` (`d: date = now()`) compiled but failed when they ran.
- A checkbox, input, select or upload bound to a loop variable named `e` (or `v`, `f` in some elements) changed nothing.
- Pages with letters outside English in their path (`/café`) could not be opened from the address bar.
- With `fields`, two boxes filled at the same moment kept only the last one.

## [0.1.0-beta.7] - 2026-12-15

A tested VS Code extension with the Cluub logo, more precise hot updates (errors shown in the page, state kept after a fix, sign-ins kept across restarts), a full-stack example in the docs, and fixes for 38 defects found in a review of the whole compiler, runtime and CLI, among them a permission bypass in `list()`, reused ids, `loginLimit` bypass through batching and `X-Forwarded-For` spoofing.

### Added

- E140: a `get` or `delete` api route that takes a list, a model or a `file` parameter is an error, because the query string holds only plain values (use `post`, `put` or `patch`).
- Docs: a full-stack example, [Repair café](/guide/full-stack-example): one app end to end (models, stores with `unique on` and permissions, services with business rules and a typed AI call with a fallback, sign-in and role guards, pages, components, UI kit, live updates, tests, build and deploy). It also ships as a runnable project in `docs/examples/repair-cafe`, and `npm test` checks that the page and the project stay identical and that its tests pass.
- `cluub dev`: a save with errors shows them in a panel at the bottom of open pages, which keep running the last build that compiled.
- The VS Code extension restarts the language server when it crashes (5 times in 3 minutes at most, then it says so), restarts it when a `cluub.server` setting or the workspace folders change, and falls back to a global `cluub` before `npx --no-install cluub`. Its client code is now tested in `npm test` (`tests/vscode.js`, with a fake `vscode` module and a real `cluub lsp`). Extension version 0.1.1.
- The VS Code extension has the Cluub logo as its icon (Extensions view and Marketplace) and as the file icon of `.clb` files.

### Changed

- In production a server whose code uses `appUrl` refuses to start without `CLUUB_URL`, so links such as password resets can't be pointed at another host through the `Host` header.
- `CLUUB_TRUST_PROXY` also takes the number of proxies in a row (`CLUUB_TRUST_PROXY=2`).
- MySQL tables made by earlier versions keep `utf8mb4_bin` for ids; see the store reference for the one-time `ALTER TABLE`.
- `cluub --help`/`-h` and `cluub --version`/`-v` work; `cluub <command> --help` prints that command's options.
- Unknown command-line options, and a `--port` that is not a port number, are errors (exit 1) instead of being ignored or swallowing the next word.
- `cluub new` accepts `-t` for `--template`, like `npm create cluub`.
- In tests, `type "..." into "..."` also finds an input by its label (and `aria-label`) when no placeholder matches, so the inputs of `fields draft, type Model` can be filled.

### Fixed

- A call that waits for an answer inside a quick `x => ...` function (an action of the same service, page or component, an `action` property, `ask ai`, `hashPassword`, `checkPassword`, `sleep`, `makeToken`, `checkToken`, and `screen`/`request` in tests) compiled clean but produced JavaScript that did not load; it is now E108 with a hint to use a `for` loop.
- Consecutive `let x = ask ai ...` lines whose prompt called a store, a service or an async built-in broke the whole server program.
- Assigning a model field named `count`, `first` or `last` (also through `input` and kit bindings) generated an invalid assignment.
- A view loop variable named `h` crashed the page, and one named `k` in a component made separate instances share state.
- Nothing-safety: a check made before a `for`/`while` loop is forgotten when the loop assigns the value again (W111); `return nothing` in a non-optional `-> T` is E134; returning a `T?` value from `-> T` is W111; `if xs.count is 0` followed by `return` now counts as a check of `xs.first`.
- Generated tests no longer fail on valid code: "works with valid input" meets `is`, `is one of` and `is not empty` requires and is skipped when a require can't be met or checks loaded data; "responds" accepts any status below 500; required `file` and `any` fields get samples; "renders" joins spaces like `screen`; get routes never put lists, models or files in the address.
- `cluub fix` renaming a field also renames it in `columns [...]` and `series [...]` lists.
- A number passed to a `text` or `id` model field is no longer reported as E135 (the model converts it).
- A state named like a property word (`label`, `max`, `type`) can start an expression in a view: `heading label + "!"`.
- E131 is also reported for a disallowed `user` field inside a quick function in `allow ... when`.
- E134, E115, E103 and W102 underline the action's or route's name instead of the `action` keyword.
- Mutation testing still runs the "returns `nothing` instead" mutants of typed actions.
- `list()` on a store with `allow read` checks the rule again on the items the database returns, so it can never return items the user may not read.
- SQLite, PostgreSQL, MySQL and MongoDB stores give the same answers as JSON stores for `where`, `list` and `sortBy` on fields added after rows were saved: when a store opens, those rows get the field's default (or empty value) written in.
- Automatic ids are never reused: SQLite, PostgreSQL, MySQL and MongoDB stores keep a per-store counter in `_cluub_counters` (started from the current highest id), so removing the newest item no longer frees its id for the next `add` (an old session cookie could otherwise reach the next account). `clear()` still starts again from 1.
- MongoDB `transaction` blocks that add items no longer deadlock when every pooled connection is held by a transaction, and the first transactions on a new collection no longer fail.
- Sign-in routes (routes that sign someone in or check a password) are never run inside `/_cluub/batch`, so `loginLimit` always applies.
- `CLUUB_TRUST_PROXY` uses the address the proxy added (the last one in `X-Forwarded-For`), not the client-supplied first one.
- `run Service.action(args) later` gives the job a copy of its arguments, so changes made after the line (or in a failed try) don't reach it.
- `where(x => x.field has "...")` in SQLite (and PostgreSQL with an ASCII-only `lower()`) finds non-ASCII text in another case.
- MySQL stores tell `"a"` from `"a "`: new tables and all field comparisons use `utf8mb4_0900_bin`.
- `list(sortBy:)` sorts text by code point in the app too, so memory and database stores agree.
- The rate limiter stays fast with many visitors: it sweeps expired counters at most once a second and keeps at most 200,000.
- A `<select>` created in a single render (inside a tab, menu or other kit element) shows the state value instead of its first option.
- Page path parameters are decoded (`/users/Ann%20Lee` gives `Ann Lee`), also after a reload or Back/Forward.
- The most specific page wins: `/users/new` opens before `/users/{name}`, whatever the declaration order.
- Component and kit state in a `for` loop follows the item's `id` (store items always have one), so removing an item no longer moves its state to the next one.
- `cluub build --docker`: the app in `docker-compose.yml` connects to the compose `db` service with its credentials, instead of the development `DATABASE_URL` from `.env` (override with `DOCKER_DATABASE_URL`). `db.compose.yml` is a Compose project of its own (`<name>-dev-db`), so its volume no longer collides with the one from `cluub build --docker`.
- `cluub ci --gitlab` with a Dockerfile writes a valid `.gitlab-ci.yml` (the image job is `docker-image`; `image` is a reserved GitLab keyword).
- After a redeploy, browsers pick up the new client at once: static files are served `no-cache` with an ETag (304 while unchanged). A missing `/_cluub/` file or asset answers 404 instead of `index.html`.
- `cluub fix`, `cluub dev --fix` and `cluub fmt` keep `\r\n` line endings, and `cluub fmt --check` accepts a formatted CRLF file.
- `cluub fix --help`, `cluub build --help` and `cluub test --help` only print help (they used to run the command).
- `cluub test --mutate <filter>` honours the filter.
- `cluub errors <unknown code>` exits 1; `cluub explain --out dir/file.md` creates the folder; `cluub new <existing file>` gives a clear error; option errors have no colour codes without a terminal.
- `npm create cluub` without a terminal exits 1 on an invalid name instead of creating `my-cluub-app`, and exits 1 on an unknown option or an option without its value.
- `field x, type "multiline", placeholder "..."` shows its placeholder.
- `cluub dev`: fixing a save that had errors reloaded the page and lost its state; it is now a hot update (a `.env` or CSS change made while the project didn't compile is applied too).
- `cluub dev`: a backend edit restarted the server with a new temporary session secret, signing everyone out; the secret now lasts as long as `cluub dev` runs.
- `cluub dev`: a page loaded while a rebuild was running never caught up with that build; each page now tells the dev server which build it runs.
- VS Code extension: documents were sent to the server before `initialize` returned (and opened twice); the server was not restarted after a crash; diagnostics from a stopped server could show after a restart; files created or deleted outside the editor were not reported to the server.
- `cluub lsp`: the errors of a file deleted or renamed on disk stayed in the editor; a file changed on disk now rechecks its project even when none of its files is open.
- `node editors/vscode/package.mjs --out=path` ignored the path, and unknown options were ignored; both now work as documented.

## [0.1.0-beta.6] - 2026-12-14

Store permissions, a static type checker with inference, a language server and VS Code extension, hot updates that keep page state, workers with shared limits, background jobs, schedules and route caching, and test tooling (fuzzer, conformance suite, coverage, mutation testing).

### Added

- `cluub dev` hot updates: a change to pages, components, layouts, themes or CSS swaps the new client program into open browsers, and each open page keeps its state (by page and state name), URL and scroll position. A change to models, stores, services, apis, app settings or `.env` restarts the server and then hot-updates the browsers. The page reloads only when the change can't be applied. The runtime's frontend has `replace(program)` for this.
- `cluub dev` parses only the files that changed, and prints how long each rebuild took and how many files it parsed. The compiler exports `createCompiler()`, whose `update(files)` returns the same result as `compile()`.
- Static type checking with inference: the compiler knows the type of store results, `.first`/`.last`, `let` values, action and route results, loop variables, quick-function parameters and typed AI answers, and reports a misspelled field (`order.totl`, E109), a `-> T` action or route returning another type or reaching its end without a `return` (E134), a value of the wrong type for a state, component property, action argument or model field (E135), and arithmetic or `has` on the wrong type (E136). Comparing unrelated types with `is` is warning W110; using a value that may be `nothing` (`T?`, `Store.find`, `.first`, `.last`, `user`) without checking it first is warning W111, with narrowing after `if x is not nothing`, `if x is nothing` then `return`/`fail`, `require x is not nothing` and `x is not nothing and x.field`. `any` and client results are never reported. See [Static checking](/reference/types#static-checking).
- Store permissions: `allow read when item.ownerId is user.id or user.role is "admin"`, `allow add`, `allow update, remove when ...` on a store say who may do what to its items. The server checks them on every store call in a request or test (reads leave out other users' items, `get` / `find` answer not found, refused writes fail with 403), database stores put the read rule in the query, seeds and upgrades skip them, and `cluub explain` lists them. New diagnostic **E131**.
- A conformance suite (`tests/conformance/`, 75 small programs by area of the [specification](/reference/specification#the-conformance-suite), each with passing `test` blocks or a `# expect: E105` line) and a compiler fuzzer (`node tests/fuzz.js --seed N --count 5000`) that checks generated and randomly broken programs; both run in `npm test`.
- `cluub test --coverage`: which backend `.clb` lines the tests ran, as a table per file and `coverage/lcov.info` for CI tools. New projects ignore `coverage/`.
- `cluub test --mutate[=N] [--min-score X]`: mutation testing of service and api code; lists each change the tests don't notice with its file and line, and a mutation score.
- `cluub lsp`, a language server for editors: inline errors for the whole project (with links to the error codes), completion, hover docs, go to definition, find references, project-wide rename, formatting, quick fixes and fix all (`source.fixAll.cluub`, for fix on save). See [Editors](/guide/editors).
- A VS Code extension in `editors/vscode/` (no dependencies) that runs the project's `cluub lsp`, sets 2-space indentation for `.clb` files and allows breakpoints in them; `node editors/vscode/package.mjs` builds the `.vsix`.
- `cluub start --workers N` (or `CLUUB_WORKERS`, `auto` for one per CPU core; also `node dist/start.mjs`) runs several worker processes on one port. Rate limits and live updates are shared through the primary process, schedules and the upload clean-up run in one worker, crashed workers are restarted, and `SIGTERM` drains them all. The server warns when memory or JSON-file stores would not be shared.
- `run Service.action(args) later` queues a background job: it runs after the answer is sent, as the same user, with up to 3 retries; failures are logged, `/ready` and `/metrics` show the queue, and shutdown waits for running jobs. Tests run queued jobs with `wait for jobs`.
- `every "1 hour" run cleanup` / `every "day at 06:00"` with a body: scheduled tasks in services (UTC, checked at compile time, E137), run in one process. Tests trigger them with `run schedule Reports`.
- `cache "30 seconds"` on api `get` routes: answers kept per address and signed-in user until any store changes, with `ETag` and 304 replies (E138, W112).

### Fixed

- `every "30 days"` (anything longer than about 24.8 days) no longer runs early, and a timer that fires a moment early can't run a schedule twice.
- `cluub dev` and the language server kept missing the "each seed line is one Order" error (E127) after the model was removed or renamed.
- No false "may be nothing" warning (W111) after a `try` block or a `while` loop that ends with the value present; `Order(...)` arguments are type-checked against the fields.
- `cluub test --min-score` without a value fails clearly, `--mutate=false` (or `0`) turns mutation off, and `--mutate 5` takes the count.
- A hot update starts a state over when its starting value changes kind (`state n = 0` to `"zero"`).
- `startServer({ port: 0 })` now takes any free port instead of falling back to 3000, which made the self-test crash when port 3000 was in use.
- Database `where` / `list`: a condition part that can't run in SQL under `or` or `not` (like `not (o.item has "x")`) no longer leaves its value behind as an extra query parameter, which made SQLite fail with "column index out of range".
- A member of a number literal (`9.count`) compiled to JavaScript that does not parse. Found by the fuzzer.
- `cluub fmt` read a lone carriage return (`\r`) as a space while the compiler reads it as a line end, so formatting such a file changed it again on a second run or refused to format it. Found by the fuzzer.

## [0.1.0-beta.5] - 2026-12-01

Tools (`cluub fmt`, `cluub fix`, `cluub migrate`, step debugging), SAML sign-in, MySQL and MongoDB in new projects, request protection, observability, private files, faster and cheaper AI, and a language specification.

### Added

- `chart` draws several series: `chart months, series ["sales", "costs"]` groups bars and gives each line its own colour, with a legend.
- `npm create cluub` and `cluub new --db` offer MySQL and MongoDB (with a `db.compose.yml` to run them locally), and `cluub build --docker` adds a MySQL or MongoDB service for apps saved there.
- MySQL stores create their `index on` indexes, and `unique on` is a database index, so two requests at the same moment can no longer both save the same value.
- MongoDB stores work in `transaction` blocks (on a replica set or Atlas), accept `mongodb+srv://` addresses and lists of replica set hosts, and connect to the primary.
- App settings `cors` (other sites that may call the api), `timeout` (an api request that takes longer answers 503) and `loginLimit` (sign-in attempts per address, 10 a minute by default).
- Observability: `GET /ready` (503 when a database can't be reached or the server is stopping), `CLUUB_LOG=json` structured logs, Prometheus metrics at `/metrics` (with `CLUUB_METRICS_TOKEN`), and OpenTelemetry traces (`OTEL_EXPORTER_OTLP_ENDPOINT`, W3C `traceparent`).
- `node dist/start.mjs` and `cluub start` shut down cleanly on `SIGTERM`, letting requests in flight finish.
- `cluub ci --azure` writes an Azure Pipelines file, and `cluub ci --deploy` adds a deploy step on `main`: push the Docker image to GitHub Packages, the GitLab registry or an Azure service connection, then call `DEPLOY_HOOK_URL`.
- Tests can fake a client's answer: `fake Weather.today returns {temp: 21}`, a quick function of the arguments, or `fake Weather.today fails "Service down"`. Arguments are still checked, and the fake ends with the test.
- Private files: with `files "private"` in `app.clb`, a file address works for one hour and only for the user the server gave it to.
- Uploaded files that no store item saved within a day are deleted (on disk and in S3).
- A [language specification](/reference/specification) page: what is normative, conformance, stability levels and the deprecation policy. Deprecated forms get warning W109, and `cluub migrate` rewrites them (Cluub 0.1 has none yet).
- Supply chain: a `Release` workflow publishes both packages with npm provenance, `scripts/sbom.mjs` writes a CycloneDX SBOM per package (attached to each GitHub release), and a [threat model](/guide/threat-model) page.
- AI: consecutive `let x = ask ai ...` lines that don't use each other's results run at the same time; `aiCache "1 hour"` answers repeated questions from memory; `aiFast` sends simple questions (`as one of`, `as bool`, `as number`, `using "fast"`) to a cheaper model.
- Automatic indexes: every field the code looks rows up by or sorts by gets a database index (PostgreSQL builds them concurrently). `autoIndexes "off"` turns them off.
- Pages send the GET api calls they make at the same moment (loading several lists) as one request, `POST /_cluub/batch`.
- **Server stack traces name `.clb` lines.** The server program carries a source map (`dist/server.js.map`, with the `.clb` text, never served), so Node's stack traces in `cluub dev`, `cluub start`, `node dist/start.mjs` and `cluub test` show frames like `services/orders.clb:12:1` instead of generated JavaScript (Node 20+). The `(at file:line)` messages work as before.
- **Step debugging:** `cluub dev --inspect[=port]` opens the Node debugger on `127.0.0.1` (9229 by default) and `cluub test --inspect` waits for one before running the tests; breakpoints set in `.clb` files in VS Code or Chrome DevTools stop there, and survive rebuilds. See the new [Debugging](/guide/debugging) guide, with a `.vscode/launch.json` to copy.
- `cluub fmt` formats `.clb` files in one canonical style (`--check` for CI; never changes meaning, refuses files that don't parse), and `format(src, file)` in the compiler API.
- `cluub fix` (`--dry-run`) makes safe automatic fixes: symbol operators and tabs, single "Did you mean" spellings, missing `uses`, PascalCase/camelCase renames across the project (skipped on a collision), and moves a one-declaration file to its folder. `cluub dev --fix` fixes on every save; `cluub new --fix` and `npm create cluub` (a new question, or `--fix`) make it the project's `npm run dev`. `fix(files)` in the compiler API.
- **SAML 2.0 single sign-on**: `oauth saml at "/saml"` signs visitors in through Okta, Microsoft Entra ID, Keycloak or any SAML identity provider, configured with `SAML_IDP_SSO_URL`, `SAML_IDP_CERT` and `SAML_IDP_ENTITY_ID`. It serves the app's metadata at `/saml/metadata`, accepts the identity provider's form post at `/saml/callback`, and verifies the XML signature against the configured certificate (exclusive c14n, RSA-SHA256), the audience, addresses, times, `InResponseTo` and replays before the route body runs with `profile` (including `profile.attributes`). Encrypted assertions, IdP-initiated sign-in and single logout are not supported yet. No new dependencies.

### Fixed

- `cluub` flags: `--fix=false` (and `no`, `0`) turns a switch off, `--template` or `--db` without a value says so, and `cluub test <filter>` fails when no test matches.
- Text blocks (`"""`) in files with Windows line endings no longer keep a `\r` at the end of each line.
- The GitLab pipeline from `cluub ci --gitlab` lists its Docker service as a block list, which older YAML parsers also read.

### Security

- CSRF tokens for cookie sessions: a signed-in request that changes something must carry the `cluub_csrf` cookie's value in the `X-Cluub-Csrf` header. Cluub's pages send it; other clients that use the session cookie must too (`GET /_cluub/csrf` gives the token).

## [0.1.0-beta.4] - 2026-12-01

A documentation release, so the npm pages match the docs site and GitHub.

### Changed
- The roadmap lists only work that is not done or only partly done (with what works today and what is left); shipped work is in this changelog and in [What you get in the box](/guide/introduction#what-you-get-in-the-box).

## [0.1.0-beta.3] - 2026-12-01

A bug-fix release: 21 fixes from a review of the compiler, runtime, browser client and CLI.

### Fixed
- A model field that is not `required`, has no default and is left out no longer fails its own `min` rule: `tags: list of text, min 2` left out is `[]` and `score: number, min 1` left out is `0`, as the docs promise for optional fields. An empty list given for such a field is allowed too; values that are given and not empty are still checked.
- Blank text sent for a list field (from a form or a query string) becomes `[]` instead of staying text.
- **Forms:** number boxes (`input x, type "number"`, `field`, `fields`) no longer undo what you type: `2.5` and `-3` work, and an emptied box is `nothing` instead of `0` or the model default. A `fields` select for numbers stores a number (`2`, not `"2"`), and a `date` field shows a full date-time's date.
- An outer page with `for signed in` (or loaded on demand in a `cluub build`) keeps its state while the visitor moves between the pages inside it.
- `cluub new` and `npm create cluub` give a valid app name for every allowed project name (`my-app-`, `my--app`, `2fa-app` became `MyApp-`, `My-App`, `AppfaApp`).
- **Transactions:** two transactions running at the same time take turns. Before, both could start together, and one rolling back could wipe the rows the other had committed (or, with SQLite, fail with "cannot start a transaction within a transaction").
- A value read from a store shares nothing with the stored item, including models inside a `list of Model` field and objects in an `any` field; before, changing them changed the stored item without `update`.
- A body over `maxUpload` or the 1 MB JSON limit gets the promised 413 reply with its message; before, the connection was often reset while the client was still sending.
- `.env`: `A="value" # comment` gives `value` (the quotes were kept when a comment followed).
- A model field named `count`, `first` or `last` can be read: `Stat(count: 5).count` is `5` (it gave the number of fields).
- A `state` whose starting value uses a state declared below it is E105 (it silently gave `nothing`, so `a = b + 1` showed `NaN`).
- Test names are plain text: `{...}` in a name no longer runs (an unknown name crashed every test in the program; generated tests for a button labelled `"Click \{me\}"` did this).
- **Generated tests:** the valid input for a service action meets every `require` comparison (`require a > 5` gets `a: 6`), so "works with valid input" and each "rejects" test break only the rule they test. Email and url samples respect `min` / `max`.
- Errors inside `{...}` in triple-quoted text, and after a line ending in `\`, point at the right line and column; a line ending in `\` in "text" is an unclosed-text error (E004). `\"` inside a nested text in `{...}` no longer reports E004.
- `cluub explain` keeps brackets (`(a + b) * 2 is greater than 10`) and says `c is not nothing` instead of `not c is nothing`.
- `npm create cluub@latest -- --template showcase my-app` (options before the name) no longer names the project after the option's value (`showcase`).

### Changed
- The npm pages for `@cluub-lang/cluub` and `create-cluub` describe every template and database option, the project scripts, and use links and images that work on npm.

## [0.1.0-beta.2] - 2026-11-30

The second beta: sign-in, databases, the UI kit and much more. Everything below is new since 0.1.0-beta.1.

### Added
- **MySQL and MongoDB stores**: `saved in mysql env.DATABASE_URL` (MySQL 8, `caching_sha2_password` and `mysql_native_password`, prepared statements, transactions) and `saved in mongo env.DATABASE_URL` (OP_MSG and BSON, SCRAM-SHA-256, indexes and `unique on`; no transactions yet), both with no dependencies. `where` and `list` run in the database as with PostgreSQL; `cluub backup` / `restore` move data between all of them.
- **Sorting and paging in the database**: `Orders.list(where: o => ..., sortBy: o => o.total, descending: yes, skip: 20, take: 10)`, all named and optional. SQLite and PostgreSQL stores turn it into `ORDER BY` and `LIMIT` / `OFFSET` when that gives the same answer as the app; nothing sorts last.
- **Pages nested to any depth**: a page `inside` another can have pages inside it too; each outer page stays open while its path matches, the outermost page's layout and the nearest guard apply. E128 now only refuses a page that ends up inside itself.
- **Scoped component styles**: a `css """..."""` block in a component holds CSS that applies only to that component's elements (also inside `@media`), written to `/_cluub/themes.css`. New error **E130**.
- **Playground preview scrolls**: a long app in the playground preview was cut off at the bottom instead of scrolling; the preview now stays inside the playground and scrolls on its own.
- **`showcase` template**: `cluub new my-board --template showcase` creates a team task board that uses most of Cluub (sign-in, seeded and indexed stores, paging, a transaction, typed AI, the UI kit, component state, slots and scoped styles, nested pages, themes, live updates), with 44 passing tests. The playground has it as "Team board (everything)", built from the template files, plus a "Streaming AI and tools" example.
- **Playground**: runs `seed` blocks, keeps you signed in between requests, delivers live updates, and applies themes and component styles.
- **Generated tests** treat pages inside a guarded page as guarded.
- **More charts and a combobox**: `chart` takes `type "hbar"`, `"area"`, `"pie"` and `"donut"` besides bars and lines, with labels, values and a legend; colours come from `--chart-1` to `--chart-6`. New `combobox city, options cities`: an accessible combo box with its own filtered list, keyboard support, and a state that only holds one of the options. SVG charts no longer inherit their own styles.
- **Named slots**: a component's view can have `slot actions` places, filled by the caller with `slot actions` and indented lines.
- **Form builder**: `fields draft, type Signup` draws one labelled input per model field (checkbox for `bool`, select for `one of`), keeps the values in the state and shows the server's error under each input.
- **UI kit**: built-in, accessible elements that follow the theme: `table` (sorting, `search`, `pageSize`), `chart` (SVG bars or line), `date`, `autocomplete`, `field` (shows the api's validation error for that field), `modal` and `drawer` (Escape and focus handling), `tabs` / `tab` (arrow keys) and `menu`. SVG now renders correctly, and attributes without a value are left out.
- **Database choice for new apps**: `npm create cluub` asks for JSON files, SQLite or PostgreSQL (`cluub new --db sqlite|postgres`); PostgreSQL apps get `DATABASE_URL` in `.env.example` and a `db.compose.yml`, and `cluub build --docker` adds a PostgreSQL service. PostgreSQL connection errors now always say why.
- **Themes**: a `theme` declaration sets design tokens (colours, radius, spacing, font, light/dark mode); `theme "Brand"` in `app.clb` picks the default and `use theme "Night"` switches it (remembered per browser); `currentTheme` reads it. Built-in utility classes such as `p-2`, `text-center` and `hide-small`. New error **E129**.
- **Routing**: pages can be `inside` another page (drawn in its `slot`, which stays open between its inner pages), pages read the query string as `query`, and `cluub build` splits each page into its own file loaded on first visit. New error **E128**.
- **Component state and slots**: components can have `state` and `action` (each use keeps its own copy, also per row of a `for` loop) and wrap the caller's indented content with `slot`.
- **Seeding**: a `seed` block on a store adds its items when the store is empty, at startup and in every test. New error **E127**.
- **Backups**: `cluub backup` writes every saved store as JSON (plus uploaded files on disk); `cluub restore <folder> [--replace]` loads it into any kind of store, so it also moves data between JSON, SQLite and PostgreSQL.
- **Live updates**: `when "Orders" changes` in a page runs whenever that store changes (or a service runs `notify "board"`), over a built-in WebSocket at `/_cluub/live` that carries only the name. Changes inside a transaction are announced after it commits. In tests, `screen` waits for the page to settle.
- **Sign-in with Microsoft and Okta**: `oauth microsoft` (with `MICROSOFT_TENANT`) and `oauth okta` (with `OKTA_ISSUER`) routes, using OpenID Connect with PKCE. Emails are passed on only when the provider vouches for them.
- **File uploads**: a `file` type, an `upload` view element (`upload photo, accept "image/*"`), `maxUpload` in `app.clb`, storage in `storage/uploads/` or S3-compatible storage (`S3_BUCKET`, signed with Cluub's own SigV4), and safe serving at `/_cluub/files/<id>`. Tests use `sampleFile("cat.png")` and `upload "cat.png" into "Photo"`.
- **Email**: `send email to x, subject "...", text "..."` sends through Resend, Postmark or any SMTP server (Cluub's own SMTP client, with STARTTLS); development prints emails to the log and tests collect them in `sentEmails`.
- **Link tokens and password reset**: `makeToken(purpose, id, minutes, bind)`, `checkToken(token, purpose, bind)` and `tokenId(token)` sign and check links; binding to the password hash makes reset links work once. New `appUrl` value for links.
- **Transactions**: a `transaction` block in a service makes its store changes all or nothing. PostgreSQL uses a real transaction on its own connection; SQLite, JSON and memory stores use an app-wide lock with `BEGIN IMMEDIATE` or an undo copy.
- **PostgreSQL connection pool**: up to 5 connections per address (`?pool=N`), and automatic ids no longer clash when two requests add at once.
- **Database queries and indexes**: in SQLite and PostgreSQL stores, `where` runs simple conditions (`is`, `is one of`, comparisons, `has`, `and` / `or` / `not`) in SQL, with the same results as before. New store members `index on status, total` and `unique on email` (409 on a repeat, in every kind of store). New error **E126**.
- **PostgreSQL stores**: `store Orders holds Order saved in postgres env.DATABASE_URL` keeps a store in PostgreSQL with no dependencies (Cluub speaks the wire protocol itself, with SCRAM-SHA-256 sign-in and `sslmode=require` / `verify-full`). Tables and upgrades are set up before the server starts; a password written in the address is **E401**.
- **Sign-in with Google and GitHub**: `oauth google at "/google" then go to "/account"` in an api runs its body with the visitor's verified `profile` (authorization code flow with PKCE, signed state cookie). Keys come from `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` (or `GITHUB_...`), and production needs `CLUUB_URL`. Tests use `sign in with google as {...}`. New error **E125**. Links to addresses that aren't pages (such as an api route) now do a normal browser visit.
- **Store upgrades**: `upgrade N` blocks on a saved store (`rename a to b`, `remove a`, `fill a with value`, `change a with x => ...`) bring JSON and SQLite rows saved with an older model up to date once at startup. Upgrades are all or nothing, JSON stores keep a `.vN.bak` copy, and the version is saved with the data. New error **E124**.
- **Browser source maps**: `dist/public/_cluub/app.client.js.map` maps every statement and view element to its `.clb` line, so dev tools show your `.clb` files. In `cluub dev` the error toast and crash box end with `(at ui/pages/x.clb:12)`. Builds write the map without the `.clb` text.
- **Saving streamed replies**: `stream ai "..." then saveTurn(question)` runs a service action with the full reply after the last piece is sent; a failed or cut-off reply is not saved.
- **`ai-chat` template** streams replies: the page shows the answer as it is written, and the service saves the exchange when it is complete. It also sets `aiLimit "30 per hour"`.
- **Limits**: app settings `rateLimit "100 per minute"` (api requests per visitor), `aiLimit "20 per hour"` (AI calls per user) and `aiBudget "2000 per day"` (AI calls for the whole app, not counting end users' own keys). Over a limit the server answers 429 with `Retry-After`. `CLUUB_TRUST_PROXY=1` reads the visitor address from `X-Forwarded-For`.
- **Page guards**: `page Admin at "/admin" for role "admin"` and `for signed in else go to "/login"` turn away visitors who aren't signed in or lack the role, using `GET /_cluub/me` (id and role only). New error **E123** for a role or redirect that isn't fixed text.
- **Typed AI**: `ask ai "..." -> Model` and `-> list of Model` return validated models. Cluub sends the exact JSON shape with each field's rules, validates the reply with the model, and retries up to 2 times with the error fed back. New compiler errors **E118** (`->` target is not a model) and **E119** (more than one result form).
- **Deterministic AI tests**: `cluub test --record-ai` saves real AI replies in `tests/ai-replies.json`; `cluub test` replays them offline.
- **npm packages**: a `client` can `import name from npm "package"` and expose typed `extern` functions to services; arguments and results are validated. Importing anywhere else is **E201**; new error **E121** for a client with no address or import. `cluub build` writes real ES imports in `dist/npm.mjs`; Cluub itself still has no dependencies.
- **Docker**: `cluub build --docker` writes a two-stage `Dockerfile` (tests and builds in the first stage, runs as the non-root `node` user with only `dist/` and production packages), a hardened `docker-compose.yml` (read-only file system, no capabilities, a storage volume, optional `.env`) and a `.dockerignore`. Files you wrote yourself are never overwritten.
- **Streaming AI**: `stream ai "..."` streams the reply from Claude, OpenAI, Gemini or Ollama; an api route that returns it sends chunked text, and a page fills state as it arrives with `stream ChatApi.reply(q) into answer`. The fake AI and recordings replay word by word in tests.
- **AI tools**: `ask ai "..." with tools OrderService.find, OrderService.cancel` lets the AI call the listed service actions (up to 6 steps) with arguments validated against their types; works with every provider, recordings and `-> Model`. New error **E122** for a tool that is not a service action.
- **Sign-in and roles**: `hashPassword` / `checkPassword`, `sign in` / `sign out`, the `user` value, and `for signed in` / `for role "admin"` guards on apis and routes (401 / 403). Sessions are HMAC-signed `HttpOnly`, `SameSite=Lax` cookies keyed by `CLUUB_SECRET`, which production requires. Generated tests check that guarded routes need a session.
- **Source locations**: server errors, the server log and failed tests name the `.clb` file and line that threw (`services/order-service.clb:4`) instead of generated JavaScript.
- **SQLite stores**: `store Orders holds Order saved in sqlite "storage/app.db"` keeps a store in SQLite through Node's built-in `node:sqlite` (no dependencies). One table per store, rows validated against the model when read, so no migrations; several stores can share a file.
- `cluub ci` writes a GitHub Actions workflow (or `.gitlab-ci.yml` with `--gitlab`) that runs `check`, `test` and `build`, plus the Docker build when there is a `Dockerfile`.
- `GET /health` on every server (`{"status": "ok"}`), and a `HEALTHCHECK` in the generated Dockerfile. An api route at `/health` takes precedence.
- Docs: a **Speed** section on the roadmap (automatic data preloading, server rendering, compiled reactivity, automatic caching, fast AI and public benchmarks).

### Fixed
- Docs: all text now meets WCAG AA contrast (4.5 : 1) in light and dark mode. Diagrams keep a light background in dark mode, code uses GitHub's higher-contrast themes, and the playground's line numbers and labels are easier to read.

## [0.1.0-beta.1] - 2026-11-24

First public beta.

### Changed
- The language is now called **Cluub** (it *clubs* frontend, backend and AI). Files use the `.clb` extension, the command is `cluub`, and the npm packages are `@cluub-lang/cluub` (the compiler and the `cluub` command) and `create-cluub`, both published to npm. Environment variables use the `CLUUB_` prefix (for example `CLUUB_AI`).
- New logo: the **uu** of cluub are a cat's happy closed eyes. Brand colours stay Okabe–Ito (colour-blind safe), and every meaningful part of the logo has at least 3 : 1 contrast; the default app theme now uses the Cluub blue `#0072B2` (`#56B4E9` in dark mode).

### Added
- Claude Code skills: 11 app skills (feature, backend, frontend, naming, tests, code review, PR review, fix issue, security, accessibility, debug) copied into every new project with a `CLAUDE.md`, plus 6 skills and a `CLAUDE.md` for contributors. See [Claude skills](/guide/ai-assistants).
- Community files: `CONTRIBUTING.md`, `CODE_OF_CONDUCT.md`, `SECURITY.md`, issue and pull request templates, `CODEOWNERS`, Dependabot and `.editorconfig`.
- `npm create cluub@latest` (also pnpm, yarn and bun `create`) via the new `create-cluub` package. New projects get a `package.json` with `dev`, `test`, `check`, `build` and `start` scripts.
- Bring-your-own-key AI: the `cluub ai` command (`set`, `use`, `test`, `remove`, status) manages developer keys in `.env` (mode 600, git-ignored).
- End-user keys: the `aiKeys` app setting (`"server"`, `"user"`, `"either"`), the built-in `aikey` view element and the `hasAiKey()` built-in. End-user keys stay in the browser, travel in `X-Cluub-AI-Provider` / `X-Cluub-AI-Key` headers, are scoped to one request with `AsyncLocalStorage`, and are never stored or logged.
- New error response `401 ai_key_required` when a feature needs the end user's key.
- Docs: [Your own AI keys](/guide/ai-keys), [Brand & logo](/brand), a larger FAQ and publishing instructions.
- The project lives at [github.com/cluub-lang/cluub](https://github.com/cluub-lang/cluub) and the docs are published by GitHub Pages at [cluub-lang.github.io](https://cluub-lang.github.io/) on every push to `main`.

## [0.1.0] - 2026-11-23

The first public prototype. The compiler, runtime and CLI work end to end with zero dependencies.

### Added

#### Language

- Ten declaration kinds: `app`, `model`, `store`, `client`, `service`, `api`, `page`, `component`, `layout` and `test`.
- Indentation-based blocks with exactly 2 spaces per level. Tabs are rejected (E001–E003).
- Word operators: `is`, `is not`, `and`, `or`, `not`, `has`, `is empty`, `is one of`, `is greater than`, `is at least`, `plus`, `minus`, `times`, `divided by` and more. Symbol operators such as `==` and `&&` are errors that hint at the right word (E006).
- Text interpolation with `{expr}`, multi-line `"""triple-quoted"""` text, lists, objects, `nothing`, `yes`/`no`, and numbers with `_` separators.
- Statements: `let`, assignment, `return`, `require`, `fail … status`, `if / else if / else`, `for`, `while`, `try … catch`, `log` and `go to`.
- List and text helpers: `.count`, `.first`, `.last`, `.where()`, `.map()`, `.sortBy()`, `.contains()`, `.add()`, `.upper()`, `.lower()`, `.trim()`.
- Built-ins: `now()`, `today()`, `round()`, `text()`, `number()`, `uuid()`, `json()`, `random()`, `sleep()`, `env` (backend only) and `screen` (tests only).
- Types: `text`, `number`, `bool`, `email`, `url`, `date`, `id`, `any`, `list of T`, model names and optional `T?`.

#### Data and backend

- Models with the rules `required`, `min`, `max` and `one of`, custom messages, defaults, and precise validation messages. Unknown fields are rejected.
- Stores in memory or saved to a JSON file (`saved in`), with `all`, `find`, `get`, `add`, `update`, `remove`, `where`, `count` and `clear`. File writes are atomic (temporary file, then rename).
- Clients for outside HTTP APIs: base URL, headers, typed routes and a 15-second timeout.
- Services with actions, `require` guards and dependency injection through `uses`.
- Apis with `get`, `post`, `put`, `patch` and `delete` routes, path, query and body parameters, and automatic type validation (400 with the field name). Statuses are mapped automatically: 400, 404, 405, 413, 502 and 500.
- A Node HTTP server with static file serving and a single-page-app fallback. Its security defaults are listed under **Security** below.
- File stores load when the server starts, so a broken data file stops startup with a clear message.

#### Frontend

- Pages with paths and path parameters, `title`, `layout`, `state`, `when loaded`, actions and views.
- Stateless components with `takes` and `action` properties, and layouts with `slot`.
- View elements: `heading`, `subheading`, `text`, `label`, `badge`, `item`, `button`, `link`, `image`, `input` (including `multiline`), `checkbox`, `select`, `row`, `column`, `card`, `box`, `grid`, `list`, `header`, `footer`, `nav`, `section`, `form`, `divider` and `spinner`, plus `for` and `if / else` in views.
- Properties `placeholder`, `type`, `disabled`, `style`, `class`, `alt`, `options`, `multiline`, `to` and `label` (sets `aria-label`). Events `click`, `change`, `input`, `enter`, `submit`, `blur` and `focus`, plus multi-line event blocks.
- A virtual DOM runtime with reactive page state, a client-side router, a typed api client that pages call by name, automatic awaiting, and error toasts (`role="alert"`).
- Text always rendered as text nodes, and `javascript:` URLs replaced in `href` and `src`.
- Accessibility: inputs and selects without a `label` use their placeholder as `aria-label`; `spinner` is `role="status"` ("Loading"); the crash message is `role="alert"`; focus moves to the page's `<main>` after client-side navigation; the `lang` app setting sets `<html lang>`; form-control borders use `--control-border` with at least 3:1 contrast. The `app` template labels its checkbox, delete button and priority select.
- A built-in responsive theme with light and dark mode, customizable through `theme.css`. Files in `assets/` are served from `/assets/`.

#### Architecture and diagnostics

- Enforced folder layout (E301), layer rules page → api → service → store/client (E201–E203), backend-only AI and `env` (E204, E205), and hard-coded secret detection (E401).
- Naming rules: PascalCase declarations (E102) and camelCase members (E103).
- Name resolution with "Did you mean …?" hints (E104–E116), and suggestions that teach design: unused dependency (W101), oversized action (W102) or service (W103), missing `about` (W104), unused state (W105), a page without a view (W106), a layout without exactly one `slot` (W107) and an unknown app setting (W108).
- E117: a view that calls an api, an action, a component callback or `sleep()` while drawing.
- The app name must be PascalCase. Models and services may be named `R`, `B`, `T` or `h` without clashing with generated code.
- Elm-style error output with a code frame, a caret and a hint. Parsing recovers per declaration, so one mistake doesn't hide the rest.

#### AI

- `ask ai` with structured output (`as Model`, `as list of Model`, validated, with one retry), classification (`as one of [...]`), `using "provider:model"` and `with system`.
- Providers: Claude, OpenAI, Gemini and Ollama, configured through `app.clb`, `CLUUB_AI`, `CLUUB_<PROVIDER>_MODEL` and `OLLAMA_HOST`. Live provider calls haven't been tested end to end for every provider.
- `cluub make`: AI writes or changes code, the compiler checks it, errors are fed back up to three times, and files are written only when the project compiles.

#### Testing

- A headless test runner: each test gets fresh in-memory stores, a fake AI and no network. Commands: `expect`, `expect … fails with`, `render`, `type … into`, `click`, `screen`, `request` and `go to`.
- Automatic test generation for model rules, `require` guards, service actions, api validation, page rendering and button clicks, written to `tests/generated/` as readable Cluub.

#### Tooling

- CLI commands: `new` (templates `app`, `ai-chat`, `blank`), `dev` (with live reload), `check`, `test`, `build`, `start`, `explain --for po|ba|qa|dev`, `make`, `errors`, `version` and `help`.
- A standalone build: `dist/` contains a copy of the runtime, and `node dist/start.mjs` runs the app with plain Node.js. The port comes from `--port` (for `cluub start`), then `PORT`, then the app's `port`, then 3000.
- `cluub explain` overviews for product owners, business analysts, QA and developers, generated from the code.
- A TextMate grammar for syntax highlighting (`editors/cluub.tmLanguage.json`).
- A VitePress documentation site with a live in-browser playground.
- A repository self-test (`node tests/run.js`) that compiles and tests the templates and playground examples, compiles every ```` ```cluub ```` sample in the docs, and runs the regression cases in `tests/regressions.js`.

### Security

- Api request bodies must be sent with `Content-Type: application/json` (otherwise `415`), which blocks cross-site request forgery through simple form or `text/plain` requests.
- Bodies are read as bytes: the 1 MB limit counts bytes (`413` above it), and multi-byte UTF-8 text is never split.
- Malformed percent-encoding in a URL returns `400 bad_url` instead of crashing the server.
- Every response sends `X-Content-Type-Options: nosniff`, `Referrer-Policy: same-origin` and `X-Frame-Options: DENY`. HTML pages send a strict Content-Security-Policy with no inline script; the boot script is `/_cluub/boot.js`.
- In production, automatic AI and network errors and unexpected errors reach the browser as generic messages. Details go to the server log. Messages written with `fail` are always shown.
- `.env` parsing: real environment variables win over `.env`; `export NAME=` lines and comments after unquoted values are supported.

### Fixed

During documentation review, before release:

- `Store.count()` works.
- `cluub start` uses the app's `port` setting when no `--port` or `PORT` is given.
- Apis declared outside `/api` are served, and route matching prefers static path segments over `{params}`.
- Live reload: each build has an id, and the browser reloads when it reconnects and sees a new one. `.env` changes trigger a rebuild in `cluub dev`.
- `CLUUB_AI` in the environment beats the app's `ai` setting.
- CLI errors outside a project print one clean line; `cluub test --no-generate <filter>` keeps the filter; logs honor `NO_COLOR`.
- The Ollama connection error names `OLLAMA_HOST`; `405` responses list every allowed method; the E301 hint suggests kebab-case file names.
- Generated page tests skip buttons with a `disabled` rule and accept a click that navigates away. Apis can be called by name in tests, and `click` on a submit button triggers its form.

Regression tests for each of these live in `tests/regressions.js`.

### Known limitations

- No authentication or sessions, no rate limiting, no CORS configuration and no HTTPS termination. See [Security](/guide/security#what-is-not-there-yet).
- Return types, page state and component properties aren't type-checked. Values are checked at runtime boundaries (models, apis, stores).
- Runtime errors point to generated JavaScript, not to `.clb` lines.
- File stores keep everything in memory and support one server process per data folder.

## See also

* [Roadmap](/reference/roadmap)
* [Contributing](/contributing)
* [FAQ](/faq)
