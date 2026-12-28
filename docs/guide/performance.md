# Performance

Every number on this page was measured on one machine, with the scripts described next to it. Use them for orders of magnitude, not as guarantees. They are here to answer three practical questions: how fast is the edit-compile-test loop, how much can one server handle, and where does it slow down.

::: info Test machine
Apple M3 (8 cores), 16 GB RAM, macOS 27.3, Node.js 24.21, Cluub 0.1.0, measured on 2026-11-23 (after the security fixes that went into 0.1.0). Other work was running on the machine, and the load generator ran on the same machine as the server, so treat throughput numbers as lower bounds. No numbers were measured in a browser.

The code has changed a little since: the templates now have slightly different line and test counts (the `app` template has 159 lines, `ai-chat` runs 23 tests), and `runtime/core.js` is now about 58 KB. The tables show the sizes as they were when measured.
:::

## Compile time

**Method:** a Node script imported `compile()` from `compiler/index.js`, compiled each project 5 times to warm up, then 50 times, and recorded `performance.now()` around each call. The synthetic projects repeat one "feature" (a model, store, service, api and page) N times.

| Project | Files | Lines | Median compile | p90 |
|---|---|---|---|---|
| `blank` template | 2 | 9 | 0.02 ms | 0.03 ms |
| `ai-chat` template | 9 | 138 | 0.34 ms | 0.62 ms |
| `app` template | 10 | 169 | 0.42 ms | 0.66 ms |
| synthetic, 50 features | 251 | 2,053 | 3.8 ms | 5.7 ms |
| synthetic, 200 features | 1,001 | 8,203 | 13.8 ms | 18.3 ms |

Compile time grows roughly linearly with code size. The figure `cluub build` prints (`✓ Built in 5.6ms`) covers a single cold compile, including JIT warm-up.

## CLI wall-clock time

**Method:** each command ran 12 times as a child process (`node cli/cluub.js <cmd>`). We dropped the two fastest runs and report the median of the rest.

| Command (`app` template) | Median wall time |
|---|---|
| `cluub version` (Node startup only) | 43 ms |
| `cluub check` | 53 ms |
| `cluub build` | 57 ms |
| `cluub test` (generate 15 tests + run 19) | 88 ms |

The `ai-chat` template gave similar numbers (build 54 ms, test 87 ms). Most of every command is Node.js starting up: compiling takes under 1 ms, and writing `dist/` takes a few.

## Dev loop (`cluub dev`)

**Method:** measured on 2026-12-04 on the test machine above, with Cluub 0.1.0-beta.5 plus the incremental dev loop. A script created a project from the `showcase` template (20 files), started `cluub dev`, listened on `/_cluub/reload` like a browser, then changed the text of a page ten times and a message in a service ten times. It reports medians of the time `cluub dev` prints and of the time from writing the file to the update reaching the listener.

| Edit (`showcase` template) | Rebuild printed | Compile | Files parsed | Save to browser |
|---|---|---|---|---|
| a page's text (hot update, no server restart) | 17 ms | 5 ms | 1 of 20 | 87 ms |
| a service's message (server restart, then hot update) | 18 ms | 4.8 ms | 1 of 20 | 91 ms |

`cluub dev` keeps each file's syntax tree and parses only the files whose text changed; checking and code generation run on every save, because they look across files. In one long-running process the compile figure is mostly JIT warm-up: once warm, a full compile of this template takes about 1 ms and an incremental one about half that. Most of "save to browser" is the file watcher and the 60 ms that `cluub dev` waits for more saves before rebuilding. The rebuild figure includes writing `dist/` and, for server changes, restarting the server. No numbers were measured in a real browser.

The incremental compiler is part of the compiler's public API: `createCompiler(opts).update(files)` returns the same result as `compile(files, opts)`, plus `parsed`, the files it parsed.

## Test run time

**Method:** the same script compiled each project plus its generated tests, then called `runTests()` from `runtime/testing.js` 10 times. Each test gets a fresh in-memory backend, and UI tests render headlessly against it.

