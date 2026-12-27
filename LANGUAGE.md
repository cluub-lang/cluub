# Cluub Language Reference (v0.1)

Cluub is one language for frontend, backend and AI. Code reads like plain English,
blocks are defined by **2-space indentation**, and every project has the **same
structure**, enforced by the compiler. This file is the complete reference; it is
also what `cluub make` gives the AI so generated code follows the same rules.

## 1. Project layout (enforced, error E301)

| Folder | Holds | Layer |
|---|---|---|
| `app.clb` | the single `app` declaration | config |
| `models/` | `model` | data shapes + validation |
| `data/` | `store` | data layer |
| `network/` | `client` | network layer (outside APIs) |
| `services/` | `service` | business logic, AI |
| `api/` | `api` | HTTP endpoints |
| `ui/pages/`, `ui/components/`, `ui/layouts/` | `page`, `component`, `layout` | UI layer |
| `tests/` | `test` (generated tests go to `tests/generated/`) | tests |

## 2. Layer rules (enforced, error E201)

```
page ──uses──▶ api ──uses──▶ service ──uses──▶ store | client | service
component / layout: no dependencies (they receive data with `takes`)
```
* Every dependency is declared with `uses X` (Dependency Inversion). Using one without `uses` is error E106.
* `ask ai` and `env.X` are only allowed in services/apis/clients, never in the UI (E204, E205).
* Services may not depend on each other in a circle (E202).
* A view only shows data: calling an api or an action inside a view expression is E117. Load data into `state` in `when loaded` or an action.
* The server draws each page's first view with the data its `get` calls return, then the browser takes over (`serverRender "off"` in `app` turns it off). Keep `when loaded` to loading data: it also runs on the server.

## 3. Naming (enforced)
Declarations are `PascalCase` (E102). Fields, actions, state, params and values are `camelCase` (E103).

## 4. Lexical rules
* Comments start with `#`.
* Text uses double quotes: `"Hello {name}"`. `{expr}` interpolates. `"""triple quotes"""` span lines (great for prompts). Escape braces as `\{`.
* Numbers: `42`, `3.5`, `1_000`. Booleans: `true`/`false` (or `yes`/`no`). Missing value: `nothing`.
* Lists `[1, 2]`, objects `{name: "Ada", age: 36}`. A trailing comma is allowed: `[1, 2, 3,]`.
* Symbols `==`, `!=`, `&&`, `||`, `!` are errors (E006); use words. `cluub fix` rewrites them, and `cluub fmt` formats a file in the one canonical style.

## 5. Declarations

### app
```
app ShopApp
  about "What the app is"
  port 3000
  ai "claude"              # claude | openai | gemini | ollama, or "claude:claude-sonnet-5-5"
  aiKeys "server"          # whose keys pay: "server" (.env), "user" (each end user's own key) or "either"
  rateLimit "100 per minute"   # api requests per visitor (429 + Retry-After); CLUUB_TRUST_PROXY=1 behind a proxy
  loginLimit "5 per minute"    # sign-in routes per visitor (default 10 per minute)
  timeout "30 seconds"         # an api request that takes longer answers 503
  cors "https://admin.example.com"  # other sites that may call the api
  files "private"              # uploaded files open only through fresh addresses the server hands out
  aiFast "claude:claude-haiku-5-5"  # simple questions (as one of / bool / number, using "fast") go here
  aiCache "1 hour"             # answer the same AI question from memory
  aiLimit "20 per hour"        # AI calls per signed-in user (else per visitor)
  aiBudget "2000 per day"      # AI calls for the whole app (end users' own keys don't count)
```

### model
```
model Customer
  about "A person who buys things"
  name: text, required, min 2, max 80
  email: email, required "We need an email to send receipts"
  age: number = 0, min 0
  tier: text = "free", one of ["free", "pro"]
  tags: list of text = []
  notes: text?               # ? = optional
```
Types: `text number bool email url date id any list of T`, a model name, or `T?`.
The compiler infers types and checks fields (`order.totl` is E109), `-> T` returns (E134), state, property and argument types (E135) and operators (E136). A value that may be `nothing` (`T?`, `find(...)`, `.first`, `user`) must be checked before use (`if x is not nothing`, `require x is not nothing, "..."`) or you get warning W111. `any` is never reported.
Rules: `required`, `min N`, `max N`, `one of [...]`, each with an optional custom message.
Every model also has an optional `id`. Create one with named values: `Customer(name: "Ada", email: "a@b.co")`.
Invalid values fail with precise messages ("name must be at least 2 characters").

