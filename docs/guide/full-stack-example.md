# Full-stack example: a repair café

This page builds one complete app, end to end: **Repair Café**, for a neighbourhood repair café. Visitors register, bring in broken things (a desk lamp that flickers, a jacket with a broken zip) and follow how their repair is going. Volunteer fixers see the queue, take repairs to their bench, close them as fixed or not, and look at the numbers. An AI takes a first look at every repair and suggests a category, a difficulty and a first step; without an AI key, a keyword guess takes its place.

The example uses most of what a real app needs: models with rules, stores with `unique on` and permissions, services with business rules, an AI call with a typed answer and a fallback, sign-in with roles and guarded routes, pages with a layout, a component with state, UI kit elements, live updates, and tests. Every line below is the real project: the same files are in [docs/examples/repair-cafe](https://github.com/cluub-lang/cluub/tree/main/docs/examples/repair-cafe), and `npm test` in the Cluub repository builds this page's code as one project and runs its tests.

If you are new to Cluub, start with the [10-minute tour](/guide/tour) or the [tutorial](/tutorial/); this page assumes you know what a model, a service, an api and a page are.

## Run it

```bash
git clone https://github.com/cluub-lang/cluub.git
cd cluub/docs/examples/repair-cafe
npm install          # installs the cluub command for this project
npx cluub dev        # http://localhost:3000
```

Open the app, choose **Register**, and you are the café's first fixer (see the account service below). Register a second account in another browser to be a visitor. No AI key is needed; add one with `cluub ai set claude` to get real AI triage ([developer keys](/guide/ai-keys#developer-keys-cluub-ai)).

## The folder layout

```text
repair-cafe/
  app.clb                        the app: name, port, AI provider, limits
  models/
    account.clb                  Account and Profile
    repair.clb                   Repair and Triage (the AI's answer)
  data/
    accounts.clb                 store Accounts: unique emails
    repairs.clb                  store Repairs: who may read and change what
  services/
    account-service.clb          register, sign in, roles
    repair-service.clb           what visitors do, and the AI triage
    fixer-service.clb            what fixers do
  api/
    account-api.clb              /api/account: register, login, logout, me
    repair-api.clb               /api/repairs: signed-in visitors
    fixer-api.clb                /api/fixers: fixers only
  ui/
    layouts/main.clb             header and footer
    components/repair-card.clb   one repair, with details that open
    pages/sign-in.clb            /login
    pages/my-repairs.clb         /        (signed in)
    pages/queue.clb              /queue   (fixers)
  tests/
    accounts.test.clb            sign-in and roles
    repairs.test.clb             business rules, permissions, the api
    pages.test.clb               pages, through the screen
  package.json  .env.example  .gitignore
```

This is the layout `cluub new` creates, and the compiler enforces it ([E301](/reference/errors#e301)): models in `models/`, stores in `data/`, and so on. The layers only call downwards: a page calls an api, an api calls a service, a service uses stores and the AI ([Project structure & layers](/guide/structure)).

## The app

### `app.clb`

The app's name and settings. `ai "claude"` picks the AI provider. `aiLimit` caps AI calls per signed-in user, so one person can't spend the café's AI budget, and `loginLimit` slows down password guessing on the sign-in routes ([app reference](/reference/app)).

```cluub
app RepairCafe
  about "A neighbourhood repair café: people bring broken things, volunteer fixers mend them"
  port 3000
  ai "claude"
  aiLimit "20 per hour"
  loginLimit "5 per minute"
```

## Models

### `models/account.clb`

An `Account` is a person: a visitor or a fixer. The password is never stored, only its hash. `Profile` is what pages get back when they ask who is signed in: the same person without the hash. Returning a separate model makes it impossible to send the hash to a browser by accident.

```cluub
model Account
  about "Someone who uses the café: a visitor or a volunteer fixer"
  email: email, required
  name: text, required "Tell us your name", min 2, max 60
  passwordHash: text
  role: text = "visitor", one of ["visitor", "fixer"]

model Profile
  about "What pages may know about the signed-in person: never the password hash"
  name: text
  email: email
  role: text
```

### `models/repair.clb`

A `Repair` is one broken thing. Its rules (`required`, `min`, `max`, `one of`) are checked everywhere a repair is created or changed, so the api, the services and the tests all get the same messages, for example *"item must be at least 3 characters"*. `ownerId` and `fixerId` tie a repair to people; the store's permissions read them.

`Triage` is the shape of the AI's answer. Because the AI must answer with a valid `Triage`, its `category` can only be one of five values and `firstStep` can't be longer than 200 characters ([typed answers](/reference/ask-ai)).

```cluub
model Repair
  about "One broken thing someone brought in"
  item: text, required "Say what is broken", min 3, max 80
  problem: text, required "Describe the problem", min 10, max 500
  ownerId: text
  ownerName: text
  status: text = "waiting", one of ["waiting", "fixing", "fixed", "unfixable"]
  fixerId: text = ""
  fixerName: text = ""
  category: text = "other", one of ["electronics", "textiles", "furniture", "bikes", "other"]
  difficulty: text = "unknown", one of ["easy", "medium", "hard", "unknown"]
  firstStep: text = ""
  outcome: text = ""

model Triage
  about "The AI's first look at a repair"
  category: text, one of ["electronics", "textiles", "furniture", "bikes", "other"]
  difficulty: text, one of ["easy", "medium", "hard"]
  firstStep: text, required, max 200
```

## Stores

### `data/accounts.clb`

Accounts are saved in a JSON file, which is enough for a small café; change one line to use SQLite or PostgreSQL ([Models & data](/guide/data)). `unique on email` refuses a second account with the same email, with a 409 and the message *"Account with this email already exists"*. There are no permissions here: signing in has to look up accounts before anyone is signed in, and only the account service touches this store.

```cluub
store Accounts holds Account saved in "storage/accounts.json"
  about "Everyone who registered, with their password hash"
  unique on email
```

### `data/repairs.clb`

The `allow` lines are the café's privacy rules, checked by the server on every store call, whichever api or service makes it ([store permissions](/reference/store#permissions)):

* `read`: you see your own repairs; fixers see all of them. For anyone else, `all()` and `where()` leave the repair out and `get()` answers "not found".
* `add`: you can only add repairs in your own name.
* `update`: only fixers change repairs (claiming and closing them).
* `remove`: you can withdraw your own repair, and only while it is still waiting.

Once a store has an `allow` line, everything that isn't allowed is refused, so these four lines are the whole policy.

```cluub
store Repairs holds Repair saved in "storage/repairs.json"
  about "Every repair: waiting, on a fixer's bench, or done"
  allow read when item.ownerId is user.id or user.role is "fixer"
  allow add when item.ownerId is user.id
  allow update when user.role is "fixer"
  allow remove when item.ownerId is user.id and item.status is "waiting"
```

## Services

Services hold the business rules. `require` stops with a 400 and a message when a rule isn't met; `fail "..." status 403` picks another status ([service reference](/reference/service)).

### `services/account-service.clb`

* `register` checks the password length, hashes the password, saves the account and signs it in. The **first** account becomes a fixer, so a new café has someone who can run the queue; everyone after is a visitor.
* `login` gives the same message for an unknown email and a wrong password, so nobody can find out which emails have accounts.
* `me` returns a `Profile`, never the `Account`.
* `promote` turns a visitor into a fixer. The role is read when a person signs in, so they get it at their next sign-in ([Sign-in and roles](/guide/auth)).

```cluub
service AccountService
  about "Registering, signing in, and who may fix things"
  uses Accounts

  action register(email: email, name: text, password: text) -> text
    about "Create an account and sign it in; the very first account runs the café as a fixer"
    require password.count >= 10, "Use at least 10 characters for the password"
    let role = "visitor"
    if Accounts.count() is 0
      role = "fixer"
    let account = Accounts.add(Account(email: email, name: name, passwordHash: hashPassword(password), role: role))
    sign in account
    return account.name

  action login(email: email, password: text) -> text
    about "Sign in with email and password"
    let found = Accounts.where(a => a.email is email).first
    require found is not nothing and checkPassword(password, found.passwordHash), "Wrong email or password"
    sign in found
    return found.name

  action me() -> Profile
    about "Who is signed in, without the password hash"
    require user is not nothing, "Please sign in"
    let account = Accounts.get(user.id)
    return Profile(name: account.name, email: account.email, role: account.role)

  action promote(email: email) -> Profile
    about "Make another account a fixer; they get the role at their next sign-in"
    let account = Accounts.where(a => a.email is email).first
    require account is not nothing, "Nobody has registered with that email yet"
    let changed = Accounts.update(account.id, {role: "fixer"})
    return Profile(name: changed.name, email: changed.email, role: changed.role)
```

### `services/repair-service.clb`

What visitors do. `submit` holds the café's rules: you must be signed in, and you can have at most two repairs waiting or on a bench at once. It creates a `Repair` once before the AI call, so a too-short item fails at once, before any AI call is paid for.

`triage` asks the AI. `-> Triage` makes the answer typed: Cluub asks for JSON in that shape, checks it against the model's rules and asks again (up to 2 more times) when it doesn't fit. If the AI can't be reached, has no key, or keeps answering badly, `ask ai` fails, and the `catch` logs why and falls back to `guess`, a plain keyword match. So the app works without any AI key, and the queue keeps moving when the AI provider is down ([AI errors](/reference/ask-ai#ai-errors)).

`withdraw` checks the status itself to give a friendly message; the store's `remove` rule would refuse anyway.

```cluub
service RepairService
  about "What visitors do: bring things in, follow them, take them back"
  uses Repairs, Accounts

  action submit(item: text, problem: text) -> Repair
    about "Bring in a broken thing; the AI takes a first look"
    require user is not nothing, "Please sign in"
    let open = Repairs.where(r => r.ownerId is user.id and r.status is one of ["waiting", "fixing"])
    require open.count < 2, "You already have 2 repairs in the queue. Wait until one is done."
    let owner = Accounts.get(user.id)
    # Check the model rules before paying for an AI call.
    Repair(item: item, problem: problem, ownerId: user.id, ownerName: owner.name)
    let firstLook = triage(item, problem)
    return Repairs.add(Repair(item: item, problem: problem, ownerId: user.id, ownerName: owner.name, category: firstLook.category, difficulty: firstLook.difficulty, firstStep: firstLook.firstStep))

  action triage(item: text, problem: text) -> Triage
    about "Ask the AI for a category, a difficulty and a first step; without an AI key, guess"
    try
      return ask ai """
        A volunteer at a repair café will look at this.
        Item: {item}
        Problem: {problem}
        Give its category, how hard the repair looks, and the first thing to check.
        """ -> Triage
    catch failure
      log "AI triage unavailable, guessing instead: {failure.message}"
      return guess(item, problem)

  action guess(item: text, problem: text) -> Triage
    about "A keyword guess, used when no AI is available"
    let words = "{item} {problem}".lower()
    let category = "other"
    if words has "bike" or words has "tyre" or words has "chain"
      category = "bikes"
    else if words has "lamp" or words has "radio" or words has "toaster" or words has "cable"
      category = "electronics"
    else if words has "chair" or words has "table" or words has "drawer"
      category = "furniture"
    else if words has "shirt" or words has "jacket" or words has "zip" or words has "seam"
      category = "textiles"
    return Triage(category: category, difficulty: "medium", firstStep: "Ask a fixer to take a look")

  action mine() -> list of Repair
    about "The signed-in person's own repairs"
    require user is not nothing, "Please sign in"
    return Repairs.where(r => r.ownerId is user.id)

  action withdraw(id: text)
    about "Take back a repair that nobody has started on"
    let repair = Repairs.get(id)
    require repair.status is "waiting", "A fixer is already working on this"
    Repairs.remove(id)
```

### `services/fixer-service.clb`

What fixers do. `claim` takes a waiting repair to your bench; a second fixer trying to claim the same repair gets *"Someone is already working on this"*. `finish` only lets the fixer who claimed a repair close it (403 for anyone else) and asks for a note on what was done. `stats` counts repairs per category for the chart.

These actions don't check the role themselves: the api in front of them is for fixers only, and the store's `update` rule refuses anyone else. A service is split in two when it grows past ten actions ([W103](/reference/errors#w103)); here the split follows the two kinds of users.

```cluub
service FixerService
  about "What volunteer fixers do with the queue"
  uses Repairs, Accounts

  action queue() -> list of Repair
    about "Everything waiting for a fixer"
    return Repairs.where(r => r.status is "waiting")

  action bench() -> list of Repair
    about "The repairs the signed-in fixer is working on"
    require user is not nothing, "Please sign in"
    return Repairs.where(r => r.fixerId is user.id and r.status is "fixing")

  action everything() -> list of Repair
    about "Every repair the signed-in person may see"
    return Repairs.all()

  action claim(id: text) -> Repair
    about "Take a waiting repair to your bench"
    require user is not nothing, "Please sign in"
    let repair = Repairs.get(id)
    require repair.status is "waiting", "Someone is already working on this"
    let fixer = Accounts.get(user.id)
    return Repairs.update(id, {status: "fixing", fixerId: user.id, fixerName: fixer.name})

  action finish(id: text, fixed: bool, outcome: text) -> Repair
    about "Close a repair on your bench, fixed or not"
    require user is not nothing, "Please sign in"
    let repair = Repairs.get(id)
    require repair.status is "fixing", "This repair is not on anyone's bench"
    if repair.fixerId is not user.id
      fail "Only the fixer who claimed this repair can close it" status 403
    require outcome is not empty, "Say what you did, so the owner knows"
    let status = "unfixable"
    if fixed
      status = "fixed"
    return Repairs.update(id, {status: status, outcome: outcome})

  action stats() -> list of any
    about "How many repairs of each category, for the chart"
    let all = Repairs.all()
    return ["electronics", "textiles", "furniture", "bikes", "other"].map(c => {label: c, value: all.where(r => r.category is c).count})
```

## Apis

An api turns service actions into HTTP routes. Parameters are read from the path, query string or JSON body and checked against their types before the body runs; a missing or invalid value is a 400 that names the field ([api reference](/reference/api)).

### `api/account-api.clb`

Register, sign in, sign out and "who am I". `sign in` (in the service) sets a signed, `HttpOnly` session cookie; `sign out` ends it. `me` is `for signed in`: without a session it answers 401.

```cluub
api AccountApi at "/api/account"
  about "Register, sign in, sign out, and who is signed in"
  uses AccountService

  post register at "/register" with email: email, name: text, password: text
    return AccountService.register(email, name, password)

  post login at "/login" with email: email, password: text
    return AccountService.login(email, password)

  post logout at "/logout"
    sign out

  get me at "/me" for signed in
    return AccountService.me()
```

### `api/repair-api.clb`

`for signed in` on the api guards every route at once. `{id}` in a path becomes a parameter.

```cluub
api RepairApi at "/api/repairs" for signed in
  about "What visitors do with their own repairs"
  uses RepairService

  get mine at "/mine"
    return RepairService.mine()

  post submit at "/" with item: text, problem: text
    return RepairService.submit(item, problem)

  delete withdraw at "/{id}"
    RepairService.withdraw(id)
```

### `api/fixer-api.clb`

`for role "fixer"`: 401 without a session, 403 for a visitor. The guard decides who may call a route at all; the store's permissions still decide which repairs each call may see and change. Keep both.

```cluub
api FixerApi at "/api/fixers" for role "fixer"
  about "The fixers' queue, bench and numbers"
  uses FixerService, AccountService

  get queue at "/queue"
    return FixerService.queue()

  get bench at "/bench"
    return FixerService.bench()

  get everything at "/all"
    return FixerService.everything()

  get stats at "/stats"
    return FixerService.stats()

  put claim at "/{id}/claim"
    return FixerService.claim(id)

  put finish at "/{id}/finish" with fixed: bool, outcome: text
    return FixerService.finish(id, fixed, outcome)

  post promote at "/promote" with email: email
    return AccountService.promote(email)
```

## The user interface

Pages own the data: they call apis and keep the results in `state`. Components and layouts have no dependencies and get what they show through `takes` ([Pages & components](/guide/frontend)).

### `ui/layouts/main.clb`

The header and footer around every page. `slot` is where the page goes.

```cluub
layout Main
  about "The header and footer around every page"
  view
    header
      nav
        link "Repair café" to "/"
    slot
    footer
      text "Mended things last longer than new ones.", class "small text-muted"
```

### `ui/components/repair-card.clb`

One repair as a card. `state open` belongs to each card on the page, so opening the details of one repair leaves the others closed. `slot actions` is a named place the page fills with its own buttons: **Withdraw** on the visitor's page, **Claim** and **Close** on the fixer's.

```cluub
component RepairCard
  about "One repair: what it is, where it stands, and details that open on request"
  takes repair: Repair
  state open = false
  action toggle()
    open = not open
  view
    card
      row
        text repair.item, class "bold grow"
        badge repair.status
        button "Details", on click toggle, style ghost
      if open
        text repair.problem
        text "Looks like {repair.category} ({repair.difficulty}). First step: {repair.firstStep}", class "text-muted"
        if repair.fixerName is not empty
          text "On the bench of {repair.fixerName}"
        if repair.outcome is not empty
          text "Outcome: {repair.outcome}"
      slot actions
```

### `ui/pages/sign-in.clb`

Sign in or register. `field` is a labelled input; when the api rejects a value, the message appears under the field with the same name (an invalid `email`, for example). Errors from `require`, such as a wrong password, appear as a message at the top of the page without any code.

```cluub
page SignIn at "/login"
  about "Sign in, or register to bring something in"
  title "Sign in"
  layout Main
  uses AccountApi
  state email = ""
  state name = ""
  state password = ""

  action signIn()
    about "Sign in and open my repairs"
    AccountApi.login(email, password)
    go to "/"

  action register()
    about "Create an account and open my repairs"
    AccountApi.register(email, name, password)
    go to "/"

  view
    heading "Welcome to the repair café"
    field email, label "Email", type "email", placeholder "you@example.com"
    field password, label "Password", type "password", placeholder "At least 10 characters"
    button "Sign in", on click signIn, style primary
    subheading "New here?"
    field name, label "Your name", placeholder "Your name"
    button "Register", on click register
```

### `ui/pages/my-repairs.clb`

The visitor's page. `for signed in else go to "/login"` sends visitors who aren't signed in to the sign-in page.

* `when loaded` fetches who is signed in and their repairs.
* `when "Repairs" changes` is a **live update**: whenever the `Repairs` store changes (a fixer claims your lamp, you add a jacket in another tab), the server tells the page, and the page reloads its repairs through the api, which applies the permissions again. That is why `submit` and `withdraw` don't reload the list themselves ([live updates](/reference/page#live-updates)).
* `modal adding` shows the form as a dialog while `adding` is yes.

```cluub
page MyRepairs at "/" for signed in else go to "/login"
  about "What I brought in and how it is going"
  title "My repairs"
  layout Main
  uses RepairApi, AccountApi
  state me = {name: "", role: ""}
  state repairs = []
  state adding = false
  state draft = {item: "", problem: ""}

  when loaded
    me = AccountApi.me()
    repairs = RepairApi.mine()

  when "Repairs" changes
    repairs = RepairApi.mine()

  action open()
    about "Open the form"
    adding = true

  action submit()
    about "Put the item in the queue"
    RepairApi.submit(draft.item, draft.problem)
    adding = false
    draft = {item: "", problem: ""}

  action withdraw(id: text)
    about "Take an item back before anyone starts"
    RepairApi.withdraw(id)

  action signOut()
    about "Sign out"
    AccountApi.logout()
    go to "/login"

  view
    row
      heading "Hello {me.name}", class "grow"
      if me.role is "fixer"
        link "Fixer queue" to "/queue"
      button "Sign out", on click signOut, style ghost
    button "Bring something in", on click open, style primary
    for r in repairs
      RepairCard repair: r
        slot actions
          if r.status is "waiting"
            button "Withdraw", on click withdraw(r.id), style danger
    if repairs is empty
      text "You have nothing in the queue."
    modal adding, label "Bring something in"
      field draft.item, label "What is broken?", placeholder "Desk lamp"
      field draft.problem, label "What happens?", placeholder "It flickers, then goes dark"
      button "Add to the queue", on click submit, style primary
```

### `ui/pages/queue.clb`

The fixers' page, `for role "fixer"`. Its tabs show the UI kit ([view elements](/reference/view-elements#ui-kit)):

* **Waiting** and **My bench**: repair cards with the fixers' buttons.
* **All repairs**: a `table` with sorting by column, a search box and pages of 10.
* **Numbers**: a donut `chart` of repairs per category.
* **Team**: make someone else a fixer.

Closing a repair opens a `modal` that asks what was done. Live updates keep the page current while several fixers work at once.

```cluub
page Queue at "/queue" for role "fixer" else go to "/login"
  about "The fixers' view: what is waiting, my bench, every repair and the numbers"
  title "Fixer queue"
  layout Main
  uses FixerApi
  state waiting = []
  state bench = []
  state everything = []
  state stats = []
  state closing = false
  state current = ""
  state outcome = ""
  state newFixer = ""
  state notice = ""

  when loaded
    waiting = FixerApi.queue()
    bench = FixerApi.bench()
    everything = FixerApi.everything()
    stats = FixerApi.stats()

  when "Repairs" changes
    waiting = FixerApi.queue()
    bench = FixerApi.bench()
    everything = FixerApi.everything()
    stats = FixerApi.stats()

  action claim(id: text)
    about "Take a repair to my bench"
    FixerApi.claim(id)

  action close(id: text)
    about "Open the form to close a repair"
    current = id
    outcome = ""
    closing = true

  action finish(fixed: bool)
    about "Close the repair as fixed or not"
    FixerApi.finish(current, fixed, outcome)
    closing = false

  action promote()
    about "Make another account a fixer"
    let fixer = FixerApi.promote(newFixer)
    notice = "{fixer.name} is a fixer from their next sign-in."
    newFixer = ""

  view
    heading "Fixer queue"
    tabs
      tab "Waiting"
        for r in waiting
          RepairCard repair: r
            slot actions
              button "Claim", on click claim(r.id), style primary
        if waiting is empty
          text "Nothing is waiting. Time for tea."
      tab "My bench"
        for r in bench
          RepairCard repair: r
            slot actions
              button "Close", on click close(r.id)
        if bench is empty
          text "Your bench is empty."
      tab "All repairs"
        table everything, columns ["item", "category", "status", "ownerName", "fixerName"], pageSize 10, search, label "All repairs"
      tab "Numbers"
        chart stats, type "donut", label "Repairs by category"
      tab "Team"
        field newFixer, label "Email", type "email", placeholder "fixer@example.com"
        button "Make fixer", on click promote
        if notice is not empty
          text notice
    modal closing, label "Close the repair"
      field outcome, label "What you did", placeholder "Replaced the switch"
      row
        button "Fixed it", on click finish(true), style primary
        button "Could not fix it", on click finish(false)
```

## Tests

Every test starts with empty in-memory stores, a fake AI and no network ([test reference](/reference/test)). The fake AI answers `-> Triage` with a sample that fits the model: the first `one of` value (`"electronics"`, `"easy"`) and sample text. `sign in account` makes the rest of a test act as that person, which is how the permission rules are tested from each side.

### `tests/accounts.test.clb`

The first-account rule, unique emails, password checks, and the whole register / me / logout / login flow over HTTP with `request`, which keeps the session cookie between calls.

```cluub
test "the first account runs the café as a fixer, later ones are visitors"
  AccountService.register("fran@example.com", "Fran", "solder and tea")
  expect AccountService.me().role is "fixer"
  AccountService.register("vic@example.com", "Vic", "my lamp is broken")
  expect AccountService.me().role is "visitor"

test "emails are unique and passwords are checked"
  AccountService.register("vic@example.com", "Vic", "my lamp is broken")
  expect AccountService.register("vic@example.com", "Victor", "another long one") fails with "already exists"
  expect AccountService.register("new@example.com", "New", "short") fails with "at least 10 characters"
  expect AccountService.login("vic@example.com", "wrong password") fails with "Wrong email or password"
  expect AccountService.login("vic@example.com", "my lamp is broken") is "Vic"

test "register, me and logout over HTTP"
  let registered = request post "/api/account/register" with {email: "vic@example.com", name: "Vic", password: "my lamp is broken"}
  expect registered.status is 200
  let me = request get "/api/account/me"
  expect me.body.name is "Vic"
  expect me.body.passwordHash is nothing
  request post "/api/account/logout"
  let after = request get "/api/account/me"
  expect after.status is 401
  let again = request post "/api/account/login" with {email: "vic@example.com", password: "my lamp is broken"}
  expect again.body is "Vic"

test "fixers can make someone else a fixer"
  let fran = Accounts.add(Account(email: "fran@example.com", name: "Fran", role: "fixer"))
  Accounts.add(Account(email: "sam@example.com", name: "Sam"))
  sign in fran
  expect FixerApi.promote("sam@example.com").role is "fixer"
  expect FixerApi.promote("nobody@example.com") fails with "Nobody has registered"
```

### `tests/repairs.test.clb`

The business rules (the two-repair limit, who may claim and close), the AI's typed answer, the keyword fallback, and the permissions: another visitor can't see, add or withdraw your repair, and a visitor can't change a repair directly in the store, even past the service. The last test checks the route guard's 401 and 403.

The `catch` branch of `triage` can't run in tests, because the fake AI never fails; that is why `guess` is its own action, tested directly.

```cluub
test "bringing something in: the AI takes a first look"
  let vic = Accounts.add(Account(email: "vic@example.com", name: "Vic"))
  sign in vic
  let lamp = RepairService.submit("Desk lamp", "It flickers, then goes dark")
  expect lamp.status is "waiting"
  expect lamp.ownerName is "Vic"
  expect lamp.category is "electronics"
  expect lamp.firstStep is not empty

test "the model rules and the two-repair limit"
  let vic = Accounts.add(Account(email: "vic@example.com", name: "Vic"))
  sign in vic
  expect RepairService.submit("TV", "No picture, only sound") fails with "at least 3 characters"
  RepairService.submit("Desk lamp", "It flickers, then goes dark")
  RepairService.submit("Rain jacket", "The zip came off on one side")
  expect RepairService.submit("Kettle", "It switches off before it boils") fails with "already have 2 repairs"

test "without an AI key, a keyword guess fills in"
  expect RepairService.guess("Bike", "The chain keeps slipping off").category is "bikes"
  expect RepairService.guess("Radio", "Crackles, then goes quiet").category is "electronics"
  expect RepairService.guess("Kitchen chair", "One leg is loose").category is "furniture"
  expect RepairService.guess("Rain jacket", "The zip came off").category is "textiles"
  expect RepairService.guess("Teapot", "The lid is chipped").category is "other"

test "visitors only see their own repairs; fixers see all"
  let vic = Accounts.add(Account(email: "vic@example.com", name: "Vic"))
  let ana = Accounts.add(Account(email: "ana@example.com", name: "Ana"))
  let fran = Accounts.add(Account(email: "fran@example.com", name: "Fran", role: "fixer"))
  sign in vic
  let lamp = RepairService.submit("Desk lamp", "It flickers, then goes dark")
  sign in ana
  expect RepairService.mine().count is 0
  expect Repairs.all().count is 0
  expect Repairs.get(lamp.id) fails with "not found"
  expect Repairs.add(Repair(item: "Chair", problem: "One leg is loose", ownerId: vic.id)) fails with "permission"
  sign in fran
  expect FixerService.everything().count is 1

test "claiming and closing a repair"
  let vic = Accounts.add(Account(email: "vic@example.com", name: "Vic"))
  let fran = Accounts.add(Account(email: "fran@example.com", name: "Fran", role: "fixer"))
  let sam = Accounts.add(Account(email: "sam@example.com", name: "Sam", role: "fixer"))
  sign in vic
  let lamp = RepairService.submit("Desk lamp", "It flickers, then goes dark")
  sign in fran
  expect FixerService.claim(lamp.id).fixerName is "Fran"
  expect FixerService.claim(lamp.id) fails with "already working"
  sign in sam
  expect FixerService.finish(lamp.id, true, "Done") fails with "Only the fixer who claimed"
  sign in fran
  expect FixerService.finish(lamp.id, true, "") fails with "Say what you did"
  expect FixerService.finish(lamp.id, true, "Replaced the switch").status is "fixed"
  sign in vic
  expect RepairService.mine().first.outcome is "Replaced the switch"

test "only waiting repairs can be withdrawn, and only by their owner"
  let vic = Accounts.add(Account(email: "vic@example.com", name: "Vic"))
  let ana = Accounts.add(Account(email: "ana@example.com", name: "Ana"))
  let fran = Accounts.add(Account(email: "fran@example.com", name: "Fran", role: "fixer"))
  sign in vic
  let lamp = RepairService.submit("Desk lamp", "It flickers, then goes dark")
  sign in ana
  expect RepairService.withdraw(lamp.id) fails with "not found"
  sign in fran
  FixerService.claim(lamp.id)
  sign in vic
  expect RepairService.withdraw(lamp.id) fails with "already working"
  expect Repairs.remove(lamp.id) fails with "permission"
  expect Repairs.update(lamp.id, {status: "fixed"}) fails with "permission"

test "the fixer api is for fixers only"
  let vic = Accounts.add(Account(email: "vic@example.com", name: "Vic"))
  let fran = Accounts.add(Account(email: "fran@example.com", name: "Fran", role: "fixer"))
  let visitor = request get "/api/fixers/queue"
  expect visitor.status is 401
  sign in vic
  let notFixer = request get "/api/fixers/queue"
  expect notFixer.status is 403
  sign in fran
  let fixer = request get "/api/fixers/queue"
  expect fixer.status is 200
```

### `tests/pages.test.clb`

Pages, driven like a user would: `render` opens a page, `click` presses a button or link by its text, `type ... into` fills the input whose placeholder matches, and `screen` is all the visible text. The pages talk to the same in-memory backend as the test, so the fixer test claims and closes a repair in the browser view and then checks what its owner sees.

```cluub
test "visitors are sent to sign in"
  render MyRepairs
  expect screen has "Welcome to the repair café"

test "bringing something in from the page"
  let vic = Accounts.add(Account(email: "vic@example.com", name: "Vic"))
  sign in vic
  render MyRepairs
  expect screen has "Hello Vic"
  click "Bring something in"
  type "Desk lamp" into "Desk lamp"
  type "It flickers, then goes dark" into "It flickers"
  click "Add to the queue"
  expect screen has "Desk lamp"
  expect screen has "waiting"
  click "Details"
  expect screen has "Looks like electronics"
  click "Withdraw"
  expect screen has "You have nothing in the queue"

test "a fixer claims and closes a repair, and the owner sees it"
  let vic = Accounts.add(Account(email: "vic@example.com", name: "Vic"))
  let fran = Accounts.add(Account(email: "fran@example.com", name: "Fran", role: "fixer"))
  sign in vic
  RepairService.submit("Desk lamp", "It flickers, then goes dark")
  sign in fran
  render Queue
  expect screen has "Desk lamp"
  click "Claim"
  expect screen has "Nothing is waiting"
  click "My bench"
  click "Close"
  type "Replaced the switch" into "Replaced"
  click "Fixed it"
  expect screen has "Your bench is empty"
  sign in vic
  render MyRepairs
  expect screen has "fixed"

test "visitors cannot open the fixer queue"
  let vic = Accounts.add(Account(email: "vic@example.com", name: "Vic"))
  sign in vic
  render Queue
  expect screen has "Not allowed"
```

### Generated tests

`cluub test` also writes tests from the code into `tests/generated/` and runs them with yours: every model rule, every `require` it can reach with simple values, a 401 for every guarded route, and every page and button. For this app that is about 50 more tests.

## Test, build and deploy

```bash
cluub check              # compile and type-check; no errors, no warnings
cluub test               # your tests and the generated ones
cluub test --coverage    # which service and api lines ran
```

`--coverage` prints a table per file and writes `coverage/lcov.info` for CI tools. Here every backend line runs except the two lines of the AI fallback, which the fake AI never reaches ([Coverage](/guide/testing-strategy#coverage)).

```bash
cluub build              # dist/: plain JavaScript, no dependencies
cluub build --docker     # also a Dockerfile, docker-compose.yml and .dockerignore
```

Before starting it for real, set `CLUUB_SECRET` (at least 32 random characters; it signs the session cookies, and `cluub start` refuses to run without it) and, if you want real AI triage, an AI key. Both go in `.env` or the server's environment, never in code; `.env.example` lists them. Then `cluub start` runs the built app, and `docker compose up` runs the container. The JSON files live in `storage/`: keep that folder on a volume and back it up, or move the stores to SQLite or PostgreSQL by changing their `saved in` line. Reverse proxies must pass WebSocket upgrades for live updates. All of this is in [Deployment](/guide/deployment).

## Where to go next

* Change it: add a `seed` of sample repairs, a due date, or an email to the owner when a repair is fixed ([`send email`](/reference/statements#send-email)).
* [Sign-in and roles](/guide/auth), including Google and GitHub sign-in.
* [AI](/guide/ai): streaming, tools, recorded replies for tests.
* [Testing strategy](/guide/testing-strategy) and [Security](/guide/security).