| Project | Tests | Median run |
|---|---|---|
| `blank` | 1 | 1.2 ms |
| `ai-chat` | 22 | 8.8 ms |
| `app` | 19 | 10.1 ms |
| synthetic, 50 features | 600 | 321 ms |
| synthetic, 200 features | 2,400 | 1,902 ms |

That is roughly 0.5–0.8 ms per test, with no network, disk or real AI involved, so you can run the whole suite on every save.

## Server memory and throughput

**Method:** a script started `cluub start` for the built `app` template as a child process. It read the server's resident memory with `ps -o rss=`, then sent requests with `fetch` from N concurrent async loops. Before the run it deleted `storage/`, so the file store began empty.

| Measurement | Result |
|---|---|
| Bare `node` process, for comparison | 44 MB RSS |
| `cluub start`, idle after startup | 64 MB RSS |
| After the full run below | 163–173 MB RSS |
| The same app in Docker (`node dist/start.mjs`, `docker stats`, after a couple of requests) | 21 MiB |

The Docker figure is the container's memory as Docker reports it, which counts differently from macOS RSS.

| Workload | Concurrency | Throughput | p50 | p99 |
|---|---|---|---|---|
| `GET /api/todos`, 100 records | 1 | 5,560–5,590 req/s | 0.15 ms | 0.6 ms |
| `GET /api/todos`, 100 records | 32 | 8,250–10,100 req/s | 3.0 ms | 6.6–21.8 ms |
| `POST /api/todos` (file store grows 100 → 1,100 records) | 1 | 2,040–2,220 req/s | 0.4 ms | 1.0–1.3 ms |
| `POST /api/todos` (file store grows 1,100 → 2,100 records) | 16 | 1,360–1,590 req/s | 9 ms | 24–56 ms |
| `GET /api/todos`, 2,100 records (≈210 KB of JSON) | 8 | 616–658 req/s | 9.2–9.7 ms | 23–30 ms |
| `GET /` (index.html) | 32 | 16,360–16,690 req/s | 1.6 ms | 5.7–6.3 ms |
| `GET /_cluub/runtime/core.js` (17 KB) | 32 | 18,320–19,660 req/s | 1.4 ms | 3.9–4.7 ms |

Ranges are two separate runs, and no request failed in either. The very first 100 POSTs had a p99 of 37–42 ms, from JIT warm-up and creating the storage folder.

**What the numbers show:**