### store (data layer)
```
store Customers holds Customer                          # in memory
store Orders holds Order saved in "storage/orders.json" # persisted (JSON file)
store Notes holds Note saved in sqlite "storage/app.db"   # persisted (SQLite, Node 22.13+)
store Users holds User saved in postgres env.DATABASE_URL  # PostgreSQL (postgres://user:pw@host/db?sslmode=require); E401 if the password is in code
store Logs holds Log saved in mysql env.MYSQL_URL          # MySQL 8 (mysql://user:pw@host:3306/db); also `saved in mongo env.MONGO_URL` (mongodb://...; no transactions)
upload photo, label "Photo", accept "image/*"   # page view: photo becomes {id, name, type, size, url}; field type `file`
send email to account.email, subject "Welcome", text "Hi {account.name}"   # services; RESEND_API_KEY / POSTMARK_TOKEN / SMTP_URL + EMAIL_FROM
let token = makeToken("reset", account.id, 30, account.passwordHash)        # signed link token; checkToken(token, "reset", bind) gives the id or nothing
let link = "{appUrl}/reset/{token}"                                            # appUrl: CLUUB_URL (required in production) or the request's address; tests read sentEmails
# in a service action: every store change in the block happens, or none (E201 outside services/tests)
transaction
  Accounts.update(from, {balance: a.balance - amount})
  Accounts.update(to, {balance: b.balance + amount})
store Accounts holds Account saved in sqlite "storage/app.db"
  index on plan                # where(a => a.plan is "pro") runs in SQLite/PostgreSQL; index makes it fast
  seed                         # added when the store is empty (on start and in every test); E127 if not the stored model
    Account(email: "admin@example.com", role: "admin")
  unique on email              # a second account with the same email fails (409)
store Orders holds Order saved in sqlite "storage/app.db"
  allow read when item.ownerId is user.id or user.role is "admin"   # others' items are left out; get/find: not found
  allow add when user is not nothing                                 # once a store has `allow`, the rest is refused (403)
  allow update, remove when item.ownerId is user.id                  # update: checked before and after the change; E131 bad op / user field
store Orders holds Order saved in "storage/orders.json"
  upgrade 1                    # runs once on saved rows when the model changed; add new numbers, never edit old ones
    rename state to status
    fill priority with "normal"
    change total with t => number(t)
    remove legacy
```
Methods: `all()`, `find(id)` (nothing if missing), `get(id)` (fails 404 if missing), `add(item)`,
`update(id, changes)`, `remove(id)`, `where(x => condition)`, `list(where:, sortBy:, descending:, skip:, take:)` (all named and optional; sorts and pages in SQL when it can), `count()`, `clear()`.

### client (network layer)
```
client Weather at "https://api.open-meteo.com/v1"
  header "User-Agent" "my-app"
  get forecast at "/forecast" with latitude: number, longitude: number

client Text                                   # npm packages: only in a client (E201 elsewhere)
  import slugify from npm "slugify"
  import lodash from npm "lodash-es"
  extern slugify(value: text, options: any?) -> text
  extern kebabCase(value: text) -> text from lodash
```
`cluub build` emits real ES imports in `dist/npm.mjs`; install packages with `npm install`.

### service (business logic)
```
service OrderService
  about "Placing and tracking orders"
  uses Orders, Customers

  action place(customerId: text, total: number) -> Order
    about "Place a new order"
    require total > 0, "Total must be positive"
    let customer = Customers.get(customerId)
    return Orders.add(Order(customerId: customer.id, total: total))
```
Background jobs and schedules (server only; one process runs the schedules):
```
run Mailer.receipt(order) later      # returns at once; runs after the answer is sent, same user, 3 retries
every "1 hour" run cleanup           # a service member: an action of this service, no values needed
every "day at 06:00"                 # UTC; also "15 minutes", "2 days", "monday at 09:30"
  Reports.sendDigest()
```

### api (backend endpoints)
```
api OrderApi at "/api/orders"
  uses OrderService
  get list at "/"
    return OrderService.all()
  get one at "/{id}" cache "30 seconds"   # {id} becomes a text parameter; cache: answer kept per user until a store changes (read-only answers are kept without it)
    return OrderService.get(id)
  post place at "/" with customerId: text, total: number
    return OrderService.place(customerId, total)
  delete remove at "/{id}"
    OrderService.remove(id)
```
Parameters come from the path, the query string (get/delete) or the JSON body (post/put/patch),
are type-checked automatically, and missing or invalid values return 400 with a clear message.

### Sign-in and roles
```
let ok = checkPassword(password, account.passwordHash)   # hashPassword(p) to store one
sign in account                  # session cookie (signed with CLUUB_SECRET); `sign out` ends it
user.id, user.role               # the signed-in user or nothing (services and apis only, E205 in the UI)
api AdminApi at "/api/admin" for role "admin"      # 401 without a session, 403 with another role
  get mine at "/mine" for signed in
api AuthApi at "/api/auth"
  oauth google at "/google" then go to "/account"  # also github, microsoft (MICROSOFT_TENANT), okta (OKTA_ISSUER); /callback finishes
  oauth saml at "/saml"           # SAML 2.0 SSO (SAML_IDP_SSO_URL, SAML_IDP_CERT); POST /callback, GET /metadata; profile.attributes
    AuthService.withGoogle(profile.id, profile.email, profile.name)   # profile: provider, id, email (verified), name, picture
# tests: sign in with google as {id: "g-1", email: "ada@example.com"}
# tests: fake Weather.today returns {temp: 21}   (or: fails "Service down"; a quick function gets the arguments)
page Admin at "/admin" for role "admin"            # browser check only; also guard the api (E123 unless the role is fixed text)
page Account at "/account" for signed in else go to "/login"
```

### UI kit (view elements)
```
table orders, columns ["item", "total"], pageSize 10, search, label "Orders"   # sort by clicking a heading
chart totals, type "line", label "Sales"          # numbers or {label, value}; bar (default), hbar, line, area, pie, donut
chart months, series ["sales", "costs"]           # several numbers per item, one bar or line each, with a legend
date due, min "2026-01-01"                         # bound to a state
autocomplete city, options cities                  # suggestions while typing (any text allowed)
combobox city, options cities                      # its own list; the state is always one of the options
field item, label "Item"                           # shows the api's validation error for `item`
fields draft, type Signup                          # a whole form: one input per model field (state draft = {})
modal editing, label "New order"                   # shown while `editing` is yes; drawer works the same
  field item, label "Item"
tabs
  tab "Chart"
    chart totals
menu "Actions"
  button "New order", on click edit
```

### theme (ui/themes)
```
theme Brand
  primary "#7c3aed"          # tokens: background surface text muted border controlBorder primary primaryText danger success radius gap font mode
  radius "14px"
# app: theme "Brand" (default); in a page action: use theme "Night"; read currentTheme
# utility classes for `class`: p-0..4 m-0..4 text-center text-muted bold small w-full max-w-md center flex wrap grow rounded shadow hide-small
```

### pages inside pages, query strings
```
page Settings at "/settings"              # its view has a `slot` for the inner page
page Billing at "/settings/billing" inside Settings   # inner pages can have pages inside them too
  state tab = query.tab or "overview"     # query: the address's ?tab=... (pages only)
```

### component state and slots
```
component Panel
  takes title: text
  state open = false                # one copy per place on the page
  action toggle()
    open = not open
  view
    button title, on click toggle
    if open
      slot                          # the caller's indented lines go here
    slot actions                    # a named place; the caller fills it with `slot actions` + indented lines
# use: Panel title: "Shipping"
#        text "We ship in two days"
```