* A small app serves thousands of api requests per second on one core.
* Writes stay fast up to a few thousand records even though each write rewrites the whole JSON file. The writes are synchronous, though, so a large file blocks every other request while it's written.
* Reads scale with store size: returning 2,100 records is roughly 10× slower than returning 100, because of the copying described below. (Measured before reads copied only the rows of the answer, see [Reading stores](#reading-stores).)

### Requests

**Method:** `benchmarks/app` built with 0.1.0-beta.9 and with 0.1.0-beta.10, one process each, in turns, 5 runs of 1.2 seconds with 32 connections, load generator on the same machine (Node 24.21, 2026-12-28). Medians.

| Request | 0.1.0-beta.9 | 0.1.0-beta.10 |
|---|---|---|
| a page with nothing to run | 18,315 req/s | 32,516 req/s |
| a page with data | 14,142 req/s | 22,896 req/s |
| an api answer that is kept | 44,106 req/s | 53,304 req/s |

Since then the server reads the empty page from disk at most once a second, looks up fewer files, and makes the ids of a request's trace only when something uses them.

Since 0.1.0-beta.13, answers go out in one write with their length, log lines of requests answered together are written together, and the routes at an address are looked up once. **Measured** with a faster load generator (`benchmarks/languages/load.go`, 32 connections, one process, request logs on, sent to `/dev/null`): `{"message": "hello"}` went from 56,800 to 74,000 req/s.

### Several workers

`cluub start --workers N` runs N processes. **Measured** on the page with data of the app above (Apple M3: 4 fast and 4 slow cores; 64 connections, the load generator in `benchmarks/languages/load.go` on the same machine, 2026-12-28):

| Workers | Requests | Slowest 1 % took over |
|---|---|---|
| 1 | 22,677 req/s | 5.1 ms |
| 2 | 44,571 req/s | 3.9 ms |
| 4 | 49,052 req/s | 4.9 ms |
| 8 (`auto`) | 44,001 req/s | 13.5 ms |

Two workers do twice the work. Four are held back by the laptop, not by Cluub: four separate servers without any workers reached 47,737 req/s in the same test, because the load generator and the system need fast cores too. On a machine with fast and slow cores, start with the number of fast ones, and measure.

(The load generator is a faster one than in the table above, so numbers of the two tables can't be compared.)

### Reading stores

**Measured** (Node 24.21, 2026-12-28, medians), a memory store with 5,000 rows, automatic caching off:

| Read | 0.1.0-beta.10 | 0.1.0-beta.11 |
|---|---|---|
| `Rows.where(r => r.group is "g3")`: 500 rows | 3.9 ms | 0.15 ms |
| the same as `list`, sorted, first 20 | 4.1 ms | 0.10 ms |
| `Rows.all()` | 3.7 ms | 0.9 ms |

Before, every read made a deep copy of every row.

Since 0.1.0-beta.13, memory and JSON stores also keep the sort orders that lists ask for. The first list sorted by a field sorts the store; after that each write puts its item in the right place, and "the first 20" reads from the top instead of sorting everything. The api route for the sorted list of the first 20, over HTTP with automatic caching off, went from 7,200 to 32,100 req/s (one process, 32 connections). An order that is written to 200 times without being read is dropped. Stores of fewer than 50 items, and fields that hold lists or mixed values, are sorted each time.

### PostgreSQL

Since 0.1.0-beta.14, the PostgreSQL driver has the database read the SQL of a query once per connection (a prepared statement, from the second use on), and sends the next queries of a connection without waiting for the answers to those before. **Measured** on an Apple M3 with PostgreSQL 18 in Docker on the same machine (Node 24.21, 2026-12-28): the driver alone, 5,000 rows, the usual 5 connections, medians of five runs that took turns:

| Queries per second | 1 at a time | 10 at once | 64 at once |
|---|---|---|---|
| find by id | 5,484 → 5,889 | 17,512 → 30,280 | 17,386 → 88,326 |
| first 20 of a group of 500, sorted | 2,254 → 2,474 | 10,057 → 14,437 | 9,481 → 17,908 |
| a group of 500 rows | 1,411 → 1,700 | 3,919 → 4,913 | 3,842 → 5,449 |
| change a row | 5,007 → 5,555 | 16,181 → 26,294 | 16,164 → 55,196 |

So a busy app gains most. On Linux (Node 24 and PostgreSQL 18, both in Docker on the same machine) the gains are alike: 10 to 25% one at a time, and 1.5 to 3.9 times with 64 at once. Queries inside a [transaction](/reference/store#transactions) go one by one, as before, and don't use prepared statements.

* **Behind a pooler** such as PgBouncer in transaction mode, where a statement may be missing, the query is sent again without it, and that connection stops using them. You don't have to set anything.
* **When the database closes a connection**, up to 16 queries that were on their way over it fail (before: one), because nobody can tell whether they were done. The ones that were still waiting go over a new connection.

## Next to Go and Rust

The same small programs and the same two api routes in each language. The code is in `benchmarks/languages/`; `node benchmarks/languages/run.mjs` repeats it. **Measured** on an Apple M3 with Node 24.21, Go 1.27, Rust 1.100 and Python 3.15 (2026-12-28), medians, after a warm-up.

| Program | Cluub | JavaScript | Go | Rust | Python |
|---|---|---|---|---|---|
| counting the primes below 300,000 | 13.0 ms | 15.6 ms | 8.1 ms | 12.2 ms | 314 ms |
| `fib(32)`: about 7 million calls | 6.6 ms | 15.0 ms | 6.2 ms | 5.4 ms | 125 ms |
| making, filtering and mapping 200,000 objects | 6.4 ms | 5.0 ms | 7.0 ms | 6.2 ms | 39 ms |

Cluub becomes JavaScript, and actions that only calculate become [WebAssembly](#actions-that-only-calculate). So these programs run many times faster than in Python. Calls are about as fast as in Go, the primes take about as long as in Rust and 1.6 times as long as in Go, and making objects is level with both.

| Server (64 connections) | `{"message": "hello"}` | top 20 of a group, from 5,000 rows |
|---|---|---|
| Cluub, 1 worker | 72,007 req/s | 71,415 req/s |
| Cluub, 1 worker, `autoCache "off"` | 72,047 req/s | 32,218 req/s |
| Go (`net/http`), one core | 133,512 req/s | 7,202 req/s |
| Cluub, 4 workers | 149,321 req/s | 145,994 req/s |
| Cluub, 4 workers, `autoCache "off"` | 144,072 req/s | 79,801 req/s |
| Go (`net/http`), all cores | 159,998 req/s | 15,717 req/s |
| Rust (standard library only), all cores | 174,391 req/s | 114,494 req/s |

How to read this:

* For an answer that takes no work, Go does almost twice as much per core. Cluub also checks cookies, limits and headers on every request, which the Go and Rust programs here don't.
* When the answer takes work, Cluub [keeps it](#automatic-caching) until the data changes. With that off it still [keeps the rows sorted](#reading-stores). That is why it is ahead of Go. The Go and Rust programs sort every time; one that kept answers or sorted rows would be fast too, but you would write that yourself.
* Rust is the fastest at the work itself. Its server is a bare minimum without a web framework, because Rust's standard library has none.
* The top numbers are near what this laptop can send and receive at all (about 175,000 req/s).

## Action calls

Most actions wait for something: a store, a `client`, the AI. The compiler finds the ones that never do, also through the actions they call, and other actions and api routes then call them as plain functions. There is nothing to write. Two kinds of action stay as they were:

* **Actions that call themselves and also call others**: waiting lets them go tens of thousands of calls deep, which a plain function can't.
* **Actions with parameters, in an app with an `extern` that returns something else than texts, numbers, dates or yes/no** (or lists of them): an npm package may hand out values that still have to be waited for.

An action that only calls itself, such as `fib` below, can go about 7,000 calls deep before it fails with `Maximum call stack size exceeded`.

**Measured** (Node 24.21, 2026-12-28, median of 5 runs after a warm-up), next to the same program written by hand in JavaScript and in Python 3.15:

| Program | 0.1.0-beta.9 | 0.1.0-beta.10 | JavaScript | Python |
|---|---|---|---|---|
| `fib(25)`: about 250,000 calls | 8.6 ms | 0.5 ms | 0.5 ms | 4.2 ms |
| counting the primes below 300,000 | 18.9 ms | 16.7 ms | 15.7 ms | 314 ms |
| making, filtering and mapping 200,000 objects | 7.1 ms | 5.1 ms | 6.5 ms | 38 ms |

Only the first row changed because of this; the differences in the others are noise. These are small programs that only compute. An app that mostly waits for a database will not get faster by this much.

## Actions that only calculate

`cluub build` also makes WebAssembly of service actions that do nothing but calculate, and the server runs that instead of the JavaScript. There is nothing to write. An action counts when

* all its parameters are `number`, without default values, and it returns `number` or `bool`,
* it has a `while` loop or calls itself, and
* it uses only `let`, `=`, `if`, `while`, `return`, numbers, `yes` and `no`, arithmetic, comparisons, `and`, `or`, `not`, and other such actions of the same service.

```cluub
service Sums
  action fib(n: number) -> number
    if n < 2
      return n
    return fib(n - 1) + fib(n - 2)
```

The results are the same to the last bit; the tests compare thousands of answers of generated programs with those of the JavaScript version. `fib(32)` takes 6.4 ms instead of 14.2, and counting the primes below 300,000 takes 12.6 ms instead of 15.7 (Apple M3, Node 24.21, 2026-12-28). Everything else stays JavaScript, as do `cluub dev`, `cluub test` and code in pages.

## Automatic caching

The compiler works out, for every service action and every `get` route, what its answer depends on. When that is only the arguments and what some stores hold, the server keeps the answer and gives it again until one of those stores changes. There is nothing to write:

```cluub
service Shop
  uses Orders
  action best(count: number) -> list of Order
    return Orders.list(sortBy: o => o.total, descending: true, take: count)
```

An answer is **not** kept when the action or route, or anything it calls,

* changes a store, sends an email, uses `notify`, `run ... later` or `transaction`, signs someone in or out, or writes to the `log`;
* asks the AI or calls a `client`;
* reads `user`, `env`, `appUrl` or a store with `allow ... when` rules (the answer would differ per user);
* uses `now()`, `today()`, `uuid()` or `random()`, also through a model's defaults;
* reads a PostgreSQL, MySQL or MongoDB store, which other programs may change without this server hearing of it.

Guards (`for signed in`, `for role`) are checked on every request, before a kept answer is given. Callers get their own copy, so changing a result never changes the kept one. Changes that another process makes to the same SQLite file (another worker, a script) are noticed too. Only plain arguments (texts, numbers, yes/no, nothing) make a kept answer; a call with a list or a model runs every time. Kept answers use about 40 MB at most, and the ones not asked for longest go first.

`autoCache "off"` in the `app` block turns it off. For routes in the list above, `cache "30 seconds"` still [keeps answers per user](/reference/api#caching-answers-cache).

**Measured** with `node benchmarks/run.mjs --only server` on the machine above (Node 24.21, 2026-12-27, 32 connections, load generator on the same machine), with 5,000 rows in memory and no changes during the run:

| Request | Before | After |
|---|---|---|
| the best 20 rows of a group (`where`, `sortBy`, `take`) | 232 req/s | 46,199 req/s |
| the first 100 rows | 247 req/s | 44,304 req/s |

That is the best case. The first request after each change does the whole work, so an app that changes a store on every request gains nothing from this.

## Server rendering and preloading

A page arrives as ready HTML with its data in it. For each page address the server runs the page's own code for that visitor (starting values, `when loaded`, the view), makes the `get` calls itself, and sends the finished HTML plus the answers it used. The browser then takes over the elements that are already there: it runs `when loaded` once with the sent answers, so no call is made twice, nothing flashes, and what the visitor already typed, the focus and the scroll position stay. There is nothing to write.

* **Calls the server makes.** Only `get` routes that change nothing and call nothing outside the app (no store writes, AI, `client` calls, email, `notify`, sign-in). The browser makes the others, and the page arrives as it looks while it waits for them.
* **Slow data doesn't hold up the page.** When a call takes longer than 0.05 seconds, the page goes out as it looks at that moment, with its scripts. Each answer follows in the same response as soon as it is there, and the browser waits for it instead of asking again. So the page can be seen and used while the rest is on its way. (A proxy that collects responses before passing them on undoes this. The server asks nginx not to, with `x-accel-buffering: no`.)
* **Private data.** The calls run as the visitor who asked for the page, with the same guards, store permissions and `rateLimit` as a call from their browser. Pages are sent with `cache-control: no-store`.
* **Guards.** A page `for signed in else go to "/login"` answers a signed-out visitor with a redirect.
* **When the server can't draw a page** (its `when loaded` goes to another page, it fails, or its own code takes too long), the browser draws it, as before. A page that was already sent while it waited for data finishes in the browser. Answers that take over 10 seconds are asked for again by the browser.
* **Page code also runs on the server**, but never for long. A page that makes more than 50 calls, stays in a `while` loop for 0.1 seconds without a pause or keeps going from page to page is left to the browser. `sleep` doesn't wait there: the page is sent as it looks at that moment. `log` in page code writes only to the visitor's console. A `for` over a very long list is not stopped, so don't let the address (`query`) decide how long a list gets.
* **Dates and numbers** in the visitor's own time zone or language can differ from the server's; the browser corrects them when it takes over.

`serverRender "off"` in the `app` block sends the empty page and lets the browser draw everything.

**Measured** with `node benchmarks/run.mjs` (headless Chrome, 40 ms latency, 10 Mbit/s, median of 7; 100 rows on the data page):

| | Before | After |
|---|---|---|
| Data page: rows on the screen | 486 ms | 124 ms |
| Data page: usable | 486 ms | 384 ms |
| Static page: content on the screen | 436 ms | 106 ms |
| Server: data page | 23,079 req/s (empty page) | 5,457 req/s (drawn, with data) |
| Server: static page | 24,178 req/s (empty page) | 17,687 req/s (drawn) |

The server does more work per page view; in return the browser no longer asks for the data in a second request.

A page with slow data, **measured** the same way (one call of 1 ms, then one of 250 ms, then one of 200 ms, 2026-12-28, median of 5):

| | 0.1.0-beta.12 | 0.1.0-beta.13 |
|---|---|---|
| first content on the screen | 576 ms | 128 ms |
| usable | 636 ms | 185 ms |
| all data there | 488 ms | 463 ms |

## Browser files

`cluub build` makes Cluub's browser files small and lets browsers keep them:

* Comments and indentation are taken out of the runtime, and every text file is compressed with Brotli and gzip once, so the server does no extra work per request.
* The files' address names their content (`/_cluub/v-HASH/...`), so a browser keeps them until a build changes something. A later visit asks for none of them.

**Method:** the sign-in page of the `showcase` template, built with 0.1.0-beta.12 and 0.1.0-beta.13, in headless Chrome on an Apple M3 (2026-12-28), 7 runs, medians. "Phone" is a link of 1.6 Mbit/s with 150 ms of latency and a CPU slowed down 4 times; "laptop" is 10 Mbit/s with 40 ms. A page is usable when its form reacts.

| | 0.1.0-beta.12 | 0.1.0-beta.13 |
|---|---|---|
| first visit, downloaded | 113 KB | 28 KB |
| first visit, usable (phone) | 962 ms | 588 ms |
| first visit, usable (laptop) | 208 ms | 159 ms |
| next visit, requests for files | 10 | 0 |
| next visit, usable (phone) | 512 ms | 178 ms |
| next visit, usable (laptop) | 156 ms | 63 ms |

## Pages without JavaScript

A page with nothing to run is sent as plain HTML and CSS: no scripts and no data. The compiler decides this per page. It applies when the page, the pages it is `inside`, its layout and every component on it have

* no `state`, action, `when loaded` or `when "..." changes`;
* no event (`on click`), input, form or [UI kit](/reference/view-elements) element (`table`, `tabs`, `modal`, ...), and no `hasAiKey()`.

`for`, `if`, links, images and components that only show things are fine. Links to and from such a page are normal page visits. Adding one button with an `on click` brings the scripts back for that page. `cluub dev` always sends them, for hot updates.

Other pages download only the browser's part of the runtime, and the browser is told about all their files at once. **Measured** as above:

| | Before | After |
|---|---|---|
| Static page: JavaScript | 172 KB | 0 KB |
| Static page: requests | 11 | 3 |
| Data page: JavaScript | 172 KB | 94 KB |
| Data page: usable | 384 ms | 181 ms |

## Fixed parts of interactive pages

On a page that does need its script, some parts may still never change: a card with a heading and three paragraphs, a list of features. A build leaves the code of such parts out of the page's file. The browser keeps the elements the server sent and never compares them again.

A part counts when it and everything in it have fixed values: no `{...}`, no state, no event, no link, no input or UI kit element, and no `for`, `if` or component around it. Only boxes (`card`, `box`, `row`, `column`, `grid`) and lists may hold other elements. Small parts stay in the page's file, and so does everything on a page where the fixed parts add up to less than 1,000 characters of code. Their code goes to a second file (`dist/public/_cluub/pages/Home.still.js`), which the browser loads only when the server didn't send the page itself: when the visitor's first page was another one, or with `serverRender "off"`.

**Measured** on a page with a counter and 12 fixed cards, in Chrome with 40 ms latency, 10 Mbit/s and a processor slowed down four times: the page's own script went from 7.8 to 2.0 KB, and the button worked after 221 ms instead of 226 ms. The gain grows with the amount of fixed text; most app screens (the `cluub new` templates, for example) have too little of it to change.

## Lists

The compiler works out which page states each `for` list shows. While none of them is set, the list is not drawn again: typing in a box beside 1,000 rows costs nothing for the rows. When one is set, only the rows with another item are drawn (items fetched again from an api count as other items), unless the rows themselves show the state that changed.

Rows whose items have an `id` (store items do) keep their elements: when items are added, removed or sorted, the elements move with them, with their focus and scroll position.

To get this, set a new list instead of changing the one on the page:

```cluub
page Basket at "/basket"
  state lines = [{id: 1, name: "Tea", count: 1}, {id: 2, name: "Milk", count: 2}]
  action remove(id: number)
    # a new list: only the row that went is touched
    lines = lines.where(l => l.id is not id)
  action more(line: any)
    # a change in place: works too, but every list is drawn again
    line.count = line.count + 1
  view
    for l in lines
      row
        text "{l.count} × {l.name}"
        button "More", on click more(l)
        button "Remove", on click remove(l.id)
```

Changing items in place always works; the compiler sees it and draws every list again. A list is also drawn each time when it is inside another `for`, holds an input, a UI kit element or a component with its own state, or shows `now()`, `query` or the theme.

**Measured** with `node benchmarks/run.mjs --only browser` (1,000 rows, script, style and layout, median of 7):

| Operation | Before | After |
|---|---|---|
| Type in a box beside the rows | 1.0 ms | 0.2 ms |
| Update every 10th row | 2.5 ms | 1.3 ms |
| Swap two rows | 2.3 ms | 1.1 ms |
| Remove a row | 6.5 ms | 1.0 ms |
| Append 1,000 rows | 14.0 ms | 11.6 ms |
| Select a row, replace all, create 1,000, clear | 1.8, 7.2, 11.5, 1.5 ms | 1.7, 6.6, 11.1, 1.4 ms (no real change) |

## The runtime model

Knowing what happens on each request and each click explains these numbers.

### Backend

1. **One process, one event loop.** `cluub start` is a single Node `http` server, unless you start several workers with `cluub start --workers N` (see [Deployment](/guide/deployment#several-processes-workers)).
2. **Dispatch.** For each api request the dispatcher finds the matching route, validates every parameter against its declared type, gets the api's dependencies (created once and reused; file stores are loaded when the server starts), and calls the handler.
3. **Memory and JSON stores hold everything in memory.** What you read from them are **copies**: each record is rebuilt as a new model instance, which re-runs validation, so callers can't change stored data by accident. `where()` and `list()` first pick the matching rows and copy only those, when the condition only compares fields (`x.field is value`, `<`, `has`, `one of`, joined with `and`, `or` and `not`) and `list` sorts by a plain field. Any other condition, and `all()`, copies every record.
4. **File stores rewrite the whole file** on every `add`, `update`, `remove` and `clear`, with synchronous `writeFileSync` + `renameSync`.
5. **Responses are `JSON.stringify`'d.** No compression for api answers and pages. Only routes with `cache "..."` send an ETag (and answer 304). The browser's own files are compressed at build time and [kept between visits](#browser-files); `assets/` are asked about again on each use (`ETag`, `304 Not Modified`).

### Frontend

1. **Page state is a proxy.** Assigning `todos = TodoApi.list()` schedules a re-render on the next microtask. Several assignments in one action produce one render.
2. **After every action**, the runtime renders again, whether the action succeeded or failed (a failure shows a toast).
3. **Rendering rebuilds the page's virtual tree** by calling `view()`, then patches the real DOM: same tag, same place means the element is reused and only changed attributes and text are updated. [Lists are kept](#lists) and only their changed rows are drawn.
4. **Api calls are HTTP requests**, awaited automatically. GET calls started at the same moment (a page whose `when loaded` loads three lists) travel together as one `POST /_cluub/batch` (up to 20 per batch), so they cost one round trip; each still counts toward `rateLimit` and gets the app's `timeout`. A route that streams, redirects or signs someone in is fetched on its own instead (a streaming GET route then runs twice, so prefer `post` for `stream ai` routes). Changes (`post`, `put`, `patch`, `delete`) are never batched, so the common pattern of "change, then reload the list" costs two round trips per click.

## Tips

**Return what the page needs from one call.** Instead of `TodoApi.add(...)` followed by `TodoApi.list()`, have the service return the updated list, as the `ai-chat` template's page does by reloading `history()` once after a reply. That halves the round trips:

```cluub
service TodoService
  uses Todos
  action add(title: text) -> list of Todo
    Todos.add(Todo(title: title))
    return Todos.all()
```

**Page large stores.** Return a slice instead of everything:

<!-- demo from=library -->
```cluub
api TodoApi at "/api/todos"
  uses TodoService
  get page at "/page" with offset: number = 0, size: number = 50
    return TodoService.page(offset, size)
```

**Avoid `all()` in hot paths on large stores.** Use `get(id)` or `find(id)` (a map lookup plus one copy), or `list(where:, sortBy:, take:)` with a condition that only compares fields.

Use `Todos.count()` rather than `Todos.all().count`: `count()` reads the store's size directly, while `all()` copies every record first.

**Keep the file store small, or move hot data to memory.** A store without `saved in` never touches the disk. For data that grows without limit (logs, chat history), clear or archive old records, or move the store to [SQLite, PostgreSQL, MySQL or MongoDB](/reference/store), where `where` and `list` (sorting and paging) run in the database and `index on` keeps them fast.

**Cache the reads that aren't cached for you.** `cache "1 minute"` on a `get` route keeps its answer per user until any store changes, so a dashboard that many people open runs its queries once:

```cluub
api StatsApi at "/api/stats"
  uses StatsService
  get summary at "/" cache "1 minute"
    return StatsService.summary()
```

**Do slow work after answering.** `run Mailer.receipt(order) later` sends the answer first and runs the call in the background, with retries. Move work out of the request into `every "1 hour"` schedules when it doesn't need a visitor at all.

**Use every core.** `cluub start --workers auto` runs one process per CPU core; use a database store (`saved in sqlite` or postgres) so they share data. See [Deployment](/guide/deployment#several-processes-workers).

**Cache AI results.** An AI call takes seconds and costs money. Store the answer and check for it before you ask again.

**Keep the list structure stable.** Put content that appears and disappears (an `if` block) after long lists and inputs, or inside an always-present container. Then the position-based patcher doesn't shift every following element.

**Put a proxy in front.** gzip cuts the runtime JavaScript to about a third (`core.js`: 15,028 → 5,621 bytes in our nginx test, measured before 0.1.0 grew the file to 17 KB), and the proxy can cache static files.

**Run tests by name while you work.** `cluub test "Home page"` runs only tests whose names contain that text. Add `--no-generate` to skip regenerating `tests/generated/`.

## Reproducing the measurements

The scripts are small enough to rewrite:

1. **Compile/test:** read every `.clb` file of a template into `{ path: source }`, call `compile(files, { enforceFolders: true })` in a loop, then `compile({ ...files, ...generateTests(result.decls) })` and `runTests({ serverCode, clientCode })`.
2. **Server:** `cluub build`, spawn `cluub start --port 4390`, keep reading its stdout (otherwise the request log fills the pipe and stalls the server), then run N async loops of `fetch` and sort the latencies.

Always report the machine, the Node version and the concurrency with any number.

## See also

* [Deployment](/guide/deployment)
* [Models & data](/guide/data)
* [Pages & components](/guide/frontend)
* [Store reference](/reference/store)
* [Testing strategy](/guide/testing-strategy)