A component can have its own styles; they apply only to its elements (E130 if the CSS can't be read):
```
component Price
  takes amount: number
  css """
    .amount { font-weight: 700 }
    """
  view
    text "{amount}", class "amount"
```

### page (UI)
```
# live updates: `when "Orders" changes` runs when that store changes or a service runs `notify "Orders"`
page Orders at "/orders"
  about "Lists orders"
  title "Orders"
  layout Main
  uses OrderApi
  state orders = []
  state total = 0

  when loaded
    orders = OrderApi.list()

  action place()
    OrderApi.place(customerId: "1", total: total)
    orders = OrderApi.list()

  view
    heading "Orders"
    row
      input total, type "number", placeholder "Total"
      button "Place order", on click place, style primary, disabled total is 0
    for order in orders
      OrderCard order: order
    if orders is empty
      text "No orders yet."
```
Calls to apis are awaited automatically. Errors from the server appear as a message toast automatically.
Path params (`at "/orders/{id}"`) are available by name (`id`). `go to "/path"` navigates.

### component and layout
```
component OrderCard
  takes order: Order, onCancel: action
  view
    card
      text "Order {order.id}: {order.total}"
      button "Cancel", on click onCancel(order.id), style danger

layout Main
  view
    header
      link "Home" to "/"
    slot                     # the page goes here
    footer
      text "© 2026"
```
Components have no dependencies (only their own `state`); pages own data (smart page / simple component pattern).

### View elements
Content: `heading`, `subheading`, `text`, `label`, `badge`, `item`, `button`, `link ... to`, `image`,
`input`, `checkbox`, `select ..., options [...]`. Containers: `row`, `column`, `card`, `box`, `grid`, `list`,
`header`, `footer`, `nav`, `section`, `form`. Others: `divider`, `spinner`, `slot`, `aikey` (built-in form where an end user adds or forgets their own AI key).
Control: `for x in list`, `if cond` / `else`. Components: `Name prop: value, other: value`.
Properties (after a comma): `on click|change|enter|submit|input action`, `placeholder "..."`, `type "number"`,
`disabled cond`, `style primary|danger|ghost|muted`, `class "..."`, `alt "..."`, `multiline`, `options [...]`.
Event blocks: an indented `on click` line followed by statements.

### test
```
test "placing an order"
  let order = OrderService.place("1", 20)
  expect order.total is 20
  expect OrderService.place("1", 0) fails with "Total must be positive"

test "the orders page works"
  render Orders
  type "20" into "Total"
  click "Place order"
  expect screen has "Order"

test "the api validates input"
  let response = request post "/api/orders" with {total: "abc"}
  expect response.status is 400
```
Every test gets fresh in-memory stores, a fake AI and no network.
Jobs from `run ... later` wait until the test says `wait for jobs` (they run then, retries straight away);
`run schedule Reports` (or `run schedule Reports.cleanup`) runs a service's `every` schedules once.
`cluub test` also **generates** tests for every model rule, `require`, api route, page and button.

## 6. Statements
`let x = value`, `x = value`, `return value`, `require cond, "message"` (fails with 400),
`fail "message"` or `fail "message" status 404`, `if / else if / else`, `for x in list`,
`while cond`, `try` … `catch problem` (problem.message, problem.status), `log value`, `go to "/path"`,
`run Service.action(args) later` (a background job, services and apis).

## 7. Expressions
* Comparison: `is`, `is not`, `<`, `>`, `<=`, `>=`, `is greater than`, `is less than`, `is at least`,
  `is at most`, `is more than`, `is fewer than`, `is empty`, `is not empty`, `is one of [...]`, `has` (text/list contains), `equals`.
* Logic: `and`, `or`, `not`. Math: `+ - * / %` or `plus minus times divided by`.
* Lists/text: `.count`, `.first`, `.last`, `.where(x => ...)`, `.map(x => ...)`, `.sortBy(x => ...)`,
  `.contains(x)`, `.add(x)`, `.upper()`, `.lower()`, `.trim()`.
  A quick function `x => ...` can't call anything that waits for an answer (stores, services, apis, actions,
  `ask ai`, `hashPassword`, `checkPassword`, `sleep`, `makeToken`, `checkToken`): E108, use a `for` loop.
* Built-ins: `now()`, `today()`, `round(x, digits)`, `text(x)`, `number(x)`, `uuid()`, `json(x)`, `random(a, b)`, `sleep(ms)`, `hasAiKey()` (UI: has the end user saved their own AI key), `env.NAME` (backend only). In tests: `screen`.

## 8. AI
```
let summary = ask ai "Summarize: {text}"
let contact = ask ai "Extract the contact from: {email}" -> Contact     # typed: validated, retried up to 2 times (E118 if not a model)
let people = ask ai "Every contact in: {email}" -> list of Contact
let n = ask ai "How many? {text}" as number                             # plain JSON value
let kind = ask ai "Bug or feature? {report}" as one of ["bug", "feature"]
let fr = ask ai "Translate to French: {t}" using "openai" with system "You are a translator"
return stream ai "Answer: {q}"                 # streamed text from a service/api; a page uses: stream ChatApi.reply(q) into answer
return stream ai "Answer: {q}" then saveTurn(q)   # after the last piece: saveTurn(q, fullReply) (E108 if it takes other parameters)
let reply = ask ai "Help: {message}" with tools OrderService.find, OrderService.cancel   # AI may call these (E122 if not service actions)
```
Providers: Claude (`ANTHROPIC_API_KEY`), OpenAI (`OPENAI_API_KEY`), Gemini (`GEMINI_API_KEY`), Ollama (local, no key).
Cluub is bring-your-own-key: it never ships or proxies a key. Developers add keys with `cluub ai set <provider>` (stored in `.env`); hard-coded keys are a compile error (E401). With `aiKeys "user"` each end user's key stays in their browser and is sent only with their requests.

## 9. Spoken (voice / dictation) friendly
Everything is words: "if total is greater than 100", "let price equal…" is written `let price = …`,
"divided by", "plus", "is not empty". Dictated code works with tools like Wispr Flow.
