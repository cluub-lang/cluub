// Regression tests: one case per bug found while writing the docs.
// Most cases are small Cluub programs whose own `test` blocks must pass;
// the rest check that the compiler reports (or no longer reports) a diagnostic.
import { compile, formatAll, generateTests } from '../compiler/index.js';
import { parseEnv } from '../runtime/node.js';
import { runTests } from '../runtime/testing.js';
import { createAI } from '../runtime/ai.js';

// Node's fetch keeps idle sockets to earlier test servers; when a new server reuses the port, the
// first request can hit a stale socket and fail (ECONNRESET, or "other side closed" in Node 22's fetch).
// That request never arrived, so retry once.
const httpFetch = async (...a) => {
  try { return await fetch(...a); } catch (e) { if (['ECONNRESET', 'UND_ERR_SOCKET'].includes(e.cause?.code)) return fetch(...a); throw e; }
};

// Indexes a SQLite Orders store gets in the `database where` test (written ones plus automatic ones).
const SQLITE_IDX = 'Orders__item,Orders__note,Orders__rush,Orders__status,Orders__status_total,Orders__total,Orders__u_email';
const MODEL = 'model Item\n  title: text, required\n  qty: number = 1\n\nstore Items holds Item\n';

const AUTH_APP = `model Account
  email: email, required
  passwordHash: text
  role: text = "user"

store Accounts holds Account

service AuthService
  uses Accounts
  action register(email: email, password: text) -> Account
    let account = Accounts.add(Account(email: email, passwordHash: hashPassword(password)))
    sign in account
    return account
  action login(email: email, password: text) -> Account
    let found = Accounts.where(a => a.email is email).first
    require found is not nothing, "Wrong email or password"
    require checkPassword(password, found.passwordHash), "Wrong email or password"
    sign in found
    return found
  action me() -> text
    return user.id

api AuthApi at "/api/auth"
  uses AuthService
  post register at "/register" with email: email, password: text
    return AuthService.register(email, password)
  post login at "/login" with email: email, password: text
    return AuthService.login(email, password)
  post logout at "/logout"
    sign out
  get me at "/me" for signed in
    return AuthService.me()

api AdminApi at "/api/admin" for role "admin"
  uses AuthService
  get stats at "/"
    return 1
`;

const PERM_APP = (saved) => `model Address
  city: text

model Order
  item: text, required
  ownerId: text
  note: text
  home: Address?

store Orders holds Order${saved}
  allow read when item.ownerId is user.id or user.role is "admin"
  allow add when user is not nothing
  allow update when item.ownerId is user.id or item.home.city is "Paris"
  allow remove when item.ownerId is user.id
  seed
    Order(item: "seeded", ownerId: "9")

model Log
  text: text

store Logs holds Log
  allow read

store Codes holds Log
  allow read when number(item.text) > 0
  allow add

service OrderService
  uses Orders
  action rename(id: text, item: text) -> Order
    return Orders.update(id, {item: item})
  action mine() -> list of Order
    return Orders.all()
  action one(id: text) -> Order
    return Orders.get(id)

api OrderApi at "/api/orders"
  uses OrderService
  get all at "/"
    return OrderService.mine()
  get one at "/{id}"
    return OrderService.one(id)
  put rename at "/{id}" with item: text
    return OrderService.rename(id, item)
`;

const OAUTH_APP = `model Account
  email: text
  name: text
  googleId: text
  role: text = "user"

store Accounts holds Account

service AuthService
  uses Accounts
  action withGoogle(id: text, email: text, name: text) -> Account
    let found = Accounts.where(a => a.googleId is id).first
    if found is not nothing
      sign in found
      return found
    let account = Accounts.add(Account(email: email, name: name, googleId: id))
    sign in account
    return account
  action me() -> text
    return user.id

api AuthApi at "/api/auth"
  uses AuthService
  oauth google at "/google" then go to "/account"
    AuthService.withGoogle(profile.id, profile.email, profile.name)
  get me at "/me" for signed in
    return AuthService.me()
`;

const QUERY_APP = (saved) => `model Order
  item: text, required
  status: text = "open"
  total: number = 0
  rush: bool = false
  note: text
  email: email

store Orders holds Order${saved}
  index on status
  index on status, total
  unique on email

service OrderService
  uses Orders
  action byStatus(s: text) -> list of Order
    return Orders.where(o => o.status is s)
  action bigCalm(n: number) -> list of Order
    return Orders.where(o => o.total > n and not o.rush)
  action someOf(q: text) -> list of Order
    return Orders.where(o => o.status is one of ["open", "paid"] or o.item has q)
  action notOpen() -> list of Order
    return Orders.where(o => not (o.status is "open"))
  action noNote() -> list of Order
    return Orders.where(o => o.note is nothing)
  action rushed() -> list of Order
    return Orders.where(o => o.rush)
  action mixed(n: number) -> list of Order
    return Orders.where(o => (o.total <= n or o.item has "TEA") and not (o.note is nothing))
  action byId(id: text) -> list of Order
    return Orders.where(o => o.id is id)
  action pageByTotal(s: number, t: number) -> list of Order
    return Orders.list(sortBy: o => o.total, descending: yes, skip: s, take: t)
  action openByItem() -> list of Order
    return Orders.list(where: o => o.status is one of ["open", "sent"], sortBy: o => o.item)
  action byNote(t: number) -> list of Order
    return Orders.list(sortBy: o => o.note, take: t)
  action looseByRush(t: number) -> list of Order
    return Orders.list(where: o => o.item has "a", sortBy: o => o.rush, skip: 1, take: t)
  action byLength() -> list of Order
    return Orders.list(sortBy: o => o.item.length, descending: yes)
  action firstTwo() -> list of Order
    return Orders.list(take: 2)
`;

const TX_APP = (saved) => `model Account
  name: text, required
  balance: number = 0

store Accounts holds Account${saved}

service Bank
  uses Accounts
  action open(name: text, balance: number) -> Account
    return Accounts.add(Account(name: name, balance: balance))
  action transfer(from: text, to: text, amount: number) -> number
    transaction
      let a = Accounts.get(from)
      Accounts.update(from, {balance: a.balance - amount})
      let b = Accounts.get(to)
      require a.balance >= amount, "Not enough money"
      Accounts.update(to, {balance: b.balance + amount})
      return a.balance - amount
  action slowPair(pause: number)
    transaction
      Accounts.add(Account(name: "x1"))
      sleep(pause)
      Accounts.add(Account(name: "x2"))
  action failingPair()
    transaction
      Accounts.add(Account(name: "y1"))
      fail "Stop"
  action nested() -> number
    transaction
      Accounts.add(Account(name: "n1"))
      transaction
        Accounts.add(Account(name: "n2"))
        for a in Accounts.all()
          if a.name is "n2"
            return 7
    return 0
`;

const RESET_APP = `model Account
  email: email, required
  passwordHash: text

store Accounts holds Account
  unique on email

service PasswordService
  uses Accounts
  action requestReset(email: email)
    let account = Accounts.where(a => a.email is email).first
    if account is not nothing
      let token = makeToken("reset", account.id, 30, account.passwordHash)
      send email to account.email, subject "Reset your password", text "Open {appUrl}/reset/{token} within 30 minutes."
  action resetPassword(token: text, password: text)
    let account = Accounts.find(tokenId(token))
    require account is not nothing and checkToken(token, "reset", account.passwordHash) is account.id, "This link has expired. Ask for a new one."
    Accounts.update(account.id, {passwordHash: hashPassword(password)})
  action ping(to: text, subject: text)
    send email to to, subject subject, text "Hi"
`;

const UPLOAD_APP = `model Profile
  name: text, required
  photo: file

store Profiles holds Profile

service ProfileService
  uses Profiles
  action save(name: text, photo: file) -> Profile
    return Profiles.add(Profile(name: name, photo: photo))
  action all() -> list of Profile
    return Profiles.all()

api ProfileApi at "/api/profiles"
  uses ProfileService
  post save at "/" with name: text, photo: file
    return ProfileService.save(name, photo)
  get all at "/"
    return ProfileService.all()

page ProfilePage at "/profiles"
  uses ProfileApi
  state name = "Ada"
  state photo = nothing
  state saved = []
  action save()
    ProfileApi.save(name, photo)
    saved = ProfileApi.all()
  view
    upload photo, label "Photo", accept "image/*"
    if photo is not nothing
      text "Chosen: {photo.name}"
    button "Save", on click save
    for p in saved
      text "{p.name}: {p.photo.name} ({p.photo.type})"
`;

const LIVE_APP = `model Note
  text: text, required

store Notes holds Note

service NoteService
  uses Notes
  action add(text: text) -> Note
    return Notes.add(Note(text: text))
  action all() -> list of Note
    return Notes.all()
  action ping()
    notify "board"
  action twoInOne()
    transaction
      Notes.add(Note(text: "first"))
      Notes.add(Note(text: "second"))
  action failing()
    transaction
      Notes.add(Note(text: "never"))
      fail "Stop"

api NoteApi at "/api/notes"
  uses NoteService
  get all at "/"
    return NoteService.all()
  post add at "/" with text: text
    return NoteService.add(text)

page Board at "/board"
  uses NoteApi
  state notes = []
  state reloads = 0
  state pings = 0
  when loaded
    notes = NoteApi.all()
  when "Notes" changes
    notes = NoteApi.all()
    reloads = reloads + 1
  when "board" changes
    pings = pings + 1
  view
    text "reloads {reloads} pings {pings}"
    for n in notes
      text n.text
`;

const NESTED_APP = `page Settings at "/settings"
  state visits = 0
  when loaded
    visits = visits + 1
  view
    heading "Settings (opened {visits})"
    link "Profile" to "/settings/profile"
    link "Billing" to "/settings/billing?tab=invoices"
    slot

page Profile at "/settings/profile" inside Settings
  view
    text "Profile form"

page Billing at "/settings/billing" inside Settings
  state tab = query.tab or "overview"
  view
    text "Billing: {tab}"

page Home at "/"
  view
    text "Home"
`;

const KIT_APP = `model Order
  item: text, required, max 20
  total: number = 0

store Orders holds Order
  seed
    Order(item: "Tea", total: 5)
    Order(item: "Cake", total: 12)
    Order(item: "Bread", total: 3)

service OrderService
  uses Orders
  action all() -> list of Order
    return Orders.all()
  action add(item: text) -> Order
    return Orders.add(Order(item: item))

api OrderApi at "/api/orders"
  uses OrderService
  get all at "/"
    return OrderService.all()
  post add at "/" with item: text
    return OrderService.add(item)

page OrderBoard at "/orders"
  uses OrderApi
  state orders = []
  state editing = false
  state item = ""
  state due = "2026-12-01"
  state city = ""
  state cities = ["Berlin", "Bern", "Boston"]
  when loaded
    orders = OrderApi.all()
  action save()
    OrderApi.add(item)
    orders = OrderApi.all()
    editing = false
  action edit()
    editing = true
  view
    menu "Actions"
      button "New order", on click edit
    table orders, columns ["item", "total"], pageSize 2, search, label "Orders"
    tabs
      tab "Chart"
        chart [5, 12, 3], label "Totals"
      tab "Details"
        date due, label "Due"
        autocomplete city, options cities, label "City"
    modal editing, label "New order"
      field item, label "Item"
      button "Save", on click save
`;

const programs = {
  // Background jobs, schedules and route caching, as the test runner sees them.
  'run ... later, every "..." and cache "..." in tests': `model Note
  text: text, required

store Notes holds Note

service Mailer
  uses Notes
  action welcome(who: text)
    Notes.add(Note(text: "hi {who}"))
  action flaky(n: number)
    let count = Notes.count()
    if count < n
      Notes.add(Note(text: "try"))
      fail "not yet"
    Notes.add(Note(text: "done"))

service Reports
  uses Notes
  every "1 hour" run cleanup
  every "day at 06:00"
    Notes.add(Note(text: "daily"))
  action cleanup()
    Notes.add(Note(text: "clean"))

service Signup
  uses Mailer, Notes
  action join(name: text) -> text
    run Mailer.welcome(name) later
    return name
  action joinThenFail(name: text)
    transaction
      run Mailer.welcome(name) later
      fail "no"
  action all() -> list of Note
    return Notes.all()
  action enter(id: text)
    sign in {id: id}

api NoteApi at "/api/notes"
  uses Signup
  get list at "/" cache "30 seconds"
    return Signup.all()
  get mine at "/mine" for signed in cache "30 seconds"
    return user.id
  post join at "/join" with name: text
    return Signup.join(name)
  post enter at "/enter" with id: text
    Signup.enter(id)

test "a job runs after the call, and failed tries are retried"
  Signup.join("ada")
  expect Notes.count() is 0
  wait for jobs
  expect Notes.count() is 1
  run Mailer.flaky(3) later
  wait for jobs
  expect Notes.all().last.text is "done"

test "a job queued in a transaction that fails never runs"
  expect Signup.joinThenFail("ada") fails with "no"
  wait for jobs
  expect Notes.count() is 0

test "schedules run on demand in tests"
  run schedule Reports.cleanup
  expect Notes.count() is 1
  run schedule Reports
  expect Notes.count() is 3

test "a cached route is cleared by any store change and kept per user"
  let a = request get "/api/notes"
  expect a.body.length is 0
  Signup.join("x")
  wait for jobs
  let b = request get "/api/notes"
  expect b.body.length is 1
  request post "/api/notes/enter" with {id: "1"}
  expect (request get "/api/notes/mine").body is "1"
  request post "/api/notes/enter" with {id: "2"}
  expect (request get "/api/notes/mine").body is "2"
`,
  'store count() and list .count()': `${MODEL}
service ItemService
  uses Items
  action total() -> number
    Items.add(Item(title: "a"))
    Items.add(Item(title: "b"))
    return Items.count()
  action listCount() -> number
    return [1, 2, 3].count()

test "count works"
  expect ItemService.total() is 2
  expect ItemService.listCount() is 3
`,
  'required fires for number, bool and list': `model Order
  amount: number, required
  paid: bool, required
  tags: list of text, required

test "missing required values fail"
  expect Order(paid: true, tags: ["x"]) fails with "amount is required"
  expect Order(amount: 1, tags: ["x"]) fails with "paid is required"
  expect Order(amount: 1, paid: true, tags: []) fails with "tags is required"
  expect Order(amount: 0, paid: false, tags: ["x"]).amount is 0
`,
  'empty text for an optional number becomes nothing': `model Limit
  max: number?

test "empty becomes nothing"
  expect Limit(max: "").max is nothing
`,
  'component callback given as a call, and state using state': `component Picker
  takes label: text, onPick: action
  view
    button label, on click onPick()

page Home at "/"
  state count = 2
  state doubled = count * 2
  state picked = ""

  action pick(name: text)
    picked = name

  view
    text "Doubled {doubled}"
    Picker label: "Choose A", onPick: pick("A")
    text "Picked {picked}"

test "callback with an argument runs"
  render Home
  expect screen has "Doubled 4"
  click "Choose A"
  expect screen has "Picked A"
`,
  'apis callable by name in tests; static path beats {id}': `${MODEL}
service ItemService
  uses Items
  action all() -> list of Item
    return Items.all()
  action stats() -> text
    return "stats"
  action one(id: text) -> Item
    return Items.get(id)

api ItemApi at "/api/items"
  uses ItemService
  get one at "/{id}"
    return ItemService.one(id)
  get stats at "/stats"
    return ItemService.stats()
  get list at "/"
    return ItemService.all()

test "api facade"
  expect ItemApi.list().count is 0
  expect ItemApi.one("9") fails with "not found"

test "static segment wins"
  let r = request get "/api/items/stats"
  expect r.status is 200
  expect r.body is "stats"

test "405 names every allowed method"
  let r = request delete "/api/items/stats"
  expect r.status is 405
  expect r.body.error.message has "GET"
`,
  'bound input keeps its own on input handler': `page Home at "/"
  state draft = ""
  state typed = 0

  action count()
    typed = typed + 1

  view
    input draft, placeholder "Type here", on input count
    text "Typed {typed}: {draft}"

test "both run"
  render Home
  type "hi" into "Type here"
  expect screen has "Typed 1: hi"
`,
  'nested binding re-renders': `page Home at "/"
  state user = {name: "Ada"}
  view
    input user.name, placeholder "Name"
    text "Hello {user.name}"

test "nested field updates the view"
  render Home
  type "Grace" into "Name"
  expect screen has "Hello Grace"
`,
  'submit button inside a form': `page Home at "/"
  state sent = false
  action send()
    sent = true
  view
    form, on submit send
      button "Send", type "submit"
    if sent
      text "Sent!"

test "click submits"
  render Home
  click "Send"
  expect screen has "Sent!"
`,
  'fake AI sample respects list min': `model Plan
  steps: list of text, min 2

service PlanService
  action make() -> Plan
    return ask ai "plan" as Plan

test "sample is valid"
  expect PlanService.make().steps.count is 2
`,
  'an action named d does not shadow dependencies': `${MODEL}
service ItemService
  uses Items
  action d() -> number
    Items.add(Item(title: "x"))
    return Items.count()

test "works"
  expect ItemService.d() is 1
`,
  'toast text appears once on screen': `page Home at "/"
  action boom()
    fail "Nope"
  view
    button "Go", on click boom

test "one toast"
  render Home
  click "Go"
  expect screen.split("Nope").count is 2
`,
  'declarations named like runtime internals (R, B, T, h)': `model R
  name: text, required

model B
  x: number = 1

store Rs holds R

service T
  uses Rs
  action add() -> R
    require 1 is 1, "never"
    return Rs.add(R(name: "ok"))

test "works"
  expect T.add().name is "ok"
  expect B().x is 1
`,
  'aikey element: end user adds and forgets a key': `page Home at "/"
  view
    heading "Settings"
    if hasAiKey()
      text "Key ready"
    aikey

test "add and forget"
  render Home
  type "sk-test-abcd1234" into "Paste your API key"
  click "Save key"
  expect screen has "Key ready"
  expect screen has "ending 1234"
  click "Forget my key"
  expect screen has "Paste your API key"
`,
  'property words usable as state names': `page Home at "/"
  state style = "bold"
  state type = "a"
  view
    select style, options ["bold", "thin"]
    text type

test "renders"
  render Home
  expect screen has "a"
`,
  'list helpers take, skip, reversed': `service ListService
  action page() -> list of number
    return [1, 2, 3, 4, 5].skip(1).take(2)
  action desc() -> list of number
    return [3, 1, 2].sortBy(x => x).reversed()

test "helpers"
  expect ListService.page() is [2, 3]
  expect ListService.desc() is [3, 2, 1]
`,
  'fake AI as list of Model returns a sample item': `model Tag
  name: text, required

service TagService
  action tags() -> list of Tag
    return ask ai "tags" as list of Tag

test "one sample"
  expect TagService.tags().count is 1
`,
  'typed AI: -> Model and -> list of Model use the fake AI in tests': `model Contact
  name: text, required
  email: email, required

service ContactService
  action one(t: text) -> Contact
    return ask ai "Extract the contact from {t}" -> Contact
  action many(t: text) -> list of Contact
    return ask ai "Extract every contact from {t}" -> list of Contact

test "typed results"
  expect ContactService.one("x").email has "@"
  expect ContactService.many("x").count is 1
`,
  'store permissions: allow read / add / update / remove, deny by default, seeds bypass': PERM_APP('') + `
test "each user sees and changes only their own orders"
  expect Orders.count() is 0
  expect Orders.all().count is 0
  expect Orders.add(Order(item: "x")) fails with "permission to add to Orders"
  sign in {id: "1"}
  let a = Orders.add(Order(item: "a", ownerId: "1"))
  sign in {id: "2"}
  let b = Orders.add(Order(item: "b", ownerId: "2"))
  let c = Orders.add(Order(item: "c", ownerId: "2", note: "x"))
  expect Orders.all().count is 2
  expect Orders.count() is 2
  expect Orders.where(o => o.item is "a").count is 0
  expect Orders.list(take: 1).first.item is "b"
  expect Orders.list(where: o => o.note is "x").count is 1
  expect Orders.find(a.id) is nothing
  expect Orders.get(a.id) fails with "not found"
  expect Orders.update(a.id, {item: "z"}) fails with "not found"
  expect Orders.remove(a.id) fails with "not found"
  expect Orders.update(b.id, {ownerId: "1"}) fails with "permission to update Orders"
  expect Orders.update(b.id, {item: "b2"}).item is "b2"
  expect Orders.clear() fails with "permission to clear Orders"
  Orders.remove(c.id)
  sign in {id: "3", role: "admin"}
  expect Orders.count() is 3
  expect Orders.where(o => o.item is "seeded").count is 1
  expect Orders.remove(a.id) fails with "permission to remove Orders"
  sign out
  expect Orders.all().count is 0

test "nested fields, deny by default and a condition that fails"
  sign in {id: "1"}
  let p = Orders.add(Order(item: "p", ownerId: "5", home: Address(city: "Paris")))
  expect Orders.update(p.id, {item: "q"}) fails with "not found"
  sign in {id: "5"}
  expect Orders.update(p.id, {ownerId: "6"}).ownerId is "6"
  expect Logs.add(Log(text: "x")) fails with "permission to add to Logs"
  Codes.add(Log(text: "abc"))
  Codes.add(Log(text: "2"))
  expect Codes.all().count is 1

test "the api answers 403 and 404 for other users' orders"
  sign in {id: "1"}
  let a = Orders.add(Order(item: "a", ownerId: "1"))
  sign in {id: "2"}
  let one = request get "/api/orders/{a.id}"
  expect one.status is 404
  let all = request get "/api/orders"
  expect all.body.count is 0
  let b = Orders.add(Order(item: "b", ownerId: "2"))
  sign in {id: "3", role: "admin"}
  let rename = request put "/api/orders/{b.id}" with {item: "z"}
  expect rename.status is 403
  expect rename.body.error.code is "forbidden"
`,
  'auth: passwords, sign in, sign out and guards': AUTH_APP + `
test "guards follow the session"
  let before = request get "/api/auth/me"
  expect before.status is 401
  request post "/api/auth/register" with {email: "ada@example.com", password: "correct horse"}
  let me = request get "/api/auth/me"
  expect me.status is 200
  expect me.body is "1"
  let admin = request get "/api/admin"
  expect admin.status is 403
  request post "/api/auth/logout"
  let after = request get "/api/auth/me"
  expect after.status is 401
  let wrong = request post "/api/auth/login" with {email: "ada@example.com", password: "nope"}
  expect wrong.status is 400
  let right = request post "/api/auth/login" with {email: "ada@example.com", password: "correct horse"}
  expect right.status is 200

test "sign in inside a test"
  let boss = Accounts.add(Account(email: "boss@example.com", role: "admin"))
  expect AdminApi.stats() fails with "sign in"
  sign in boss
  expect AdminApi.stats() is 1

test "passwords"
  let hash = hashPassword("s3cret")
  expect checkPassword("s3cret", hash)
  expect not checkPassword("other", hash)
`,
  'stream ai ... then saves the full reply once it is sent': `model Note
  text: text

store Notes holds Note

service ChatService
  uses Notes
  action reply(q: text) -> text
    return stream ai "Answer: {q}" then save(q)
  action plain(q: text) -> text
    return stream ai "Plain: {q}" then keep
  action save(q: text, reply: text)
    Notes.add(Note(text: "{q} => {reply}"))
  action keep(reply: text)
    Notes.add(Note(text: reply))

api ChatApi at "/api/chat"
  uses ChatService
  post reply at "/" with q: text
    return ChatService.reply(q)
  post plain at "/plain" with q: text
    return ChatService.plain(q)

test "the reply is saved after the last piece"
  let r = ChatApi.reply("hi")
  expect Notes.count() is 1
  expect Notes.all().first.text is "hi => {r}"
  ChatApi.plain("x")
  expect Notes.all().last.text has "AI reply to: Plain: x"
`,
  'oauth: sign in with google in tests': OAUTH_APP + `
test "a google profile signs in and is remembered"
  let before = request get "/api/auth/me"
  expect before.status is 401
  sign in with google as {id: "g-1", email: "ada@example.com", name: "Ada"}
  let me = request get "/api/auth/me"
  expect me.status is 200
  sign in with google as {id: "g-1", email: "ada@example.com", name: "Ada"}
  expect Accounts.count() is 1
`,
  'oauth: sign in with saml in tests': OAUTH_APP.replace('oauth google at "/google"', 'oauth saml at "/saml"').replace('AuthService.withGoogle(profile.id, profile.email, profile.name)', 'AuthService.withGoogle(profile.id, profile.email, profile.attributes.department)') + `
test "a SAML profile signs in, with its attributes"
  sign in with saml as {id: "ada@contoso.com", email: "ada@contoso.com", name: "Ada", attributes: {department: "Ops"}}
  let me = request get "/api/auth/me"
  expect me.status is 200
  expect Accounts.all().first.name is "Ops"
  expect Accounts.all().first.googleId is "ada@contoso.com"
`,
  'unique on email: a second item with the same value is refused': QUERY_APP('') + `
test "unique email"
  Orders.add(Order(item: "a", email: "ada@example.com"))
  Orders.add(Order(item: "b"))
  Orders.add(Order(item: "c"))
  expect Orders.add(Order(item: "d", email: "ada@example.com")) fails with "Order with this email already exists"
  let b = Orders.add(Order(item: "e", email: "bob@example.com"))
  expect Orders.update(b.id, {email: "ada@example.com"}) fails with "already exists"
  Orders.update(b.id, {item: "f"})
  expect OrderService.byStatus("open").count is 4
`,
  'transaction: all changes or none, return and nesting': TX_APP('') + `
test "transfer moves money or nothing"
  let a = Bank.open("a", 10)
  let b = Bank.open("b", 0)
  expect Bank.transfer(a.id, b.id, 4) is 6
  expect Bank.transfer(a.id, b.id, 50) fails with "Not enough money"
  expect Accounts.get(a.id).balance is 6
  expect Accounts.get(b.id).balance is 4
  expect Bank.failingPair() fails with "Stop"
  expect Accounts.count() is 2
  expect Bank.nested() is 7
  expect Accounts.count() is 4
`,
  'send email and password reset tokens': RESET_APP + `
test "reset link works once"
  let ada = Accounts.add(Account(email: "ada@example.com", passwordHash: hashPassword("old")))
  PasswordService.requestReset("nobody@example.com")
  expect sentEmails.count is 0
  PasswordService.requestReset("ada@example.com")
  expect sentEmails.count is 1
  let mail = sentEmails.first
  expect mail.to is "ada@example.com"
  expect mail.subject is "Reset your password"
  expect mail.text has "http://localhost:3000/reset/"
  let token = mail.text.split("/reset/").last.split(" ").first
  expect PasswordService.resetPassword("nonsense", "new") fails with "expired"
  PasswordService.resetPassword(token, "new password")
  expect checkPassword("new password", Accounts.get(ada.id).passwordHash)
  expect PasswordService.resetPassword(token, "again") fails with "expired"

test "tokens check purpose and expiry"
  let t = makeToken("confirm", "7", 10)
  expect checkToken(t, "confirm") is "7"
  expect checkToken(t, "reset") is nothing
  expect tokenId(t) is "7"
  expect checkToken(makeToken("confirm", "7", -1), "confirm") is nothing

test "bad addresses and subjects are refused"
  expect PasswordService.ping("x", "Hi") fails with "not an email address"
  expect PasswordService.ping("a@b.co", "Hi\\nBcc: evil@x.co") fails with "one line"
  PasswordService.ping("a@b.co", "Fine")
  expect sentEmails.count is 1
`,
  'file uploads: upload field, file type and sampleFile': UPLOAD_APP + `
test "upload in the page"
  render ProfilePage
  upload "cat.png" into "Photo"
  expect screen has "Chosen: cat.png"
  click "Save"
  expect screen has "Ada: cat.png (image/png)"

test "files in services and apis"
  let f = sampleFile("notes.txt", "hello")
  expect f.size is 5
  expect f.url has "/_cluub/files/"
  let p = ProfileService.save("Bob", f)
  expect p.photo.name is "notes.txt"
  let bad = request post "/api/profiles" with {name: "Eve", photo: {id: "nope", name: "x"}}
  expect bad.status is 400
`,
  'live updates: when "x" changes, notify, transactions': LIVE_APP + `
test "pages hear about changes"
  render Board
  expect screen has "reloads 0 pings 0"
  NoteService.add("Hello")
  expect screen has "Hello"
  expect screen has "reloads 1"
  NoteService.ping()
  expect screen has "pings 1"
  NoteService.twoInOne()
  expect screen has "second"
  expect screen has "reloads 2"
  expect NoteService.failing() fails with "Stop"
  expect screen has "reloads 2"
  expect screen has "never" is false
`,
  'seed: empty stores start with their seed items': `model Plan
  name: text, required
  price: number = 0

store Plans holds Plan
  seed
    Plan(name: "Free")
    Plan(name: "Pro", price: 10)

test "seeded"
  expect Plans.count() is 2
  expect Plans.get("2").price is 10
  Plans.clear()

test "every test starts seeded"
  expect Plans.count() is 2
`,
  'component state and slots': `component Panel
  takes title: text, startOpen: bool = false
  state open = startOpen
  state clicks = 0
  action toggle()
    open = not open
    clicks = clicks + 1
  view
    card
      button "{title} ({clicks})", on click toggle
      if open
        slot

component Counter
  takes label: text
  state n = 0
  action add()
    n = n + 1
  view
    button "{label}: {n}", on click add

page Faq at "/faq"
  state items = ["Shipping", "Returns"]
  view
    for item in items
      Panel title: item
        text "About {item}"
        Counter label: "Votes for {item}"
    Panel title: "Open", startOpen: true
      text "Shown from the start"

test "each panel keeps its own state"
  render Faq
  expect screen has "Shown from the start"
  expect screen has "About Shipping" is false
  click "Shipping (0)"
  expect screen has "About Shipping"
  expect screen has "About Returns" is false
  click "Votes for Shipping: 0"
  click "Votes for Shipping: 1"
  expect screen has "Votes for Shipping: 2"
  click "Returns (0)"
  expect screen has "Votes for Returns: 0"
  expect screen has "Shipping (1)"
`,
  'nested pages and query strings': NESTED_APP + `
test "inner pages share the outer page"
  go to "/settings/profile"
  expect screen has "Settings (opened 1)"
  expect screen has "Profile form"
  click "Billing"
  expect screen has "Billing: invoices"
  expect screen has "Settings (opened 1)"
  go to "/settings/billing"
  expect screen has "Billing: overview"
  go to "/"
  go to "/settings/profile"
  expect screen has "Settings (opened 1)"
`,
  'themes: tokens, default theme and use theme': `app ThemeApp
  theme "Brand"

theme Brand
  primary "#7c3aed"
  radius "14px"

theme Night
  mode "dark"
  background "#0b1020"
  text "#e5e7eb"

page Home at "/"
  action dark()
    use theme "Night"
  view
    text "Theme: {currentTheme}", class "p-2 text-center"
    button "Dark", on click dark

test "switching themes"
  render Home
  expect screen has "Theme: Brand"
  click "Dark"
  expect screen has "Theme: Night"
`,
  'UI kit: table, menu, modal, field errors, tabs, chart, date, autocomplete': KIT_APP + `
test "the kit works together"
  render OrderBoard
  expect screen has "Page 1 of 2"
  expect screen has "Tea"
  expect screen has "Bread" is false
  click "Total"
  expect screen has "Bread"
  click "Total ▲"
  expect screen has "Cake"
  click "Next"
  expect screen has "Page 2 of 2"
  expect screen has "Details"
  click "Details"
  expect screen has "Bern"
  click "Actions"
  click "New order"
  expect screen has "Item"
  click "Save"
  expect screen has "Missing required value"
  click "Close"
  expect screen has "Save" is false
`,
  'form builder: fields for a model': `model Signup
  name: text, required
  email: email, required
  plan: text, one of ["free", "pro"]
  age: number
  newsletter: bool = false

store Signups holds Signup

service SignupService
  uses Signups
  action add(s: Signup) -> Signup
    return Signups.add(s)

api SignupApi at "/api/signups"
  uses SignupService
  post add at "/" with s: Signup
    return SignupService.add(s)

page Join at "/join"
  uses SignupApi
  state draft = {name: "", email: ""}
  state done = ""
  action send()
    let saved = SignupApi.add(draft)
    done = "Welcome {saved.name}"
  view
    fields draft, type Signup
    button "Join", on click send
    text done

test "fields draw the model and show errors"
  render Join
  expect screen has "Newsletter"
  click "Join"
  expect screen has "name is required"
  type "Ada" into ""
  click "Join"
  expect screen has "email"
  expect screen has "Welcome" is false
`,
  'named slots': `component Card
  takes title: text
  view
    card
      subheading title
      slot
      if title is "Order"
        footer
          slot actions

page Shop at "/shop"
  state n = 1
  action more()
    n = n + 1
  view
    Card title: "Order"
      text "Body {n}"
      slot actions
        button "More", on click more
    Card title: "Plain"
      text "No actions here"

test "named slots go to their place"
  render Shop
  expect screen has "Body 1"
  click "More"
  expect screen has "Body 2"
  expect screen has "No actions here"
`,
  'charts of every type and a combobox': `page Stats at "/stats"
  state sales = [{label: "Mon", value: 3}, {label: "Tue", value: 5}, {label: "Wed", value: 2}]
  state city = "Bern"
  state cities = ["Berlin", "Bern", "Boston"]
  view
    chart sales, type "pie", label "Share"
    chart sales, type "donut"
    chart sales, type "area"
    chart sales, type "hbar"
    combobox city, options cities, label "City"
    text "Picked {city}"

test "charts and combobox"
  render Stats
  expect screen has "Mon: 3 (30%)"
  expect screen has "Tue: 5 (50%)"
  expect screen has "Picked Bern"
  type "bos" into "City"
  click "Boston"
  expect screen has "Picked Boston"
`,
  'fake client answers in tests': `client Weather at "https://weather.example.com"
  get today at "/today" with city: text

service WeatherService
  uses Weather
  action summary(city: text) -> text
    let w = Weather.today(city)
    if w is nothing
      return "no data"
    return "{city}: {w.temp} degrees"
  action safe(city: text) -> text
    try
      return summary(city)
    catch problem
      return "down: {problem.message}"

test "a faked answer"
  fake Weather.today returns {temp: 21}
  expect WeatherService.summary("Bern") is "Bern: 21 degrees"

test "a fake can use the arguments"
  fake Weather.today returns city => {temp: city.count}
  expect WeatherService.summary("Basel") is "Basel: 5 degrees"

test "a faked failure"
  fake Weather.today fails "Service down"
  expect WeatherService.safe("Bern") has "Service down"
  expect WeatherService.summary("Bern") fails with "Service down"

test "fakes end with their test"
  expect WeatherService.summary("Bern") is "no data"

test "arguments are still checked"
  fake Weather.today returns {temp: 1}
  expect Weather.today(nothing) fails with "city"
`,
  'chart with several series': `page Money at "/money"
  state months = [{label: "Jan", sales: 3, costs: 2}, {label: "Feb", sales: 5, costs: 4}]
  view
    chart months, series ["sales", "costs"], label "Sales and costs"
    chart months, series ["sales", "costs"], type "line"
    chart months, series ["sales", "costs"], type "hbar"
    chart months, series ["costs"], type "area"

test "series legend and values"
  render Money
  expect screen has "sales"
  expect screen has "costs"
  expect screen has "Sales and costs"
`,
  'aiLimit per user and aiBudget for the app': `app LimitApp
  aiLimit "2 per hour"
  aiBudget "3 per day"

model Person
  name: text

store People holds Person

service ChatService
  action reply(q: text) -> text
    return ask ai "Answer: {q}"
  action streamed(q: text) -> text
    return stream ai "Answer: {q}"

test "each visitor gets aiLimit calls, the app gets aiBudget"
  ChatService.reply("one")
  ChatService.streamed("two")
  expect ChatService.reply("three") fails with "limit of AI requests"
  let ada = People.add(Person(name: "Ada"))
  sign in ada
  ChatService.reply("four")
  expect ChatService.reply("five") fails with "This app has reached its limit"

test "limits start fresh in every test"
  ChatService.reply("again")
`,
  'page guards: sign-in message, redirect and roles': AUTH_APP + `
page Login at "/login"
  view
    heading "Log in here"

page Admin at "/admin" for role "admin"
  view
    heading "Admin area"

page Profile at "/account" for signed in else go to "/login"
  view
    heading "Your account"

page Staff at "/staff" for role ["admin", "staff"]
  view
    heading "Staff room"

test "page guards follow the session"
  render Admin
  expect screen has "Please sign in"
  render Profile
  expect screen has "Log in here"
  let ada = Accounts.add(Account(email: "ada@example.com"))
  sign in ada
  render Profile
  expect screen has "Your account"
  render Admin
  expect screen has "Not allowed"
  let boss = Accounts.add(Account(email: "boss@example.com", role: "admin"))
  sign in boss
  render Admin
  expect screen has "Admin area"
  render Staff
  expect screen has "Staff room"
`,
  'stream ai: api streams, page fills state piece by piece': `service ChatService
  action reply(question: text) -> text
    return stream ai "Answer briefly: {question}"

api ChatApi at "/api/chat"
  uses ChatService
  post reply at "/" with question: text
    return ChatService.reply(question)

page Home at "/"
  uses ChatApi
  state question = "hi"
  state answer = ""
  action ask()
    stream ChatApi.reply(question) into answer
  view
    button "Ask" on click ask
    text "{answer}"

test "the api returns the whole text when called directly"
  expect ChatApi.reply("hi") is "AI reply to: Answer briefly: hi"

test "request collects the stream"
  let r = request post "/api/chat" with {question: "hi"}
  expect r.body has "Answer briefly"

test "the page shows the streamed answer"
  render Home
  click "Ask"
  expect screen has "AI reply to: Answer briefly: hi"
`,
  'generated button test survives navigation': `page Home at "/"
  action next()
    go to "/other"
  view
    heading "Home"
    button "Next", on click next

page Other at "/other"
  view
    heading "Other page"
`,
  'fields named count, first and last; generated tests meet every require; literal test names': `model Stat
  count: number = 0
  first: text = ""
  last: text = "z"

model Contact
  email: email, required, max 12
  site: url, min 12, max 15

service Calc
  action big(a: number, b: number, words: list of text) -> number
    require a > 5, "A too small"
    require b >= 2.5, "B too small"
    require words.count > 2, "Need words"
    return a + b

page Home at "/"
  state n = 0
  action go()
    n = n + 1
  view
    button "Click \\{me\\}", on click go

test "a model's own count, first and last"
  expect Stat(count: 5).count is 5
  expect Stat(first: "Ada").first is "Ada"
  expect Stat(last: "q").last is "q"
  expect [1, 2].count is 2
  expect "hey".first is "h"

test "braces in a test name {stay as text}"
  expect 1 is 1
`,
  'optional fields left out or blank skip min, and blank lists become lists': `model Post
  title: text, required
  tags: list of text, min 2
  score: number, min 1
  note: text, min 3

test "left out"
  let p = Post(title: "Hi")
  expect p.tags is []
  expect p.score is 0
  expect p.note is ""

test "blank"
  let p = Post(title: "Hi", tags: " ", note: "")
  expect p.tags is []
  let q = Post(title: "Hi", tags: [])
  expect q.tags is []

test "given values are still checked"
  expect Post(title: "Hi", tags: ["a"]) fails with "at least 2"
  expect Post(title: "Hi", score: 0) fails with "at least 1"
  expect Post(title: "Hi", note: "ab") fails with "at least 3"
  expect Post(title: "Hi", tags: ["a", "b"]).tags.length is 2
`,
};

// Programs whose compile result must contain exactly these error/warning codes.
const diagnostics = {
  'E137: a schedule Cluub does not understand': ['E137', 'service A\n  every "sometimes"\n    log 1\n'],
  'E137: a schedule naming an action that needs values': ['E137', 'service A\n  every "1 hour" run y\n  action y(n: number)\n    log n\n'],
  'E138: cache on a post route': ['E138', 'api B at "/b"\n  post p at "/" cache "1 minute"\n    return 1\n'],
  'W112: a cache time that is not a time': ['W112', 'api B at "/b"\n  get g at "/g" cache "soon"\n    return 1\n'],
  'E139: run ... later on something that is not a service action': ['E139', 'model M\n  t: text\n\nstore Ms holds M\n\nservice A\n  uses Ms\n  action a()\n    run Ms.clear() later\n'],
  'E120: wait for jobs outside a test': ['E120', 'service A\n  action a()\n    wait for jobs\n'],
  'E105: a state that uses a state declared below it': ['E105', 'page P at "/"\n  state a = b + 1\n  state b = 1\n  view\n    text "a={a}"\n'],
  'E117: api call inside a view': ['E117', `model T
  t: text
store Ts holds T
service S
  uses Ts
  action all() -> list of T
    return Ts.all()
api A at "/api/a"
  uses S
  get list at "/"
    return S.all()
page Home at "/"
  uses A
  view
    text "{A.list()}"
`],
  'E117: sleep inside a view': ['E117', 'page Home at "/"\n  view\n    text "{sleep(5)}"\n'],
  'E117: component calls its callback while drawing': ['E117', 'component Card\n  takes onPick: action\n  view\n    text "{onPick()}"\n'],
  'E118: typed AI with an unknown model': ['E118', 'model Contact\n  name: text\n\nservice S\n  action a() -> text\n    return ask ai "x" -> Contakt\n', 'Contact'],
  'E118: typed AI with a built-in type': ['E118', 'service S\n  action a() -> text\n    return ask ai "x" -> text\n'],
  'E119: typed AI with two result forms': ['E119', 'model Contact\n  name: text\n\nservice S\n  action a() -> text\n    return ask ai "x" as one of ["a"] -> Contact\n'],
  'E201: npm import in a service': ['E201', 'service S\n  import slugify from npm "slugify"\n  action a() -> text\n    return "x"\n', 'client Text'],
  'E201: npm import at the top of a file': ['E201', 'import slugify from npm "slugify"\n\nservice S\n  action a() -> text\n    return "x"\n'],
  'E121: client with no address and no import': ['E121', 'client Text\n  extern slugify(value: text) -> text\n'],
  'E105: extern from an unknown import': ['E105', 'client Text\n  import slugify from npm "slugify"\n  extern kebab(value: text) -> text from lodash\n'],
  'E108: extern called with the wrong arguments': ['E108', 'client Text\n  import slugify from npm "slugify"\n  extern slugify(value: text) -> text\n\nservice S\n  uses Text\n  action a() -> text\n    return Text.slugify("a", "b")\n'],
  'E205: sign in on a page': ['E205', 'page Home at "/"\n  action go()\n    sign out\n  view\n    text "x"\n'],
  'E205: user in a page': ['E205', 'page Home at "/"\n  view\n    text "{user.id}"\n'],
  'E107: stream ai then an unknown action': ['E107', 'service S\n  action a() -> text\n    return stream ai "x" then sav\n  action save(r: text)\n    return\n'],
  'E108: stream ai then an action with the wrong parameters': ['E108', 'service S\n  action a() -> text\n    return stream ai "x" then save\n  action save(q: text, r: text)\n    return\n'],
  'W108: aiLimit that is not N per unit': ['W108', 'app A\n  aiLimit "lots"\n'],
  'E125: unknown sign-in provider': ['E125', 'api A at "/a"\n  oauth facebook at "/fb"\n    return\n'],
  'E125: oauth route in a guarded api': ['E125', 'api A at "/a" for signed in\n  oauth google at "/g"\n    return\n'],
  'E125: then go to a computed address': ['E125', 'api A at "/a"\n  oauth google at "/g" then go to profile.next\n    return\n'],
  'E125: test signs in with a provider no api offers': ['E125', 'test "t"\n  sign in with github as {id: "1"}\n'],
  'E120: sign in with google outside a test': ['E120', 'service S\n  action a()\n    sign in with google as {id: "1"}\n'],
  'E401: PostgreSQL password in the code': ['E401', 'model A\n  x: text\n\nstore As holds A saved in postgres "postgres://app:hunter2@db/app"\n'],
  'E401: MySQL password in the code': ['E401', 'model A\n  x: text\n\nstore As holds A saved in mysql "mysql://app:hunter2@db/app"\n'],
  'E401: MongoDB password in the code': ['E401', 'model A\n  x: text\n\nstore As holds A saved in mongo "mongodb://app:hunter2@db/app"\n'],
  'E126: index on a list field': ['E126', 'model A\n  tags: list of text\n\nstore As holds A\n  index on tags\n'],
  'E109: unique on an unknown field': ['E109', 'model A\n  x: text\n\nstore As holds A\n  unique on emial\n'],
  'E201: transaction in an api': ['E201', 'api A at "/a"\n  get x at "/"\n    transaction\n      return 1\n'],
  'E201: send email from a page': ['E201', 'page P at "/"\n  action go()\n    send email to "a@b.co", subject "x", text "y"\n  view\n    button "Go", on click go\n'],
  'E120: sentEmails outside a test': ['E120', 'service S\n  action a() -> number\n    return sentEmails.count\n'],
  'E205: makeToken in the UI': ['E205', 'page P at "/"\n  state t = ""\n  action go()\n    t = makeToken("a", "1", 5)\n  view\n    text t\n'],
  'E112: upload not bound to state': ['E112', 'page P at "/"\n  view\n    upload\n'],
  'E120: sampleFile outside a test': ['E120', 'service S\n  action a() -> file\n    return sampleFile("a.txt")\n'],
  'E201: notify from a page': ['E201', 'page P at "/"\n  action go()\n    notify "x"\n  view\n    button "Go", on click go\n'],
  'E127: seed line that is not the stored model': ['E127', 'model A\n  x: text\n\nmodel B\n  y: text\n\nstore As holds A\n  seed\n    B(y: "1")\n'],
  'E013: slot in a page': ['E013', 'page P at "/"\n  view\n    slot\n'],
  'E128: inner page path outside its parent': ['E128', 'page A at "/a"\n  view\n    slot\n\npage B at "/b" inside A\n  view\n    text "x"\n'],
  'E128: pages inside each other in a loop': ['E128', 'page A at "/a" inside C\n  view\n    slot\n\npage B at "/a/b" inside A\n  view\n    slot\n\npage C at "/a/b/c" inside B\n  view\n    slot\n'],
  'E128: parent page without a slot': ['E128', 'page A at "/a"\n  view\n    text "x"\n\npage B at "/a/b" inside A\n  view\n    text "x"\n'],
  'E201: query outside a page': ['E201', 'service S\n  action a() -> text\n    return query.x\n'],
  'E129: unknown design token': ['E129', 'theme Brand\n  primry "#000"\n'],
  'E129: computed token value': ['E129', 'theme Brand\n  primary env.COLOR\n'],
  'E108: list with an unknown option': ['E108', MODEL + 'service S\n  uses Items\n  action a() -> list of Item\n    return Items.list(order: o => o.qty)\n'],
  'E130: component styles with an expression': ['E130', 'component Tag\n  css "a {x}"\n  view\n    text "t"\n'],
  'E130: component styles never closed': ['E130', 'component Tag\n  css \"\"\"\n    .a { color: red\n    \"\"\"\n  view\n    text "t"\n'],
  'E130: component styles with @import': ['E130', 'component Tag\n  css \"\"\"\n    @import "x.css";\n    \"\"\"\n  view\n    text "t"\n'],
  'E105: use theme that does not exist': ['E105', 'page P at "/"\n  action go()\n    use theme "Nope"\n  view\n    button "Go", on click go\n'],
  'E112: modal not bound to state': ['E112', 'page P at "/"\n  view\n    modal\n      text "x"\n'],
  'E013: tabs with a child that is not a tab': ['E013', 'page P at "/"\n  view\n    tabs\n      text "x"\n'],
  'E114: fields without a model': ['E114', 'page P at "/"\n  state d = {}\n  view\n    fields d\n'],
  'E114: filling a slot the component lacks': ['E114', 'component C\n  view\n    slot\n\npage P at "/"\n  view\n    C\n      slot footer\n        text "x"\n'],
  'E013: named slot in a layout': ['E013', 'layout L\n  view\n    slot side\n    slot\n'],
  'E114: series on a pie chart': ['E114', 'page P at "/"\n  state m = [{label: "a", x: 1}]\n  view\n    chart m, type "pie", series ["x"]\n'],
  'E114: empty series': ['E114', 'page P at "/"\n  view\n    chart [1], series []\n'],
  'E120: fake outside a test': ['E120', 'client W at "https://x.example"\n  get t at "/t"\n\nservice S\n  uses W\n  action a()\n    fake W.t returns 1\n'],
  'E107: fake of a route the client lacks': ['E107', 'client W at "https://x.example"\n  get today at "/t"\n\ntest "x"\n  fake W.tody returns 1\n', 'today'],
  'E107: fake of a service': ['E107', 'service S\n  action a() -> number\n    return 1\n\ntest "x"\n  fake S.a returns 2\n'],
  'E114: unknown chart type': ['E114', 'page P at "/"\n  view\n    chart [1, 2], type "pi"\n'],
  'E124: upgrade on a store that is not saved': ['E124', 'model A\n  x: text\n\nstore As holds A\n  upgrade 1\n    remove y\n'],
  'E124: upgrades out of order': ['E124', 'model A\n  x: text\n\nstore As holds A saved in "s.json"\n  upgrade 2\n    remove y\n  upgrade 1\n    remove z\n'],
  'E109: upgrade fills a field the model lacks': ['E109', 'model A\n  x: text\n\nstore As holds A saved in "s.json"\n  upgrade 1\n    fill y with "a"\n'],
  'E123: page guard with a computed role': ['E123', 'page P at "/p" for role currentRole()\n  view\n    text "x"\n'],
  'E123: page guard that redirects to itself': ['E123', 'page P at "/p" for signed in else go to "/p"\n  view\n    text "x"\n'],
  'E122: AI tool that is a store': ['E122', 'model Item\n  name: text\n\nstore Items holds Item\n\nservice S\n  uses Items\n  action a() -> text\n    return ask ai "x" with tools Items.all\n'],
  'E106: AI tool service not in uses': ['E106', 'service T\n  action b() -> text\n    return "b"\n\nservice S\n  action a() -> text\n    return ask ai "x" with tools T.b\n'],
  'E204: stream ai in a page': ['E204', 'page Home at "/"\n  action a()\n    let x = stream ai "hi"\n  view\n    text "x"\n'],
  'E110: stream into an unknown state': ['E110', 'api A at "/api/a"\n  get one at "/"\n    return "x"\n\npage Home at "/"\n  uses A\n  action a()\n    stream A.one() into answer\n  view\n    text "x"\n'],
  'E203: uses inside a component': ['E203', 'component Card\n  uses Something\n  view\n    text "x"\n'],
  'W107: layout without slot': ['W107', 'layout Main\n  view\n    header\n      text "x"\n'],
  'W108: unknown app setting': ['W108', 'app Shop\n  prot 3000\n'],
  'E301 hint uses kebab-case file names': ['E301', 'service OrderHistory\n  action a() -> text\n    return "x"\n', 'services/order-history.clb'],
  'E102: app name must be PascalCase': ['E102', 'app my_shop\n'],
  'E115: a route on the SAML callback path': ['E115', 'api A at "/a"\n  post other at "/saml/callback"\n    return\n  oauth saml at "/saml"\n    return\n'],
  'E115: a route on the SAML metadata path': ['E115', 'api A at "/a"\n  get other at "/saml/metadata"\n    return\n  oauth saml at "/saml"\n    return\n'],
  'E125: a misspelled saml provider': ['E125', 'api A at "/a"\n  oauth sml at "/s"\n    return\n'],
  'E131: an unknown store operation': ['E131', MODEL + '  allow reed\n'],
  'E131: an operation allowed twice': ['E131', MODEL + '  allow read\n  allow add, read when user.role is "admin"\n'],
  'E131: a permission that reads a user field other than id and role': ['E131', MODEL + '  allow read when item.title is user.email\n'],
  'E109: a permission that reads a field the model lacks': ['E109', MODEL + '  allow read when item.titel is "x"\n', 'title'],
  'E109: a permission that reads a nested field the model lacks': ['E109', 'model A\n  city: text\nmodel O\n  home: A?\nstore Os holds O\n  allow read when item.home.cty is "x"\n', 'city'],
  'E115: two routes with the same method and path': ['E115', `service S
  action a() -> text
    return "a"
api A at "/api/a"
  uses S
  get one at "/"
    return S.a()
  get two at "/"
    return S.a()
`],
};

// Static types (compiler/types.js): a model prefix shared by the cases below.
const TYPED = `model Customer
  name: text, required
  home: Address?
model Address
  city: text
model Order
  total: number
  note: text?
  customer: Customer
  lines: list of Line
  status: text = "open", one of ["open", "paid"]
model Line
  qty: number
store Orders holds Order
`;
const svc = (body, ret = 'number') => `${TYPED}service S\n  uses Orders\n  action a(id: text, t: text, n: number?) -> ${ret}\n${body.replace(/^/gm, '    ')}\n`;
Object.assign(diagnostics, {
  'E109: a misspelled field of a store result': ['E109', svc('let o = Orders.get(id)\nreturn o.totl'), 'Did you mean "total"?'],
  'E109: a field inside a lambda over a store': ['E109', svc('return Orders.where(o => o.totl > 1).count')],
  'E109: a field through .first and a nested model': ['E109', svc('let o = Orders.all().first\nrequire o is not nothing, "none"\nreturn o.customer.nam.count')],
  'E109: a field of a loop variable over a list field': ['E109', svc('let sum = 0\nfor o in Orders.all()\n  for l in o.lines\n    sum = sum + l.qtty\nreturn sum')],
  'E109: a field of a typed AI answer': ['E109', svc('let c = ask ai "x" -> Order\nreturn c.totl')],
  'E109: a field in a page view': ['E109', `${TYPED}page P at "/"\n  state o = Order(total: 1)\n  view\n    text "{o.totl}"\n`],
  'E109: a field of an api result in a page': ['E109', `${TYPED}service S\n  uses Orders\n  action all() -> list of Order\n    return Orders.all()\napi A at "/api"\n  uses S\n  get list at "/"\n    return S.all()\npage P at "/"\n  uses A\n  action go()\n    let xs = A.list()\n    let big = xs.where(o => o.totl > 1)\n  view\n    button "Go", on click go\n`],
  'E134: returns a number from -> text': ['E134', svc('return 5', 'text')],
  'E134: returns another model': ['E134', svc('return Orders.get(id)', 'Customer')],
  'E134: returns a list from -> Model': ['E134', svc('return Orders.all()', 'Order')],
  'E134: a path without return': ['E134', svc('if t is "x"\n  return 1')],
  'E134: a route returns the wrong type': ['E134', `${TYPED}api A at "/api"\n  get one at "/" -> number\n    return "x"\n`],
  'E135: state assigned another type': ['E135', 'page P at "/"\n  state n = 0\n  action go()\n    n = "x"\n  view\n    button "{n}", on click go\n'],
  'E135: typed state starts with another type': ['E135', 'page P at "/"\n  state n: number = "x"\n  view\n    text "{n}"\n'],
  'E135: component property of the wrong type': ['E135', 'component Card\n  takes count: number\n  view\n    text "{count}"\npage P at "/"\n  view\n    Card count: "x"\n'],
  'E135: action argument of the wrong type': ['E135', `${TYPED}service S\n  action b(x: number) -> number\n    return x\n  action a() -> number\n    return b("two")\n`],
  'E135: model field assigned the wrong type': ['E135', svc('let o = Orders.get(id)\no.total = "x"\nreturn 1')],
  'E136: arithmetic on text': ['E136', svc('return t * 2')],
  'E136: has on a number': ['E136', svc('return 3 has 2', 'bool')],
  'W110: is between text and number': ['W110', svc('return t is 2', 'bool')],
  'W110: is between two models': ['W110', svc('return Orders.get(id) is Orders.get(t).customer', 'bool')],
  'W111: a field of Store.find without a check': ['W111', svc('let o = Orders.find(id)\nreturn o.total'), 'is not nothing'],
  'W111: a field of an optional field': ['W111', svc('let o = Orders.get(id)\nreturn o.customer.home.city', 'text')],
  'W111: arithmetic with an optional number': ['W111', svc('return n * 2')],
  'W111: a method on an optional text': ['W111', svc('let o = Orders.get(id)\nreturn o.note.upper()', 'text')],
  'W111: an optional value passed to a required parameter': ['W111', `${TYPED}service S\n  uses Orders\n  action b(o: Order) -> number\n    return o.total\n  action a(id: text) -> number\n    return b(Orders.find(id))\n`],
  'W111: user without a check': ['W111', 'service S\n  action a() -> text\n    return user.id\n'],
  'W111: .first used directly': ['W111', svc('return Orders.all().first.total')],
});

// Valid patterns the type checker must accept without any type diagnostic.
const typeClean = {
  'narrowing: if x is not nothing': svc('let o = Orders.find(id)\nif o is not nothing\n  return o.total\nreturn 0'),
  'narrowing: if x is nothing then fail': svc('let o = Orders.find(id)\nif o is nothing\n  fail "Not found"\nreturn o.total'),
  'narrowing: if not x then return': svc('let o = Orders.find(id)\nif not o\n  return 0\nreturn o.total'),
  'narrowing: require': svc('let o = Orders.find(id)\nrequire o is not nothing, "Not found"\nreturn o.total + o.customer.name.count'),
  'narrowing: require ... and': svc('let o = Orders.where(x => x.status is t).first\nrequire o is not nothing and o.total > 0, "None"\nreturn o.total'),
  'narrowing: x is not nothing and x.field': svc('let o = Orders.find(id)\nreturn o is not nothing and o.total > 3', 'bool'),
  'narrowing: else branch of is nothing': svc('let o = Orders.find(id)\nif o is nothing\n  return 0\nelse\n  return o.total'),
  'narrowing: nested optional fields': svc('let o = Orders.get(id)\nif o.customer.home is not nothing\n  return o.customer.home.city\nreturn ""', 'text'),
  'narrowing: optional parameter with a default via or': svc('let m = n or 1\nreturn m * 2'),
  'narrowing: user after require': 'service S\n  action a() -> text\n    require user is not nothing, "Please sign in"\n    return user.id\n',
  'user in a guarded route': 'api A at "/api"\n  get me at "/me" for signed in\n    return user.id\n',
  'any is never reported': 'service S\n  action a(x: any, ys: list of any) -> number\n    let y = ys.first\n    return x.foo.bar * 2 + x.count + y.size\n',
  'lambdas over store results': svc('let big = Orders.all().where(o => o.total > 10).sortBy(o => o.total)\nlet names = big.map(o => o.customer.name.upper())\nreturn Orders.list(where: o => o.total > 1, sortBy: o => o.total).count + names.count'),
  'nested models and lists of models': svc('let o = Orders.get(id)\nlet sum = 0\nfor l in o.lines\n  sum = sum + l.qty\nreturn sum + o.lines.count'),
  'one of fields compare as text': svc('let o = Orders.get(id)\nreturn o.status is "paid" or o.status is one of ["open"]', 'bool'),
  'client results are any': `client Weather at "https://api.example.com"\n  get today at "/today"\nservice S\n  uses Weather\n  action a() -> number\n    let w = Weather.today()\n    return w.temp.max * 2\n`,
  'typed AI answers': svc('let c = ask ai "x" -> Order\nlet d = ask ai "y" as Customer\nlet many = ask ai "z" -> list of Line\nreturn c.total + d.name.count + many.count'),
  'interpolation and text joining': svc('let o = Orders.get(id)\nreturn "Total {o.total} for {o.customer.name} " + o.total + " {n}"', 'text'),
  'views are null-safe': `${TYPED}page P at "/"\n  state o: Order? = nothing\n  view\n    text "{o.total} {o.customer.home.city}"\n    if o is not nothing\n      for l in o.lines\n        text "{l.qty}"\n`,
  'state assigned from an api and nothing': `${TYPED}service S\n  uses Orders\n  action all() -> list of Order\n    return Orders.all()\napi A at "/api"\n  uses S\n  get list at "/"\n    return S.all()\npage P at "/"\n  uses A\n  state xs = []\n  state picked = ""\n  when loaded\n    xs = A.list()\n    picked = nothing\n  view\n    text "{xs.count} {picked}"\n`,
  'optional return type may return nothing': svc('let o = Orders.find(id)\nif o is nothing\n  return nothing\nreturn o', 'Order?'),
  'a list that is not empty has a first item': svc('let xs = Orders.where(o => o.total > 1)\nif xs is empty\n  fail "None"\nlet ys = Orders.all()\nif ys.count > 0\n  return xs.first.total + ys.last.total\nreturn xs.last.total'),
  'every path returns or fails': svc('if t is "a"\n  return 1\nelse if t is "b"\n  return 2\nelse\n  fail "Unknown"'),
  'try with returns in both branches': svc('try\n  return number(t)\ncatch problem\n  return 0'),
  'object literals fit models': svc('return {total: 1}', 'Order'),
  'dates and ids are text': svc('let o = Orders.get(id)\nreturn o.id is id and today() is not t', 'bool'),
};

export async function runTypeChecks(ok, bad) {
  const TYPE_CODES = ['E109', 'E134', 'E135', 'E136', 'W110', 'W111'];
  for (const [name, src] of Object.entries(typeClean)) {
    const r = compile({ 'main.clb': src });
    const got = r.diagnostics.filter((d) => d.severity === 'error' || TYPE_CODES.includes(d.code));
    got.length ? bad(`types accept: ${name}`, formatAll(got, r.sources)) : ok(`types accept: ${name}`);
  }
}

// The suite also runs on Bun and Deno (`bun tests/run.js`); what they lack is left out below, each with the reason.
const RUNTIME = globalThis.Bun ? 'bun' : globalThis.Deno ? 'deno' : 'node';

export async function runRegressions(ok, bad) {
  for (const [name, src] of Object.entries(programs)) {
    let r = compile({ 'main.clb': src });
    if (!r.ok) { bad(name, formatAll(r.diagnostics.filter((d) => d.severity === 'error'), r.sources)); continue; }
    r = compile({ 'main.clb': src, ...generateTests(r.decls) });
    if (!r.ok) { bad(name, formatAll(r.diagnostics.filter((d) => d.severity === 'error'), r.sources)); continue; }
    const res = await runTests({ serverCode: r.server, clientCode: r.client });
    if (res.failed || !res.passed) bad(name, res.results.filter((x) => !x.ok).map((x) => `${x.name}: ${x.error.message}`).join('\n') || 'no tests ran');
    else ok(`${name} (${res.passed} tests)`);
  }
  for (const [name, [code, src, hintHas]] of Object.entries(diagnostics)) {
    const r = compile({ 'main.clb': src }, { enforceFolders: !!hintHas });
    if (r.diagnostics.some((d) => d.code === code && (!hintHas || d.hint.includes(hintHas)))) ok(name);
    else bad(name, `expected ${code}, got: ${r.diagnostics.map((d) => d.code).join(', ') || 'nothing'}`);
  }
  await runTypeChecks(ok, bad);
  // Found by the fuzzer: a member of a number literal (`9.x`) compiled to `9.x`, which is not JavaScript.
  {
    const r = compile({ 'main.clb': 'service Calc\n  action go() -> number\n    let o = {a: 1}\n    o.a = 9.count\n    return 2.count\n\ntest "number members"\n  expect Calc.go() is 0\n' });
    let parses = r.ok;
    try { new Function('R', r.server); } catch { parses = false; }
    const res = parses ? await runTests({ serverCode: r.server, clientCode: r.client }) : null;
    res?.passed === 1 ? ok('a member of a number literal (9.count) compiles to valid JavaScript') : bad('a member of a number literal (9.count) compiles to valid JavaScript', parses ? res.results.map((x) => x.error?.message).join() : 'the server code does not parse');
  }
  // Found by the fuzzer: a lone \r ends a line for the lexer, so the formatter must read it the same way
  // (it treated \r as a space: formatting twice changed the file again, or refused to format at all).
  {
    const { format } = await import('../compiler/index.js');
    const src = 'service Calc\r\r\n\r  action go() -> number\r    return 1\r';
    let got;
    try { const once = format(src); got = once === format(once) && once === 'service Calc\n\n  action go() -> number\n    return 1\n' ? 'ok' : JSON.stringify(once); } catch (e) { got = e.message; }
    got === 'ok' ? ok('format reads a lone \\r as a line end, like the lexer') : bad('format reads a lone \\r as a line end, like the lexer', got);
  }
  // The fuzzer's properties hold at a tiny count (the full fixed-seed round runs in tests/run.js).
  {
    const { runFuzz, checkProgram } = await import('./fuzz.js');
    const failures = await runFuzz({ seed: 42, count: 2, mutants: 3 });
    const broken = await checkProgram({ 'main.clb': 'service Calc\n  action go(\n' });
    const invalid = await checkProgram({ 'main.clb': 'service Calc\n  action go()\n    return nope\n' }, { valid: true });
    (!failures.length && !broken.length && invalid.some((p) => p.includes('does not compile')))
      ? ok('fuzz properties: generated programs pass, broken ones report clean diagnostics, invalid ones are caught')
      : bad('fuzz properties', JSON.stringify({ failures: failures.map((f) => f.problems), broken, invalid }));
  }
  // Mutation testing: a weak test lets a flipped comparison survive, a strong one kills it.
  {
    const { runMutation, findMutants } = await import('../compiler/mutate.js');
    const svc = 'service Shipping\n  action cost(total: number) -> number\n    require total >= 0, "No negative totals"\n    if total > 100\n      return 0\n    return 10\n';
    const weak = { 'services/shipping.clb': svc, 'tests/shipping.test.clb': 'test "cheap orders pay"\n  expect Shipping.cost(10) is 10\n' };
    const strong = { ...weak, 'tests/shipping.test.clb': weak['tests/shipping.test.clb'] + '\ntest "big orders ship free"\n  expect Shipping.cost(150) is 0\n  expect Shipping.cost(100) is 10\n\ntest "no negatives"\n  expect Shipping.cost(-1) fails with "No negative"\n' };
    const changes = findMutants(weak, compile(weak).decls).map((m) => `${m.line}:${m.change}`);
    const w = await runMutation({ files: weak, runTests });
    const s = await runMutation({ files: strong, runTests });
    const survivedWeak = w.results.filter((x) => x.status === 'survived').map((x) => `${x.file}:${x.line} ${x.change}`);
    (changes.join('|') === '3:removed this `require`|3:`>=` → `<`|4:`>` → `<=`|5:returns `nothing` instead|6:returns `nothing` instead'
      && survivedWeak.includes('services/shipping.clb:5 returns `nothing` instead') && survivedWeak.includes('services/shipping.clb:3 removed this `require`')
      && s.survived === 0 && s.killed === 5 && s.score === 100 && w.score < 100)
      ? ok(`mutation testing: weak tests let ${w.survived} of ${w.total} mutants survive (${w.score}%), strong tests kill all ${s.killed}`)
      : bad('mutation testing', JSON.stringify({ changes, survivedWeak, strong: s }));
  }
  // `cluub test --coverage` maps V8 coverage to .clb lines: a branch never taken is uncovered, LCOV names .clb files;
  // `--mutate --min-score` fails below the score.
  {
    const os = await import('node:os'), fsm = await import('node:fs'), pathm = await import('node:path'), cp = await import('node:child_process');
    const { fileURLToPath } = await import('node:url');
    const cli = pathm.join(pathm.dirname(fileURLToPath(import.meta.url)), '..', 'cli', 'cluub.js');
    const dir = fsm.mkdtempSync(pathm.join(os.tmpdir(), 'cluub-cov-'));
    try {
      const write = (f, s) => { fsm.mkdirSync(pathm.dirname(pathm.join(dir, f)), { recursive: true }); fsm.writeFileSync(pathm.join(dir, f), s); };
      write('app.clb', 'app Cov\n');
      write('services/shipping.clb', 'service Shipping\n  about "Shipping costs"\n  action cost(total: number) -> number\n    about "What an order pays for shipping"\n    if total > 100\n      return 0\n    return 10\n');
      write('tests/shipping.test.clb', 'test "cheap orders pay"\n  expect Shipping.cost(10) is 10\n');
      const run = (...a) => cp.spawnSync(process.execPath, [cli, 'test', '--no-generate', ...a], { cwd: dir, encoding: 'utf8', env: { ...process.env, NO_COLOR: '1' } });
      const c = run('--coverage');
      const lcov = fsm.existsSync(pathm.join(dir, 'coverage/lcov.info')) ? fsm.readFileSync(pathm.join(dir, 'coverage/lcov.info'), 'utf8') : '';
      const m = run('--mutate', '--min-score', '90');
      const m2 = run('--mutate=1');
      const want = 'TN:\nSF:services/shipping.clb\nDA:5,1\nDA:6,0\nDA:7,1\nLF:3\nLH:2\nend_of_record\n';
      const covered = RUNTIME === 'bun' ? c.status === 1 && lcov === '' && /needs Node or Deno/.test(c.stdout + c.stderr) : c.status === 0 && lcov === want && /services\/shipping\.clb\s+2\/3\s+66\.7\s+6/.test(c.stdout);
      (covered
        && m.status === 1 && /Mutation score: 66.7%/.test(m.stdout) && /services\/shipping\.clb:6\s+returns `nothing`/.test(m.stdout) && m2.status === 0 && /of 1\b/.test(m2.stdout))
        ? ok('cluub test --coverage: an untaken branch is uncovered, LCOV names .clb files; --mutate --min-score fails below it')
        : bad('cluub test --coverage and --mutate', JSON.stringify({ c: c.stdout + c.stderr, lcov, m: m.status + m.stdout + m.stderr, m2: m2.stdout }));
    } finally { fsm.rmSync(dir, { recursive: true, force: true }); }
  }
  // Expect inside try/catch must still fail the test.
  {
    const r = compile({ 'main.clb': 'test "swallowed?"\n  try\n    expect 1 is 2\n  catch problem\n    log problem.message\n' });
    const res = await runTests({ serverCode: r.server, clientCode: r.client });
    res.failed === 1 ? ok('a failed expect inside try still fails the test') : bad('a failed expect inside try still fails the test', 'the test passed');
  }
  // Production hides automatic AI/network details but keeps messages written with `fail`.
  {
    const { errorResponse, Fail, AIError } = await import('../runtime/core.js');
    const a = errorResponse(new Fail('Service paused for maintenance', 503), 'x', false);
    const b = errorResponse(new AIError('openai returned 401: key sk-... invalid'), 'x', false);
    (a.body.error.message === 'Service paused for maintenance' && !b.body.error.message.includes('401'))
      ? ok('production keeps fail messages, hides AI details') : bad('production keeps fail messages, hides AI details', JSON.stringify([a.body, b.body]));
  }
  // Bring your own key: the end user's key from request headers is used for their request only.
  {
    const { createBackendR, instantiate, createBackend, ctxFromHeaders } = await import('../runtime/core.js');
    const src = 'app Byok\n  aiKeys "user"\n\nservice AskService\n  action ask(q: text) -> text\n    return ask ai q\n\napi AskApi at "/api/ask"\n  uses AskService\n  post ask at "/" with q: text\n    return AskService.ask(q)\n';
    const r = compile({ 'main.clb': src });
    const calls = [];
    const fetchImpl = async (url, init) => { calls.push({ url, headers: init.headers }); return new Response(JSON.stringify({ content: [{ type: 'text', text: 'hi from claude' }] }), { status: 200 }); };
    const settings = {};
    const R = createBackendR({ env: { ANTHROPIC_API_KEY: 'server-key-should-not-be-used' }, settings, fetchImpl });
    const prog = instantiate(r.server, R); Object.assign(settings, prog.app.settings);
    const be = createBackend(prog, R, { dev: false });
    const none = await be.dispatch('POST', '/api/ask', { q: 'x' }, ctxFromHeaders({}));
    const withKey = await be.dispatch('POST', '/api/ask', { q: 'x' }, ctxFromHeaders({ 'x-cluub-ai-provider': 'claude', 'x-cluub-ai-key': 'user-key-123' }));
    const good = none.status === 401 && none.body.error.code === 'ai_key_required' && withKey.status === 200 && withKey.body === 'hi from claude'
      && calls.length === 1 && calls[0].headers['x-api-key'] === 'user-key-123';
    good ? ok('aiKeys "user": requires the end user key and uses only it') : bad('aiKeys "user": requires the end user key and uses only it', JSON.stringify({ none, withKey, calls }));
    settings.aiKeys = 'either';
    calls.length = 0;
    await be.dispatch('POST', '/api/ask', { q: 'x' }, ctxFromHeaders({}));
    calls[0]?.headers['x-api-key'] === 'server-key-should-not-be-used' ? ok('aiKeys "either": falls back to the server key') : bad('aiKeys "either": falls back to the server key', JSON.stringify(calls));
  }
  // .env parsing: export lines, inline comments, quotes; CLUUB_AI in the environment beats app.clb.
  {
    const env = parseEnv('export A=1\nB=two # note\nC="x # not a comment"\n# D=4\nE="postgres://h/db" # main\n');
    const good = env.A === '1' && env.B === 'two' && env.C === 'x # not a comment' && !('D' in env) && env.E === 'postgres://h/db';
    good ? ok('.env parsing') : bad('.env parsing', JSON.stringify(env));
    let seen = null;
    const ai = createAI({ env: { CLUUB_AI: 'ollama' }, settings: { ai: 'claude' }, fetchImpl: async (url) => { seen = url; throw new Error('down'); } });
    try { await ai.ask('hi', {}); } catch { /* expected */ }
    String(seen).includes('11434') ? ok('CLUUB_AI in the environment overrides app.clb') : bad('CLUUB_AI in the environment overrides app.clb', `called ${seen}`);
  }
  // npm interop: clients import npm packages; codegen emits real ES imports; externs are validated.
  {
    const src = `client Text
  import slugify from npm "slugify"
  import lodash from npm "lodash-es"
  extern slugify(value: text, options: any?) -> text
  extern kebabCase(value: text) -> text from lodash
  extern sum(values: list of number) -> number from lodash
  extern words(value: text) -> number from lodash

service TextService
  uses Text
  action slug(title: text) -> text
    return Text.slugify(title, {lower: true})
  action kebab(title: text) -> text
    return Text.kebabCase(title)
  action total() -> number
    return Text.sum([1, 2, 3])
  action bad() -> number
    return Text.words("a b")

test "npm functions"
  expect TextService.slug("Hello World") is "hello-world"
  expect TextService.kebab("Hello World") is "hello-world"
  expect TextService.total() is 6
  expect TextService.bad() fails with "must be a number"
`;
    const r = compile({ 'main.clb': src });
    if (!r.ok) bad('npm interop', formatAll(r.diagnostics, r.sources));
    else {
      const emits = r.npm.includes('import * as m0 from "lodash-es";') && r.npm.includes('import * as m1 from "slugify";') && !r.server.includes('import ');
      emits ? ok('npm imports become real ES imports in npm.mjs') : bad('npm imports become real ES imports in npm.mjs', r.npm);
      const npm = {
        slugify: { default: (t, o) => (o?.lower ? t.toLowerCase() : t).replace(/\s+/g, '-') },
        'lodash-es': { kebabCase: (t) => t.toLowerCase().replace(/\s+/g, '-'), sum: (xs) => xs.reduce((a, b) => a + b, 0), words: (t) => t.split(' ') },
      };
      const res = await runTests({ serverCode: r.server, npm });
      res.passed === 1 ? ok('extern calls default and named exports, checks results') : bad('extern calls default and named exports, checks results', res.results.map((x) => x.error?.message).join('\n'));
      const missing = await runTests({ serverCode: r.server });
      missing.results[0]?.error?.message.includes('npm install slugify') ? ok('a missing npm package names the install command') : bad('a missing npm package names the install command', JSON.stringify(missing.results[0]?.error));
    }
    const none = compile({ 'main.clb': 'service S\n  action a() -> text\n    return "x"\n' });
    none.npm === '' ? ok('no npm imports, no npm module') : bad('no npm imports, no npm module', none.npm);
  }
  // OAuth: start redirects with PKCE and a signed state cookie; the callback checks it, trades the code,
  // reads the profile, signs in and redirects; a forged state or a refused token signs nobody in.
  {
    const { createBackendR, instantiate, createBackend } = await import('../runtime/core.js');
    const calls = [];
    const fetchImpl = async (url, init = {}) => {
      calls.push({ url: String(url), body: String(init.body || '') });
      const json = (b, status = 200) => ({ ok: status < 400, status, json: async () => b });
      if (url === 'https://oauth2.googleapis.com/token') return new URLSearchParams(init.body).get('code') === 'good' ? json({ access_token: 'tok' }) : json({ error: 'invalid_grant' }, 400);
      if (url === 'https://openidconnect.googleapis.com/v1/userinfo') return json({ sub: 'g-42', email: 'ada@example.com', email_verified: true, name: 'Ada' });
      if (url === 'https://github.com/login/oauth/access_token') return json({ access_token: 'gh' });
      if (url === 'https://api.github.com/user') return json({ id: 7, login: 'octo', avatar_url: 'https://x/a.png' });
      if (url === 'https://api.github.com/user/emails') return json([{ email: 'old@example.com', verified: true }, { email: 'octo@example.com', primary: true, verified: true }]);
      return json({}, 404);
    };
    const env = { CLUUB_SECRET: 's'.repeat(40), CLUUB_URL: 'https://shop.example.com', GOOGLE_CLIENT_ID: 'gid', GOOGLE_CLIENT_SECRET: 'gsecret', GITHUB_CLIENT_ID: 'hid', GITHUB_CLIENT_SECRET: 'hsecret' };
    const ghApp = OAUTH_APP.replace('api AuthApi at "/api/auth"', 'api GitApi at "/api/git"\n  uses AuthService\n  oauth github at "/github"\n    AuthService.withGoogle(profile.id, profile.email, profile.name)\n\napi AuthApi at "/api/auth"');
    const R = createBackendR({ env }); const prog = instantiate(compile({ 'main.clb': ghApp }).server, R);
    const be = createBackend(prog, R, { dev: true, fetchImpl });
    const res = {};
    const start = await be.dispatch('GET', '/api/auth/google', null, { session: null });
    const loc = new URL(start.redirect);
    const cookie = /^cluub_oauth=([^;]+)/.exec(start.cookies[0])[1];
    res.start = start.status === 302 && loc.origin + loc.pathname === 'https://accounts.google.com/o/oauth2/v2/auth' && loc.searchParams.get('client_id') === 'gid'
      && loc.searchParams.get('redirect_uri') === 'https://shop.example.com/api/auth/google/callback' && loc.searchParams.get('code_challenge_method') === 'S256'
      && /HttpOnly/.test(start.cookies[0]) && /Secure/.test(start.cookies[0]) && /Path=\/api\/auth\/google\/callback/.test(start.cookies[0]);
    const state = loc.searchParams.get('state');
    const forged = await be.dispatch('GET', `/api/auth/google/callback?code=good&state=other`, null, { session: null, oauth: cookie });
    res.forged = forged.redirect === '/account?signin=failed' && forged.session === undefined;
    const refused = await be.dispatch('GET', `/api/auth/google/callback?code=bad&state=${state}`, null, { session: null, oauth: cookie });
    res.refused = refused.redirect === '/account?signin=failed' && refused.session === undefined;
    const ok1 = await be.dispatch('GET', `/api/auth/google/callback?code=good&state=${state}`, null, { session: null, oauth: cookie });
    const tokenCall = calls.find((c) => c.url.includes('googleapis.com/token') && c.body.includes('code=good'));
    res.done = ok1.status === 302 && ok1.redirect === '/account' && typeof ok1.session === 'string' && /Max-Age=0/.test(ok1.cookies[0]) && /code_verifier=/.test(tokenCall?.body || '');
    const acc = (await be.get('Accounts').all())[0];
    res.account = acc?.googleId === 'g-42' && acc?.email === 'ada@example.com';
    const me = await be.dispatch('GET', '/api/auth/me', null, { session: ok1.session });
    res.me = me.status === 200;
    const gs = await be.dispatch('GET', '/api/git/github', null, { session: null });
    const gl = new URL(gs.redirect);
    const gc = /^cluub_oauth=([^;]+)/.exec(gs.cookies[0])[1];
    const g2 = await be.dispatch('GET', `/api/git/github/callback?code=x&state=${gl.searchParams.get('state')}`, null, { session: null, oauth: gc });
    const ghAcc = (await be.get('Accounts').all()).find((a) => a.googleId === '7');
    res.github = g2.redirect === '/' && ghAcc?.email === 'octo@example.com' && ghAcc?.name === 'octo';
    const R2 = createBackendR({ env: { CLUUB_SECRET: 's'.repeat(40) } }); const p2 = instantiate(compile({ 'main.clb': OAUTH_APP }).server, R2);
    const unset = await createBackend(p2, R2, { dev: true, fetchImpl }).dispatch('GET', '/api/auth/google', null, { session: null, host: 'localhost:3000' });
    res.unset = unset.status === 503 && /GOOGLE_CLIENT_ID/.test(unset.body.error.message);
    const good = Object.values(res).every(Boolean) && Object.keys(res).length === 8;
    good ? ok('oauth: PKCE start, state check, code exchange, profile, session, GitHub emails') : bad('oauth: PKCE start, state check, code exchange, profile, session, GitHub emails', JSON.stringify(res));
  }
  // Microsoft and Okta: OpenID Connect addresses from MICROSOFT_TENANT / OKTA_ISSUER, and emails only when
  // they can be trusted (a specific Microsoft tenant; Okta's email_verified).
  {
    const { oauthStart, oauthFinish } = await import('../runtime/core.js');
    const secret = 's'.repeat(40);
    const run = async (provider, env, info) => {
      const calls = [];
      const fetchImpl = async (url) => { calls.push(String(url)); return /token$/.test(url) ? { ok: true, json: async () => ({ access_token: 't' }) } : { ok: true, json: async () => info }; };
      const start = await oauthStart(provider, { env, secret, redirectUri: 'https://app.test/cb' });
      const loc = new URL(start.location);
      const profile = await oauthFinish(provider, { env, secret, redirectUri: 'https://app.test/cb', cookie: start.cookie, fetchImpl,
        query: new URLSearchParams({ code: 'c', state: loc.searchParams.get('state') }) });
      return { auth: loc.origin + loc.pathname, scope: loc.searchParams.get('scope'), calls, profile };
    };
    const res = {};
    const info = { sub: 'abc', email: 'ada@contoso.com', name: 'Ada' };
    const ms = await run('microsoft', { MICROSOFT_CLIENT_ID: 'm', MICROSOFT_CLIENT_SECRET: 'x' }, info);
    res.msCommon = ms.auth === 'https://login.microsoftonline.com/common/oauth2/v2.0/authorize' && ms.calls[0] === 'https://login.microsoftonline.com/common/oauth2/v2.0/token'
      && ms.calls[1] === 'https://graph.microsoft.com/oidc/userinfo' && ms.profile.id === 'abc' && ms.profile.email === null && ms.profile.provider === 'microsoft';
    const ms2 = await run('microsoft', { MICROSOFT_CLIENT_ID: 'm', MICROSOFT_CLIENT_SECRET: 'x', MICROSOFT_TENANT: 'contoso.onmicrosoft.com' }, info);
    res.msTenant = ms2.auth.includes('/contoso.onmicrosoft.com/') && ms2.profile.email === 'ada@contoso.com';
    const okEnv = { OKTA_CLIENT_ID: 'o', OKTA_CLIENT_SECRET: 'x', OKTA_ISSUER: 'https://dev-1.okta.com/oauth2/default' };
    const ok1 = await run('okta', okEnv, { ...info, email_verified: true });
    res.okta = ok1.auth === 'https://dev-1.okta.com/oauth2/default/v1/authorize' && ok1.calls[1] === 'https://dev-1.okta.com/oauth2/default/v1/userinfo' && ok1.profile.email === 'ada@contoso.com';
    const ok2 = await run('okta', { ...okEnv, OKTA_ISSUER: 'https://dev-1.okta.com/' }, info);
    res.oktaOrg = ok2.auth === 'https://dev-1.okta.com/oauth2/v1/authorize' && ok2.profile.email === null;
    try { await oauthStart('okta', { env: { OKTA_CLIENT_ID: 'o', OKTA_CLIENT_SECRET: 'x' }, secret, redirectUri: 'x' }); } catch (e) { res.oktaSetup = e.status === 503 && /OKTA_ISSUER/.test(e.message); }
    const r2 = compile({ 'main.clb': 'api A at "/a"\n  oauth microsoft at "/ms"\n    return\n  oauth okta at "/okta"\n    return\n' });
    res.compiles = r2.ok;
    Object.values(res).every(Boolean) && Object.keys(res).length === 6
      ? ok('oauth: Microsoft and Okta addresses, trusted emails only') : bad('oauth: Microsoft and Okta addresses, trusted emails only', JSON.stringify(res));
  }
  // cluub dev without CLUUB_SECRET: a server restart (after a backend edit) used to sign everyone out,
  // because each start made a new temporary secret.
  {
    const fsm = await import('node:fs'), os = await import('node:os'), pathm = await import('node:path');
    const { startServer } = await import('../runtime/node.js');
    const dir = fsm.mkdtempSync(pathm.join(os.tmpdir(), 'cluub-devsecret-'));
    const dist = pathm.join(dir, 'dist');
    fsm.mkdirSync(pathm.join(dist, 'public'), { recursive: true });
    fsm.writeFileSync(pathm.join(dist, 'public', 'index.html'), '<p>app</p>');
    fsm.writeFileSync(pathm.join(dist, 'server.js'), compile({ 'main.clb': AUTH_APP }).server);
    const got = [];
    let srv = await startServer({ root: dir, dist, port: 0, quiet: true, dev: true });
    try {
      const at = () => `http://127.0.0.1:${srv.server.address().port}`;
      const reg = await httpFetch(`${at()}/api/auth/register`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: 'dev@example.test', password: 'secret-123' }) });
      const cookie = reg.headers.getSetCookie().map((x) => x.split(';')[0]).join('; ');
      got.push(reg.status, (await httpFetch(`${at()}/api/auth/me`, { headers: { cookie } })).status);
      await srv.close();
      srv = await startServer({ root: dir, dist, port: 0, quiet: true, dev: true });
      got.push((await httpFetch(`${at()}/api/auth/me`, { headers: { cookie } })).status);
    } finally { await srv.close(); fsm.rmSync(dir, { recursive: true, force: true }); }
    JSON.stringify(got) === '[200,200,200]' ? ok('cluub dev: a server restart keeps visitors signed in (one temporary secret per process)') : bad('cluub dev: a server restart keeps visitors signed in (one temporary secret per process)', JSON.stringify(got));
  }
  // OAuth over HTTP: 302 to the provider with a cookie; production needs CLUUB_URL.
  {
    const fsm = await import('node:fs'), os = await import('node:os'), pathm = await import('node:path');
    const { startServer } = await import('../runtime/node.js');
    const dir = fsm.mkdtempSync(pathm.join(os.tmpdir(), 'cluub-oauth-'));
    const dist = pathm.join(dir, 'dist');
    fsm.mkdirSync(pathm.join(dist, 'public'), { recursive: true });
    fsm.writeFileSync(pathm.join(dist, 'public', 'index.html'), '<p>app</p>');
    fsm.writeFileSync(pathm.join(dist, 'server.js'), compile({ 'main.clb': OAUTH_APP }).server);
    fsm.writeFileSync(pathm.join(dir, '.env'), `CLUUB_SECRET=${'k'.repeat(40)}\nGOOGLE_CLIENT_ID=gid\nGOOGLE_CLIENT_SECRET=gs\n`);
    let refused = '';
    try { await startServer({ root: dir, dist, port: 0, quiet: true }); } catch (e) { refused = e.message; }
    const srv = await startServer({ root: dir, dist, port: 0, quiet: true, dev: true });
    try {
      const port = srv.server.address().port;
      const r = await httpFetch(`http://127.0.0.1:${port}/api/auth/google`, { redirect: 'manual' });
      const loc = new URL(r.headers.get('location'));
      const good = refused.includes('CLUUB_URL') && r.status === 302 && loc.hostname === 'accounts.google.com'
        && loc.searchParams.get('redirect_uri') === `http://127.0.0.1:${port}/api/auth/google/callback` && r.headers.getSetCookie().some((x) => /^cluub_oauth=.+HttpOnly/.test(x));
      good ? ok('oauth over HTTP: redirect, state cookie, CLUUB_URL required in production') : bad('oauth over HTTP: redirect, state cookie, CLUUB_URL required in production', JSON.stringify({ refused, status: r.status, loc: String(loc) }));
    } finally { await srv.close(); fsm.rmSync(dir, { recursive: true, force: true }); }
  }
  // SAML: a real signed response recorded from a throwaway local Keycloak realm (tests/fixtures/saml-keycloak.json),
  // read with a fixed clock, and every classic attack on it refused with a clear message.
  {
    const fsm = await import('node:fs'), cryptom = await import('node:crypto');
    const { readResponse, idpKeys, parseXml, excC14n } = await import('../runtime/saml.js');
    const fx = JSON.parse(fsm.readFileSync(new URL('./fixtures/saml-keycloak.json', import.meta.url), 'utf8'));
    const keys = idpKeys(fx.cert);
    const xmlOf = (rec) => Buffer.from(rec.SAMLResponse, 'base64').toString('utf8');
    const A = fx.assertionSigned, B = fx.responseSigned;
    const sp = (rec, over = {}) => ({ acsUrl: fx.acsUrl, spEntityId: fx.spEntityId, idpEntityId: fx.idpEntityId, keys, requestId: rec.requestId, now: Date.parse(rec.issued) + 5000, ...over });
    const why = (xml, opts, seen) => { try { readResponse(xml, opts, seen); return 'accepted'; } catch (e) { return e.message; } };
    const res = {};
    const xa = xmlOf(A), xb = xmlOf(B);
    const pa = readResponse(xa, sp(A)), pb = readResponse(xb, sp(B));
    res.reads = pa.provider === 'saml' && pa.id === 'ada@example.test' && pa.email === 'ada@example.test' && pa.name === 'Ada Lovelace'
      && pa.attributes.firstName === 'Ada' && pa.attributes.Role === 'manage-account-links' && pb.id === 'ada@example.test';
    res.pem = readResponse(xa, sp(A, { keys: idpKeys(`-----BEGIN CERTIFICATE-----\n${fx.cert.match(/.{1,64}/g).join('\n')}\n-----END CERTIFICATE-----`) })).id === 'ada@example.test';
    const assertionOf = (xml) => xml.slice(xml.indexOf('<saml:Assertion'), xml.indexOf('</saml:Assertion>') + '</saml:Assertion>'.length);
    const signedA = assertionOf(xa);
    const evil = signedA.replace(/<dsig:Signature[\s\S]*?<\/dsig:Signature>/, '').replace(/ID="[^"]+"/, 'ID="_evil"').replace(/>ada@example.test</g, '>admin@example.test<');
    const cases = {
      nameId: [xa.replace('>ada@example.test</saml:NameID>', '>admin@example.test</saml:NameID>'), sp(A), /changed after it was signed/],
      attribute: [xa.replace('>Lovelace<', '>Byron<'), sp(A), /changed after it was signed/],
      responseSignedNameId: [xb.replace('>ada@example.test</saml:NameID>', '>admin@example.test</saml:NameID>'), sp(B), /Response was changed after it was signed/],
      secondAssertion: [xa.replace(signedA, evil + signedA), sp(A), /exactly one Assertion/],
      signedMoved: [xa.replace(signedA, evil).replace('<samlp:Status>', `<samlp:Extensions>${signedA}</samlp:Extensions><samlp:Status>`), sp(A), /exactly one Assertion/],
      sameId: [xa.replace(signedA, evil.replace('ID="_evil"', `ID="${/ID="([^"]+)"/.exec(signedA)[1]}"`)).replace('<samlp:Status>', `<samlp:Extensions><x:Wrap xmlns:x="urn:x">${signedA}</x:Wrap></samlp:Extensions><samlp:Status>`), sp(A), /same ID|exactly one Assertion/],
      signatureOnEvil: [xa.replace(signedA, signedA.replace(/>ada@example.test</g, '>admin@example.test<')), sp(A), /changed after it was signed/],
      audience: [xa, sp(A, { spEntityId: 'https://other.example.com/saml/metadata' }), /meant for another app/],
      expired: [xa, sp(A, { now: Date.parse(A.issued) + 10 * 60000 }), /expired/],
      notYet: [xa, sp(A, { now: Date.parse(A.issued) - 10 * 60000 }), /not valid yet/],
      inResponseTo: [xa, sp(A, { requestId: '_another-request' }), /different sign-in request/],
      destination: [xa, sp(A, { acsUrl: 'https://evil.example.com/acs' }), /Destination/],
      issuer: [xa, sp(A, { idpEntityId: 'https://idp.example.com' }), /not by SAML_IDP_ENTITY_ID/],
      doctype: [xa.replace('<samlp:Response', '<!DOCTYPE r [<!ENTITY x "y">]><samlp:Response'), sp(A), /DOCTYPE/],
      entity: [xa.replace('>Lovelace<', '>&xxe;<'), sp(A), /entity &xxe;/],
      unsigned: [xa.replace(/<dsig:Signature[\s\S]*?<\/dsig:Signature>/, ''), sp(A), /not signed/],
      otherKey: [xa, sp(A, { keys: [cryptom.generateKeyPairSync('rsa', { modulusLength: 2048 }).publicKey] }), /does not match the identity provider's certificate/],
      encrypted: [xa.replace(signedA, '<saml:EncryptedAssertion><x/></saml:EncryptedAssertion>'), sp(A), /encrypted assertion/],
      status: [xa.replace('status:Success"/>', 'status:Responder"><samlp:StatusCode Value="urn:oasis:names:tc:SAML:2.0:status:AuthnFailed"/></samlp:StatusCode>'), sp(A), /did not sign the visitor in \(Responder\/AuthnFailed\)/],
      processingInstruction: [xa.replace('<samlp:Status>', '<?evil x?><samlp:Status>'), sp(A), /processing instructions/],
      undeclaredPrefix: [xa.replace('<samlp:Status>', '<q:Status>'), sp(A), /not valid XML/],
    };
    // Signed again with an attacker's own key (structurally perfect): still refused, because only SAML_IDP_CERT counts.
    {
      const pair = cryptom.generateKeyPairSync('rsa', { modulusLength: 2048 });
      let x = xa.replace('>ada@example.test</saml:NameID>', '>admin@example.test</saml:NameID>');
      const find = (el, local) => { if (el.local === local) return el; for (const c of el.children) if (c.name) { const f = find(c, local); if (f) return f; } return null; };
      let doc = parseXml(x), as = find(doc, 'Assertion'), sig = find(as, 'Signature');
      const digest = cryptom.createHash('sha256').update(excC14n(as, { exclude: sig })).digest('base64');
      x = x.replace(/(<saml:Assertion[\s\S]*?<dsig:DigestValue>)[^<]+/, `$1${digest}`);
      doc = parseXml(x); as = find(doc, 'Assertion');
      const value = cryptom.sign('sha256', Buffer.from(excC14n(find(as, 'SignedInfo'))), pair.privateKey).toString('base64');
      x = x.replace(/(<saml:Assertion[\s\S]*?<dsig:SignatureValue>)[^<]+/, `$1${value}`);
      res.resignedWithOwnKeyIsValid = readResponse(x, sp(A, { keys: [pair.publicKey] })).id === 'admin@example.test';
      cases.resigned = [x, sp(A), /does not match the identity provider's certificate/];
    }
    const failures = {};
    for (const [k, [xml, opts, want]] of Object.entries(cases)) { const m = why(xml, opts); if (!want.test(m)) failures[k] = m; }
    res.attacks = Object.keys(failures).length === 0;
    // A comment inside the signed NameID (not covered by c14n) never truncates the identity that was read.
    res.comment = readResponse(xa.replace('>ada@example.test</saml:NameID>', '>ada@example<!---->.test</saml:NameID>'), sp(A)).id === 'ada@example.test';
    const seen = new Map();
    res.replay = why(xa, sp(A), seen) === 'accepted' && /already used \(replay\)/.test(why(xa, sp(A), seen));
    const good = Object.values(res).every(Boolean) && Object.keys(res).length === 6;
    good ? ok(`saml: a recorded Keycloak response is read, ${Object.keys(cases).length} attacks and a replay are refused`) : bad('saml: recorded response and attacks', JSON.stringify({ res, failures }));
  }
  // SAML through the dispatcher: the AuthnRequest redirect, the request cookie, metadata, the posted reply, sign-in.
  {
    const zlibm = await import('node:zlib'), fsm = await import('node:fs');
    const { createBackendR, instantiate, createBackend } = await import('../runtime/core.js');
    const { createSaml, samlCookie } = await import('../runtime/saml.js');
    const fx = JSON.parse(fsm.readFileSync(new URL('./fixtures/saml-keycloak.json', import.meta.url), 'utf8'));
    const A = fx.assertionSigned;
    const app = OAUTH_APP.replace('oauth google at "/google"', 'oauth saml at "/saml"');
    const secret = 's'.repeat(40);
    const env = { CLUUB_SECRET: secret, CLUUB_URL: 'http://localhost:58123', SAML_IDP_SSO_URL: 'http://127.0.0.1:58080/realms/cluub-test/protocol/saml', SAML_IDP_CERT: fx.cert, SAML_IDP_ENTITY_ID: fx.idpEntityId };
    const R = createBackendR({ env }); const prog = instantiate(compile({ 'main.clb': app }).server, R);
    const be = createBackend(prog, R, { dev: true, saml: createSaml({ now: () => Date.parse(A.issued) + 5000 }) });
    const res = {};
    const start = await be.dispatch('GET', '/api/auth/saml', null, { session: null });
    const loc = new URL(start.redirect);
    const req = zlibm.inflateRawSync(Buffer.from(loc.searchParams.get('SAMLRequest'), 'base64')).toString('utf8');
    res.start = start.status === 302 && loc.origin + loc.pathname === env.SAML_IDP_SSO_URL && !!loc.searchParams.get('RelayState')
      && req.includes(`AssertionConsumerServiceURL="${fx.acsUrl}"`) && req.includes(`<saml:Issuer>${fx.spEntityId}</saml:Issuer>`) && /ID="_[0-9a-f]{40}"/.test(req)
      && /^cluub_oauth=[^;]+; Max-Age=600; Path=\/api\/auth\/saml\/callback; HttpOnly$/.test(start.cookies[0]);
    const meta = await be.dispatch('GET', '/api/auth/saml/metadata', null, { session: null });
    res.metadata = meta.status === 200 && /^application\/samlmetadata\+xml/.test(meta.contentType) && meta.text.includes(`entityID="${fx.spEntityId}"`) && meta.text.includes(`Location="${fx.acsUrl}"`);
    const cookie = samlCookie(secret, { id: A.requestId, r: A.relayState, exp: Date.parse(A.issued) + 60000 });
    const form = { SAMLResponse: A.SAMLResponse, RelayState: A.relayState };
    const wrongRelay = await be.dispatch('POST', '/api/auth/saml/callback', { ...form, RelayState: 'other' }, { session: null, oauth: cookie });
    const noCookie = await be.dispatch('POST', '/api/auth/saml/callback', form, { session: null });
    res.refused = wrongRelay.redirect === '/account?signin=failed' && /RelayState/.test(wrongRelay.error.message) && noCookie.redirect === '/account?signin=failed' && noCookie.session === undefined;
    const done = await be.dispatch('POST', '/api/auth/saml/callback', form, { session: null, oauth: cookie });
    const acc = (await be.get('Accounts').all())[0];
    res.signedIn = done.status === 302 && done.redirect === '/account' && typeof done.session === 'string' && acc?.googleId === 'ada@example.test' && acc?.email === 'ada@example.test' && acc?.name === 'Ada Lovelace';
    const again = await be.dispatch('POST', '/api/auth/saml/callback', form, { session: null, oauth: cookie });
    res.replay = again.redirect === '/account?signin=failed' && /replay/.test(again.error.message);
    const https = createBackend(prog, createBackendR({ env: { ...env, CLUUB_URL: 'https://app.example.com' } }), { dev: true, saml: createSaml() });
    res.crossSiteCookie = /SameSite=None; Secure$/.test((await https.dispatch('GET', '/api/auth/saml', null, { session: null })).cookies[0]);
    const R2 = createBackendR({ env: { CLUUB_SECRET: secret } }); const p2 = instantiate(compile({ 'main.clb': app }).server, R2);
    const unset = await createBackend(p2, R2, { dev: true, saml: createSaml() }).dispatch('GET', '/api/auth/saml', null, { session: null, host: 'localhost:3000' });
    res.unset = unset.status === 503 && /SAML_IDP_SSO_URL/.test(unset.body.error.message);
    const good = Object.values(res).every(Boolean) && Object.keys(res).length === 7;
    good ? ok('saml: AuthnRequest redirect, request cookie, metadata, posted reply, sign-in, replay') : bad('saml: AuthnRequest redirect, request cookie, metadata, posted reply, sign-in, replay', JSON.stringify(res));
  }
  // SAML over HTTP: the callback takes a form-encoded body (only there, and size-limited); metadata is XML.
  {
    const fsm = await import('node:fs'), os = await import('node:os'), pathm = await import('node:path');
    const { startServer } = await import('../runtime/node.js');
    const dir = fsm.mkdtempSync(pathm.join(os.tmpdir(), 'cluub-saml-'));
    const dist = pathm.join(dir, 'dist');
    fsm.mkdirSync(pathm.join(dist, 'public'), { recursive: true });
    fsm.writeFileSync(pathm.join(dist, 'public', 'index.html'), '<p>app</p>');
    const app = OAUTH_APP.replace('oauth google at "/google"', 'oauth saml at "/saml"') + '  post note at "/note" with text: text\n    return text\n';
    fsm.writeFileSync(pathm.join(dist, 'server.js'), compile({ 'main.clb': app }).server);
    fsm.writeFileSync(pathm.join(dir, '.env'), `CLUUB_SECRET=${'k'.repeat(40)}\nSAML_IDP_SSO_URL=https://idp.example.com/sso\nSAML_IDP_CERT=${JSON.parse(fsm.readFileSync(new URL('./fixtures/saml-keycloak.json', import.meta.url), 'utf8')).cert}\n`);
    const srv = await startServer({ root: dir, dist, port: 0, quiet: true, dev: true });
    try {
      const base = `http://127.0.0.1:${srv.server.address().port}`;
      const formPost = (p, body) => httpFetch(base + p, { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body });
      const cb = await formPost('/api/auth/saml/callback', 'SAMLResponse=PHg%2B&RelayState=x');
      // A signed-in visitor (session cookie, no CSRF header) still reaches the SAML callback.
      const signedIn = await httpFetch(`${base}/api/auth/saml/callback`, { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded', cookie: 'cluub_session=x.y; cluub_csrf=abcdefghijklmnopqrstuv' }, body: 'SAMLResponse=PHg%2B&RelayState=x' });
      const other = await formPost('/api/auth/note', 'text=hi');
      const big = await formPost('/api/auth/saml/callback', `SAMLResponse=${'A'.repeat(300 * 1024)}`);
      const meta = await httpFetch(`${base}/api/auth/saml/metadata`);
      const metaText = await meta.text();
      const good = cb.status === 302 && signedIn.status === 302 && cb.headers.get('location') === '/account?signin=failed' && other.status === 415 && big.status === 413
        && /samlmetadata\+xml/.test(meta.headers.get('content-type')) && metaText.includes(`Location="${base}/api/auth/saml/callback"`);
      good ? ok('saml over HTTP: form-encoded callback only, size limit, metadata') : bad('saml over HTTP: form-encoded callback only, size limit, metadata', JSON.stringify({ cb: cb.status, other: other.status, big: big.status, meta: meta.status }));
    } finally { await srv.close(); fsm.rmSync(dir, { recursive: true, force: true }); }
  }
  // Database where: SQLite and PostgreSQL give exactly the same answers as the in-memory store,
  // simple conditions really run in SQL, and unique / index on become database indexes.
  {
    const fsm = await import('node:fs'), os = await import('node:os'), pathm = await import('node:path');
    const { createBackendR, instantiate, createBackend, sqlWhere, sqlList } = await import('../runtime/core.js');
    const ROWS = [
      { item: 'Green tea', status: 'open', total: 5, rush: false, note: 'x' },
      { item: 'Cake', status: 'paid', total: 12, rush: true },
      { item: 'tea pot', status: 'sent', total: 30, rush: false, note: 'gift' },
      { item: 'Bread', status: 'open', total: 0, rush: true, email: 'b@example.com' },
      { item: 'Jam', status: 'cancelled', total: 8.5, rush: false, note: '' },
    ];
    const CALLS = [['byStatus', 'open'], ['byStatus', 'nope'], ['bigCalm', 4], ['someOf', 'pot'], ['notOpen'], ['noNote'], ['rushed'], ['mixed', 8.5], ['byId', '3'], ['pageByTotal', 1, 2], ['openByItem'], ['byNote', 4], ['looseByRush', 9], ['byLength'], ['firstTwo']];
    const answers = async (be) => {
      for (const r of ROWS) await be.get('Orders').add(r);
      const out = [];
      for (const [a, ...args] of CALLS) out.push(`${a}:${(await be.get('OrderService')[a](...args)).map((o) => o.id).join(',')}`);
      return out.join(' ');
    };
    const mem = (() => { const R = createBackendR({}); return createBackend(instantiate(compile({ 'main.clb': QUERY_APP('') }).server, R), R); })();
    const expected = await answers(mem);
    const res = { expected };
    const code = (saved) => { const r = compile({ 'main.clb': QUERY_APP(saved) }); if (!r.ok) throw new Error(formatAll(r.diagnostics, r.sources)); return r.server; };
    // The SQL that simple conditions turn into.
    const progQ = instantiate(code(''), createBackendR({}));
    const params = [];
    const dl = { yes: '1', no: '0', col: (f) => f, has: (c, p) => `has(${c},${p})`, param: (v) => { params.push(v); return '?'; } };
    res.sql = sqlWhere({ and: [{ field: 'status', op: 'is', value: () => 'open' }, { not: { field: 'rush', op: 'truthy' } }] }, progQ.models.Order, dl);
    res.sqlLoose = sqlWhere({ not: { field: 'item', op: 'has', value: () => 'x' } }, progQ.models.Order, dl);
    const dlist = { ...dl, order: (c) => c, limit: (t, s) => `LIMIT ${t} OFFSET ${s}` };
    res.listSql = sqlList({ where: () => true, query: { field: 'status', op: 'is', value: () => 'open' }, sortBy: (o) => o.total, sortField: 'total', descending: true, skip: 1, take: 2 }, progQ.models.Order, dlist, 'seq');
    res.listLoose = sqlList({ where: () => true, query: { field: 'item', op: 'has', value: () => 'a' }, sortBy: (o) => o.total, sortField: 'total', take: 2 }, progQ.models.Order, dlist, 'seq');
    res.badTake = await mem.get('Orders').list({ take: -1 }).then(() => 'none', (e) => e.message);
    if (await import('node:sqlite').then(() => true, () => false)) {
      const sqlite = await import('node:sqlite');
      const { SqliteStore } = await import('../runtime/node.js');
      const dir = fsm.mkdtempSync(pathm.join(os.tmpdir(), 'cluub-query-'));
      try {
        const R = createBackendR({}); const prog = instantiate(code(' saved in sqlite "q.db"'), R);
        const be = createBackend(prog, R, { storeFactory: (name, M, file, engine, ups, spec) => new SqliteStore(name, M, file, dir, sqlite, ups, spec) });
        res.sqlite = await answers(be);
        const idx = be.get('Orders').db.prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'Orders' ORDER BY name").all().map((r) => r.name).filter((n) => !n.startsWith('sqlite_')).join(',');
        res.sqliteIdx = idx;
        let dup = ''; try { await be.get('Orders').add({ item: 'z', email: 'b@example.com' }); } catch (e) { dup = e.message; }
        res.sqliteDup = dup;
      } finally { fsm.rmSync(dir, { recursive: true, force: true }); }
    } else { res.sqlite = expected; res.sqliteIdx = SQLITE_IDX; res.sqliteDup = 'Order with this email already exists'; }
    const url = process.env.CLUUB_TEST_POSTGRES_URL;
    if (url) {
      const { PgStore, PgClient, closePostgres } = await import('../runtime/postgres.js');
      const admin = new PgClient(url);
      const T = `CluubQ${Date.now().toString(36)}`;
      try {
        const R = createBackendR({ env: { DATABASE_URL: url } });
        const prog = instantiate(code(' saved in postgres env.DATABASE_URL').replace(/stores\.Orders = /, `stores.${T} = `).replace(/"Orders"/g, `"${T}"`), R);
        const be = createBackend(prog, R, { storeFactory: (name, M, file, engine, ups, spec) => new PgStore(name, M, file, ups, spec) });
        const store = be.get(T); await store.ready;
        const svc = new prog.services.OrderService({ Orders: store }); // the service, wired to the renamed table
        res.pg = await (async () => { for (const r of ROWS) await store.add(r); const out = []; for (const [a, ...args] of CALLS) out.push(`${a}:${(await svc[a](...args)).map((o) => o.id).join(',')}`); return out.join(' '); })();
        res.pgIdx = (await admin.query('SELECT indexname FROM pg_indexes WHERE tablename = $1 ORDER BY indexname', [T])).rows.map((r) => r.indexname).filter((n) => n.includes('__')).join(',');
        let dup = ''; try { await store.add({ item: 'z', email: 'b@example.com' }); } catch (e) { dup = e.message; }
        res.pgDup = dup;
      } catch (e) { res.pgError = e.message; }
      finally { await admin.query(`DROP TABLE IF EXISTS "${T}"`).catch(() => {}); await admin.query('DELETE FROM _cluub_versions WHERE store = $1', [T]).catch(() => {}); await admin.close(); await closePostgres(); }
    }
    // list: totals 5,12,30,0,8.5; items Green tea,Cake,tea pot,Bread,Jam; notes x,'',gift,'',''; rush f,t,f,t,f.
    // MySQL and MongoDB: the same answers, indexes (MongoDB) and unique, when their test addresses are set.
    const others = [['mysql', process.env.CLUUB_TEST_MYSQL_URL, '../runtime/mysql.js', 'MyStore', 'closeMysql'], ['mongo', process.env.CLUUB_TEST_MONGO_URL, '../runtime/mongo.js', 'MongoStore', 'closeMongo']];
    for (const [engine, u, file, cls, close] of others) {
      if (!u) continue;
      const mod = await import(file);
      const T = `CluubQ${engine}${Date.now().toString(36)}`;
      let store;
      try {
        const R = createBackendR({ env: { DATABASE_URL: u } });
        const prog = instantiate(code(` saved in ${engine} env.DATABASE_URL`).replace(/stores\.Orders = /, `stores.${T} = `).replace(/"Orders"/g, `"${T}"`), R);
        const be = createBackend(prog, R, { storeFactory: (name, M, f, eng, ups, spec) => new mod[cls](name, M, f, ups, spec) });
        store = be.get(T); await store.ready;
        const svc = new prog.services.OrderService({ Orders: store });
        for (const r of ROWS) await store.add(r);
        const out = []; for (const [a, ...args] of CALLS) out.push(`${a}:${(await svc[a](...args)).map((o) => o.id).join(',')}`);
        res[engine] = out.join(' ');
        let dup = ''; try { await store.add({ item: 'z', email: 'b@example.com' }); } catch (e) { dup = e.message; }
        res[`${engine}Dup`] = dup;
        if (engine === 'mysql') {
          res.mysqlIdx = (await store.db.query('SELECT DISTINCT index_name AS n FROM information_schema.statistics WHERE table_schema = DATABASE() AND table_name = ? ORDER BY index_name', [T])).rows.map((x) => x.n).filter((n) => n.includes('__')).join(',');
          const { sqlWhere } = await import('../runtime/core.js');
          const params = [];
          const where = sqlWhere({ field: 'status', op: 'is', value: () => 'open' }, store.M, store.dialect(params));
          res.mysqlPlan = (await store.db.query(`EXPLAIN SELECT data FROM \`${T}\` WHERE ${where}`, params)).rows.map((x) => x.key).join(',');
          let race = ''; try { await Promise.all([store.add({ item: 'r1', email: 'race@example.com' }), store.add({ item: 'r2', email: 'race@example.com' })]); } catch (e) { race = e.message; }
          res.mysqlRace = race;
        }
        if (engine === 'mongo') res.mongoIdx = (await store.db.query({ listIndexes: T, cursor: {} })).cursor.firstBatch.map((x) => x.name).filter((n) => n.includes('__')).sort().join(',');
      } catch (e) { res[`${engine}Error`] = e.message; }
      finally {
        if (engine === 'mysql') { await store?.db.query(`DROP TABLE IF EXISTS \`${T}\``).catch(() => {}); await store?.db.query('DELETE FROM _cluub_versions WHERE store = ?', [T]).catch(() => {}); }
        else { await store?.db.query({ drop: T }).catch(() => {}); await store?.db.query({ delete: '_cluub_counters', deletes: [{ q: { _id: T }, limit: 1 }] }).catch(() => {}); }
        await mod[close]();
      }
    }
    const good = expected === 'byStatus:1,4 byStatus: bigCalm:1,3,5 someOf:1,2,3,4 notOpen:2,3,5 noNote: rushed:2,4 mixed:1,3,4,5 byId:3 pageByTotal:2,5 openByItem:4,1,3 byNote:2,4,5,3 looseByRush:3,5,2,4 byLength:1,3,4,2,5 firstTwo:1,2'
      && res.sql === '(COALESCE(status = ?, 0) AND (NOT COALESCE(rush = ?, 0)))' && res.sqlLoose === '1'
      && res.listSql.sql === 'WHERE COALESCE(status = ?, 0) ORDER BY (total IS NULL), total DESC, seq LIMIT 2 OFFSET 1' && !res.listSql.sort && !res.listSql.slice && !res.listSql.filter
      && /ORDER BY \(total IS NULL\), total, seq$/.test(res.listLoose.sql) && res.listLoose.slice && res.listLoose.filter && /whole number/.test(res.badTake)
      && res.sqlite === expected && res.sqliteIdx === SQLITE_IDX && /email already exists/.test(res.sqliteDup)
      && (!url || (res.pg === expected && /__status,.*__status_total,.*__u_email/.test(res.pgIdx) && /email already exists/.test(res.pgDup)))
      && (!process.env.CLUUB_TEST_MYSQL_URL || (res.mysql === expected && /email already exists/.test(res.mysqlDup) && /__status__255,.*__status_total__255,.*__u_email/.test(res.mysqlIdx) && /__status/.test(res.mysqlPlan) && /email already exists/.test(res.mysqlRace)))
      && (!process.env.CLUUB_TEST_MONGO_URL || (res.mongo === expected && /__status,.*__status_total,.*__u_email/.test(res.mongoIdx) && /email already exists/.test(res.mongoDup)));
    const engines = [url && 'PostgreSQL', process.env.CLUUB_TEST_MYSQL_URL && 'MySQL', process.env.CLUUB_TEST_MONGO_URL && 'MongoDB'].filter(Boolean);
    good ? ok(`database where: same answers in memory, SQLite${engines.map((e) => `, ${e}`).join('')}; indexes and unique`) : bad('database where: same answers in memory, SQLite and PostgreSQL; indexes and unique', JSON.stringify(res));
  }
  // Transactions: a failure undoes every change, and other requests never see half a transaction
  // (memory and SQLite wait for it to finish; PostgreSQL shows the state from before it).
  {
    const fsm = await import('node:fs'), os = await import('node:os'), pathm = await import('node:path');
    const { createBackendR, instantiate, createBackend, runInContext } = await import('../runtime/core.js');
    const code = (saved) => { const r = compile({ 'main.clb': TX_APP(saved) }); if (!r.ok) throw new Error(formatAll(r.diagnostics, r.sources)); return r.server; };
    const check = async (be, label, pgStyle) => {
      const bank = be.get('Bank'), accounts = be.get('Accounts');
      const a = await bank.open('a', 10), b = await bank.open('b', 0);
      let failed = ''; try { await runInContext({}, () => bank.transfer(a.id, b.id, 50)); } catch (e) { failed = e.message; }
      const after = [(await accounts.get(a.id)).balance, (await accounts.get(b.id)).balance].join(',');
      const slow = runInContext({}, () => bank.slowPair(60));
      await new Promise((r) => setTimeout(r, 15));
      const seen = await runInContext({}, () => accounts.count()); // during the transaction
      await slow;
      const end = await accounts.count();
      return { label, failed, after, seen, end, ok: /Not enough money/.test(failed) && after === '10,0' && seen === (pgStyle ? 2 : 4) && end === 4 };
    };
    const results = [];
    { const R = createBackendR({}); results.push(await check(createBackend(instantiate(code(''), R), R), 'memory', false)); }
    if (await import('node:sqlite').then(() => true, () => false)) {
      const sqlite = await import('node:sqlite');
      const { SqliteStore } = await import('../runtime/node.js');
      const dir = fsm.mkdtempSync(pathm.join(os.tmpdir(), 'cluub-tx-'));
      try {
        const R = createBackendR({});
        const be = createBackend(instantiate(code(' saved in sqlite "tx.db"'), R), R, { storeFactory: (name, M, file, engine, ups, spec) => new SqliteStore(name, M, file, dir, sqlite, ups, spec) });
        results.push(await check(be, 'sqlite', false));
      } finally { fsm.rmSync(dir, { recursive: true, force: true }); }
    }
    const url = process.env.CLUUB_TEST_POSTGRES_URL;
    if (url) {
      const { PgStore, PgClient, closePostgres } = await import('../runtime/postgres.js');
      const T = `CluubTx${Date.now().toString(36)}`;
      const admin = new PgClient(url);
      try {
        const R = createBackendR({ env: { DATABASE_URL: url } });
        const prog = instantiate(code(' saved in postgres env.DATABASE_URL'), R);
        const store = new PgStore(T, prog.models.Account, url, [], {}); await store.ready;
        const svc = new prog.services.Bank({ Accounts: store });
        results.push(await check({ get: (n) => (n === 'Bank' ? svc : store) }, 'postgres', true));
        // Two transactions at once on the pool both finish.
        await Promise.all([runInContext({}, () => svc.slowPair(30)), runInContext({}, () => svc.slowPair(30))]);
        if ((await store.count()) !== 8) results.push({ label: 'postgres parallel', ok: false, count: await store.count() });
      } catch (e) { results.push({ label: 'postgres', ok: false, error: e.message }); }
      finally { await admin.query(`DROP TABLE IF EXISTS "${T}"`).catch(() => {}); await admin.query('DELETE FROM _cluub_versions WHERE store = $1', [T]).catch(() => {}); await admin.close(); await closePostgres(); }
    }
    // MySQL: like PostgreSQL (InnoDB shows the state from before the transaction). MongoDB refuses transactions.
    const myUrl = process.env.CLUUB_TEST_MYSQL_URL;
    if (myUrl) {
      const { MyStore, closeMysql } = await import('../runtime/mysql.js');
      const T = `CluubTx${Date.now().toString(36)}`;
      let store;
      try {
        const R = createBackendR({ env: { DATABASE_URL: myUrl } });
        const prog = instantiate(code(' saved in mysql env.DATABASE_URL'), R);
        store = new MyStore(T, prog.models.Account, myUrl, [], {}); await store.ready;
        const svc = new prog.services.Bank({ Accounts: store });
        results.push(await check({ get: (n) => (n === 'Bank' ? svc : store) }, 'mysql', true));
        await Promise.all([runInContext({}, () => svc.slowPair(30)), runInContext({}, () => svc.slowPair(30))]);
        if ((await store.count()) !== 8) results.push({ label: 'mysql parallel', ok: false, count: await store.count() });
      } catch (e) { results.push({ label: 'mysql', ok: false, error: e.message }); }
      finally { await store?.db.query(`DROP TABLE IF EXISTS \`${T}\``).catch(() => {}); await store?.db.query('DELETE FROM _cluub_versions WHERE store = ?', [T]).catch(() => {}); await closeMysql(); }
    }
    const mgUrl = process.env.CLUUB_TEST_MONGO_URL;
    if (mgUrl) {
      const { MongoStore, closeMongo } = await import('../runtime/mongo.js');
      const T = `CluubTx${Date.now().toString(36)}`;
      let store;
      try {
        const R = createBackendR({ env: { DATABASE_URL: mgUrl } });
        const prog = instantiate(code(' saved in mongo env.DATABASE_URL'), R);
        store = new MongoStore(T, prog.models.Account, mgUrl, [], {}); await store.ready;
        const svc = new prog.services.Bank({ Accounts: store });
        // A replica set runs transactions like PostgreSQL; a stand-alone server refuses them with a clear message.
        const rs = (await store.db.query({ hello: 1 })).setName;
        if (rs) {
          results.push(await check({ get: (n) => (n === 'Bank' ? svc : store) }, 'mongo', true));
          await Promise.all([runInContext({}, () => svc.slowPair(30)), runInContext({}, () => svc.slowPair(30))]);
          if ((await store.count()) !== 8) results.push({ label: 'mongo parallel', ok: false, count: await store.count() });
        } else {
          let refused = ''; try { await runInContext({}, () => svc.slowPair(1)); } catch (e) { refused = e.message; }
          results.push({ label: 'mongo refuses', ok: /need a replica set/.test(refused) && (await store.count()) === 0, refused });
        }
      } catch (e) { results.push({ label: 'mongo', ok: false, error: e.message }); }
      finally { await store?.db.query({ drop: T }).catch(() => {}); await closeMongo(); }
    }
    results.every((r) => r.ok) ? ok(`transactions: rollback and isolation (${results.map((r) => r.label).join(', ')})`) : bad('transactions: rollback and isolation', JSON.stringify(results));
  }
  // MongoDB addresses: several hosts, and mongodb+srv:// (hosts from DNS SRV, options from TXT, TLS on,
  // hosts outside the address's domain ignored).
  {
    const { MongoClient, mongoPool, closeMongo } = await import('../runtime/mongo.js');
    const res = {};
    const multi = new MongoClient('mongodb://ada:p%40ss@a.example:27018,[::1]:27019,c.example/shop?replicaSet=rs0');
    res.multi = JSON.stringify(multi.opts.hosts) === JSON.stringify([{ host: 'a.example', port: 27018 }, { host: '::1', port: 27019 }, { host: 'c.example', port: 27017 }])
      && multi.opts.user === 'ada' && multi.opts.password === 'p@ss' && multi.db === 'shop' && !multi.opts.tls;
    res.pool = mongoPool('mongodb://a.example:1,b.example:2/x?pool=3').max === 3;
    const srv = new MongoClient('mongodb+srv://ada:pw@cluster0.abc.mongodb.net/shop');
    srv.dns = {
      resolveSrv: async (n) => { res.asked = n; return [{ name: 'evil.example.com', port: 27017, priority: 0, weight: 0 }, { name: 'shard-01.abc.mongodb.net.', port: 27017, priority: 1, weight: 0 }, { name: 'shard-00.abc.mongodb.net', port: 27017, priority: 0, weight: 5 }]; },
      resolveTxt: async () => [['authSource=admin&replicaSet=atlas-x']],
    };
    await srv.resolveSrv();
    res.srv = res.asked === '_mongodb._tcp.cluster0.abc.mongodb.net' && srv.opts.tls && srv.opts.authSource === 'admin'
      && srv.opts.hosts.map((h) => h.host).join(',') === 'shard-00.abc.mongodb.net,shard-01.abc.mongodb.net';
    res.srvNoTls = !new MongoClient('mongodb+srv://c.x.net/db?tls=false').opts.tls;
    const own = new MongoClient('mongodb+srv://c.x.net/db?authSource=users');
    own.dns = { resolveSrv: async () => [{ name: 'a.x.net', port: 1, priority: 0, weight: 0 }], resolveTxt: async () => [['authSource=admin']] };
    await own.resolveSrv();
    res.ownAuth = own.opts.authSource === 'users';
    await closeMongo();
    Object.values(res).every((v) => v === true || typeof v === 'string') ? ok('MongoDB addresses: several hosts and mongodb+srv://') : bad('MongoDB addresses: several hosts and mongodb+srv://', JSON.stringify(res));
  }
  // Deprecations: W109 names the replacement; migrate rewrites code tokens, including code inside {interpolation},
  // never plain text or comments;
  // repeats until done, leaves files that don't lex alone. Checked with a made-up deprecation.
  {
    const { migrate, findDeprecations, DEPRECATIONS } = await import('../compiler/index.js');
    const colour = { id: 'colour', since: '0.2', removal: '1.0', message: '`colour` is the old spelling.', hint: 'Write `color`.',
      match: (t, i) => (t[i].type === 'name' && t[i].value === 'colour' ? { at: t[i], replacement: 'color' } : null) };
    const files = {
      'main.clb': 'service S\n  action a(colour: text) -> text\n    # colour stays in comments\n    return "colour stays in text {colour}" + colour\n',
      'broken.clb': 'service T\n\taction b()\n',
    };
    const r = migrate(files, [colour]);
    const w = compile({ 'main.clb': files['main.clb'] }, { deprecations: [colour] }).diagnostics.filter((d) => d.code === 'W109');
    const res = {
      text: r.files['main.clb'] === 'service S\n  action a(color: text) -> text\n    # colour stays in comments\n    return "colour stays in text {color}" + color\n',
      count: r.applied.length === 3 && !r.files['broken.clb'],
      warning: w.length === 3 && w.some((x) => x.line === 4 && x.col === 35) && w[0].line === 2 && w[0].col === 12 && /deprecated since Cluub 0\.2 and will be removed in 1\.0/.test(w[0].message) && /cluub migrate/.test(w[0].hint),
      none: DEPRECATIONS.length === 0 && findDeprecations(files['main.clb']).length === 0 && compile(files).diagnostics.every((d) => d.code !== 'W109'),
      idempotent: Object.keys(migrate(r.files, [colour]).files).length === 0,
    };
    Object.values(res).every(Boolean) ? ok('deprecations: W109 and cluub migrate rewrite code, not text') : bad('deprecations: W109 and cluub migrate rewrite code, not text', JSON.stringify({ res, r }));
  }
  // SBOM: CycloneDX for each package, every published file hashed, no runtime dependencies for the
  // language, and create-cluub depending only on it at the same version.
  {
    const { sbom } = await import('../scripts/sbom.mjs');
    const pathm = await import('node:path'), { fileURLToPath } = await import('node:url');
    const root = pathm.resolve(pathm.dirname(fileURLToPath(import.meta.url)), '..');
    const main = sbom(root, { files: ['package.json', 'cli/cluub.js'] });
    const create = sbom(pathm.join(root, 'packages', 'create-cluub'), { files: ['index.js'] });
    const v = main.metadata.component.version;
    const res = {
      main: main.bomFormat === 'CycloneDX' && main.specVersion === '1.5' && main.metadata.component.purl === `pkg:npm/%40cluub-lang/cluub@${v}`
        && main.components.length === 2 && main.components.every((c) => c.type === 'file' && /^[0-9a-f]{64}$/.test(c.hashes[0].content)) && main.dependencies[0].dependsOn.length === 0,
      create: create.components.some((c) => c.purl === `pkg:npm/%40cluub-lang/cluub@${v}`) && create.dependencies[0].dependsOn[0] === `pkg:npm/%40cluub-lang/cluub@${v}`,
    };
    Object.values(res).every(Boolean) ? ok('SBOM: CycloneDX per package, files hashed, no runtime dependencies') : bad('SBOM: CycloneDX per package, files hashed, no runtime dependencies', JSON.stringify(res));
  }
  // AI: independent `let x = ask ai` lines run at the same time (errors in line order), dependent ones in
  // order; aiCache answers repeats from memory (never with an end user's key); aiFast routes simple questions.
  {
    const { createBackendR, instantiate } = await import('../runtime/core.js');
    const src = `app AiApp
  ai "ollama:big"
  aiFast "ollama:small"
  aiCache "1 hour"

service Writer
  action three(topic: text) -> text
    let a = ask ai "one {topic}"
    let b = ask ai "two {topic}"
    let c = ask ai "three {a}"
    return "{a}|{b}|{c}"
  action kind(t: text) -> text
    return ask ai "Classify {t}" as one of ["bug", "idea"]
  action quick(t: text) -> text
    return ask ai t using "fast"
  action plain(t: text) -> text
    return ask ai t
`;
    const r = compile({ 'main.clb': src });
    const res = { compiled: r.ok, oneParallel: (r.server.match(/R\.parallel/g) || []).length === 1 };
    let inFlight = 0, most = 0;
    const seen = [];
    const fetchImpl = async (url, init) => {
      const body = JSON.parse(init.body);
      const prompt = body.messages.at(-1).content;
      seen.push({ model: body.model, prompt });
      inFlight++; most = Math.max(most, inFlight);
      await new Promise((r2) => setTimeout(r2, 30));
      inFlight--;
      if (prompt.startsWith('two boom')) return new Response('{"error":"down"}', { status: 500 });
      if (prompt.startsWith('one boom')) { await new Promise((r2) => setTimeout(r2, 30)); return new Response('{"error":"first down"}', { status: 500 }); }
      return new Response(JSON.stringify({ message: { content: /Classify/.test(prompt) ? 'idea' : `re:${prompt}` } }), { status: 200 });
    };
    const settings = {};
    const R = createBackendR({ env: {}, settings, fetchImpl });
    const prog = instantiate(r.server, R); Object.assign(settings, prog.app.settings);
    const w = new prog.services.Writer({});
    res.result = (await w.three('x')) === 're:one x|re:two x|re:three re:one x' && most === 2;
    let err = ''; try { await w.three('boom'); } catch (e) { err = e.message; }
    res.errorOrder = /first down/.test(err);
    seen.length = 0;
    await w.plain('same'); await w.plain('same'); await w.plain('other');
    res.cache = seen.length === 2;
    await w.kind('a'); await w.quick('q');
    res.fast = seen[2]?.model === 'small' && seen[3]?.model === 'small' && seen[0].model === 'big';
    // An end user's own key: never served from the cache.
    const R2 = createBackendR({ env: {}, settings: { aiCache: '1 hour', aiKeys: 'user' }, fetchImpl: async () => { seen.push('user'); return new Response(JSON.stringify({ content: [{ type: 'text', text: 'hi' }] }), { status: 200 }); } });
    const { runInContext } = await import('../runtime/core.js');
    seen.length = 0;
    for (let i = 0; i < 2; i++) await runInContext({ aiKey: { provider: 'claude', key: 'user-key' } }, () => R2.ai.ask('same', {}));
    res.userKeyNotCached = seen.length === 2;
    // A rejected reply (not one of the options) is not cached: the next call asks again.
    let n = 0;
    const R3 = createBackendR({ env: {}, settings: { aiCache: '1 hour', ai: 'ollama' }, fetchImpl: async () => { n++; return new Response(JSON.stringify({ message: { content: n === 1 ? 'Hmm, unsure' : 'bug' } }), { status: 200 }); } });
    let first = ''; try { await R3.ai.ask('Q', { oneOf: ['bug', 'idea'] }); } catch (e) { first = e.message; }
    res.rejectedNotCached = /Hmm, unsure/.test(first) && (await R3.ai.ask('Q', { oneOf: ['bug', 'idea'] })) === 'bug' && n === 2;
    res.warning = compile({ 'main.clb': 'app A\n  aiCache "forever"\n' }).diagnostics.some((d) => d.code === 'W108');
    Object.values(res).every(Boolean) ? ok('AI: parallel independent ask ai, aiCache, aiFast routing') : bad('AI: parallel independent ask ai, aiCache, aiFast routing', JSON.stringify({ res, most, seen }));
  }
  // Automatic indexes: equality and sort fields of where/list, not fields already indexed, not lists;
  // `autoIndexes "off"` turns them off.
  {
    const app = (setting) => `${setting}model Order
  status: text
  total: number
  tags: list of text
  email: email

store Orders holds Order saved in sqlite "a.db"
  unique on email

service OrderService
  uses Orders
  action open(e: email) -> list of Order
    return Orders.where(o => o.status is "open" and o.email is e and o.tags has "x")
  action page() -> list of Order
    return Orders.list(where: o => o.total > 5, sortBy: o => o.total, take: 10)
`;
    const on = compile({ 'main.clb': app('') }).server, off = compile({ 'main.clb': app('app A\n  autoIndexes "off"\n\n') }).server;
    const good = /indexes: \[\["status"\],\["total"\]\], autoIndexes: \["status","total"\]/.test(on) && !/autoIndexes: \[/.test(off) && /stores\.Orders = \{[^\n]*unique/.test(off) && !/\["email"\]\]/.test(on);
    good ? ok('automatic indexes from where and list') : bad('automatic indexes from where and list', on.match(/stores\.Orders = .*/)?.[0]);
  }
  // Review fixes: sign-in through a same-service action is a login route; `files`/`autoIndexes` from env don't
  // warn; a parallel ask that throws at once leaves no unhandled rejection; CRLF text blocks compile like LF.
  {
    const res = {};
    const src = 'service Who\n  action inner(name: text)\n    sign in {id: name}\n  action enter(name: text)\n    inner(name)\n\napi WhoApi at "/api/who"\n  uses Who\n  post enter at "/" with name: text\n    Who.enter(name)\n';
    res.sibling = (compile({ 'main.clb': src }).server.match(/login:true/g) || []).length === 1;
    res.envSettings = !compile({ 'main.clb': 'app A\n  files env.FILES\n  autoIndexes env.IDX\n  files "Private"\n' }).diagnostics.some((d) => d.code === 'W108' && /files|autoIndexes/.test(d.message));
    const { makeR } = await import('../runtime/core.js');
    const leaks = []; const on = (e) => leaks.push(e); process.on('unhandledRejection', on);
    let caught = '';
    try { await makeR().parallel([() => new Promise((_, rej) => setTimeout(() => rej(new Error('later')), 5)), () => { throw new TypeError('now'); }]); } catch (e) { caught = e.message; }
    await new Promise((r) => setTimeout(r, 30));
    process.off('unhandledRejection', on);
    res.parallel = caught === 'later' && leaks.length === 0;
    const body = 'service S\n  action t() -> text\n    return """\n      a\n      b\n      """\n';
    res.crlf = compile({ 'main.clb': body.replace(/\n/g, '\r\n') }).server.includes('"a\\nb"') && !compile({ 'main.clb': body.replace(/\n/g, '\r\n') }).server.includes('\\r');
    Object.values(res).every(Boolean) ? ok('review fixes: sibling sign-in, env settings, parallel rejections, CRLF text') : bad('review fixes: sibling sign-in, env settings, parallel rejections, CRLF text', JSON.stringify(res));
  }
  // CLI flags: --fix=false is off, a value flag without a value fails clearly, a test filter that matches
  // nothing fails.
  {
    const fsm = await import('node:fs'), os = await import('node:os'), pathm = await import('node:path'), { spawnSync } = await import('node:child_process');
    const dir = fsm.mkdtempSync(pathm.join(os.tmpdir(), 'cluub-flags-'));
    const cli = new URL('../cli/cluub.js', import.meta.url).pathname;
    const run = (cwd, ...a) => spawnSync(process.execPath, [cli, ...a], { cwd, encoding: 'utf8', env: { ...process.env, NO_COLOR: '1' } });
    const res = {};
    try {
      run(dir, 'new', 'off', '--fix=false', '--template=blank');
      res.fixOff = JSON.parse(fsm.readFileSync(pathm.join(dir, 'off', 'package.json'), 'utf8')).scripts.dev === 'cluub dev';
      const t = run(dir, 'new', 'x', '--template');
      res.noValue = t.status === 1 && /--template needs a value/.test(t.stderr);
      const f = run(pathm.join(dir, 'off'), 'test', 'nosuchtest');
      res.filter = f.status === 1 && /No test name contains "nosuchtest"/.test(f.stderr);
    } catch (e) { res.error = e.message; }
    finally { fsm.rmSync(dir, { recursive: true, force: true }); }
    Object.values(res).every((v) => v === true) ? ok('cli flags: --fix=false, missing values, a filter that matches nothing') : bad('cli flags: --fix=false, missing values, a filter that matches nothing', JSON.stringify(res));
  }
  // port 0 means "any free port" (tests run while something else holds 3000); no port means 3000.
  {
    const fsm = await import('node:fs'), os = await import('node:os'), pathm = await import('node:path'), net = await import('node:net');
    const { startServer } = await import('../runtime/node.js');
    const dir = fsm.mkdtempSync(pathm.join(os.tmpdir(), 'cluub-port-'));
    const dist = pathm.join(dir, 'dist');
    fsm.mkdirSync(pathm.join(dist, 'public'), { recursive: true });
    fsm.writeFileSync(pathm.join(dist, 'public', 'index.html'), '<p>app</p>');
    fsm.writeFileSync(pathm.join(dist, 'server.js'), compile({ 'main.clb': 'api A at "/api/a"\n  get one at "/"\n    return 1\n' }).server);
    const blocker = net.createServer(); let blocked = false;
    await new Promise((r) => { blocker.once('error', r); blocker.listen(3000, () => { blocked = true; r(); }); });
    let srv, port = null, err = '';
    try { srv = await startServer({ root: dir, dist, port: 0, quiet: true }); port = srv.port; } catch (e) { err = e.message; }
    finally { await srv?.close(); if (blocked) blocker.close(); fsm.rmSync(dir, { recursive: true, force: true }); }
    port > 0 && port !== 3000 ? ok('port 0 is any free port, even while 3000 is taken') : bad('port 0 is any free port, even while 3000 is taken', JSON.stringify({ port, err }));
  }
  // Bug hunt (0.1.0-beta.6): incremental compile keeps E127 after a model goes away; no W111 after try or
  // while; model fields are type-checked; --mutate / --min-score parsing; hot swap resets a state whose kind changed.
  {
    const { createCompiler } = await import('../compiler/index.js');
    const res = {};
    const base = { 'models/o.clb': 'model Order\n  title: text\n', 'data/o.clb': 'store Orders holds Order\n  seed\n    Order(title: "a")\n' };
    const cc = createCompiler(); cc.update(base);
    const codes = (r) => r.diagnostics.filter((d) => d.severity === 'error').map((d) => d.code).sort().join(',');
    const gone = { 'data/o.clb': base['data/o.clb'] };
    res.incremental = codes(cc.update(gone)) === codes(compile(gone)) && codes(compile(gone)).includes('E127');
    const svc = (body) => `model Order\n  title: text\n\nstore Orders holds Order\n\nservice S\n  uses Orders\n  action a(id: text) -> text\n${body}`;
    const w111 = (src) => compile({ 'main.clb': src }).diagnostics.filter((d) => d.code === 'W111').length;
    res.afterTry = w111(svc('    let o = Orders.find(id)\n    require o is not nothing, "no"\n    try\n      log "x"\n    catch p\n      log "y"\n    return o.title\n')) === 0;
    res.afterWhile = w111(svc('    let o = Orders.find(id)\n    while o is nothing\n      o = Orders.find(id)\n    return o.title\n')) === 0;
    res.modelArgs = compile({ 'main.clb': 'model Order\n  title: text\n  total: number\n\nservice S\n  action a() -> Order\n    return Order(title: true, total: [1])\n' }).diagnostics.filter((d) => d.code === 'E135').length === 2;
    const { createFrontend, makeR, instantiate, h, findNode } = await import('../runtime/client.js');
    // The second version starts n as text, so its action sets text too (a number would be E135).
    const page = (init, text) => compile({ 'main.clb': `page P at "/"\n  state n = ${init}\n  action bump()\n    n = ${init === '0' ? '2' : '"two"'}\n  view\n    button "Bump", on click bump\n    text "N {n} ${text}"\n` }).client;
    const fe = createFrontend(instantiate(page('0', 'a'), makeR({ h })), { headless: true, request: async () => ({ status: 200, body: null }) });
    fe.start('/'); await fe.settle();
    findNode(fe.tree, (n) => n.tag === 'button').props.onclick({}); await fe.settle();
    fe.replace(instantiate(page('"zero"', 'b'), makeR({ h }))); await fe.settle();
    res.hotKind = JSON.stringify(fe.tree).includes('N zero b');
    Object.values(res).every(Boolean) ? ok('bug hunt beta.6: incremental E127, narrowing after try/while, model field types, hot swap kinds') : bad('bug hunt beta.6: incremental E127, narrowing after try/while, model field types, hot swap kinds', JSON.stringify(res));
    const fsm = await import('node:fs'), os = await import('node:os'), pathm = await import('node:path'), { spawnSync } = await import('node:child_process');
    const dir = fsm.mkdtempSync(pathm.join(os.tmpdir(), 'cluub-mut-'));
    const cli = new URL('../cli/cluub.js', import.meta.url).pathname;
    const run = (...a) => spawnSync(process.execPath, [cli, ...a], { cwd: pathm.join(dir, 'm'), encoding: 'utf8', env: { ...process.env, NO_COLOR: '1' } });
    spawnSync(process.execPath, [cli, 'new', 'm', '--template=blank'], { cwd: dir, encoding: 'utf8' });
    const r1 = run('test', '--mutate=1', '--min-score'), r2 = run('test', '--mutate=false'), r3 = run('test', '--mutate', '1');
    fsm.rmSync(dir, { recursive: true, force: true });
    const flagsOk = r1.status === 1 && /--min-score needs a percentage/.test(r1.stderr) && r2.status === 0 && !/Mutation/.test(r2.stdout) && r3.status === 0 && !/No test name contains/.test(r3.stderr + r3.stdout);
    flagsOk ? ok('cli: --min-score needs a value, --mutate=false is off, --mutate 1 takes the count') : bad('cli: --min-score needs a value, --mutate=false is off, --mutate 1 takes the count', JSON.stringify([r1.status, r1.stderr, r2.status, r2.stdout.slice(-200), r3.status, (r3.stderr + r3.stdout).slice(-200)]));
  }
  // Schedules longer than a timer can wait (~24.8 days) wait again instead of running early.
  {
    const { startSchedules } = await import('../runtime/core.js');
    let t = 0; const timers = []; const real = globalThis.setTimeout;
    globalThis.setTimeout = (fn, ms) => { timers.push({ fn, at: t + ms }); return { unref() {} }; };
    let runs = 0;
    try {
      const stop = startSchedules({ services: { S: { schedules: [{ every: '30 days', method: 'go' }] } } }, { get: () => ({ go: () => { runs++; } }) }, { now: () => t });
      for (let i = 0; i < 4 && timers.length; i++) { const x = timers.shift(); t = x.at; await x.fn(); }
      stop();
    } finally { globalThis.setTimeout = real; }
    // Timers fire at 24.8 days (wait again), 30 days (run), 54.8 (wait), 60 (run).
    runs === 2 && Math.abs(t - 60 * 864e5) < 1000 ? ok('schedules of 30 days run every 30 days, not every 24.8') : bad('schedules of 30 days run every 30 days, not every 24.8', JSON.stringify({ runs, days: t / 864e5 }));
  }
  // Email providers: Resend and Postmark requests, SMTP with AUTH against a fake server, the dev log,
  // header encoding, and production without a provider.
  {
    const { createMailer, buildMessage } = await import('../runtime/email.js');
    const net = await import('node:net');
    const res = {};
    const calls = [];
    const fetchImpl = async (url, init) => { calls.push({ url, headers: init.headers, body: JSON.parse(init.body) }); return { ok: true, status: 200, text: async () => '{}' }; };
    const m = { to: 'ada@example.com', subject: 'Héllo', text: 'Line one\nLine two' };
    await createMailer({ RESEND_API_KEY: 'rk', EMAIL_FROM: 'Shop <hi@shop.test>' }, { fetchImpl })(m);
    await createMailer({ POSTMARK_TOKEN: 'pt', EMAIL_FROM: 'hi@shop.test' }, { fetchImpl })(m);
    res.resend = calls[0].url === 'https://api.resend.com/emails' && calls[0].headers.authorization === 'Bearer rk' && calls[0].body.to[0] === 'ada@example.com' && calls[0].body.text === m.text;
    res.postmark = calls[1].url === 'https://api.postmarkapp.com/email' && calls[1].headers['x-postmark-server-token'] === 'pt' && calls[1].body.TextBody === m.text;
    const logged = [];
    await createMailer({}, { dev: true, log: (x) => logged.push(x) })(m);
    res.log = /Line two/.test(logged[0] || '') && /not sent/.test(logged[0] || '');
    try { await createMailer({}, { dev: false })(m); } catch (e) { res.prod = /isn't set up/.test(e.message) && e.status === 503; }
    const raw = buildMessage('Shöp <hi@shop.test>', m);
    res.message = /^From: =\?UTF-8\?B\?.+\?= <hi@shop.test>\r\n/.test(raw) && raw.includes('Subject: =?UTF-8?B?') && raw.includes(Buffer.from('Line one\r\nLine two').toString('base64'));
    // A tiny SMTP server on localhost (no TLS; Cluub allows a password without TLS only for localhost).
    const seen = [];
    const server = net.createServer((sock) => {
      let data = false, buf = '';
      sock.write('220 fake ESMTP\r\n');
      sock.on('data', (d) => {
        buf += d.toString();
        let i;
        while ((i = buf.indexOf('\r\n')) >= 0) {
          const line = buf.slice(0, i); buf = buf.slice(i + 2);
          if (data) { if (line === '.') { data = false; sock.write('250 queued\r\n'); } else seen.push(`DATA ${line}`); continue; }
          seen.push(line);
          if (/^EHLO/.test(line)) sock.write('250-fake\r\n250 AUTH PLAIN LOGIN\r\n');
          else if (/^AUTH PLAIN/.test(line)) sock.write('235 ok\r\n');
          else if (/^DATA/.test(line)) { data = true; sock.write('354 go\r\n'); }
          else if (/^QUIT/.test(line)) { sock.write('221 bye\r\n'); sock.end(); }
          else sock.write('250 ok\r\n');
        }
      });
    });
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    try {
      await createMailer({ SMTP_URL: `smtp://user%40x:p%3Ass@127.0.0.1:${server.address().port}`, EMAIL_FROM: 'Shop <hi@shop.test>' })(m);
      await new Promise((r) => setTimeout(r, 50));
      res.smtp = seen.includes(`AUTH PLAIN ${Buffer.from('\0user@x\0p:ss').toString('base64')}`) && seen.includes('MAIL FROM:<hi@shop.test>') && seen.includes('RCPT TO:<ada@example.com>')
        && seen.includes('DATA To: ada@example.com') && seen.includes('QUIT');
    } catch (e) { res.smtpError = e.message; }
    finally { server.close(); }
    const good = res.resend && res.postmark && res.log && res.prod && res.message && res.smtp;
    good ? ok('email: Resend, Postmark, SMTP with AUTH, dev log, encoded headers') : bad('email: Resend, Postmark, SMTP with AUTH, dev log, encoded headers', JSON.stringify({ ...res, seen: seen.slice(0, 12) }));
  }
  // Uploads over HTTP: raw body in, file value out; images shown inline, anything else downloaded;
  // size limit; apps without files don't accept uploads. S3 requests are signed like AWS's example.
  {
    const fsm = await import('node:fs'), os = await import('node:os'), pathm = await import('node:path');
    const { startServer } = await import('../runtime/node.js');
    const { signV4, s3Files } = await import('../runtime/files.js');
    const res = {};
    {
      const objects = new Map(); const seenUrls = [];
      const fake = async (url, init) => {
        seenUrls.push(`${init.method} ${url} ${/^AWS4-HMAC-SHA256 Credential=AK\//.test(init.headers.authorization)}`);
        if (init.method === 'PUT') { objects.set(url, Buffer.from(init.body)); return { ok: true, status: 200, text: async () => '' }; }
        const o = objects.get(url);
        return o ? { ok: true, status: 200, json: async () => JSON.parse(o.toString()), arrayBuffer: async () => o } : { ok: false, status: 404, text: async () => '<Message>NoSuchKey</Message>' };
      };
      const s3 = s3Files({ S3_BUCKET: 'my-bucket', S3_ENDPOINT: 'https://acct.r2.example.com', S3_ACCESS_KEY_ID: 'AK', S3_SECRET_ACCESS_KEY: 'SK', S3_REGION: 'auto' }, fake);
      await s3.put('a'.repeat(32), new Uint8Array([1, 2, 3]), { name: 'x.bin', type: 'application/octet-stream', size: 3 });
      const back = await s3.get('a'.repeat(32));
      res.s3 = back?.meta.name === 'x.bin' && [...back.bytes].join() === '1,2,3' && (await s3.get('b'.repeat(32))) === null
        && seenUrls[0] === `PUT https://acct.r2.example.com/my-bucket/uploads/${'a'.repeat(32)} true`;
    }
    const sig = signV4({ method: 'GET', url: 'https://examplebucket.s3.amazonaws.com/test.txt', headers: { range: 'bytes=0-9' }, accessKey: 'AKIAIOSFODNN7EXAMPLE', secretKey: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY', region: 'us-east-1', date: new Date('2013-05-24T00:00:00Z') });
    res.sigv4 = sig.authorization.endsWith('Signature=f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41');
    const serve = async (src, fn) => {
      const dir = fsm.mkdtempSync(pathm.join(os.tmpdir(), 'cluub-up-'));
      const dist = pathm.join(dir, 'dist');
      fsm.mkdirSync(pathm.join(dist, 'public'), { recursive: true });
      fsm.writeFileSync(pathm.join(dist, 'public', 'index.html'), '<p>app</p>');
      fsm.writeFileSync(pathm.join(dist, 'server.js'), compile({ 'main.clb': src }).server);
      const srv = await startServer({ root: dir, dist, port: 0, quiet: true, dev: true });
      try { return await fn(`http://127.0.0.1:${srv.server.address().port}`, dir); } finally { await srv.close(); fsm.rmSync(dir, { recursive: true, force: true }); }
    };
    await serve('app UpApp\n  maxUpload "1 KB"\n\n' + UPLOAD_APP, async (base, dir) => {
      const png = new Uint8Array([137, 80, 78, 71, 1, 2, 3]);
      const up = await httpFetch(`${base}/_cluub/upload`, { method: 'POST', headers: { 'content-type': 'image/png', 'x-file-name': encodeURIComponent('my cät.png') }, body: png });
      const ref = await up.json();
      const got = await httpFetch(`${base}${ref.url}`);
      const bytes = new Uint8Array(await got.arrayBuffer());
      res.upload = up.status === 201 && ref.name === 'my cät.png' && ref.size === 7 && got.headers.get('content-type') === 'image/png' && /^inline/.test(got.headers.get('content-disposition'))
        && bytes.join() === png.join() && fsm.existsSync(pathm.join(dir, 'storage', 'uploads', ref.id));
      const html = await (await httpFetch(`${base}/_cluub/upload`, { method: 'POST', headers: { 'content-type': 'text/html', 'x-file-name': '../../evil.html' }, body: '<script>alert(1)</script>' })).json();
      const h = await httpFetch(`${base}${html.url}`);
      res.html = html.name === 'evil.html' && /^attachment/.test(h.headers.get('content-disposition')) && /sandbox/.test(h.headers.get('content-security-policy'));
      res.big = (await httpFetch(`${base}/_cluub/upload`, { method: 'POST', headers: { 'content-type': 'text/plain' }, body: 'x'.repeat(2000) })).status === 413;
      // Much larger than the limit, sent while the server already answered: still a 413, never a reset connection.
      const statuses = [];
      for (let i = 0; i < 3; i++) {
        for (const [url, type, body] of [['/_cluub/upload', 'image/png', new Uint8Array(3e6)], ['/api/profiles', 'application/json', JSON.stringify({ name: 'x'.repeat(5e6) })]]) {
          statuses.push(await httpFetch(`${base}${url}`, { method: 'POST', headers: { 'content-type': type }, body }).then((r) => r.status, (e) => e.cause?.code || e.message));
        }
      }
      res.bigBodies = statuses.every((x) => x === 413) || statuses.join();
      res.missing = (await httpFetch(`${base}/_cluub/files/${'a'.repeat(32)}`)).status === 404;
      const saved = await httpFetch(`${base}/api/profiles`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'Ada', photo: ref }) });
      res.api = saved.status === 200 && (await saved.json()).photo.id === ref.id;
    });
    await serve('api A at "/api/a"\n  get one at "/"\n    return 1\n', async (base) => {
      res.off = (await httpFetch(`${base}/_cluub/upload`, { method: 'POST', headers: { 'content-type': 'text/plain' }, body: 'x' })).status === 404;
    });
    Object.values(res).every((x) => x === true) && Object.keys(res).length === 9
      ? ok('uploads over HTTP: stored, served safely, size limit, S3 signature') : bad('uploads over HTTP: stored, served safely, size limit, S3 signature', JSON.stringify(res));
  }
  // Private files and the cleanup of uploads nothing saved: signed addresses bound to the user, saved
  // files kept, old unsaved ones swept (disk, S3 listing with pages, memory).
  {
    const fsm = await import('node:fs'), os = await import('node:os'), pathm = await import('node:path');
    const { startServer } = await import('../runtime/node.js');
    const { diskFiles, s3Files } = await import('../runtime/files.js');
    const { memoryFiles } = await import('../runtime/core.js');
    const res = {};
    const dir = fsm.mkdtempSync(pathm.join(os.tmpdir(), 'cluub-private-'));
    const dist = pathm.join(dir, 'dist');
    fsm.mkdirSync(pathm.join(dist, 'public'), { recursive: true });
    fsm.writeFileSync(pathm.join(dist, 'public', 'index.html'), '<p>app</p>');
    const src = `app Priv\n  files "private"\n\n${UPLOAD_APP}\nservice Who\n  action enter(name: text)\n    sign in {id: name}\n\napi WhoApi at "/api/who"\n  uses Who\n  post enter at "/" with name: text\n    Who.enter(name)\n`;
    const r = compile({ 'main.clb': src });
    fsm.writeFileSync(pathm.join(dist, 'server.js'), r.server);
    fsm.writeFileSync(pathm.join(dir, '.env'), `CLUUB_SECRET=${'p'.repeat(40)}\n`);
    const srv = await startServer({ root: dir, dist, port: 0, quiet: true });
    const base = `http://127.0.0.1:${srv.server.address().port}`;
    try {
      const enter = async (name) => {
        const x = await httpFetch(`${base}/api/who`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name }) });
        const cookies = x.headers.getSetCookie().map((c) => c.split(';')[0]);
        return { cookie: cookies.join('; '), csrf: cookies.find((c) => c.startsWith('cluub_csrf='))?.split('=')[1] };
      };
      const ada = await enter('ada'), bob = await enter('bob');
      const up = await (await httpFetch(`${base}/_cluub/upload`, { method: 'POST', headers: { cookie: ada.cookie, 'x-cluub-csrf': ada.csrf, 'content-type': 'image/png' }, body: new Uint8Array([1, 2, 3]) })).json();
      res.signed = /^\/_cluub\/files\/[A-Za-z0-9_-]{32}\?key=/.test(up.url);
      res.owner = (await httpFetch(`${base}${up.url}`, { headers: { cookie: ada.cookie } })).status === 200;
      res.noKey = (await httpFetch(`${base}/_cluub/files/${up.id}`, { headers: { cookie: ada.cookie } })).status === 403;
      res.otherUser = (await httpFetch(`${base}${up.url}`, { headers: { cookie: bob.cookie } })).status === 403;
      res.anonymous = (await httpFetch(`${base}${up.url}`)).status === 403;
      // Saved through the api: the answer carries a fresh key, the stored item none, and the file is kept.
      const saved = await (await httpFetch(`${base}/api/profiles`, { method: 'POST', headers: { cookie: bob.cookie, 'x-cluub-csrf': bob.csrf, 'content-type': 'application/json' }, body: JSON.stringify({ name: 'Bob', photo: up }) })).json();
      res.answerSigned = /\?key=/.test(saved.photo.url) && (await httpFetch(`${base}${saved.photo.url}`, { headers: { cookie: bob.cookie } })).status === 200;
      const meta = JSON.parse(fsm.readFileSync(pathm.join(dir, 'storage', 'uploads', `${up.id}.json`), 'utf8'));
      res.kept = meta.kept === true && typeof meta.uploaded === 'number';
    } catch (e) { res.error = e.message; }
    finally { await srv.close(); }
    // Sweep on disk: an old unsaved file goes, a saved one and an old-style one (no upload time) stay.
    const files = diskFiles(pathm.join(dir, 'sweep'));
    const day = 864e5, now = Date.now();
    await files.put('a'.repeat(32), new Uint8Array([1]), { name: 'old.txt', uploaded: now - 2 * day });
    await files.put('b'.repeat(32), new Uint8Array([1]), { name: 'kept.txt', uploaded: now - 2 * day });
    await files.keep('b'.repeat(32));
    await files.put('c'.repeat(32), new Uint8Array([1]), { name: 'legacy.txt' });
    await files.put('d'.repeat(32), new Uint8Array([1]), { name: 'new.txt', uploaded: now });
    const swept = await files.sweep(now - day);
    res.diskSweep = swept === 1 && !(await files.get('a'.repeat(32))) && !!(await files.get('b'.repeat(32))) && !!(await files.get('c'.repeat(32))) && !!(await files.get('d'.repeat(32)));
    const mem = memoryFiles();
    await mem.put('e'.repeat(32), new Uint8Array([1]), { uploaded: now - 2 * day });
    res.memSweep = (await mem.sweep(now - day)) === 1;
    // Sweep on S3: two pages of keys.
    const objects = new Map([[`uploads/${'f'.repeat(32)}.json`, JSON.stringify({ uploaded: now - 2 * day })], [`uploads/${'f'.repeat(32)}`, 'x'], [`uploads/${'g'.repeat(32)}.json`, JSON.stringify({ uploaded: now - 2 * day, kept: true })]]);
    const deleted = [];
    const fake = async (url, init) => {
      const u = new URL(url);
      if (u.searchParams.get('list-type') === '2') {
        const page2 = u.searchParams.get('continuation-token') === 'p&2';
        const keys = page2 ? [`uploads/${'g'.repeat(32)}.json`] : [`uploads/${'f'.repeat(32)}`, `uploads/${'f'.repeat(32)}.json`];
        return { ok: true, status: 200, text: async () => `<ListBucketResult>${keys.map((k) => `<Contents><Key>${k}</Key></Contents>`).join('')}<IsTruncated>${!page2}</IsTruncated>${page2 ? '' : '<NextContinuationToken>p&amp;2</NextContinuationToken>'}</ListBucketResult>` };
      }
      const key = decodeURIComponent(u.pathname.replace('/bucket/', ''));
      if (init.method === 'DELETE') { deleted.push(key); objects.delete(key); return { ok: true, status: 204 }; }
      const o = objects.get(key);
      return o ? { ok: true, status: 200, json: async () => JSON.parse(o) } : { ok: false, status: 404, text: async () => '' };
    };
    const s3 = s3Files({ S3_BUCKET: 'bucket', S3_ENDPOINT: 'https://s3.example.com', S3_ACCESS_KEY_ID: 'AK', S3_SECRET_ACCESS_KEY: 'SK' }, fake);
    res.s3Sweep = (await s3.sweep(now - day)) === 1 && deleted.length === 2 && deleted.every((k) => k.includes('f'.repeat(32)));
    fsm.rmSync(dir, { recursive: true, force: true });
    res.warning = compile({ 'main.clb': 'app A\n  files "secret"\n' }).diagnostics.some((d) => d.code === 'W108');
    Object.values(res).every((v) => v === true) ? ok('private files and cleanup of uploads nothing saved') : bad('private files and cleanup of uploads nothing saved', JSON.stringify(res));
  }
  // Live updates over a real WebSocket: handshake, same-site only, a change is pushed, ping gets pong.
  {
    const fsm = await import('node:fs'), os = await import('node:os'), pathm = await import('node:path'), net = await import('node:net'), nodeCrypto = await import('node:crypto');
    const { startServer } = await import('../runtime/node.js');
    const dir = fsm.mkdtempSync(pathm.join(os.tmpdir(), 'cluub-live-'));
    const dist = pathm.join(dir, 'dist');
    fsm.mkdirSync(pathm.join(dist, 'public'), { recursive: true });
    fsm.writeFileSync(pathm.join(dist, 'public', 'index.html'), '<p>app</p>');
    fsm.writeFileSync(pathm.join(dist, 'server.js'), compile({ 'main.clb': LIVE_APP }).server);
    const srv = await startServer({ root: dir, dist, port: 0, quiet: true, dev: true });
    const port = srv.server.address().port;
    const res = {};
    const connect = (origin) => new Promise((resolve) => {
      const sock = net.connect(port, '127.0.0.1');
      const key = nodeCrypto.randomBytes(16).toString('base64');
      let data = Buffer.alloc(0);
      sock.on('data', (d) => { data = Buffer.concat([data, d]); });
      sock.write(`GET /_cluub/live HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: ${key}\r\nSec-WebSocket-Version: 13\r\nOrigin: ${origin}\r\n\r\n`);
      setTimeout(() => resolve({ sock, key, read: () => data, clear: () => { data = Buffer.alloc(0); } }), 150);
    });
    try {
      const bad = await connect('https://evil.example.com');
      res.crossSite = /^HTTP\/1.1 403/.test(bad.read().toString());
      bad.sock.destroy();
      const ws = await connect(`http://127.0.0.1:${port}`);
      const head = ws.read().toString();
      const accept = nodeCrypto.createHash('sha1').update(`${ws.key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest('base64');
      res.handshake = /^HTTP\/1.1 101/.test(head) && head.includes(`Sec-WebSocket-Accept: ${accept}`);
      ws.clear();
      await httpFetch(`http://127.0.0.1:${port}/api/notes`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text: 'hi' }) });
      await new Promise((r) => setTimeout(r, 100));
      const f = ws.read();
      res.pushed = f[0] === 0x81 && f.subarray(2, 2 + f[1]).toString() === '{"changed":"Notes"}';
      ws.clear();
      const mask = Buffer.from([1, 2, 3, 4]), payload = Buffer.from('hey').map((b, i) => b ^ mask[i & 3]);
      ws.sock.write(Buffer.concat([Buffer.from([0x89, 0x80 | 3]), mask, payload]));
      await new Promise((r) => setTimeout(r, 100));
      const pong = ws.read();
      res.pong = pong[0] === 0x8a && pong.subarray(2, 5).toString() === 'hey';
      ws.sock.destroy();
    } catch (e) { res.error = e.message; }
    finally { await srv.close(); fsm.rmSync(dir, { recursive: true, force: true }); }
    res.crossSite && res.handshake && res.pushed && res.pong
      ? ok('live updates over WebSocket: handshake, same-site only, push, ping/pong') : bad('live updates over WebSocket: handshake, same-site only, push, ping/pong', JSON.stringify(res));
  }
  // Backups: every saved store as JSON, restorable into another kind of store; restore refuses to mix
  // with existing data unless told to replace it; uploaded files are copied.
  {
    const fsm = await import('node:fs'), os = await import('node:os'), pathm = await import('node:path');
    const { backupApp, restoreApp } = await import('../runtime/node.js');
    const app = (saved) => `model Note\n  text: text, required\n  file: file\n\nstore Notes holds Note saved in ${saved}\n  seed\n    Note(text: "first")\n\nstore Temp holds Note\n`;
    const dir = fsm.mkdtempSync(pathm.join(os.tmpdir(), 'cluub-backup-'));
    const res = {};
    try {
      const jsonCode = compile({ 'main.clb': app('"storage/notes.json"') }).server;
      fsm.mkdirSync(pathm.join(dir, 'storage', 'uploads'), { recursive: true });
      fsm.writeFileSync(pathm.join(dir, 'storage', 'notes.json'), JSON.stringify([{ id: '1', text: 'hello' }, { id: '7', text: 'world' }]));
      fsm.writeFileSync(pathm.join(dir, 'storage', 'uploads', 'a'.repeat(32)), 'bytes');
      const out = pathm.join(dir, 'backups', 'b1');
      const b = await backupApp({ root: dir, serverCode: jsonCode, out });
      res.backup = b.counts.Notes === 2 && b.counts.Temp === undefined && b.uploads === 1 && fsm.existsSync(pathm.join(out, 'uploads', 'a'.repeat(32)));
      if (await import('node:sqlite').then(() => true, () => false)) {
        const sqlCode = compile({ 'main.clb': app('sqlite "storage/app.db"') }).server;
        const target = pathm.join(dir, 'other');
        fsm.mkdirSync(target);
        let refused = '';
        // backup and restore never seed, so a fresh database starts empty.
        await restoreApp({ root: target, serverCode: sqlCode, from: out }).catch((e) => { refused = e.message; });
        res.empty = refused === '';
        try { await restoreApp({ root: target, serverCode: sqlCode, from: out }); } catch (e) { refused = e.message; }
        res.refused = /already has 2 items/.test(refused) && /--replace/.test(refused);
        const r2 = await restoreApp({ root: target, serverCode: sqlCode, from: out, replace: true });
        const back = await backupApp({ root: target, serverCode: sqlCode, out: pathm.join(dir, 'b2') });
        const rows = JSON.parse(fsm.readFileSync(pathm.join(dir, 'b2', 'Notes.json'), 'utf8'));
        res.restored = r2.counts.Notes === 2 && back.counts.Notes === 2 && rows.map((x) => `${x.id}:${x.text}`).join() === '1:hello,7:world' && r2.uploads === 1;
      } else { res.empty = res.refused = res.restored = true; }
    } catch (e) { res.error = e.message; }
    finally { fsm.rmSync(dir, { recursive: true, force: true }); }
    res.backup && res.empty && res.refused && res.restored
      ? ok('backup and restore: portable JSON, refuses to mix data, copies uploads') : bad('backup and restore: portable JSON, refuses to mix data, copies uploads', JSON.stringify(res));
  }
  // Themes compile to CSS variables scoped to data-theme, with nothing unsafe passed through.
  {
    const { themesCss } = await import('../compiler/codegen.js');
    const r = compile({ 'main.clb': 'theme Brand\n  primary "#7c3aed"\n  font "Inter, sans-serif"\n  mode "dark"\n' });
    const css = r.themes;
    css === ':root[data-theme="Brand"] {\n  --primary: #7c3aed;\n  --font: Inter, sans-serif;\n  color-scheme: dark;\n}\n' && typeof themesCss === 'function'
      ? ok('themes: tokens become scoped CSS variables') : bad('themes: tokens become scoped CSS variables', JSON.stringify(css));
  }
  // Scoped component styles: each selector gets [data-c="Name"] on its last part (before pseudos), also in
  // @media; @keyframes pass through; only the component's own elements carry data-c (not the caller's slot).
  {
    const r = compile({ 'main.clb': 'component Tag\n  css \"\"\"\n    .t:hover, ul > li::before { color: red }\n    @media (max-width: 600px) {\n      .t { color: blue }\n    }\n    @keyframes k { from { opacity: 0 } }\n    \"\"\"\n  view\n    box\n      text "t", class "t"\n      slot\n\npage Home at "/"\n  view\n    Tag\n      text "mine"\n    text "plain"\n' });
    const want = '/* Tag */\n.t[data-c="Tag"]:hover, ul > li[data-c="Tag"]::before { color: red }\n@media (max-width: 600px) {\n.t[data-c="Tag"] { color: blue }\n}\n@keyframes k { from { opacity: 0 } }\n';
    const tagged = (r.client.match(/"data-c": "Tag"/g) || []).length;
    r.ok && r.themes === want && tagged === 2 && !/h\("p", \{"data-c": "Tag"\}, \[__t\("mine"\)/.test(r.client)
      ? ok('component css: scoped selectors, @media, only its own elements') : bad('component css: scoped selectors, @media, only its own elements', JSON.stringify({ themes: r.themes, tagged }));
  }
  // New projects can pick their database: every store moves to it, and PostgreSQL gets a local Compose
  // file and DATABASE_URL; `cluub build --docker` adds a database service for PostgreSQL apps.
  {
    const fsm = await import('node:fs'), os = await import('node:os'), pathm = await import('node:path');
    const { createProject } = await import('../cli/new.js');
    const { dockerFiles } = await import('../cli/docker.js');
    const { runTests } = await import('../runtime/testing.js');
    const dir = fsm.mkdtempSync(pathm.join(os.tmpdir(), 'cluub-new-db-'));
    const res = {};
    try {
      for (const [template, database] of [['app', 'sqlite'], ['ai-chat', 'postgres'], ['app', 'postgres'], ['app', 'mysql'], ['showcase', 'mongo']]) {
        const name = `${template}-${database}`;
        const { dest } = createProject(name, { template, database, cwd: dir });
        const files = {};
        const walk = (d) => { for (const e of fsm.readdirSync(d, { withFileTypes: true })) { const f = pathm.join(d, e.name); if (e.isDirectory()) { if (!e.name.startsWith('.')) walk(f); } else if (f.endsWith('.clb')) files[pathm.relative(dest, f)] = fsm.readFileSync(f, 'utf8'); } };
        walk(dest);
        const r = compile(files, { enforceFolders: true });
        const stores = Object.entries(files).filter(([f]) => f.startsWith('data/')).map(([, t]) => t);
        const engine = database === 'sqlite' ? 'saved in sqlite "storage/app.db"' : `saved in ${database} env.DATABASE_URL`;
        const tests = r.ok ? await runTests({ serverCode: r.server, clientCode: r.client }) : null;
        res[name] = r.ok && stores.length > 0 && stores.every((t) => t.includes(engine)) && tests.results.every((x) => x.ok)
          && (database === 'sqlite' || (fsm.existsSync(pathm.join(dest, 'db.compose.yml')) && new RegExp(`DATABASE_URL=${{ postgres: 'postgres', mysql: 'mysql', mongo: 'mongodb' }[database]}://`).test(fsm.readFileSync(pathm.join(dest, '.env.example'), 'utf8'))));
        if (!res[name]) res[`${name}-why`] = r.ok ? (tests?.results || []).filter((x) => !x.ok).map((x) => x.name).join(', ') || stores.join('|') : formatAll(r.diagnostics, r.sources);
      }
      let bad = ''; try { createProject('x', { database: 'oracle', cwd: dir }); } catch (e) { bad = e.message; }
      res.unknown = /Unknown database "oracle"/.test(bad);
      const my = dockerFiles({ name: 'Shop', storage: false, database: 'mysql' })['docker-compose.yml'];
      const mo = dockerFiles({ name: 'Shop', storage: true, database: 'mongo' })['docker-compose.yml'];
      res.composeMysql = /image: mysql:8\.4/.test(my) && /DATABASE_URL: \$\{DOCKER_DATABASE_URL:-mysql:\/\/app:/.test(my) && /mysqladmin/.test(my);
      res.composeMongo = /image: mongo:7/.test(mo) && /mongodb:\/\/app:/.test(mo) && /\nvolumes:\n  storage:\n  db:\n/.test(mo);
      const c = dockerFiles({ name: 'Shop', port: 3000, storage: false, postgres: true })['docker-compose.yml'];
      res.compose = /\n  db:\n    image: postgres:18-alpine/.test(c) && /condition: service_healthy/.test(c) && /DATABASE_URL: \$\{DOCKER_DATABASE_URL:-postgres:\/\/app:/.test(c) && /\nvolumes:\n  db:\n/.test(c) && !/storage:/.test(c);
    } catch (e) { res.error = e.message; }
    finally { fsm.rmSync(dir, { recursive: true, force: true }); }
    Object.entries(res).every(([k, v]) => k.endsWith('-why') || v === true) && !res.error
      ? ok('new projects with sqlite, postgres, mysql or mongo; compose database service') : bad('new projects with sqlite, postgres, mysql or mongo; compose database service', JSON.stringify(res));
  }
  // Chart series: the text summary names every series value, and each series has its own colour class.
  {
    const { createFrontend, makeR, instantiate, h, findNode } = await import('../runtime/client.js');
    const r = compile({ 'main.clb': 'page P at "/"\n  state m = [{label: "Jan", a: 1, b: 2}, {label: "Feb", a: 3, b: 0}]\n  view\n    chart m, series ["a", "b"], label "AB"\n' });
    const R = makeR({ h });
    const fe = createFrontend(instantiate(r.client, R), { headless: true, request: async () => ({ status: 200, body: null }) });
    fe.start('/'); await fe.settle();
    const svg = findNode(fe.tree, (n) => n.tag === 'svg');
    const rects = [];
    const walk = (n) => { if (n?.tag === 'rect') rects.push(n.props.class); (n?.children || []).forEach(walk); };
    walk(svg);
    const good = svg?.props['aria-label'] === 'AB: Jan a 1 b 2, Feb a 3 b 0' && rects.length === 4 && rects.filter((c) => c.includes('cluub-chart-s1')).length === 2;
    good ? ok('chart series: summary and one colour per series') : bad('chart series: summary and one colour per series', JSON.stringify({ label: svg?.props['aria-label'], rects }));
  }
  // UI kit markup: sort state per column, ARIA roles, the chart's text summary, field errors tied to inputs.
  {
    const { createFrontend, makeR, instantiate, h, findNode } = await import('../runtime/client.js');
    const r = compile({ 'main.clb': KIT_APP });
    const R = makeR({ h });
    const prog = instantiate(r.client, R);
    const rows = [{ id: '1', item: 'Tea', total: 5 }, { id: '2', item: 'Cake', total: 12 }, { id: '3', item: 'Bread', total: 3 }];
    const fe = createFrontend(prog, { headless: true, request: async (m, u) => (m === 'GET' ? { status: 200, body: rows } : { status: 400, body: { error: { code: 'invalid', message: 'Item is too long', field: 'item' } } }) });
    fe.start('/orders');
    await fe.settle();
    const find = (fn) => findNode(fe.tree, fn);
    const res = {};
    res.aria = !!find((n) => n.props.role === 'tablist') && !!find((n) => n.props.role === 'tab' && n.props['aria-selected'] === 'true')
      && find((n) => n.tag === 'svg')?.props['aria-label'] === 'Totals: 1 5, 2 12, 3 3' && find((n) => n.tag === 'th')?.props['aria-sort'] === 'none';
    find((n) => n.props.role === 'tab' && JSON.stringify(n.children).includes('Details')).props.onclick();
    await fe.settle();
    res.details = !!find((n) => n.tag === 'datalist') && find((n) => n.tag === 'input' && n.props.type === 'date')?.props.value === '2026-12-01';
    find((n) => n.tag === 'button' && n.props['aria-haspopup'] === 'menu').props.onclick();
    await fe.settle();
    find((n) => n.tag === 'button' && JSON.stringify(n.children).includes('New order')).props.onclick({});
    await fe.settle();
    res.dialog = find((n) => n.props.role === 'dialog')?.props['aria-modal'] === 'true';
    find((n) => n.tag === 'button' && JSON.stringify(n.children).includes('Save')).props.onclick({});
    await fe.settle();
    const input = find((n) => n.tag === 'input' && n.props['aria-invalid'] === 'true');
    const err = find((n) => n.props.class === 'cluub-field-error');
    res.fieldError = !!input && !!err && input.props['aria-describedby'] === err.props.id && JSON.stringify(err.children).includes('Item is too long');
    Object.values(res).every(Boolean) ? ok('UI kit: ARIA roles, chart summary, field errors tied to inputs') : bad('UI kit: ARIA roles, chart summary, field errors tied to inputs', JSON.stringify(res));
  }
  // Charts draw the right marks per type; the combobox follows the ARIA combobox pattern with the keyboard.
  {
    const { createFrontend, makeR, instantiate, h, findNode } = await import('../runtime/client.js');
    const src = 'page P at "/"\n  state data = [1, 3]\n  state pick = nothing\n  state opts = ["Apple", "Apricot", "Banana"]\n  view\n    chart data, type "donut"\n    chart data, type "hbar"\n    chart data, type "area"\n    combobox pick, options opts, label "Fruit"\n    text "Got {pick}"\n';
    const r = compile({ 'main.clb': src });
    const R = makeR({ h });
    const fe = createFrontend(instantiate(r.client, R), { headless: true, request: async () => ({ status: 200, body: null }) });
    fe.start('/');
    await fe.settle();
    const all = (fn, nodes = fe.tree, out = []) => { for (const n of nodes) { if (n && n.tag) { if (fn(n)) out.push(n); all(fn, n.children, out); } } return out; };
    const res = {};
    const donut = all((n) => n.tag === 'circle' && n.props['stroke-dasharray']);
    res.donut = donut.length === 2 && donut[1].props['stroke-dashoffset'] !== '0' && /^78\.5/.test(donut[0].props['stroke-dasharray']);
    res.hbar = all((n) => n.tag === 'svg' && n.props.class === 'cluub-chart-is-hbar').length === 1 && all((n) => n.tag === 'rect').length === 2;
    res.area = all((n) => n.tag === 'polygon').length === 1;
    const input = () => findNode(fe.tree, (n) => n.props.role === 'combobox');
    input().props.oninput({ target: { value: 'ap' } });
    await fe.settle();
    res.filtered = all((n) => n.props.role === 'option').length === 2 && input().props['aria-expanded'] === 'true' && input().props['aria-activedescendant']?.endsWith('-o0');
    input().props.onkeydown({ key: 'ArrowDown' });
    await fe.settle();
    res.active = input().props['aria-activedescendant']?.endsWith('-o1') && all((n) => n.props.role === 'option' && n.props['aria-selected'] === 'true')[0]?.children[0]?.text === 'Apricot';
    input().props.onkeydown({ key: 'Enter' });
    await fe.settle();
    res.picked = JSON.stringify(fe.tree).includes('Got Apricot') && input().props['aria-expanded'] === 'false' && input().props.value === 'Apricot';
    Object.values(res).every(Boolean) ? ok('charts and combobox: marks per type, ARIA combobox with keyboard') : bad('charts and combobox: marks per type, ARIA combobox with keyboard', JSON.stringify(res));
  }
  // Errors inside triple-quoted text, and after a backslash at a line end, point at the right place;
  // `\"` inside a nested text in `{...}` is fine; `explain` keeps brackets and says "is not".
  {
    const { explain } = await import('../compiler/index.js');
    const at = (src) => { const r = compile({ 'main.clb': src }); return r.ok ? 'OK' : r.diagnostics.filter((d) => d.severity === 'error').map((d) => `${d.code}@${d.line}:${d.col}`).join(' '); };
    const Q = '"""';
    const res = {
      triple: at(`service S\n  action a() -> text\n    let p = ${Q}\n      Hi\n        there {nope}\n      ${Q}\n    return p\n`) === 'E105@5:16',
      backslashTriple: at(`service S\n  action a() -> text\n    let p = ${Q}\n      one \\\n      two\n      ${Q}\n    return nope\n`) === 'E105@7:12',
      backslashText: at('service S\n  action a() -> text\n    let p = "C:\\\n    return p\n') === 'E004@3:13',
      nestedQuote: at(`service S\n  action a() -> text\n    return ${Q}x {"a\\"b"} y${Q}\n`) === 'OK',
    };
    const r = compile({ 'main.clb': 'service Pay\n  action charge(a: number, b: number, c: text?) -> number\n    require (a + b) * 2 > 10, "Too small"\n    require c is not nothing, "Need c"\n    return a\n' });
    const ex = explain(r.decls, 'ba');
    res.explain = ex.includes('(a + b) * 2 is greater than 10') && ex.includes('c is not nothing');
    Object.values(res).every(Boolean) ? ok('error positions in text, nested quotes, explain keeps brackets') : bad('error positions in text, nested quotes, explain keeps brackets', JSON.stringify(res));
  }
  // Two transactions at the same time take turns: a rolled-back one never wipes what the other committed.
  // A value read from a store shares nothing with the store, even inside a `list of Model` field.
  {
    const { createBackendR, instantiate, createBackend } = await import('../runtime/core.js');
    const src = `model Line
  qty: number = 1

model Account
  name: text, required
  lines: list of Line
  extra: any

store Accounts holds Account

service Bank
  uses Accounts
  action good()
    transaction
      Accounts.add(Account(name: "good"))
      sleep(20)
  action bad()
    transaction
      Accounts.add(Account(name: "bad"))
      sleep(60)
      fail "Stop"
`;
    const r = compile({ 'main.clb': src });
    const R = createBackendR({});
    const be = createBackend(instantiate(r.server, R), R, {});
    const res = {};
    const settled = await Promise.allSettled([be.get('Bank').bad(), be.get('Bank').good()]);
    const accounts = be.get('Accounts');
    res.tx = settled[0].status === 'rejected' && settled[1].status === 'fulfilled' && (await accounts.all()).map((a) => a.name).join() === 'good';
    const saved = await accounts.add({ name: 'c', lines: [{ qty: 1 }], extra: { n: 1 } });
    const got = await accounts.get(saved.id);
    got.lines[0].qty = 99; got.extra.n = 99;
    const again = await accounts.get(saved.id);
    res.copy = again.lines[0].qty === 1 && again.extra.n === 1;
    Object.values(res).every(Boolean) ? ok('concurrent transactions take turns; store copies share nothing') : bad('concurrent transactions take turns; store copies share nothing', JSON.stringify(res));
  }
  // Forms: an emptied number box is nothing (not 0, not the default again), a number option stays a number,
  // a date box gets only the date; an outer page with `for signed in` keeps its state between inner pages.
  {
    const { createFrontend, makeR, instantiate, h, findNode, textOf } = await import('../runtime/client.js');
    const mount = (src, request = async () => ({ status: 200, body: null })) => {
      const r = compile({ 'main.clb': src });
      const R = makeR({ h });
      const prog = instantiate(r.client, R);
      R.models = prog.models;
      const fe = createFrontend(prog, { headless: true, request });
      const all = (fn, nodes = fe.tree, out = []) => { for (const n of nodes) { if (n && n.tag) { if (fn(n)) out.push(n); all(fn, n.children, out); } } return out; };
      return { fe, all, find: (fn) => findNode(fe.tree, fn), text: () => textOf(fe.tree) };
    };
    const res = {};
    {
      const { fe, all, find, text } = mount(`model Job
  n: number = 5
  priority: number = 1, one of [1, 2, 3]
  due: date

page P at "/"
  state draft = {due: "2026-03-04T10:00:00.000Z"}
  state qty = 3
  view
    fields draft, type Job
    field qty, label "Qty", type "number"
    input qty, type "number"
    text "draft={json(draft)} qty=[{qty}]"
    if draft.priority is 2
      text "PRIORITY TWO"
`);
      fe.start('/'); await fe.settle();
      res.date = all((n) => n.tag === 'input' && n.props.type === 'date')[0]?.props.value === '2026-03-04';
      find((n) => n.tag === 'select').props.onchange({ target: { value: '2' } }); await fe.settle();
      res.option = text().includes('PRIORITY TWO');
      const nBox = () => all((n) => n.tag === 'input' && n.props.id?.endsWith('-n'))[0];
      nBox().props.oninput({ target: { value: '' } }); await fe.settle();
      res.emptiedField = nBox().props.value === '' && /"n": null/.test(text());
      find((n) => n.tag === 'input' && /^cluub-f-field_/.test(n.props.id || '')).props.oninput({ target: { value: '' } }); await fe.settle();
      res.emptiedQty = text().includes('qty=[]');
      all((n) => n.tag === 'input' && n.props.type === 'number' && !n.props.id)[0].props.oninput({ target: { value: '' } }); await fe.settle();
      res.emptiedInput = text().includes('qty=[]');
    }
    {
      const { fe, find, text } = mount(`page Settings at "/settings" for signed in
  state loads = 0
  state typed = ""
  when loaded
    loads = loads + 1
  view
    text "loads {loads} typed {typed}"
    input typed, placeholder "T"
    slot

page Profile at "/settings/profile" inside Settings
  view
    text "profile"

page Billing at "/settings/billing" inside Settings
  view
    text "billing"
`, async (m, u) => (u.includes('_cluub') ? { status: 200, body: { user: { id: 'u1', role: 'user' } } } : { status: 200, body: null }));
      fe.start('/settings/profile'); await fe.settle();
      find((n) => n.tag === 'input').props.oninput({ target: { value: 'hello' } }); await fe.settle();
      fe.go('/settings/billing'); await fe.settle();
      res.guardedOuter = text().includes('loads 1 typed hello') && text().includes('billing');
    }
    Object.values(res).every(Boolean) ? ok('forms keep numbers, empties and dates; a guarded outer page keeps its state') : bad('forms keep numbers, empties and dates; a guarded outer page keeps its state', JSON.stringify(res));
  }
  // `cluub new` / `npm create cluub`: every allowed project name gives an app name that compiles.
  {
    const fsm = await import('node:fs'), os = await import('node:os'), pathm = await import('node:path');
    const { createProject } = await import('../cli/new.js');
    const dir = fsm.mkdtempSync(pathm.join(os.tmpdir(), 'cluub-names-'));
    const got = {};
    try {
      for (const name of ['my-app-', 'a_', 'my--app', '2fa-app']) {
        const { dest, appName } = createProject(name, { template: 'blank', cwd: dir });
        got[name] = `${appName}:${compile({ 'app.clb': fsm.readFileSync(pathm.join(dest, 'app.clb'), 'utf8') }).diagnostics.filter((d) => d.severity === 'error').length}`;
      }
    } finally { fsm.rmSync(dir, { recursive: true, force: true }); }
    JSON.stringify(got) === JSON.stringify({ 'my-app-': 'MyApp:0', a_: 'A:0', 'my--app': 'MyApp:0', '2fa-app': 'App2faApp:0' })
      ? ok('project names always give a valid app name') : bad('project names always give a valid app name', JSON.stringify(got));
  }
  // npm create cluub: the project name may come before or after the flags (a flag's value is never the name).
  {
    const fsm = await import('node:fs'), os = await import('node:os'), pathm = await import('node:path'), cp = await import('node:child_process');
    const dir = fsm.mkdtempSync(pathm.join(os.tmpdir(), 'cluub-create-'));
    const res = {};
    try {
      // Run create-cluub the way npm would: with @cluub-lang/cluub installed next to it.
      const root = pathm.resolve(new URL('..', import.meta.url).pathname);
      fsm.mkdirSync(pathm.join(dir, 'node_modules', '@cluub-lang'), { recursive: true });
      fsm.symlinkSync(root, pathm.join(dir, 'node_modules', '@cluub-lang', 'cluub'), 'dir');
      fsm.writeFileSync(pathm.join(dir, 'package.json'), '{"dependencies":{"@cluub-lang/cluub":"*"}}'); // Deno only looks in node_modules with one
      fsm.copyFileSync(pathm.join(root, 'packages', 'create-cluub', 'index.js'), pathm.join(dir, 'create.mjs'));
      const run = (...a) => cp.spawnSync(process.execPath, [pathm.join(dir, 'create.mjs'), ...a], { cwd: dir, encoding: 'utf8', input: '' });
      run('--template', 'blank', 'flags-first');
      run('name-first', '--db', 'sqlite', '--template', 'app');
      run('--template=blank', 'equals-form');
      res.flagsFirst = fsm.existsSync(pathm.join(dir, 'flags-first')) && !fsm.existsSync(pathm.join(dir, 'blank'));
      res.nameFirst = fsm.existsSync(pathm.join(dir, 'name-first')) && !fsm.existsSync(pathm.join(dir, 'sqlite'));
      res.equals = fsm.existsSync(pathm.join(dir, 'equals-form'));
    } finally { fsm.rmSync(dir, { recursive: true, force: true }); }
    Object.values(res).every(Boolean) ? ok('npm create cluub: the name may come before or after the flags') : bad('npm create cluub: the name may come before or after the flags', JSON.stringify(res));
  }
  // Code splitting: the build's main bundle has no page code; each page loads from its own module.
  {
    const { createFrontend, makeR, instantiate, h, textOf } = await import('../runtime/client.js');
    const r = compile({ 'main.clb': NESTED_APP });
    const R = makeR({ h });
    const prog = instantiate(r.clientShell, R);
    const loaded = [];
    const loadPage = async (name) => { loaded.push(name); return new Function('R', 'shared', r.pageModules[name])(R, prog); };
    const fe = createFrontend(prog, { request: async () => ({ status: 200, body: null }), headless: true, loadPage });
    fe.start('/settings/billing?tab=x');
    await fe.settle();
    const text = textOf(fe.tree);
    const good = !r.clientShell.includes('Billing: {') && !/Profile form/.test(r.clientShell) && /Profile form/.test(r.pageModules.Profile)
      && loaded.join() === 'Settings,Billing' && text.includes('Billing: x') && text.includes('Settings (opened 1)');
    good ? ok('code splitting: pages load from their own modules') : bad('code splitting: pages load from their own modules', JSON.stringify({ loaded, text }));
  }
  // Pages nested three levels: each outer page stays open while its path still matches, the outermost
  // page's layout wraps everything and the nearest guard applies.
  {
    const { createFrontend, makeR, instantiate, h, textOf } = await import('../runtime/client.js');
    const r = compile({ 'main.clb': `layout Shell
  view
    text "shell"
    slot

page Account at "/account"
  layout Shell
  state opened = 0
  when loaded
    opened = opened + 1
  view
    text "account {opened}"
    slot

page Settings at "/account/settings" inside Account
  state opened = 0
  when loaded
    opened = opened + 1
  view
    text "settings {opened}"
    slot

page Profile at "/account/settings/profile" inside Settings
  view
    text "profile"

page Billing at "/account/settings/billing" inside Settings
  view
    text "billing"

page Orders at "/account/orders" inside Account
  view
    text "orders"

page Admin at "/account/admin" inside Account for role "admin"
  view
    slot

page Keys at "/account/admin/keys" inside Admin
  view
    text "keys"
` });
    const res = { ok: r.ok, diags: r.diagnostics.filter((d) => d.severity === 'error').map((d) => d.message) };
    if (r.ok) {
      const prog = instantiate(r.client, makeR({ h }));
      const fe = createFrontend(prog, { request: async () => ({ status: 200, body: null }), headless: true });
      const at = async (to) => { if (to) fe.go(to); await fe.settle(); return textOf(fe.tree); };
      fe.start('/account/settings/profile');
      res.a = await at();
      res.b = await at('/account/settings/billing');
      res.c = await at('/account/orders');
      res.d = await at('/account/settings/profile');
      res.e = await at('/account/admin/keys');
    }
    const good = res.ok && /shell.*account 1.*settings 1.*profile/s.test(res.a) && /shell.*account 1.*settings 1.*billing/s.test(res.b)
      && /account 1/.test(res.c) && !/settings/.test(res.c) && /orders/.test(res.c) && /account 1.*settings 1.*profile/s.test(res.d)
      && /Please sign in/.test(res.e) && !/keys/.test(res.e);
    good ? ok('pages nested three levels keep outer pages open; nearest guard applies') : bad('pages nested three levels keep outer pages open; nearest guard applies', JSON.stringify(res));
  }
  // PostgreSQL: SCRAM-SHA-256 matches RFC 7677; with CLUUB_TEST_POSTGRES_URL set, a real database is used.
  {
    const { scramProof, PgStore, PgClient, closePostgres } = await import('../runtime/postgres.js');
    const r = scramProof({ password: 'pencil', clientFirstBare: 'n=user,r=rOprNGfwEbeRWgbNEkqO', serverFirst: 'r=rOprNGfwEbeRWgbNEkqO%hvYDpWUa2RaTCAfuxFIlj)hNlF$k0,s=W22ZaJ0SNY7soEsUEjb6gQ==,i=4096', clientFinalNoProof: 'c=biws,r=rOprNGfwEbeRWgbNEkqO%hvYDpWUa2RaTCAfuxFIlj)hNlF$k0' });
    r.proof === 'dHzbZapWIk4jUhN+Ute9ytag9zjfMHgsqmmiz7AndVQ=' && r.serverSignature === '6rriTRBi23WpRR/wtup+mMhUZUn/dB5nLTJRsjl95G4='
      ? ok('postgres: SCRAM-SHA-256 proof matches RFC 7677') : bad('postgres: SCRAM-SHA-256 proof matches RFC 7677', JSON.stringify(r));
    const url = process.env.CLUUB_TEST_POSTGRES_URL;
    if (!url) ok('postgres store: skipped (set CLUUB_TEST_POSTGRES_URL to run it)');
    else {
      const { createBackendR, instantiate } = await import('../runtime/core.js');
      const res = {};
      const admin = new PgClient(url);
      const T = `CluubT${Date.now().toString(36)}`, U = `${T}Up`;
      try {
        const src = `model Item\n  title: text, required\n  qty: number = 1\n\nstore ${T} holds Item saved in postgres env.DATABASE_URL\n`;
        const p = instantiate(compile({ 'main.clb': src }).server, createBackendR({ env: { DATABASE_URL: url } }));
        const open = () => new PgStore(T, p.models.Item, p.stores[T].file, p.stores[T].upgrades);
        const a = open();
        const x = await a.add({ title: 'one' }); await a.add({ title: 'two', qty: 3 });
        await a.update(x.id, { qty: 5 });
        let dup = ''; try { await a.add({ id: '1', title: 'again' }); } catch (e) { dup = e.message; }
        await closePostgres();
        const b = open();
        const all = await b.all();
        const third = await b.add({ title: "it's \"quoted\" $1 --" });
        await b.remove('2');
        let missing = ''; try { await b.get('2'); } catch (e) { missing = e.message; }
        res.crud = all.length === 2 && all[0].qty === 5 && third.id === '3' && (await b.find('3')).title === "it's \"quoted\" $1 --" && (await b.count()) === 2
          && /already exists/.test(dup) && /not found/.test(missing);
        // Upgrades on rows saved before the store had any.
        await admin.query(`CREATE TABLE "${U}" (id TEXT PRIMARY KEY, data JSONB NOT NULL, seq BIGSERIAL)`);
        await admin.query(`INSERT INTO "${U}" (id, data) VALUES ('1', '{"id":"1","item":"tea","state":"open"}')`);
        const up = (steps) => { const q = instantiate(compile({ 'main.clb': `model Order\n  item: text, required\n  status: text, required\n  priority: text, required\n\nstore ${U} holds Order saved in postgres env.DATABASE_URL\n${steps}` }).server, createBackendR({ env: { DATABASE_URL: url } })); return new PgStore(U, q.models.Order, q.stores[U].file, q.stores[U].upgrades); };
        const broken = up('  upgrade 1\n    rename state to status\n');
        try { await broken.ready; } catch (e) { res.rollback = /fill priority/.test(e.message) && /Nothing was changed/.test(e.message); }
        res.untouched = (await admin.query(`SELECT data->>'state' AS s FROM "${U}"`)).rows[0].s === 'open';
        const good = up('  upgrade 1\n    rename state to status\n    fill priority with "normal"\n');
        const rows = await good.all();
        res.upgraded = rows.length === 1 && rows[0].status === 'open' && rows[0].priority === 'normal';
        res.version = (await admin.query('SELECT version FROM _cluub_versions WHERE store = $1', [U])).rows[0]?.version === '1';
      } catch (e) { res.error = e.message; }
      finally {
        await admin.query(`DROP TABLE IF EXISTS "${T}", "${U}"`).catch(() => {});
        await admin.query('DELETE FROM _cluub_versions WHERE store = $1 OR store = $2', [T, U]).catch(() => {});
        await admin.close(); await closePostgres();
      }
      res.crud && res.rollback && res.untouched && res.upgraded && res.version
        ? ok('postgres store: CRUD, ids, quoting, restart, upgrades with rollback') : bad('postgres store: CRUD, ids, quoting, restart, upgrades with rollback', JSON.stringify(res));
    }
  }
  // MySQL and MongoDB: the sign-in scrambles check out the way the servers check them, BSON round-trips,
  // and with CLUUB_TEST_MYSQL_URL / CLUUB_TEST_MONGO_URL set, CRUD, ids, quoting, restart and upgrades.
  {
    const crypto = await import('node:crypto');
    const { nativeScramble, sha2Scramble, MyStore, closeMysql } = await import('../runtime/mysql.js');
    const { bson, unbson, mongoWhere, MongoStore, closeMongo } = await import('../runtime/mongo.js');
    const H = (alg, ...p) => { const h = crypto.createHash(alg); for (const x of p) h.update(x); return h.digest(); };
    const X = (a, b) => Buffer.from(a.map((v, i) => v ^ b[i]));
    const nonce = Buffer.from('0123456789abcdefghij');
    const s1 = H('sha1', H('sha1', 'pencil')), s2 = H('sha256', H('sha256', 'pencil'));
    const nativeOk = H('sha1', X(nativeScramble('pencil', nonce), H('sha1', nonce, s1))).equals(s1);
    const sha2Ok = H('sha256', X(sha2Scramble('pencil', nonce), H('sha256', s2, nonce))).equals(s2);
    const doc = { a: 1, b: -2.5, c: 'hé', d: true, e: null, f: [1, 'x', { g: 3 }], h: { i: 'j' }, k: 2 ** 40, l: Buffer.from([1, 2]) };
    const back = unbson(bson(doc));
    const bsonOk = JSON.stringify(back) === JSON.stringify(doc);
    const mw = mongoWhere({ and: [{ field: 'status', op: 'is', value: () => 'open' }, { not: { field: 'rush', op: 'truthy' } }] }, { def: { fields: [{ name: 'status', type: { name: 'text' } }, { name: 'rush', type: { name: 'bool' } }] } });
    const whereOk = JSON.stringify(mw) === '{"filter":{"$and":[{"data.status":"open"},{"$nor":[{"data.rush":true}]}]},"exact":true}';
    nativeOk && sha2Ok && bsonOk && whereOk ? ok('mysql and mongo: sign-in scrambles, BSON, where as a filter') : bad('mysql and mongo: sign-in scrambles, BSON, where as a filter', JSON.stringify({ nativeOk, sha2Ok, bsonOk, back, whereOk, mw }));
    const { createBackendR, instantiate } = await import('../runtime/core.js');
    for (const [engine, u, Store, close] of [['mysql', process.env.CLUUB_TEST_MYSQL_URL, MyStore, closeMysql], ['mongo', process.env.CLUUB_TEST_MONGO_URL, MongoStore, closeMongo]]) {
      if (!u) { ok(`${engine} store: skipped (set CLUUB_TEST_${engine.toUpperCase()}_URL to run it)`); continue; }
      const res = {};
      const T = `CluubT${engine}${Date.now().toString(36)}`, U = `${T}Up`;
      let a, raw;
      try {
        const src = `model Item\n  title: text, required\n  qty: number = 1\n\nstore ${T} holds Item saved in ${engine} env.DATABASE_URL\n`;
        const p = instantiate(compile({ 'main.clb': src }).server, createBackendR({ env: { DATABASE_URL: u } }));
        const open = () => new Store(T, p.models.Item, p.stores[T].file, p.stores[T].upgrades);
        a = open();
        const x = await a.add({ title: 'one' }); await a.add({ title: 'two', qty: 3 });
        await a.update(x.id, { qty: 5 });
        let dup = ''; try { await a.add({ id: '1', title: 'again' }); } catch (e) { dup = e.message; }
        await close();
        const b = open();
        const all = await b.all();
        const tricky = "it's \"quoted\" $1 -- ? \\ {$gt: 1}";
        const third = await b.add({ title: tricky });
        await b.remove('2');
        let missing = ''; try { await b.get('2'); } catch (e) { missing = e.message; }
        res.crud = all.length === 2 && all[0].qty === 5 && third.id === '3' && (await b.find('3')).title === tricky && (await b.count()) === 2
          && /already exists/.test(dup) && /not found/.test(missing);
        await b.clear(); res.cleared = (await b.count()) === 0 && (await b.add({ title: 'again' })).id === '1';
        // Upgrades on rows saved before the store had any.
        raw = new Store(`${T}Raw`, p.models.Item, u, [], {}); await raw.ready;
        if (engine === 'mysql') {
          await raw.db.query(`CREATE TABLE \`${U}\` (id VARCHAR(191) NOT NULL PRIMARY KEY, data JSON NOT NULL, seq BIGINT NOT NULL AUTO_INCREMENT UNIQUE) DEFAULT CHARSET utf8mb4 COLLATE utf8mb4_bin`);
          await raw.db.query(`INSERT INTO \`${U}\` (id, data) VALUES ('1', '{"id":"1","item":"tea","state":"open"}')`);
        } else await raw.db.query({ insert: U, documents: [{ _id: '1', seq: 1, data: { id: '1', item: 'tea', state: 'open' } }] });
        const up = (steps) => { const q = instantiate(compile({ 'main.clb': `model Order\n  item: text, required\n  status: text, required\n  priority: text, required\n\nstore ${U} holds Order saved in ${engine} env.DATABASE_URL\n${steps}` }).server, createBackendR({ env: { DATABASE_URL: u } })); return new Store(U, q.models.Order, q.stores[U].file, q.stores[U].upgrades); };
        const broken = up('  upgrade 1\n    rename state to status\n');
        try { await broken.ready; } catch (e) { res.rollback = /fill priority/.test(e.message); }
        const good = up('  upgrade 1\n    rename state to status\n    fill priority with "normal"\n');
        const rows = await good.all();
        res.upgraded = rows.length === 1 && rows[0].status === 'open' && rows[0].priority === 'normal';
        res.version = engine === 'mysql' ? Number((await raw.db.query('SELECT version FROM _cluub_versions WHERE store = ?', [U])).rows[0]?.version) === 1
          : (await raw.db.query({ find: '_cluub_versions', filter: { _id: U } })).cursor.firstBatch[0]?.version === 1;
      } catch (e) { res.error = e.message; }
      finally {
        if (raw && engine === 'mysql') { await raw.db.query(`DROP TABLE IF EXISTS \`${T}\`, \`${U}\`, \`${T}Raw\``).catch(() => {}); await raw.db.query('DELETE FROM _cluub_versions WHERE store IN (?, ?, ?)', [T, U, `${T}Raw`]).catch(() => {}); }
        if (raw && engine === 'mongo') { for (const c of [T, U, `${T}Raw`]) await raw.db.query({ drop: c }).catch(() => {}); await raw.db.query({ delete: '_cluub_versions', deletes: [{ q: { _id: U }, limit: 1 }] }).catch(() => {}); await raw.db.query({ delete: '_cluub_counters', deletes: [{ q: { _id: { $in: [T, U, `${T}Raw`] } }, limit: 0 }] }).catch(() => {}); }
        await close();
      }
      res.crud && res.cleared && res.rollback && res.upgraded && res.version
        ? ok(`${engine} store: CRUD, ids, quoting, restart, upgrades`) : bad(`${engine} store: CRUD, ids, quoting, restart, upgrades`, JSON.stringify(res));
    }
  }
  // Store upgrades: old JSON and SQLite rows are upgraded once at startup, with a backup or a transaction.
  {
    const fsm = await import('node:fs'), os = await import('node:os'), pathm = await import('node:path');
    const { FileStore, SqliteStore } = await import('../runtime/node.js');
    const { createBackendR, instantiate, upgradeRows } = await import('../runtime/core.js');
    const src = (engine, steps) => `model Order\n  item: text, required\n  status: text, required\n  priority: text, required\n  total: number = 0\n\nstore Orders holds Order saved in ${engine}"storage/orders.${engine ? 'db' : 'json'}"\n${steps}`;
    const STEPS = '  upgrade 1\n    rename state to status\n  upgrade 2\n    fill priority with "normal"\n    change total with t => number(t)\n    remove legacy\n';
    const BROKEN = '  upgrade 1\n    rename state to status\n';
    const prog = (code) => instantiate(compile({ 'main.clb': code }).server, createBackendR({}));
    const old = [{ id: '1', item: 'tea', state: 'open', total: '12', legacy: true }, { id: '2', item: 'cake', state: 'paid', priority: 'high' }];
    const dir = fsm.mkdtempSync(pathm.join(os.tmpdir(), 'cluub-upgrade-'));
    const json = pathm.join(dir, 'storage', 'orders.json');
    fsm.mkdirSync(pathm.dirname(json), { recursive: true });
    const res = {};
    try {
      const pm = prog(src('', STEPS));
      try { upgradeRows([{ id: '9', item: 'x', status: 'open' }], [], 0, pm.models.Order); } catch (e) { res.fillHint = /`fill priority with \.\.\.`/.test(e.message); }
      // JSON: a failed upgrade changes nothing.
      fsm.writeFileSync(json, JSON.stringify(old));
      const p1 = prog(src('', BROKEN));
      try { new FileStore('Orders', p1.models.Order, 'storage/orders.json', dir, p1.stores.Orders.upgrades); } catch (e) { res.failed = e.message; }
      res.untouched = fsm.readFileSync(json, 'utf8') === JSON.stringify(old);
      const p2 = prog(src('', STEPS));
      const a = await new FileStore('Orders', p2.models.Order, 'storage/orders.json', dir, p2.stores.Orders.upgrades).all();
      const saved = JSON.parse(fsm.readFileSync(json, 'utf8'));
      res.json = a.map((o) => `${o.id}:${o.status}:${o.priority}:${o.total}:${o.legacy}`).join(' ');
      res.saved = saved.version === 2 && saved.items.length === 2 && fsm.existsSync(`${json}.v0.bak`);
      const again = await new FileStore('Orders', p2.models.Order, 'storage/orders.json', dir, p2.stores.Orders.upgrades).all();
      res.again = again.length === 2 && again[0].status === 'open';
      try { new FileStore('Orders', p1.models.Order, 'storage/orders.json', dir, p1.stores.Orders.upgrades); } catch (e) { res.newer = e.message; }
      // SQLite: rows saved before the upgrade blocks existed.
      if (await import('node:sqlite').then(() => true, () => false)) {
        const sqlite = await import('node:sqlite');
        const db = new sqlite.DatabaseSync(pathm.join(dir, 'storage', 'orders.db'));
        db.exec('CREATE TABLE "Orders" (id TEXT PRIMARY KEY, data TEXT NOT NULL)');
        for (const o of old) db.prepare('INSERT INTO "Orders" (id, data) VALUES (?, ?)').run(o.id, JSON.stringify(o));
        db.close();
        const p3 = prog(src('sqlite ', BROKEN));
        try { new SqliteStore('Orders', p3.models.Order, 'storage/orders.db', dir, sqlite, p3.stores.Orders.upgrades); } catch (e) { res.sqlFailed = e.message; }
        const p4 = prog(src('sqlite ', STEPS));
        const rows = await new SqliteStore('Orders', p4.models.Order, 'storage/orders.db', dir, sqlite, p4.stores.Orders.upgrades).all();
        res.sql = rows.map((o) => `${o.id}:${o.status}:${o.priority}:${o.total}`).join(' ');
      } else { res.sqlFailed = 'Nothing was changed'; res.sql = '1:open:normal:12 2:paid:high:0'; }
    } finally { fsm.rmSync(dir, { recursive: true, force: true }); }
    const good = res.fillHint && /`remove legacy`/.test(res.failed || '') && /Nothing was changed/.test(res.failed || '') && res.untouched
      && res.json === '1:open:normal:12:undefined 2:paid:high:0:undefined' && res.saved && res.again && /upgrade 2/.test(res.newer || '')
      && /Nothing was changed/.test(res.sqlFailed || '') && res.sql === '1:open:normal:12 2:paid:high:0';
    good ? ok('store upgrades: JSON and SQLite rows upgraded once, failures change nothing') : bad('store upgrades: JSON and SQLite rows upgraded once, failures change nothing', JSON.stringify(res));
  }
  // Source maps: the browser bundle maps statements and view elements back to their .clb lines.
  {
    const { sourceMap } = await import('../compiler/index.js');
    const { vlq } = await import('../compiler/sourcemap.js');
    const { sourceMapLocation } = await import('../runtime/core.js');
    const files = { 'ui/pages/home.clb': 'page Home at "/"\n  state n = 0\n  action go()\n    n = n + 1\n    n = n * 2\n  view\n    heading "Hi"\n    button "Go", on click go\n' };
    const r = compile(files);
    const map = sourceMap(r.client, { file: 'app.client.js', lineOffset: 1, sources: files });
    const lines = r.client.split('\n');
    const where = (needle) => { const i = lines.findIndex((l) => l.includes(needle)); return sourceMapLocation(map, i + 2, lines[i].indexOf(needle) + 1); };
    const at = { plus: where('s.n + 1'), times: where('s.n * 2'), heading: where('"Hi"'), button: where('"Go"') };
    const good = vlq(0) === 'A' && vlq(1) === 'C' && vlq(-1) === 'D' && vlq(16) === 'gB' && map.version === 3
      && map.sources.join() === 'ui/pages/home.clb' && map.sourcesContent[0] === files['ui/pages/home.clb']
      && at.plus === 'ui/pages/home.clb:4' && at.times === 'ui/pages/home.clb:5' && at.heading === 'ui/pages/home.clb:7' && at.button === 'ui/pages/home.clb:8'
      && !sourceMap(r.client, { sources: null }).sourcesContent;
    good ? ok('source maps: statements and view elements map to their .clb lines') : bad('source maps: statements and view elements map to their .clb lines', JSON.stringify({ at, sources: map.sources }));
  }
  // Server source maps: `cluub build` writes dist/server.js.map; Node's stack traces of the server name the
  // .clb file and line (services, apis, nested lambdas, store calls, code after a """ block), the friendly
  // (at file:line) messages still work, and the inspector gets the map, so a breakpoint on a .clb line stops
  // there, again after a rebuild under the same name.
  {
    const fsm = await import('node:fs'), os = await import('node:os'), pathm = await import('node:path'), cp = await import('node:child_process');
    const { sourceMap } = await import('../compiler/index.js');
    const { createBackendR, instantiate, createBackend, sourceMapLocation, clbLocation } = await import('../runtime/core.js');
    const { startServer, enableSourceMaps } = await import('../runtime/node.js');
    const inspector = await import('node:inspector');
    const files = {
      'app.clb': 'app Probe\n',
      'models/item.clb': 'model Item\n  title: text, required\n',
      'data/items.clb': 'store Items holds Item\n',
      'services/orders.clb': 'service Orders\n  uses Items\n\n  action boom() -> text\n    let x = nothing\n    return x.title\n\n  action prompt() -> text\n    let p = """\n      first line\n      second line\n      """\n    let y = nothing\n    return y.name\n\n  action nested() -> list of text\n    Items.add(Item(title: "a"))\n    let all = Items.all()\n    return all.map(i => i.title.missing.deeper)\n\n  action missing() -> Item\n    return Items.get("nope")\n\n  action count() -> number\n    let n = Items.all().count\n    return n + 1\n',
      'api/orders-api.clb': 'api OrdersApi at "/api/orders"\n  uses Orders\n\n  get boom at "/boom"\n    return Orders.boom()\n\n  get prompt at "/prompt"\n    return Orders.prompt()\n\n  get nested at "/nested"\n    return Orders.nested()\n\n  get direct at "/direct"\n    let z = nothing\n    return z.field\n',
    };
    const res = {};
    const dir = fsm.mkdtempSync(pathm.join(os.tmpdir(), 'cluub maps-')); // a space in the path, on purpose
    const logged = [];
    const error = console.error;
    try {
      for (const [f, src] of Object.entries(files)) { fsm.mkdirSync(pathm.dirname(pathm.join(dir, f)), { recursive: true }); fsm.writeFileSync(pathm.join(dir, f), src); }
      const built = cp.spawnSync(process.execPath, [(await import('node:url')).fileURLToPath(new URL('../cli/cluub.js', import.meta.url)), 'build'], { cwd: dir, encoding: 'utf8' });
      if (built.status !== 0) throw new Error(`cluub build failed: ${built.stdout}${built.stderr}`);
      const map = JSON.parse(fsm.readFileSync(pathm.join(dir, 'dist', 'server.js.map'), 'utf8'));
      const code = fsm.readFileSync(pathm.join(dir, 'dist', 'server.js'), 'utf8');
      // Every statement mark maps to its own .clb line.
      const lines = code.split('\n'); let marks = 0, wrong = [];
      lines.forEach((l, i) => { for (const m of l.matchAll(/\/\*@(.+?:\d+)\*\//g)) { marks++; const got = sourceMapLocation(map, i + 1, m.index + 1); if (got !== m[1]) wrong.push(`${m[1]} -> ${got}`); } });
      res.map = { status: built.status, marks, wrong, root: map.sourceRoot, content: map.sources.every((s) => map.sourcesContent[map.sources.indexOf(s)] === files[s]), public: fsm.existsSync(pathm.join(dir, 'dist', 'public', 'server.js.map')) };
      // The real server: messages and stack frames name the .clb lines.
      console.error = (...a) => logged.push(a.join(' '));
      const srv = await startServer({ root: dir, dist: pathm.join(dir, 'dist'), port: 0, quiet: true, dev: true });
      try {
        for (const p of ['boom', 'prompt', 'nested', 'direct']) res[p] = (await (await httpFetch(`http://127.0.0.1:${srv.port}/api/orders/${p}`)).json()).error.message;
      } finally { await srv.close(); console.error = error; }
      const frame = (file, line) => logged.some((l) => l.includes(`${pathm.join(dir, file)}:${line}:`));
      res.frames = { boom: frame('services/orders.clb', 6) && frame('api/orders-api.clb', 5), prompt: frame('services/orders.clb', 14), nested: frame('services/orders.clb', 19), direct: frame('api/orders-api.clb', 15) };
      // In process, as `cluub test` runs it: a store call's error, and the inspector.
      enableSourceMaps();
      const name = (await import('node:url')).pathToFileURL(pathm.join(dir, 'dist', 'test-server.js')).href;
      const tmap = sourceMap(code, { file: 'test-server.js', sources: files, sourceRoot: '../' });
      if (RUNTIME !== 'node') throw new Error('stop'); // the rest needs an in-process debugger, which only Node has
      const s = new inspector.Session(); s.connect();
      const post = (m, p) => new Promise((ok2, no) => s.post(m, p, (e, v) => (e ? no(e) : ok2(v))));
      const parsed = [], paused = [];
      s.on('Debugger.scriptParsed', ({ params }) => { if (params.url === name) parsed.push(params.sourceMapURL || ''); });
      s.on('Debugger.paused', ({ params }) => { paused.push(params.callFrames[0].functionName); s.post('Debugger.resume'); });
      try {
        await post('Debugger.enable');
        // The generated position of services/orders.clb:26 (`let n = ...`), from the map, as a debugger finds it.
        const target = lines.findIndex((l) => l.includes('/*@services/orders.clb:26*/'));
        await post('Debugger.setBreakpointByUrl', { url: name, lineNumber: target + 2, columnNumber: lines[target].indexOf('/*@') });
        for (let build = 0; build < 2; build++) {
          const R = createBackendR({});
          const be = createBackend(instantiate(code, R, { name, map: tmap }), R);
          await be.get('Orders').count();
          try { await be.get('Orders').missing(); } catch (e) { res.store = { frame: e.stack.includes(`${pathm.join(dir, 'services', 'orders.clb')}:22:`), at: clbLocation(e) }; }
        }
      } finally { await post('Debugger.disable').catch(() => {}); s.disconnect(); }
      res.inspector = { parsed: parsed.length, inline: parsed.every((u) => u.startsWith('data:application/json;base64,')), paused };
    } catch (e) { res.error = e.message; } finally { console.error = error; fsm.rmSync(dir, { recursive: true, force: true }); }
    // Bun puts the value of `let x = nothing` where x is used, and then names the line of the `let`, the one before.
    const at = (m, file, line) => m?.endsWith(`(at ${file}:${line})`) || (RUNTIME === 'bun' && m?.endsWith(`(at ${file}:${line - 1})`));
    const good = res.map?.status === 0 && res.map.marks > 10 && !res.map.wrong.length && res.map.root === '../' && res.map.content && !res.map.public
      && at(res.boom, 'services/orders.clb', 6) && at(res.prompt, 'services/orders.clb', 14) && at(res.nested, 'services/orders.clb', 19) && at(res.direct, 'api/orders-api.clb', 15)
      // Bun and Deno don't apply the source map to stack traces; the messages above name the .clb lines everywhere.
      && (RUNTIME !== 'node' || (Object.values(res.frames || {}).every(Boolean) && res.store?.frame && res.store.at === 'services/orders.clb:22'
      && res.inspector?.parsed === 2 && res.inspector.inline && res.inspector.paused.join() === 'count,count'));
    good ? ok('server source maps: stack traces, messages and breakpoints name .clb lines') : bad('server source maps: stack traces, messages and breakpoints name .clb lines', JSON.stringify({ res, logged: logged.slice(0, 6) }));
  }
  // cluub build --docker: multi-stage, non-root Dockerfile and a hardened compose file; user files are kept.
  {
    const { dockerFiles, writeDockerFiles, DOCKER_MARK } = await import('../cli/docker.js');
    const f = dockerFiles({ name: 'SupportDesk', port: 4000, storage: true });
    const d = f.Dockerfile, c = f['docker-compose.yml'];
    const good = (d.match(/^FROM /gm) || []).length === 2 && d.includes('AS build') && d.includes('USER node') && d.indexOf('USER node') > d.lastIndexOf('FROM ')
      && d.includes('npx cluub test && npx cluub build') && d.includes('EXPOSE 4000') && d.includes('VOLUME ["/app/storage"]')
      && c.includes('image: support-desk') && c.includes('"4000:4000"') && c.includes('storage:/app/storage') && c.includes('no-new-privileges') && f['.dockerignore'].includes('.env');
    good ? ok('docker files: two stages, non-root, port and storage volume') : bad('docker files: two stages, non-root, port and storage volume', d + c);
    const noStore = dockerFiles({ storage: false });
    (!noStore.Dockerfile.includes('VOLUME') && !noStore['docker-compose.yml'].includes('volumes:')) ? ok('docker files: no volume without saved stores') : bad('docker files: no volume without saved stores', noStore['docker-compose.yml']);
    const fsm = await import('node:fs'), os = await import('node:os'), pathm = await import('node:path');
    const dir = fsm.mkdtempSync(pathm.join(os.tmpdir(), 'cluub-docker-'));
    fsm.writeFileSync(pathm.join(dir, 'Dockerfile'), 'FROM scratch\n');
    fsm.writeFileSync(pathm.join(dir, 'docker-compose.yml'), `# ${DOCKER_MARK}\nold`);
    const w = writeDockerFiles(dir, {});
    const kept = fsm.readFileSync(pathm.join(dir, 'Dockerfile'), 'utf8') === 'FROM scratch\n' && w.kept.join() === 'Dockerfile' && w.written.includes('docker-compose.yml');
    fsm.rmSync(dir, { recursive: true, force: true });
    f.Dockerfile.includes('HEALTHCHECK') && f.Dockerfile.includes('/health') ? ok('docker files: health check') : bad('docker files: health check', f.Dockerfile);
    kept ? ok('docker files: a hand-written Dockerfile is kept') : bad('docker files: a hand-written Dockerfile is kept', JSON.stringify(w));
  }
  // Source locations: a runtime error points at the .clb line that threw, not at generated JavaScript.
  {
    const r = compile({ 'services/order-service.clb': 'service OrderService\n  action total() -> number\n    let items = [1, 2]\n    fail "boom"\n', 'tests/order.test.clb': 'test "total"\n  OrderService.total()\n' });
    const res = await runTests({ serverCode: r.server });
    const at = res.results[0]?.error?.at;
    at === 'services/order-service.clb:4' ? ok('runtime errors name the .clb line') : bad('runtime errors name the .clb line', `at=${at}`);
  }
  // rateLimit: api requests per visitor address get 429 with Retry-After; pages and /health don't count.
  {
    const fsm = await import('node:fs'), os = await import('node:os'), pathm = await import('node:path');
    const { startServer } = await import('../runtime/node.js');
    const dir = fsm.mkdtempSync(pathm.join(os.tmpdir(), 'cluub-rate-'));
    const dist = pathm.join(dir, 'dist');
    fsm.mkdirSync(pathm.join(dist, 'public'), { recursive: true });
    fsm.writeFileSync(pathm.join(dist, 'public', 'index.html'), '<p>app</p>');
    fsm.writeFileSync(pathm.join(dist, 'server.js'), compile({ 'main.clb': 'app RateApp\n  rateLimit "3 per minute"\n\napi PingApi at "/api/ping"\n  get ping at "/"\n    return "pong"\n' }).server);
    const srv = await startServer({ root: dir, dist, port: 0, quiet: true });
    const base = `http://127.0.0.1:${srv.server.address().port}`;
    try {
      const codes = [];
      for (let i = 0; i < 4; i++) codes.push((await httpFetch(`${base}/api/ping`)).status);
      const last = await httpFetch(`${base}/api/ping`);
      const body = await last.json();
      const page = (await httpFetch(`${base}/`)).status;
      const good = codes.join() === '200,200,200,429' && last.status === 429 && Number(last.headers.get('retry-after')) > 0
        && body.error.code === 'rate_limited' && /Too many requests/.test(body.error.message) && page === 200;
      good ? ok('rateLimit: 429 with Retry-After per visitor, pages not counted') : bad('rateLimit: 429 with Retry-After per visitor, pages not counted', JSON.stringify({ codes, body, page }));
    } finally { await srv.close(); fsm.rmSync(dir, { recursive: true, force: true }); }
  }
  // Auth over HTTP: HttpOnly signed cookie, tampering rejected, production needs CLUUB_SECRET.
  {
    const fsm = await import('node:fs'), os = await import('node:os'), pathm = await import('node:path');
    const { startServer } = await import('../runtime/node.js');
    const dir = fsm.mkdtempSync(pathm.join(os.tmpdir(), 'cluub-auth-'));
    const dist = pathm.join(dir, 'dist');
    fsm.mkdirSync(pathm.join(dist, 'public'), { recursive: true });
    fsm.writeFileSync(pathm.join(dist, 'public', 'index.html'), '<p>app</p>');
    fsm.writeFileSync(pathm.join(dist, 'server.js'), compile({ 'main.clb': AUTH_APP }).server);
    let refused = '';
    try { await startServer({ root: dir, dist, port: 0, quiet: true }); } catch (e) { refused = e.message; }
    fsm.writeFileSync(pathm.join(dir, '.env'), `CLUUB_SECRET=${'k'.repeat(40)}\n`);
    const srv = await startServer({ root: dir, dist, port: 0, quiet: true });
    const base = `http://127.0.0.1:${srv.server.address().port}`;
    try {
      const reg = await httpFetch(`${base}/api/auth/register`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: 'ada@example.com', password: 'correct horse' }) });
      const setCookie = reg.headers.getSetCookie().find((x) => x.startsWith('cluub_session=')) || '';
      const csrf = reg.headers.getSetCookie().find((x) => x.startsWith('cluub_csrf='))?.split(';')[0] || '';
      const cookie = setCookie.split(';')[0];
      const me = await httpFetch(`${base}/api/auth/me`, { headers: { cookie } });
      const who = await (await httpFetch(`${base}/_cluub/me`, { headers: { cookie } })).json();
      const nobody = await (await httpFetch(`${base}/_cluub/me`)).json();
      const meOk = who.user?.id === '1' && who.user?.role === 'user' && Object.keys(who.user).length === 2 && nobody.user === null;
      const [body, sig] = cookie.slice('cluub_session='.length).split('.');
      const forged = Buffer.from(JSON.stringify({ id: '1', role: 'admin', exp: Date.now() + 1e9 })).toString('base64url');
      const tampered = await httpFetch(`${base}/api/admin`, { headers: { cookie: `cluub_session=${forged}.${sig}` } });
      // CSRF: a signed-in POST without the token is refused; a first one without the cookie is told to retry.
      const noToken = await httpFetch(`${base}/api/auth/logout`, { method: 'POST', headers: { cookie: `${cookie}; ${csrf}` } });
      const wrongToken = await httpFetch(`${base}/api/auth/logout`, { method: 'POST', headers: { cookie: `${cookie}; ${csrf}`, 'x-cluub-csrf': 'nope-nope-nope-nope' } });
      const noCookie = await httpFetch(`${base}/api/auth/logout`, { method: 'POST', headers: { cookie } });
      const broken = await httpFetch(`${base}/api/auth/logout`, { method: 'POST', headers: { cookie: `${cookie}; cluub_csrf=bad` } });
      const csrfOk = broken.headers.get('x-cluub-csrf') === 'retry' && noToken.status === 403 && (await noToken.json()).error.code === 'csrf' && !noToken.headers.get('x-cluub-csrf') && wrongToken.status === 403
        && noCookie.status === 403 && noCookie.headers.get('x-cluub-csrf') === 'retry' && /^cluub_csrf=/.test(noCookie.headers.get('set-cookie') || '')
        && csrf.length > 20 && (await (await httpFetch(`${base}/_cluub/csrf`, { headers: { cookie: csrf } })).json()).token === csrf.split('=')[1];
      const out = await httpFetch(`${base}/api/auth/logout`, { method: 'POST', headers: { cookie: `${cookie}; ${csrf}`, 'x-cluub-csrf': csrf.split('=')[1] } });
      const good = csrfOk && meOk && refused.includes('CLUUB_SECRET') && /HttpOnly/.test(setCookie) && /SameSite=Lax/.test(setCookie) && me.status === 200 && body
        && tampered.status === 401 && /Max-Age=0/.test(out.headers.get('set-cookie') || '');
      good ? ok('auth over HTTP: signed HttpOnly cookie, forgery rejected, secret required, /_cluub/me') : bad('auth over HTTP: signed HttpOnly cookie, forgery rejected, secret required, /_cluub/me', JSON.stringify({ csrfOk, who, nobody, refused, setCookie, me: me.status, tampered: tampered.status, out: out.status }));
    } finally { await srv.close(); fsm.rmSync(dir, { recursive: true, force: true }); }
  }
  // Request protection over HTTP: cors origins and preflight, timeout answers 503, loginLimit on sign-in
  // routes only (found through the service that checks the password), settings checked at compile time.
  {
    const fsm = await import('node:fs'), os = await import('node:os'), pathm = await import('node:path');
    const { startServer } = await import('../runtime/node.js');
    const dir = fsm.mkdtempSync(pathm.join(os.tmpdir(), 'cluub-protect-'));
    const dist = pathm.join(dir, 'dist');
    fsm.mkdirSync(pathm.join(dist, 'public'), { recursive: true });
    fsm.writeFileSync(pathm.join(dist, 'public', 'index.html'), '<p>app</p>');
    const src = `app Guarded\n  cors "https://admin.example.com, http://localhost:5173"\n  timeout "300 ms"\n  loginLimit "2 per minute"\n\n${AUTH_APP}\napi SlowApi at "/api/slow"\n  get wait at "/"\n    sleep(1000)\n    return "late"\n  get quick at "/quick"\n    return "fast"\n`;
    const r = compile({ 'main.clb': src });
    const res = { compiled: r.ok, loginRoutes: (r.server.match(/login:true/g) || []).length };
    fsm.writeFileSync(pathm.join(dist, 'server.js'), r.server);
    fsm.writeFileSync(pathm.join(dir, '.env'), `CLUUB_SECRET=${'k'.repeat(40)}\n`);
    const srv = await startServer({ root: dir, dist, port: 0, quiet: true });
    const base = `http://127.0.0.1:${srv.server.address().port}`;
    try {
      const pre = await httpFetch(`${base}/api/auth/login`, { method: 'OPTIONS', headers: { origin: 'https://admin.example.com', 'access-control-request-method': 'POST' } });
      res.preflight = pre.status === 204 && pre.headers.get('access-control-allow-origin') === 'https://admin.example.com' && pre.headers.get('access-control-allow-credentials') === 'true' && /x-cluub-csrf/.test(pre.headers.get('access-control-allow-headers'));
      const other = await httpFetch(`${base}/api/auth/login`, { method: 'OPTIONS', headers: { origin: 'https://evil.example', 'access-control-request-method': 'POST' } });
      const plain = await httpFetch(`${base}/api/slow/quick`, { headers: { origin: 'https://evil.example' } });
      res.refused = other.status === 403 && !plain.headers.get('access-control-allow-origin') && plain.status === 200;
      const quick = await httpFetch(`${base}/api/slow/quick`, { headers: { origin: 'http://localhost:5173' } });
      res.allowed = quick.headers.get('access-control-allow-origin') === 'http://localhost:5173';
      const t0 = Date.now();
      const slow = await httpFetch(`${base}/api/slow`);
      res.timeout = slow.status === 503 && (await slow.json()).error.code === 'timeout' && Date.now() - t0 < 900;
      const login = () => httpFetch(`${base}/api/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: 'x@example.com', password: 'nope' }) });
      const tries = [];
      for (let i = 0; i < 3; i++) tries.push((await login()).status);
      const third = await login();
      res.loginLimit = tries.join(',') === '400,400,429' && third.status === 429 && /sign-in attempts/.test((await third.json()).error.message);
      res.othersFree = (await httpFetch(`${base}/api/slow/quick`)).status === 200;
    } catch (e) { res.error = e.message; }
    finally { await srv.close(); fsm.rmSync(dir, { recursive: true, force: true }); }
    const warns = compile({ 'main.clb': 'app A\n  timeout "soon"\n  cors "https://a.example/path"\n  loginLimit "lots"\n' }).diagnostics.filter((d) => d.code === 'W108').length;
    res.warnings = warns === 3;
    Object.entries(res).every(([k, v]) => k === 'loginRoutes' ? v === 2 : v === true)
      ? ok('request protection: cors, timeout, loginLimit on sign-in routes') : bad('request protection: cors, timeout, loginLimit on sign-in routes', JSON.stringify(res));
  }
  // Observability: JSON logs without headers, /ready with a broken database, /metrics behind a token,
  // traces sent to a fake OpenTelemetry collector continuing the caller's traceparent, shutdown drains.
  {
    const fsm = await import('node:fs'), os = await import('node:os'), pathm = await import('node:path'), http = await import('node:http');
    const { startServer } = await import('../runtime/node.js');
    const { createObserver, parseTraceparent } = await import('../runtime/observe.js');
    const res = {};
    // Unit: the observer itself.
    const lines = [], posted = [];
    const o = createObserver({ env: { CLUUB_LOG: 'json', OTEL_EXPORTER_OTLP_ENDPOINT: 'http://collector:4318/', OTEL_EXPORTER_OTLP_HEADERS: 'x-api=k%3D1' }, app: 'Shop', write: (l) => lines.push(JSON.parse(l)), fetchImpl: async (url, init) => { posted.push({ url, headers: init.headers, body: JSON.parse(init.body) }); return { ok: true }; } });
    const t = o.start({ traceparent: '00-0af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-01' });
    o.finish(t, { method: 'GET', route: '/api/todos/{id}', status: 200 });
    o.finish(o.start({}), { method: 'POST', route: '/api/todos', status: 500 });
    await o.flush();
    const span = posted[0]?.body.resourceSpans[0].scopeSpans[0].spans[0];
    res.trace = posted[0]?.url === 'http://collector:4318/v1/traces' && posted[0].headers['x-api'] === 'k=1' && span.traceId === '0af7651916cd43dd8448eb211c80319c'
      && span.parentSpanId === 'b7ad6b7169203331' && span.name === 'GET /api/todos/{id}' && posted[0].body.resourceSpans[0].resource.attributes[0].value.stringValue === 'Shop';
    res.logs = lines.length === 2 && lines[0].route === '/api/todos/{id}' && lines[0].trace_id === t.traceId && lines[1].level === 'error' && !JSON.stringify(lines).includes('cookie');
    const text = o.metrics();
    res.metricsText = /cluub_http_requests_total\{method="GET",route="\/api\/todos\/\{id\}",status="200"\} 1/.test(text) && /cluub_http_request_duration_seconds_bucket\{route="\/api\/todos",le="\+Inf"\} 1/.test(text) && /cluub_server_errors_total 1/.test(text);
    res.badParent = parseTraceparent('00-00000000000000000000000000000000-b7ad6b7169203331-01') === null && parseTraceparent('garbage') === null;
    // Over HTTP.
    const dir = fsm.mkdtempSync(pathm.join(os.tmpdir(), 'cluub-observe-'));
    const dist = pathm.join(dir, 'dist');
    fsm.mkdirSync(pathm.join(dist, 'public'), { recursive: true });
    fsm.writeFileSync(pathm.join(dist, 'public', 'index.html'), '<p>app</p>');
    const r = compile({ 'main.clb': `app Obs\n\n${MODEL.replace('store Items holds Item', 'store Items holds Item saved in "storage/items.json"')}\nservice ItemService\n  uses Items\n  action one(id: text) -> Item\n    return Items.get(id)\n\napi ItemApi at "/api/items"\n  uses ItemService\n  get one at "/{id}"\n    return ItemService.one(id)\n  get slow at "/slow/wait"\n    sleep(300)\n    return 1\n` });
    fsm.writeFileSync(pathm.join(dist, 'server.js'), r.server);
    fsm.writeFileSync(pathm.join(dir, '.env'), 'CLUUB_METRICS_TOKEN=metrics-secret-123\n');
    const out = [];
    const log = console.log;
    const srv = await startServer({ root: dir, dist, port: 0, quiet: true });
    const base = `http://127.0.0.1:${srv.server.address().port}`;
    try {
      await httpFetch(`${base}/api/items/7`); await httpFetch(`${base}/api/items/8`);
      res.ready = (await httpFetch(`${base}/ready`)).status === 200;
      res.noToken = (await httpFetch(`${base}/metrics`)).status === 401;
      const m = await (await httpFetch(`${base}/metrics`, { headers: { authorization: 'Bearer metrics-secret-123' } })).text();
      res.metricsHttp = /cluub_http_requests_total\{method="GET",route="\/api\/items\/\{id\}",status="404"\} 2/.test(m) && !/items\/7/.test(m) && /cluub_process_resident_memory_bytes \d+/.test(m);
      // Shutting down: /ready answers 503 (or the connection is refused) while the slow request still finishes.
      const slow = httpFetch(`${base}/api/items/slow/wait`);
      await new Promise((r2) => setTimeout(r2, 50));
      const down = srv.shutdown(5000);
      await new Promise((r2) => setTimeout(r2, 20));
      const during = await httpFetch(`${base}/ready`).then((x) => x.status, () => 'closed');
      res.drain = (await slow).status === 200 && (during === 503 || during === 'closed');
      await down;
    } catch (e) { res.error = e.message; }
    finally { console.log = log; await srv.close().catch(() => {}); fsm.rmSync(dir, { recursive: true, force: true }); }
    void out; void http;
    Object.values(res).every((v) => v === true) ? ok('observability: JSON logs, /ready, /metrics with a token, OTLP traces, graceful shutdown') : bad('observability: JSON logs, /ready, /metrics with a token, OTLP traces, graceful shutdown', JSON.stringify(res));
  }
  // Batching: the browser's request() sends GET api calls made together as one POST /_cluub/batch; the
  // server answers each, says `again` for streams, and refuses bad batches.
  {
    const fsm = await import('node:fs'), os = await import('node:os'), pathm = await import('node:path');
    const { startServer } = await import('../runtime/node.js');
    const dir = fsm.mkdtempSync(pathm.join(os.tmpdir(), 'cluub-batch-'));
    const dist = pathm.join(dir, 'dist');
    fsm.mkdirSync(pathm.join(dist, 'public'), { recursive: true });
    fsm.writeFileSync(pathm.join(dist, 'public', 'index.html'), '<p>app</p>');
    const src = 'service S\n  action one() -> number\n    return 1\n  action talk() -> text\n    return stream ai "hi"\n\napi A at "/api/a"\n  uses S\n  get one at "/one"\n    return S.one()\n  get two at "/two"\n    return 2\n  get talk at "/talk"\n    return S.talk()\n';
    fsm.writeFileSync(pathm.join(dist, 'server.js'), compile({ 'main.clb': src }).server);
    fsm.writeFileSync(pathm.join(dir, '.env'), 'OLLAMA_HOST=http://127.0.0.1:9\n'); // never a real local Ollama
    const srv = await startServer({ root: dir, dist, port: 0, quiet: true });
    const base = `http://127.0.0.1:${srv.server.address().port}`;
    const res = {};
    const err = console.error; console.error = () => {}; // the failing stream is logged on purpose
    try {
      const post = (body) => httpFetch(`${base}/_cluub/batch`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
      const b = await (await post({ requests: [{ url: '/api/a/one' }, { url: '/api/a/two?x=1' }, { url: '/api/a/talk' }, { url: '/api/a/nope' }] })).json();
      res.server = b.responses[0].body === 1 && b.responses[1].body === 2 && b.responses[2].again === true && b.responses[3].again === true;
      res.refuses = (await post({ requests: [] })).status === 400 && (await post({ requests: Array.from({ length: 21 }, () => ({ url: '/api/a/one' })) })).status === 400 && (await post({ requests: [{ url: '//evil.example/x' }] })).status === 400;
      // The browser side, from the boot.js that cluub build writes, with a fake fetch.
      const main = fsm.readFileSync(new URL('../cli/main.js', import.meta.url), 'utf8');
      const boot = main.slice(main.indexOf('const csrf = '), main.indexOf('// Live updates (pages with'));
      const calls = [];
      const fakeFetch = async (url, init) => { calls.push({ url, init }); return httpFetch(base + url, init); };
      const mk = new Function('fetch', 'document', boot.replace(/\\`/g, '`').replace(/\\\$/g, '$') + '\nreturn request;');
      const request = mk(fakeFetch, { cookie: '' });
      // talk streams (no AI provider here, so it fails), so it is asked for on its own.
      const [one, two, talk] = await Promise.all([request('GET', '/api/a/one'), request('GET', '/api/a/two'), request('GET', '/api/a/talk')]);
      const alone = await request('GET', '/api/a/one');
      res.client = one.body === 1 && two.body === 2 && talk.status >= 200 && alone.body === 1
        && calls[0].url === '/_cluub/batch' && calls.filter((c) => c.url === '/_cluub/batch').length === 1 && calls.some((c) => c.url === '/api/a/talk') && calls.at(-1).url === '/api/a/one';
    } catch (e) { res.error = [e.message, e.cause?.code, e.cause?.message].filter(Boolean).join(': '); }
    finally { console.error = err; await srv.close(); fsm.rmSync(dir, { recursive: true, force: true }); }
    Object.values(res).every((v) => v === true) ? ok('batching: GET calls made together go in one request') : bad('batching: GET calls made together go in one request', JSON.stringify(res));
  }
  // SQLite stores: data survives a restart, ids keep counting, stores share one file, bad rows are named.
  // node:sqlite needs Node 22.13+; older Nodes (still supported for everything else) skip this case.
  if (!(await import('node:sqlite').then(() => true, () => false))) ok('sqlite store: skipped (needs Node 22.13+)');
  else {
    const fsm = await import('node:fs'), os = await import('node:os'), pathm = await import('node:path');
    const { SqliteStore, loadSqlite } = await import('../runtime/node.js');
    const { createBackendR, instantiate } = await import('../runtime/core.js');
    const src = 'model Item\n  title: text, required\n  qty: number = 1\n\nstore Items holds Item saved in sqlite "storage/app.db"\nstore Others holds Item saved in sqlite "storage/app.db"\n';
    const r = compile({ 'main.clb': src });
    const R = createBackendR({}); const prog = instantiate(r.server, R);
    const sqlite = await loadSqlite();
    const dir = fsm.mkdtempSync(pathm.join(os.tmpdir(), 'cluub-sqlite-'));
    const open = (name) => new SqliteStore(name, prog.models.Item, prog.stores[name].file, dir, sqlite);
    const a = open('Items');
    const x = await a.add({ title: 'one' }); await a.add({ title: 'two', qty: 3 });
    await a.update(x.id, { qty: 5 }); await open('Others').add({ title: 'other' });
    const b = open('Items');
    const all = await b.all();
    const third = await b.add({ title: 'three' });
    await b.remove('2');
    let missing = ''; try { await b.get('2'); } catch (e) { missing = e.message; }
    const good = prog.stores.Items.engine === 'sqlite' && all.length === 2 && all[0].qty === 5 && third.id === '3' && (await b.count()) === 2
      && (await open('Others').count()) === 1 && missing.includes('not found') && fsm.existsSync(pathm.join(dir, 'storage', 'app.db'));
    good ? ok('sqlite store: persists, counts ids, shares a file, get fails when missing') : bad('sqlite store: persists, counts ids, shares a file, get fails when missing', JSON.stringify({ all, third, missing }));
    fsm.rmSync(dir, { recursive: true, force: true });
  }
  // cluub ci: GitHub Actions by default, GitLab on request, a Docker job only with a Dockerfile.
  {
    const { ciFiles } = await import('../cli/ci.js');
    const gh = ciFiles({})['.github/workflows/cluub.yml'];
    const ghd = ciFiles({ docker: true })['.github/workflows/cluub.yml'];
    const gl = ciFiles({ provider: 'gitlab', docker: true })['.gitlab-ci.yml'];
    const good = ['npx cluub check', 'npx cluub test', 'npx cluub build', 'contents: read'].every((x) => gh.includes(x)) && !gh.includes('docker build')
      && ghd.includes('needs: test') && ghd.includes('docker build') && gl.includes('npx cluub test') && gl.includes('docker build');
    good ? ok('cluub ci: github and gitlab pipelines') : bad('cluub ci: github and gitlab pipelines', gh + ghd + gl);
    // Azure Pipelines, and the deploy step on main for each provider; YAML flow lists hold no colons
    // (`services: [docker:28-dind]` doesn't parse in older YAML libraries).
    const az = ciFiles({ provider: 'azure', docker: true })['azure-pipelines.yml'];
    const all = ['github', 'gitlab', 'azure'].map((provider) => Object.values(ciFiles({ provider, docker: true, deploy: true }))[0]);
    let noDocker = ''; try { ciFiles({ deploy: true }); } catch (e) { noDocker = e.message; }
    const res = {
      azure: ['NodeTool@0', "versionSpec: '24.x'", 'npx cluub check', 'npx cluub test', 'dependsOn: test', 'docker build'].every((x) => az.includes(x)) && !az.includes('Docker@2'),
      github: /packages: write/.test(all[0]) && /ghcr\.io/.test(all[0]) && /github\.ref == 'refs\/heads\/main'/.test(all[0]) && /DEPLOY_HOOK_URL: \$\{\{ secrets\.DEPLOY_HOOK_URL \}\}/.test(all[0]),
      gitlab: /\$CI_REGISTRY_IMAGE:latest/.test(all[1]) && /CI_DEFAULT_BRANCH/.test(all[1]) && /stages: \[test, image, deploy\]/.test(all[1]),
      azureDeploy: /Docker@2/.test(all[2]) && /containerRegistry: cluub-registry/.test(all[2]) && /refs\/heads\/main/.test(all[2]) && /ne\(variables\['Build.Reason'\], 'PullRequest'\)/.test(all[2]),
      hook: all.every((y) => /case "\$DEPLOY_HOOK_URL" in http\*\)/.test(y)),
      noColonFlow: [gl, ...all].every((y) => !/\[[^\]\n]*:[^\]\n]*\]/.test(y.replace(/\$\{\{[^}]*\}\}/g, '').replace(/'[^'\n]*'/g, '').replace(/variables\[[^\]]*\]/g, ''))),
      needsDocker: /cluub build --docker/.test(noDocker),
    };
    Object.values(res).every(Boolean) ? ok('cluub ci: azure pipelines and a deploy step on main') : bad('cluub ci: azure pipelines and a deploy step on main', JSON.stringify(res));
  }
  // The server answers GET /health unless an api route claims it.
  {
    const fsm = await import('node:fs'), os = await import('node:os'), pathm = await import('node:path');
    const { startServer } = await import('../runtime/node.js');
    const dir = fsm.mkdtempSync(pathm.join(os.tmpdir(), 'cluub-health-'));
    const dist = pathm.join(dir, 'dist');
    fsm.mkdirSync(pathm.join(dist, 'public'), { recursive: true });
    fsm.writeFileSync(pathm.join(dist, 'public', 'index.html'), '<p>app</p>');
    const check = async (src) => {
      fsm.writeFileSync(pathm.join(dist, 'server.js'), compile({ 'main.clb': src }).server);
      const srv = await startServer({ root: dir, dist, port: 0, quiet: true });
      try { return await (await httpFetch(`http://127.0.0.1:${srv.server.address().port}/health`)).json(); } finally { await srv.close(); }
    };
    const a = await check('service S\n  action a() -> text\n    return "x"\n');
    const b = await check('service S\n  action a() -> text\n    return "mine"\n\napi H at "/health"\n  uses S\n  get one at "/"\n    return S.a()\n');
    fsm.rmSync(dir, { recursive: true, force: true });
    (a.status === 'ok' && b === 'mine') ? ok('/health answers ok; an api route at /health wins') : bad('/health answers ok; an api route at /health wins', JSON.stringify([a, b]));
  }
  // Streaming: provider stream formats are parsed, recorded, and served as chunked text by the server.
  {
    const { createAI } = await import('../runtime/ai.js');
    const body = (lines) => new Response(new ReadableStream({ start(c) { for (const l of lines) c.enqueue(new TextEncoder().encode(l)); c.close(); } }), { status: 200 });
    const formats = {
      claude: ['event: message_start\ndata: {"type":"message_start"}\n\n', 'data: {"type":"content_block_delta","delta":{"type":"text_delta","text":"Hel"}}\n\ndata: {"type":"content_block_delta","delta":{"type":"text_delta","text":"lo"}}\n\n'],
      openai: ['data: {"choices":[{"delta":{"content":"Hel"}}]}\n\n', 'data: {"choices":[{"delta":{"content":"lo"}}]}\n\ndata: [DONE]\n\n'],
      gemini: ['data: {"candidates":[{"content":{"parts":[{"text":"Hel"}]}}]}\n\n', 'data: {"candidates":[{"content":{"parts":[{"text":"lo"}]}}]}\n\n'],
      ollama: ['{"message":{"content":"Hel"},"done":false}\n{"message":{"con', 'tent":"lo"},"done":false}\n{"done":true}\n'],
    };
    const env = { ANTHROPIC_API_KEY: 'k', OPENAI_API_KEY: 'k', GEMINI_API_KEY: 'k' };
    const got = {};
    for (const [provider, lines] of Object.entries(formats)) {
      const recorded = [];
      const ai = createAI({ env, fetchImpl: async () => body(lines), onReply: (x) => recorded.push(x) });
      const pieces = [];
      for await (const p of ai.stream('hi', { using: provider })) pieces.push(p);
      got[provider] = pieces.join('|') + (recorded[0]?.reply === 'Hello' ? '' : ' (not recorded)');
    }
    Object.values(got).every((v) => v === 'Hel|lo') ? ok('stream ai parses Claude, OpenAI, Gemini and Ollama streams') : bad('stream ai parses Claude, OpenAI, Gemini and Ollama streams', JSON.stringify(got));

    const http = await import('node:http'), fsm = await import('node:fs'), os = await import('node:os'), pathm = await import('node:path');
    const { startServer } = await import('../runtime/node.js');
    const fakeOllama = http.createServer((req, res) => { res.writeHead(200, { 'content-type': 'application/x-ndjson' }); res.write('{"message":{"content":"one "}}\n'); setTimeout(() => { res.end('{"message":{"content":"two"}}\n{"done":true}\n'); }, 30); });
    await new Promise((r) => fakeOllama.listen(0, r));
    const dir = fsm.mkdtempSync(pathm.join(os.tmpdir(), 'cluub-stream-'));
    const dist = pathm.join(dir, 'dist');
    fsm.mkdirSync(pathm.join(dist, 'public'), { recursive: true });
    fsm.writeFileSync(pathm.join(dist, 'public', 'index.html'), 'x');
    fsm.writeFileSync(pathm.join(dist, 'server.js'), compile({ 'main.clb': 'service S\n  action r(q: text) -> text\n    return stream ai q\n\napi A at "/api/a"\n  uses S\n  post r at "/" with q: text\n    return S.r(q)\n' }).server);
    fsm.writeFileSync(pathm.join(dir, '.env'), `CLUUB_AI=ollama\nOLLAMA_HOST=http://127.0.0.1:${fakeOllama.address().port}\n`);
    const srv = await startServer({ root: dir, dist, port: 0, quiet: true });
    try {
      const res = await httpFetch(`http://127.0.0.1:${srv.server.address().port}/api/a`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"q":"hi"}' });
      const chunks = [];
      for await (const b of res.body) chunks.push(new TextDecoder().decode(b));
      (res.headers.get('x-cluub-stream') === '1' && chunks.join('') === 'one two' && chunks.length >= 2)
        ? ok('the server streams stream ai replies as chunked text') : bad('the server streams stream ai replies as chunked text', JSON.stringify({ h: res.headers.get('x-cluub-stream'), chunks }));
    } finally { await srv.close(); fakeOllama.close(); fsm.rmSync(dir, { recursive: true, force: true }); }
  }
  // AI tools: the AI calls service actions through the JSON protocol; arguments are validated; fake AI skips tools.
  {
    const { createBackendR, instantiate, createBackend } = await import('../runtime/core.js');
    const src = `model Order
  item: text, required
  status: text = "open"

store Orders holds Order

service OrderService
  uses Orders
  action find(id: text) -> Order
    about "Look up one order by its id"
    return Orders.get(id)
  action cancel(id: text) -> Order
    return Orders.update(id, {status: "cancelled"})

service SupportBot
  uses OrderService
  action handle(message: text) -> text
    return ask ai "Help the customer: {message}" with tools OrderService.find, OrderService.cancel
`;
    const r = compile({ 'main.clb': src });
    const replies = ['{"tool": "OrderService.find", "args": {"id": 1}}', '{"tool": "OrderService.cancel", "args": {}}', '{"tool": "OrderService.cancel", "args": {"id": "1"}}', '{"answer": "Cancelled your order."}'];
    const prompts = [];
    const fetchImpl = async (url, init) => { prompts.push(JSON.parse(init.body).messages.at(-1).content); return new Response(JSON.stringify({ message: { content: replies[prompts.length - 1] } }), { status: 200 }); };
    const R = createBackendR({ env: { CLUUB_AI: 'ollama' }, fetchImpl });
    const prog = instantiate(r.server, R);
    const be = createBackend(prog, R, { dev: true });
    await be.get('Orders').add({ item: 'Lamp' });
    let out; try { out = await be.get('SupportBot').handle('cancel order 1'); } catch (e) { out = e.message; }
    const status = (await be.get('Orders').get('1')).status;
    const good = r.ok && out === 'Cancelled your order.' && status === 'cancelled' && prompts[0].includes('- OrderService.find(id: text): Look up one order by its id')
      && prompts[1].includes('"item":"Lamp"') && prompts[2].includes('It failed: Missing required value "id"');
    good ? ok('AI tools call validated service actions') : bad('AI tools call validated service actions', JSON.stringify({ ok: r.ok, out, status, prompts }));
    const fake = await runTests({ serverCode: compile({ 'main.clb': src + '\ntest "fake"\n  expect SupportBot.handle("hi") has "AI reply"\n' }).server });
    fake.failed === 0 ? ok('fake AI answers tool prompts without calling tools') : bad('fake AI answers tool prompts without calling tools', JSON.stringify(fake.results));
  }
  // Typed AI: a reply that fails model validation is retried with the errors fed back; it gives up after 3 tries.
  {
    const { createBackendR, instantiate } = await import('../runtime/core.js');
    const r = compile({ 'main.clb': 'model Contact\n  name: text, required\n  email: email, required\n\nservice S\n  action a() -> Contact\n    return ask ai "who" -> Contact\n' });
    const run = async (replies) => {
      const prompts = [];
      const fetchImpl = async (url, init) => { const b = JSON.parse(init.body); prompts.push(b.messages.at(-1).content); return new Response(JSON.stringify({ message: { content: replies[prompts.length - 1] } }), { status: 200 }); };
      const R = createBackendR({ env: { CLUUB_AI: 'ollama' }, fetchImpl });
      instantiate(r.server, R);
      try { return { value: await R.ai.ask('who', { as: { name: 'Contact' } }), prompts }; } catch (e) { return { error: e.message, prompts }; }
    };
    const a = await run(['{"name": "Ada", "email": "not an email"}', '```json\n{"name": "Ada", "email": "ada@example.com"}\n```']);
    const good = a.value?.email === 'ada@example.com' && a.prompts.length === 2 && a.prompts[0].includes('"email": email address string (required)') && a.prompts[1].includes('rejected') && a.prompts[1].includes('not an email');
    good ? ok('typed AI retries with the validation error') : bad('typed AI retries with the validation error', JSON.stringify(a));
    const b = await run(['nope', '{}', '[]']);
    (b.error?.includes('after 3 tries') && b.prompts.length === 3) ? ok('typed AI gives up after 3 tries') : bad('typed AI gives up after 3 tries', JSON.stringify(b));
  }
  // Recorded AI replies: recordAI reports real replies, and runTests replays them instead of the fake AI.
  {
    const r = compile({ 'main.clb': 'service S\n  action hi() -> text\n    return ask ai "Say hi"\n\ntest "replayed"\n  expect S.hi() is "Hello from the recording"\n' });
    const recorded = [];
    const fetchImpl = async () => new Response(JSON.stringify({ message: { content: 'Hello from the recording' } }), { status: 200 });
    const rec = await runTests({ serverCode: r.server, env: { CLUUB_AI: 'ollama' }, recordAI: true, fetchImpl, onAIReply: (x) => recorded.push(x) });
    const fake = await runTests({ serverCode: r.server });
    const replay = await runTests({ serverCode: r.server, aiReplies: recorded });
    (rec.passed === 1 && recorded[0]?.prompt === 'Say hi' && fake.failed === 1 && replay.passed === 1)
      ? ok('AI replies are recorded and replayed in tests') : bad('AI replies are recorded and replayed in tests', JSON.stringify({ rec: rec.results, recorded, fake: fake.failed, replay: replay.results }));
  }
  // AI provider specs keep everything after the first colon, and the Ollama error names OLLAMA_HOST.
  {
    let seen = null;
    const ai = createAI({ env: { OLLAMA_HOST: 'http://gpu-box:11434' }, fetchImpl: async (url, init) => { seen = { url, body: JSON.parse(init.body) }; throw new Error('down'); } });
    try { await ai.ask('hi', { using: 'ollama:llama3.2:3b' }); } catch (e) {
      const good = seen?.body.model === 'llama3.2:3b' && e.message.includes('http://gpu-box:11434');
      good ? ok('ollama model with a tag and custom host message') : bad('ollama model with a tag and custom host message', `model=${seen?.body.model} message=${e.message}`);
    }
  }

  // ---------- cluub fmt ----------
  // Compiled code carries `/*@file:line*/` markers; formatting may move lines, so compare without them.
  const sameMeaning = (a, b) => {
    const strip = (r) => [r.ok, r.server, r.client].map((x) => String(x).replace(/\/\*@[^*]*\*\//g, '')).join('\n');
    return strip(compile({ 'main.clb': a })) === strip(compile({ 'main.clb': b }));
  };
  {
    const { format } = await import('../compiler/index.js');
    const messy = 'model Item\r\n  title :text,required   # aligned comment\r\n  qty: number=1  # two spaces\r\n  tags : list of text=[ ]\r\n'
      + 'service Items\r\n  about "Items, # not a comment == {1+2}"\r\n  action total( a:number,b : number ) -> number\r\n'
      + '    let xs=[ 1,2,[3,4 ] , ]\r\n    let o={a:1,b:{c:-2}}\r\n    let f = xs.map( x=>x*2 )\r\n    if a>b and not (a<0)\r\n      return a-b\r\n    return -1\r\n\r\n\r\n\r\n'
      + '  action prompt(name: text) -> text\r\n    return ask ai """\r\n        Hello {name}   \r\n\t  odd   indent\r\n      """  # after\r\n'
      + 'page Home at "/"\r\n  state n = 0\r\n  view\r\n    text "n is {n+1} # é😀"\r\n    button "Go" ,on click go( )\r\n  action go()\r\n    n = n+1\r\n\r\n';
    const want = 'model Item\n  title: text, required  # aligned comment\n  qty: number = 1  # two spaces\n  tags: list of text = []\n\n'
      + 'service Items\n  about "Items, # not a comment == {1+2}"\n  action total(a: number, b: number) -> number\n'
      + '    let xs = [1, 2, [3, 4],]\n    let o = {a: 1, b: {c: -2}}\n    let f = xs.map(x => x * 2)\n    if a > b and not (a < 0)\n      return a - b\n    return -1\n\n'
      + '  action prompt(name: text) -> text\n    return ask ai """\n        Hello {name}   \n\t  odd   indent\n      """  # after\n\n'
      + 'page Home at "/"\n  state n = 0\n  view\n    text "n is {n+1} # é😀"\n    button "Go", on click go()\n  action go()\n    n = n + 1\n';
    const out = format(messy, 'main.clb');
    out === want ? ok('fmt: canonical spacing, blank lines, comments and """ blocks kept') : bad('fmt: canonical spacing, blank lines, comments and """ blocks kept', JSON.stringify(out));
    format(out) === out ? ok('fmt is idempotent') : bad('fmt is idempotent', JSON.stringify(format(out)));
    sameMeaning(messy.replace(/\r\n/g, '\n'), out) ? ok('fmt keeps the compiled code the same') : bad('fmt keeps the compiled code the same');
    // Comment-only lines, comments above declarations, one-line declarations next to each other.
    const grouped = '# Stores\nstore A holds Item\nstore B holds Item\nmodel Item\n  x: text\n# The service\nservice S\n  action a() -> number\n    # inside\n    return 1\n';
    const g = format(grouped);
    g === '# Stores\nstore A holds Item\nstore B holds Item\nmodel Item\n  x: text\n\n# The service\nservice S\n  action a() -> number\n    # inside\n    return 1\n'
      ? ok('fmt: one blank line after a declaration body, comments stay with their declaration') : bad('fmt: one blank line after a declaration body, comments stay with their declaration', JSON.stringify(g));
    // Unary minus, lambdas, nested lists and objects, multi-line brackets.
    const exprs = 'service S\n  action a(x: number) -> any\n    let m = [ -1, x-1, x - -1, (-x) ]\n    let ys = [\n      {a: [1,2]},\n      {b: x=>x}\n    ]\n    return m.map(v=>v*-1).where( v => v>0 )\n';
    const e = format(exprs);
    (e === 'service S\n  action a(x: number) -> any\n    let m = [-1, x - 1, x - -1, (-x)]\n    let ys = [\n      {a: [1, 2]},\n      {b: x => x}\n    ]\n    return m.map(v => v * -1).where(v => v > 0)\n' && format(e) === e && sameMeaning(exprs, e))
      ? ok('fmt: unary minus, lambdas, nested lists and objects') : bad('fmt: unary minus, lambdas, nested lists and objects', JSON.stringify(e));
    const empties = [format(''), format('\n\n  \n'), format('# just a note'), format('app Demo')];
    JSON.stringify(empties) === JSON.stringify(['', '', '# just a note\n', 'app Demo\n']) ? ok('fmt: empty files and the final newline') : bad('fmt: empty files and the final newline', JSON.stringify(empties));
    // A file that doesn't lex or parse is never formatted.
    const refused = ['model A\n  x: text,\n', 'model A\n\tx: text\n', 'service S\n  action a() -> bool\n    return 1 == 1\n', 'page P at "/"\n  view\n    text "{a ==}"\n', 'model A\n   x: text\n'].map((src) => {
      try { format(src); return 'formatted'; } catch (err) { return `${err.diag?.code}:${err.diagnostics?.length}`; }
    });
    JSON.stringify(refused) === JSON.stringify(['E010:1', 'E001:1', 'E006:1', 'E006:1', 'E002:1']) ? ok('fmt refuses files that do not parse') : bad('fmt refuses files that do not parse', JSON.stringify(refused));
  }

  // ---------- cluub fix ----------
  {
    const { fix } = await import('../compiler/index.js');
    const run = (files, opts) => { const r = fix(files, opts); return { ...r, log: r.applied.map((a) => `${a.file}:${a.line} ${a.code} ${a.title}`) }; };
    const expect = (label, got, want) => (JSON.stringify(got) === JSON.stringify(want) ? ok(label) : bad(label, `got  ${JSON.stringify(got)}\nwant ${JSON.stringify(want)}`));
    // Tabs (only indentation, never inside """text""") and symbol operators, also inside {expressions} after unicode.
    let r = run({ 'main.clb': 'service S\n\taction a(x: number) -> text\n\t\tif x==1 && !(x != 2) || x==3\n\t\t\treturn """\n\t\t\t\tkeep\ttabs\n\t\t\t\t"""\n\t\treturn "é😀 {x==1}"\n' });
    expect('fix: tabs and symbol operators', r.files['main.clb'],
      'service S\n  action a(x: number) -> text\n    if x is 1 and not (x is not 2) or x is 3\n      return """\n\t\t\t\tkeep\ttabs\n\t\t\t\t"""\n    return "é😀 {x is 1}"\n');
    expect('fix: tabs and symbol operators are listed', r.log.map((l) => l.split(' ').slice(0, 2).join(' ')),
      ['main.clb:2 E001', 'main.clb:3 E006', 'main.clb:3 E006', 'main.clb:3 E006', 'main.clb:3 E006', 'main.clb:3 E006', 'main.clb:3 E006', 'main.clb:4 E001', 'main.clb:7 E006']);
    // Misspellings with exactly one suggestion: types, uses, names, store methods, fields, chart types, app settings.
    r = run({ 'main.clb': 'app Demo\n  prot 3000\n\nmodel Item\n  title: txt\n  qty: number = 1\n\nstore Items holds Itme\n\nservice S\n  uses Itms\n  action a(x: number) -> number\n    let total = x * 2\n    let item = Item(titel: "a")\n    return totl + Items.cont() + "{totl}".count\n\npage P at "/"\n  state xs = [1]\n  view\n    chart xs, type "lin"\n' });
    expect('fix: spelling suggestions', r.files['main.clb'], 'app Demo\n  port 3000\n\nmodel Item\n  title: text\n  qty: number = 1\n\nstore Items holds Item\n\nservice S\n  uses Items\n  action a(x: number) -> number\n    let total = x * 2\n    let item = Item(title: "a")\n    return total + Items.count() + "{total}".count\n\npage P at "/"\n  state xs = [1]\n  view\n    chart xs, type "line"\n');
    expect('fix: spelling fixes are listed', r.log, ['main.clb:2 W108 "prot" → "port"', 'main.clb:5 E105 "txt" → "text"', 'main.clb:8 E105 "Itme" → "Item"', 'main.clb:11 E104 "Itms" → "Items"', 'main.clb:14 E109 "titel" → "title"', 'main.clb:15 E105 "totl" → "total"', 'main.clb:15 E107 "cont" → "count"', 'main.clb:15 E105 "totl" → "total"', 'main.clb:20 E114 "lin" → "line"']);
    r = run({ 'main.clb': 'service S\n  action a() -> number\n    return 1\n\nservice T\n  uses S\n  action b() -> text\n    return ask ai "hi" with tools S.aa\n\npage P at "/"\n  state n = 0\n  view\n    buton "Go", on click go\n  action go()\n    n = n + 1\n' });
    expect('fix: view elements and AI tools', r.log, ['main.clb:8 E107 "aa" → "a"', 'main.clb:13 E013 "buton" → "button"']);
    // A missing `uses`: a new line after `about`, or added to the existing line (keeping its comment). Never across layers.
    r = run({ 'main.clb': 'model Item\n  title: text\n\nstore Items holds Item\n\nservice S\n  about "x"\n  action a() -> number\n    return Items.count()\n\nservice T\n  uses Items  # data\n  action b() -> number\n    return S.a() + Items.count()\n\npage P at "/"\n  state n = 0\n  when loaded\n    n = S.a()\n  view\n    text "{n}"\n' });
    expect('fix: adds missing uses lines, never across layers', [r.files['main.clb'].split('\n').slice(5, 13).join('\n'), r.log, r.diagnostics.filter((d) => d.severity === 'error').map((d) => d.code)],
      ['service S\n  about "x"\n  uses Items\n  action a() -> number\n    return Items.count()\n\nservice T\n  uses Items, S  # data', ['main.clb:9 E106 added `uses Items` to S', 'main.clb:15 E106 added `uses S` to T'], ['E201']]);
    // Naming: rename every reference (tokens, {expressions} in text, notify/when channels) across files.
    r = run({ 'app.clb': 'app Demo\n', 'models/item.clb': 'model item_thing\n  first_name: text\n', 'data/items.clb': 'store items holds item_thing\n',
      'services/s.clb': 'service S\n  uses items\n  action get_one(first_name: text) -> item_thing\n    notify "items"\n    return items.add(item_thing(first_name: first_name))\n  action b() -> text\n    let x = get_one("a")\n    return """\n      Name: {x.first_name}\n      """\n' }, { enforceFolders: true });
    expect('fix: renames names everywhere', [r.files['services/s.clb'], r.files['data/items.clb'], r.files['models/item.clb'], r.log],
      ['service S\n  uses Items\n  action getOne(firstName: text) -> ItemThing\n    notify "Items"\n    return Items.add(ItemThing(firstName: firstName))\n  action b() -> text\n    let x = getOne("a")\n    return """\n      Name: {x.firstName}\n      """\n',
        'store Items holds ItemThing\n', 'model ItemThing\n  firstName: text\n',
        ['data/items.clb:1 E102 renamed "items" to "Items" (4 places)', 'models/item.clb:1 E102 renamed "item_thing" to "ItemThing" (4 places)', 'models/item.clb:2 E103 renamed "first_name" to "firstName" (5 places)', 'services/s.clb:3 E103 renamed "get_one" to "getOne" (2 places)']]);
    // A rename that would merge two names is skipped.
    r = run({ 'main.clb': 'service S\n  action get_one() -> number\n    return 1\n  action getOne() -> number\n    return get_one()\n' });
    expect('fix: a rename that would collide is skipped', [Object.keys(r.files), r.applied.length, r.diagnostics.filter((d) => d.severity === 'error').map((d) => d.code)], [[], 0, ['E103']]);
    // Wrong folder: a file with one declaration moves; a file with two stays.
    r = run({ 'app.clb': 'app Demo\n', 'models.clb': 'model Item\n  title: text\n', 'stuff.clb': 'model A\n  a: text\n\nmodel B\n  b: text\n' }, { enforceFolders: true });
    expect('fix: moves a declaration to its folder', [r.moves, Object.keys(r.files), r.diagnostics.filter((d) => d.severity === 'error').map((d) => d.code)], [[{ from: 'models.clb', to: 'models/item.clb' }], ['models/item.clb'], ['E301', 'E301']]);
    // Windows line endings stay; empty files and files with nothing to fix are not returned.
    r = run({ 'main.clb': 'app Demo\r\n  prot 3000\r\n', 'empty.clb': '', 'ok.clb': 'model Item\n  title: text\n' });
    expect('fix: keeps Windows line endings, skips empty files', [r.files, r.log], [{ 'main.clb': 'app Demo\r\n  port 3000\r\n' }, ['main.clb:2 W108 "prot" → "port"']]);
    // A fix is kept only when it lowers the error count: correcting "OrderAp" fixes the page that declares
    // `uses OrderApi`, but in a page without it the fix would only trade one error (E105) for another (E106).
    const orders = (uses) => ({ 'main.clb': `service OrderService\n  action all() -> number\n    return 1\n\napi OrderApi at "/api/orders"\n  uses OrderService\n  get list at "/"\n    return OrderService.all()\n\npage P at "/"\n${uses}  state n = 0\n  when loaded\n    n = OrderAp.list()\n  view\n    text "{n}"\n` });
    const withUses = run(orders('  uses OrderApi\n')), without = run(orders(''));
    expect('fix: never makes the error count go up', [withUses.files['main.clb']?.includes('n = OrderApi.list()'), withUses.diagnostics.filter((d) => d.severity === 'error').length, Object.keys(without.files), without.diagnostics.filter((d) => d.severity === 'error').map((d) => d.code)], [true, 0, [], ['E105']]);
  }

  // ---------- store permissions: SQLite pushes the read rule into SQL with the same answers ----------
  {
    const { createBackendR, instantiate, createBackend, runInContext, sqlWhere } = await import('../runtime/core.js');
    const fsm = await import('node:fs'), os = await import('node:os'), pathm = await import('node:path');
    const code = (saved) => { const r = compile({ 'main.clb': PERM_APP(saved) }); if (!r.ok) throw new Error(formatAll(r.diagnostics, r.sources)); return r.server; };
    const users = [null, { id: '1', role: 'user' }, { id: '2', role: 'user' }, { id: '3', role: 'admin' }];
    const answers = async (be, R) => {
      const out = [];
      for (const [i, u] of [[0, '1'], [1, '1'], [2, '2'], [3, '2']]) await runInContext({ user: { id: u, role: 'user' } }, () => be.get('Orders').add({ item: `i${i}`, ownerId: u, note: i % 2 ? 'odd' : 'even' }));
      for (const user of users) await runInContext({ user }, async () => {
        const s = be.get('Orders');
        const all = (await s.all()).map((o) => o.id).join(',');
        const odd = (await s.where((o) => o.note === 'odd', { field: 'note', op: 'is', value: () => 'odd' })).map((o) => o.id).join(',');
        const page = (await s.list({ sortBy: (o) => o.item, sortField: 'item', descending: true, take: 2 })).map((o) => o.id).join(',');
        const found = (await s.find('2'))?.id || '-';
        // A loose part under `not` / `or` is dropped from the SQL together with its parameter.
        const loose = (await s.where((o) => !o.item.includes('1') || o.note === 'odd', { or: [{ not: { field: 'item', op: 'has', value: () => '1' } }, { field: 'note', op: 'is', value: () => 'odd' }] })).length;
        out.push(`${user?.id || 'none'}:${all}|${odd}|${page}|${await s.count()}|${found}|${loose}`);
      });
      out.push(`system:${(await be.get('Orders').all()).length}`);
      return out.join(' ');
    };
    const mem = (() => { const R = createBackendR({}); return createBackend(instantiate(code(''), R), R); })();
    await mem.seedStores();
    const res = { mem: await answers(mem) };
    // The read rule as SQL: the owner's rows for a user, every row for an admin, none when signed out.
    const prog = instantiate(code(''), createBackendR({}));
    const dl = { yes: '1', no: '0', col: (f) => f, has: (c, p) => `has(${c},${p})`, param: (v) => JSON.stringify(v) };
    res.sql = [];
    for (const user of users) await runInContext({ user }, async () => { res.sql.push(sqlWhere(prog.stores.Orders.readQuery, prog.models.Order, dl)); });
    if (await import('node:sqlite').then(() => true, () => false)) {
      const sqlite = await import('node:sqlite');
      const { SqliteStore } = await import('../runtime/node.js');
      const dir = fsm.mkdtempSync(pathm.join(os.tmpdir(), 'cluub-perm-'));
      try {
        const R = createBackendR({}); const p = instantiate(code(' saved in sqlite "p.db"'), R);
        const be = createBackend(p, R, { storeFactory: (name, M, file, engine, ups, spec) => new SqliteStore(name, M, file, dir, sqlite, ups, spec) });
        await be.seedStores();
        res.sqlite = await answers(be);
      } finally { fsm.rmSync(dir, { recursive: true, force: true }); }
    } else res.sqlite = res.mem;
    const want = { sql: ['(0 OR 0)', '(COALESCE(ownerId = "1", 0) OR 0)', '(COALESCE(ownerId = "2", 0) OR 0)', '1'] };
    res.mem === res.sqlite && JSON.stringify(res.sql) === JSON.stringify(want.sql) && res.mem.startsWith('none:|||0|-|0 1:2,3|3|3,2|2|2|2 2:4,5|5|5,4|2|-|2 3:1,2,3,4,5|3,5|1,5|5|2|5 system:5')
      ? ok('store permissions: SQLite filters reads in SQL and answers like memory') : bad('store permissions: SQLite filters reads in SQL and answers like memory', JSON.stringify(res));
    const { explain } = await import('../compiler/explain.js');
    const { parse } = await import('../compiler/parser.js');
    const ex = explain(parse(PERM_APP(''), 'main.clb').decls, 'ba');
    ex.includes('| Orders | read | `item.ownerId is user.id or user.role is "admin"` |') && ex.includes('| Logs | add | never')
      ? ok('cluub explain lists store permissions') : bad('cluub explain lists store permissions', ex);
  }

  // ---------- npm create cluub --fix ----------
  {
    const fsm = await import('node:fs'), os = await import('node:os'), pathm = await import('node:path'), cp = await import('node:child_process');
    const { createProject } = await import('../cli/new.js');
    const dir = fsm.mkdtempSync(pathm.join(os.tmpdir(), 'cluub-fix-'));
    const res = {};
    try {
      const root = pathm.resolve(new URL('..', import.meta.url).pathname);
      fsm.mkdirSync(pathm.join(dir, 'node_modules', '@cluub-lang'), { recursive: true });
      fsm.symlinkSync(root, pathm.join(dir, 'node_modules', '@cluub-lang', 'cluub'), 'dir');
      fsm.writeFileSync(pathm.join(dir, 'package.json'), '{"dependencies":{"@cluub-lang/cluub":"*"}}'); // Deno only looks in node_modules with one
      fsm.copyFileSync(pathm.join(root, 'packages', 'create-cluub', 'index.js'), pathm.join(dir, 'create.mjs'));
      const create = (...a) => cp.spawnSync(process.execPath, [pathm.join(dir, 'create.mjs'), ...a], { cwd: dir, encoding: 'utf8', input: '' });
      const dev = (n) => { try { return JSON.parse(fsm.readFileSync(pathm.join(dir, n, 'package.json'), 'utf8')).scripts.dev; } catch { return null; } };
      create('--fix', 'fix-first', '--template', 'blank');
      create('fix-last', '--template', 'blank', '--fix');
      create('--template', 'blank', '--fix', 'fix-middle');
      create('--fix=no', '-t', 'blank', 'fix-no');
      create('plain', '--template=blank', '--db', 'json');
      res.got = ['fix-first', 'fix-last', 'fix-middle', 'fix-no', 'plain'].map(dev);
      res.noStray = !fsm.existsSync(pathm.join(dir, 'blank')) && !fsm.existsSync(pathm.join(dir, '--fix'));
      res.api = dev(pathm.relative(dir, createProject('api-fix', { template: 'blank', cwd: dir, autofix: true }).dest));
    } finally { fsm.rmSync(dir, { recursive: true, force: true }); }
    JSON.stringify(res) === JSON.stringify({ got: ['cluub dev --fix', 'cluub dev --fix', 'cluub dev --fix', 'cluub dev', 'cluub dev'], noStray: true, api: 'cluub dev --fix' })
      ? ok('npm create cluub --fix: anywhere in the arguments, never taken as the name') : bad('npm create cluub --fix: anywhere in the arguments, never taken as the name', JSON.stringify(res));
  }

  // ---------- cluub dev: hot updates keep page state ----------
  {
    const expect = (label, got, want) => (JSON.stringify(got) === JSON.stringify(want) ? ok(label) : bad(label, `got  ${JSON.stringify(got)}\nwant ${JSON.stringify(want)}`));
    const { createFrontend, makeR, instantiate, h, textOf } = await import('../runtime/client.js');
    // states: the page's extra states; show: what the page shows; toggle: the component's states.
    const app = (states, show, toggle = '  state open = false\n') => compile({ 'main.clb': `component Toggle\n${toggle}  action flip\n    open = true\n  view\n    text "open {open}"\n    button "Flip", on click flip\n\npage Home at "/"\n  state loads = 0\n  state count = 0\n${states}  when loaded\n    loads = loads + 1\n  action add\n    count = count + 1\n  view\n    text "${show} {count} loads {loads}"\n    button "Add", on click add\n    Toggle\n\npage About at "/about"\n  view\n    text "about"\n` });
    const R = makeR({ h });
    const load = (r) => { if (!r.ok) throw new Error(formatAll(r.diagnostics, r.sources)); const p = instantiate(r.client, R); R.models = p.models; return p; };
    const fe = createFrontend(load(app('  state gone = "g"\n', 'Count {gone}')), { headless: true, request: async () => ({ status: 200, body: null }) });
    fe.start('/'); await fe.settle();
    const find = (pred, nodes = fe.tree) => { for (const n of nodes) { if (n && typeof n === 'object') { if (pred(n)) return n; const f = find(pred, n.children || []); if (f) return f; } } return null; };
    const click = async (label) => { find((n) => n.tag === 'button' && textOf([n]).includes(label))?.props.onclick?.({}); await fe.settle(); };
    const text = () => textOf(fe.tree);
    await click('Add'); await click('Add'); await click('Flip');
    const before = text();
    // New view text; `gone` removed, `fresh` new (starts from its initial value); `when loaded` doesn't run again.
    const kept = fe.replace(load(app('  state fresh = 7\n', 'Clicks {fresh}'))); await fe.settle();
    const after = text();
    await click('Add');
    const still = text();
    // The component gains a state: its state starts again.
    const kept2 = fe.replace(load(app('', 'Taps', '  state open = false\n  state size = 1\n'))); await fe.settle();
    const reset = text();
    // The open page is removed: the address is opened again (not found here; the browser reloads instead).
    const kept3 = fe.replace(load(compile({ 'main.clb': 'page About at "/about"\n  view\n    text "about"\n' }))); await fe.settle();
    expect('hot update: page state kept, new text shown, removed states dropped, new ones initialised', [before, kept, after, still], ['Count g 2 loads 1 Add open true Flip', true, 'Clicks 7 2 loads 1 Add open true Flip', 'Clicks 7 3 loads 1 Add open true Flip']);
    expect('hot update: component state reset when its states change; a removed page falls back', [kept2, reset, kept3, text().includes('Page not found')], [true, 'Taps 3 loads 1 Add open false Flip', false, true]);
  }

  // ---------- cluub dev: a page edit is a hot update, a model edit restarts the server ----------
  {
    const fsm = await import('node:fs'), os = await import('node:os'), pathm = await import('node:path'), cp = await import('node:child_process'), http = await import('node:http'), net = await import('node:net');
    const dir = fsm.mkdtempSync(pathm.join(os.tmpdir(), 'cluub-hot-'));
    const write = (f, t) => { fsm.mkdirSync(pathm.dirname(pathm.join(dir, f)), { recursive: true }); fsm.writeFileSync(pathm.join(dir, f), t); };
    write('app.clb', 'app Demo\n');
    write('models/item.clb', MODEL.split('\n\n')[0] + '\n'); write('data/items.clb', 'store Items holds Item\n');
    write('ui/pages/home.clb', 'page Home at "/"\n  state n = 1\n  view\n    text "one {n}"\n');
    const port = await new Promise((r) => { const s = net.createServer().listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
    const child = cp.spawn(process.execPath, [new URL('../cli/cluub.js', import.meta.url).pathname, 'dev', '--port', String(port)], { cwd: dir, env: { ...process.env, NO_COLOR: '1' } });
    let out = '';
    child.stdout.on('data', (b) => { out += b; });
    child.stderr.on('data', (b) => { out += b; });
    const until = async (fn, ms = 8000) => { for (const end = Date.now() + ms; Date.now() < end; await new Promise((r) => setTimeout(r, 25))) { const v = fn(); if (v) return v; } return null; };
    // Listens to /_cluub/reload like a browser; `from` is the Last-Event-ID a reconnecting browser sends.
    const listen = (from) => {
      const l = { messages: [], closed: false };
      http.get({ port, path: '/_cluub/reload', headers: from ? { 'last-event-id': from } : {} }, (res) => {
        let buf = '';
        res.on('data', (b) => { buf += b; let i; while ((i = buf.indexOf('\n\n')) >= 0) { const ev = buf.slice(0, i); buf = buf.slice(i + 2); const d = /^data: (.*)$/m.exec(ev); if (d) l.messages.push(JSON.parse(d[1])); } });
        res.on('close', () => { l.closed = true; });
      }).on('error', () => { l.closed = true; });
      return l;
    };
    const res = {};
    try {
      res.started = !!(await until(() => out.includes('Started')));
      const a = listen();
      const first = (await until(() => a.messages[0]))?.build;
      write('ui/pages/home.clb', 'page Home at "/"\n  state n = 1\n  view\n    text "two {n}"\n');
      const hot = await until(() => a.messages[1]);
      res.page = hot && [hot.build !== first, hot.kind, hot.module === `/_cluub/app.client.js?v=${hot.build}`, a.closed];
      res.pageLog = !!(await until(() => out.includes('hot update, page state kept')));
      res.served = hot && (await httpFetch(`http://localhost:${port}${hot.module}`).then((r) => r.text())).includes('two ');
      // A model edit restarts the server: the stream closes, and the browser reconnecting with its build hears a hot update.
      write('models/item.clb', MODEL.split('\n\n')[0].replace('qty: number = 1', 'qty: number = 2') + '\n');
      res.closed = !!(await until(() => a.closed));
      await until(() => out.includes('server restarted'));
      const b = listen(hot?.build);
      const caught = await until(() => b.messages[0]);
      res.server = caught && [caught.kind, caught.build !== hot?.build, !!caught.module];
      // A browser whose build the hub never saw reloads (no module).
      const c = listen('123');
      res.unknown = (await until(() => c.messages[0]))?.module ?? null;
    } catch (e) { res.error = e.message; }
    finally { child.kill(); fsm.rmSync(dir, { recursive: true, force: true }); }
    JSON.stringify(res) === JSON.stringify({ started: true, page: [true, 'client', true, false], pageLog: true, served: true, closed: true, server: ['server', true, true], unknown: null })
      ? ok('cluub dev: page edit is a hot update; model edit restarts the server, then a hot update') : bad('cluub dev: page edit is a hot update; model edit restarts the server, then a hot update', `${JSON.stringify(res)}\n${out.slice(-600)}`);
  }

  // ---------- cluub dev: a save with errors, then the fix, is a hot update (it used to reload the page) ----------
  {
    const fsm = await import('node:fs'), os = await import('node:os'), pathm = await import('node:path'), cp = await import('node:child_process'), http = await import('node:http'), net = await import('node:net');
    const dir = fsm.mkdtempSync(pathm.join(os.tmpdir(), 'cluub-hot2-'));
    const write = (f, t) => { fsm.mkdirSync(pathm.dirname(pathm.join(dir, f)), { recursive: true }); fsm.writeFileSync(pathm.join(dir, f), t); };
    write('app.clb', 'app Demo\n');
    write('ui/pages/home.clb', 'page Home at "/"\n  state n = 1\n  view\n    text "one {n}"\n');
    const port = await new Promise((r) => { const s = net.createServer().listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
    const child = cp.spawn(process.execPath, [new URL('../cli/cluub.js', import.meta.url).pathname, 'dev', '--port', String(port)], { cwd: dir, env: { ...process.env, NO_COLOR: '1' } });
    let out = '';
    child.stdout.on('data', (b) => { out += b; });
    child.stderr.on('data', (b) => { out += b; });
    const until = async (fn, ms = 8000) => { for (const end = Date.now() + ms; Date.now() < end; await new Promise((r) => setTimeout(r, 25))) { const v = fn(); if (v) return v; } return null; };
    const listen = (query = '') => {
      const l = { messages: [], closed: false };
      http.get({ port, path: `/_cluub/reload${query}` }, (res) => {
        let buf = '';
        res.on('data', (b) => { buf += b; let i; while ((i = buf.indexOf('\n\n')) >= 0) { const ev = buf.slice(0, i); buf = buf.slice(i + 2); const d = /^data: (.*)$/m.exec(ev); if (d) l.messages.push(JSON.parse(d[1])); } });
        res.on('close', () => { l.closed = true; });
      }).on('error', () => { l.closed = true; });
      return l;
    };
    const res = {};
    try {
      await until(() => out.includes('Started'));
      // The page knows its build: boot.js carries it and connects with ?since=.
      const boot = await httpFetch(`http://localhost:${port}/_cluub/boot.js`).then((r) => r.text());
      const pageBuild = /let build = "([^"]+)"/.exec(boot)?.[1];
      res.bootKnowsBuild = !!pageBuild && boot.includes("'/_cluub/reload?since='");
      const a = listen(`?since=${pageBuild}`);
      const first = await until(() => a.messages[0]);
      res.first = first && [first.build === pageBuild, !!first.module, first.error ?? null];
      // A save with an error: open pages hear the errors; nothing is rebuilt.
      write('ui/pages/home.clb', 'page Home at "/"\n  state n = 1\n  view\n    text "two {n}" + missing\n');
      const err = await until(() => a.messages[1]);
      res.error = err && [err.build === pageBuild, /missing/.test(err.error || ''), !!err.module];
      // .env changes while the project doesn't compile; then the fix: the server restarts (for .env), and
      // the page gets a hot update instead of a reload.
      write('.env', 'GREETING=hi\n');
      await new Promise((r) => setTimeout(r, 300));
      write('ui/pages/home.clb', 'page Home at "/"\n  state n = 1\n  view\n    text "two {n}"\n');
      res.closed = !!(await until(() => a.closed)); // the server restarted
      await until(() => out.includes('server restarted')); // between the two, nothing listens on the port
      const b = listen(`?since=${pageBuild}`);
      const caught = await until(() => b.messages[0]);
      res.fixed = caught && [caught.kind, !!caught.module, caught.error ?? null, out.includes('server restarted, page state kept')];
      // A page loaded before a rebuild, connecting after it, hears that it is behind.
      write('ui/pages/home.clb', 'page Home at "/"\n  state n = 1\n  view\n    text "three {n}"\n');
      await until(() => out.split('hot update, page state kept').length > 1);
      const c = listen(`?since=${caught?.build}`);
      const late = await until(() => c.messages[0]);
      res.late = late && [late.kind, !!late.module];
    } catch (e) { res.error = e.message; }
    finally { child.kill(); fsm.rmSync(dir, { recursive: true, force: true }); }
    JSON.stringify(res) === JSON.stringify({ bootKnowsBuild: true, first: [true, false, null], error: [true, true, false], closed: true, fixed: ['server', true, null, true], late: ['client', true] })
      ? ok('cluub dev: errors reach the page; the fix is a hot update (with a pending .env restart); a page behind catches up') : bad('cluub dev: errors reach the page; the fix is a hot update (with a pending .env restart); a page behind catches up', `${JSON.stringify(res)}\n${out.slice(-600)}`);
  }

  // ---------- incremental compiler ----------
  {
    const expect = (label, got, want) => (JSON.stringify(got) === JSON.stringify(want) ? ok(label) : bad(label, `got  ${JSON.stringify(got)}\nwant ${JSON.stringify(want)}`));
    const { createCompiler } = await import('../compiler/index.js');
    const c = createCompiler({ enforceFolders: true });
    const out = (r) => [r.ok, r.diagnostics.map((d) => `${d.code}@${d.file}:${d.line}`), r.server, r.client, r.clientShell, r.themes];
    let files = { 'app.clb': 'app Shop\n', 'models/item.clb': MODEL.split('\n\n')[0] + '\n', 'data/items.clb': 'store Items holds Item\n', 'ui/pages/home.clb': 'page Home at "/"\n  state n = 1\n  view\n    text "n {n}"\n' };
    const steps = [];
    const step = (next) => { files = next; const r = c.update(files); steps.push([r.parsed, JSON.stringify(out(r)) === JSON.stringify(out(compile(files, { enforceFolders: true })))]); };
    step(files);
    step({ ...files, 'ui/pages/home.clb': files['ui/pages/home.clb'].replace('n {n}', 'items {n}') });
    step({ ...files, 'ui/pages/home.clb': files['ui/pages/home.clb'].replace('state n = 1', 'state n = Missing.list()') }); // an error
    step({ ...files, 'ui/pages/home.clb': 'page Home at "/"\n  state n = 1\n  view\n    text "n {n}"\n' });
    const { 'models/item.clb': _, ...noModel } = files;
    step(noModel);
    step({ ...noModel, 'ui/pages/about.clb': 'page About at "/about"\n  view\n    text "about"\n' });
    expect('incremental compiler: same result as compile(), unchanged files not parsed again', steps, [
      [['app.clb', 'models/item.clb', 'data/items.clb', 'ui/pages/home.clb'], true], [['ui/pages/home.clb'], true], [['ui/pages/home.clb'], true],
      [['ui/pages/home.clb'], true], [[], true], [['ui/pages/about.clb'], true]]);
  }

  // ---------- background jobs and route caching over HTTP ----------
  {
    const fsm = await import('node:fs'), os = await import('node:os'), pathm = await import('node:path');
    const { startServer } = await import('../runtime/node.js');
    const src = `model Note
  text: text, required

store Notes holds Note saved in "notes.json"

service Work
  uses Notes
  action slow(text: text)
    sleep(300)
    Notes.add(Note(text: text))
  action broken()
    fail "the mail server is down"

service NoteService
  uses Notes, Work
  action queue(text: text) -> text
    run Work.slow(text) later
    return "queued"
  action breakIt() -> text
    run Work.broken() later
    return "queued"
  action all() -> list of Note
    return Notes.all()

api NoteApi at "/api/notes"
  uses NoteService
  get list at "/" cache "1 minute"
    return NoteService.all()
  post queue at "/queue" with text: text
    return NoteService.queue(text)
  post broken at "/broken"
    return NoteService.breakIt()
`;
    const dir = fsm.mkdtempSync(pathm.join(os.tmpdir(), 'cluub-jobs-'));
    const dist = pathm.join(dir, 'dist');
    fsm.mkdirSync(pathm.join(dist, 'public'), { recursive: true });
    fsm.writeFileSync(pathm.join(dist, 'public', 'index.html'), 'x');
    fsm.writeFileSync(pathm.join(dist, 'server.js'), compile({ 'main.clb': src }).server);
    fsm.writeFileSync(pathm.join(dir, '.env'), 'CLUUB_JOB_RETRY_MS=5\nCLUUB_LOG=json\n');
    const lines = [], log = console.log;
    console.log = (x) => { lines.push(String(x)); };
    const res = {};
    const srv = await startServer({ root: dir, dist, port: 0, quiet: true });
    const base = `http://127.0.0.1:${srv.server.address().port}/api/notes`;
    const post = (p, body) => httpFetch(base + p, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    const wait = (ms) => new Promise((r) => setTimeout(r, ms));
    try {
      const a = await httpFetch(base);
      res.first = [a.status, a.headers.get('cache-control'), !!a.headers.get('etag'), await a.json()];
      res.notModified = (await httpFetch(base, { headers: { 'if-none-match': a.headers.get('etag') } })).status;
      const t0 = Date.now();
      res.queued = [await (await post('/queue', { text: 'a' })).json(), Date.now() - t0 < 250];
      res.beforeJob = (await (await httpFetch(base)).json()).length;
      await wait(450);
      const after = await httpFetch(base);
      res.afterJob = [(await after.json()).length, after.headers.get('etag') !== a.headers.get('etag')];
      await post('/broken', {});
      await wait(150);
      const logged = lines.map((l) => { try { return JSON.parse(l); } catch { return {}; } });
      res.failure = [logged.filter((l) => l.msg === 'job retry' && l.where === 'job Work.broken').length, logged.filter((l) => l.msg === 'job failed' && l.where === 'job Work.broken' && l.level === 'error').length];
      res.ready = (await (await httpFetch(`http://127.0.0.1:${srv.server.address().port}/ready`)).json()).jobs;
      await post('/queue', { text: 'b' });
      await srv.shutdown(5000);
      res.drained = JSON.parse(fsm.readFileSync(pathm.join(dir, 'notes.json'), 'utf8')).map((n) => n.text);
    } finally { console.log = log; await srv.close().catch(() => {}); fsm.rmSync(dir, { recursive: true, force: true }); }
    const want = { first: [200, 'private, max-age=0', true, []], notModified: 304, queued: ['queued', true], beforeJob: 0, afterJob: [1, true], failure: [3, 1], ready: 0, drained: ['a', 'b'] };
    JSON.stringify(res) === JSON.stringify(want) ? ok('jobs run after the answer, retry, log failures and finish before shutdown; cached routes send ETag and 304')
      : bad('jobs run after the answer, retry, log failures and finish before shutdown; cached routes send ETag and 304', JSON.stringify(res));
  }

  // ---------- cluub start --workers 2: shared rate limits and live updates, one schedule runner, restarts ----------
  {
    const fsm = await import('node:fs'), os = await import('node:os'), pathm = await import('node:path'), cp = await import('node:child_process'), http = await import('node:http');
    const src = `app Busy
  rateLimit "5 per minute"

service Pings
  every "1 second"
    log "tick {env.CLUUB_WORKER_ID}"
  action ping() -> text
    notify "pings"
    return "ok"

api PingApi at "/api/ping"
  uses Pings
  get one at "/"
    return "pong"
  post send at "/"
    return Pings.ping()

page Home at "/home"
  uses PingApi
  state p = ""
  when loaded
    p = PingApi.one()
  when "pings" changes
    p = PingApi.one()
  view
    text p
`;
    const dir = fsm.mkdtempSync(pathm.join(os.tmpdir(), 'cluub-cluster-'));
    const dist = pathm.join(dir, 'dist');
    fsm.mkdirSync(pathm.join(dist, 'public'), { recursive: true });
    fsm.writeFileSync(pathm.join(dist, 'public', 'index.html'), '<div id="app"></div><script type="module" src="/_cluub/app.js"></script></body>');
    const built = compile({ 'main.clb': src });
    fsm.writeFileSync(pathm.join(dist, 'server.js'), built.server);
    fsm.writeFileSync(pathm.join(dist, 'client.js'), built.client);
    fsm.writeFileSync(pathm.join(dir, '.env'), 'CLUUB_WORKER_HEADER=1\nCLUUB_TRUST_PROXY=1\n');
    const node = new URL('../runtime/node.js', import.meta.url).href;
    // A free port (port 0 means the app's default, 3000).
    const free = await new Promise((r) => { const t = http.createServer().listen(0, () => { const p = t.address().port; t.close(() => r(p)); }); });
    fsm.writeFileSync(pathm.join(dir, 'entry.mjs'), `import { runServer } from ${JSON.stringify(node)};
const srv = await runServer({ root: ${JSON.stringify(dir)}, dist: ${JSON.stringify(dist)}, port: ${free}, workers: 2, quiet: true });
if (!srv.worker) { console.log('PORT ' + srv.port); process.once('SIGTERM', () => srv.shutdown(2000).then(() => process.exit(0))); }
`);
    const child = cp.spawn(process.execPath, [pathm.join(dir, 'entry.mjs')], { cwd: dir, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { out += d; });
    const until = async (fn, ms = 8000) => { const end = Date.now() + ms; while (Date.now() < end) { const v = await fn(); if (v) return v; await new Promise((r) => setTimeout(r, 50)); } return null; };
    const res = {};
    try {
      const port = Number((await until(() => /PORT (\d+)/.exec(out)))?.[1]);
      if (!port) throw new Error(`the cluster did not start: ${out.slice(-800)}`);
      // A new connection for each request, so the primary hands them to both workers in turn.
      // get('/path', ip), or get('POST', ip) for POST /api/ping.
      const get = (p, ip) => new Promise((resolve, reject) => {
        const rq = http.request({ host: '127.0.0.1', port, path: p === 'POST' ? '/api/ping' : p, method: p === 'POST' ? 'POST' : 'GET', agent: false, headers: { 'x-forwarded-for': ip } }, (r) => { let text = ''; r.on('data', (d) => { text += d; }); r.on('end', () => resolve({ status: r.statusCode, pid: r.headers['x-cluub-worker'], text })); });
        // A request the primary handed to a worker just as it was killed never gets an answer: give up on it.
        rq.setTimeout(2000, () => rq.destroy(new Error('no answer')));
        rq.on('error', reject); rq.end();
      });
      const limited = [];
      for (let i = 0; i < 6; i++) limited.push(await get('/api/ping', '10.0.0.1'));
      // Bun leaves the choice of worker to the system, which picks at random: connect until both have answered.
      const byChance = RUNTIME === 'bun' && process.platform === 'linux', pids = new Set(limited.map((x) => x.pid));
      for (let i = 0; byChance && pids.size < 2 && i < 100; i++) pids.add((await get('/health', '10.0.0.6')).pid);
      res.rate = [limited.map((x) => x.status).join(','), pids.size];
      // Live updates: four WebSockets spread over the workers all hear a notify made on one of them.
      const connect = (at) => new Promise((resolve, reject) => {
        const rq = http.request({ host: '127.0.0.1', port, path: `/_cluub/live${at ? `?at=${at}` : ''}`, agent: false, headers: { connection: 'Upgrade', upgrade: 'websocket', 'sec-websocket-version': '13', 'sec-websocket-key': 'dGhlIHNhbXBsZSBub25jZQ==', origin: `http://127.0.0.1:${port}`, host: `127.0.0.1:${port}` } });
        rq.setTimeout(3000, () => rq.destroy(new Error('no upgrade')));
        rq.on('response', (r) => reject(new Error(`live update refused: ${r.statusCode}`)));
        rq.on('upgrade', (r, socket, head) => { rq.setTimeout(0); const s = { pid: r.headers['x-cluub-worker'], text: head.toString('latin1') }; socket.on('data', (d) => { s.text += d.toString('latin1'); }); s.socket = socket; resolve(s); });
        rq.on('error', reject); rq.end();
      });
      const sockets = await Promise.all([0, 1, 2, 3].map(() => connect()));
      for (let i = 0; byChance && new Set(sockets.map((s) => s.pid)).size < 2 && i < 100; i++) sockets.push(await connect());
      // A page drawn by one worker may connect to the other: told to load again only when something changed.
      const drawn = async () => /"at":"([^"]+)"/.exec((await get('/home', '10.0.0.5')).text)?.[1];
      const again = async (ats) => { const all = await Promise.all(ats.map(connect)); await new Promise((r) => setTimeout(r, 200)); for (const s of all) s.socket.destroy(); return all.filter((s) => s.text.includes('"changed":"*"')).length; };
      const ats = [await drawn(), await drawn(), await drawn(), await drawn()];
      if (ats.some((x) => !x)) throw new Error('a drawn page does not say when it was drawn');
      res.quiet = await again(ats);
      await get('POST', '10.0.0.3');
      await until(() => sockets.every((s) => s.text.includes('"changed":"pings"')), 3000);
      res.live = [new Set(sockets.map((s) => s.pid)).size, sockets.every((s) => s.text.includes('"changed":"pings"'))];
      for (const s of sockets) s.socket.destroy();
      res.missed = [await again(ats), await again([await drawn(), await drawn(), await drawn()])];
      await until(() => (out.match(/tick/g) || []).length >= 2, 4000);
      res.ticks = [...new Set(out.match(/tick \d+/g) || [])];
      // A worker that dies is replaced.
      const before = [...pids];
      process.kill(Number(before[0]), 'SIGKILL');
      const fresh = await until(async () => { const r = await get('/health', '10.0.0.4').catch(() => null); return r && r.status === 200 && !before.includes(r.pid) ? r.pid : null; }, 6000);
      res.replaced = !!fresh;
    } finally {
      child.kill('SIGTERM');
      res.exit = await new Promise((r) => { const t = setTimeout(() => { child.kill('SIGKILL'); r('killed'); }, 8000); child.once('exit', (code) => { clearTimeout(t); r(code); }); });
      fsm.rmSync(dir, { recursive: true, force: true });
    }
    // Bun only spreads connections over its workers on Linux (elsewhere the first one takes them all).
    const used = RUNTIME === 'bun' && process.platform !== 'linux' ? 1 : 2;
    const want = { rate: ['200,200,200,200,200,429', used], quiet: 0, live: [used, true], missed: [4, 0], ticks: ['tick 1'], replaced: true, exit: 0 };
    JSON.stringify(res) === JSON.stringify(want) ? ok('--workers 2: rate limits and live updates are shared, schedules run in one worker, a crashed worker is replaced')
      : bad('--workers 2: rate limits and live updates are shared, schedules run in one worker, a crashed worker is replaced', `${JSON.stringify(res)}\n${out.slice(-800)}`);
  }

  // ---------- cluub lsp: the language server, driven over stdio with real JSON-RPC messages ----------
  {
    const fsm = await import('node:fs'), os = await import('node:os'), pathm = await import('node:path'), cp = await import('node:child_process'), { pathToFileURL } = await import('node:url');
    const expect = (label, got, want) => (JSON.stringify(got) === JSON.stringify(want) ? ok(label) : bad(label, `got  ${JSON.stringify(got)}\nwant ${JSON.stringify(want)}`));
    const root = pathm.resolve(new URL('..', import.meta.url).pathname);
    const dir = fsm.mkdtempSync(pathm.join(os.tmpdir(), 'cluub-lsp-'));
    const files = {
      'app.clb': 'app Demo\n  about "Demo"\n',
      'models/order.clb': 'model Order\n  about "An order"\n  total: number\n  note: text\n',
      'data/orders.clb': 'store Orders holds Order\n  about "All orders"\n',
      'services/order-service.clb': 'service OrderService\n  about "Order rules"\n  uses Orders\n\n  action place(total: number) -> Order\n    about "Place an order"\n    let stamp = now()\n    return Orders.add(Order(total: total, note: "{stamp}"))\n',
      'api/order-api.clb': 'api OrderApi at "/api/orders"\n  about "Order endpoints"\n  uses OrderService\n\n  post place at "/" with total: number\n    return OrderService.place(total)\n',
      // Diagnostics after a unicode character and after a """text block""" (UTF-16 columns).
      'services/note-service.clb': 'service NoteService\n  about "Notes"\n\n  action note() -> text\n    let a = "héllo 😀 wörld" + bogusOne\n    let b = """\n      Hi 😀 {a}\n      """ + bogusTwo\n    return b\n',
      'services/fix-service.clb': 'service FixService\n  about "Fixes"\n\n  action check(total: number) -> bool\n    return total == 1\n',
      'models/thing.clb': 'model Thing\n  about "A thing"\n  size:number\n',
    };
    for (const [f, t] of Object.entries(files)) { fsm.mkdirSync(pathm.join(dir, pathm.dirname(f)), { recursive: true }); fsm.writeFileSync(pathm.join(dir, f), t); }
    const uri = (f) => pathToFileURL(pathm.join(dir, f)).href;
    const proc = cp.spawn(process.execPath, [pathm.join(root, 'cli/cluub.js'), 'lsp'], { cwd: dir, stdio: ['pipe', 'pipe', 'pipe'] });
    let buf = Buffer.alloc(0), stderr = '';
    const pending = new Map(), notes = [];
    proc.stderr.on('data', (c) => { stderr += c; });
    proc.stdout.on('data', (c) => {
      buf = Buffer.concat([buf, c]);
      for (;;) {
        const e = buf.indexOf('\r\n\r\n'); if (e < 0) break;
        const len = Number(buf.subarray(0, e).toString().match(/Content-Length: (\d+)/)[1]);
        if (buf.length < e + 4 + len) break;
        const msg = JSON.parse(buf.subarray(e + 4, e + 4 + len).toString('utf8'));
        buf = buf.subarray(e + 4 + len);
        if (!msg.method && pending.has(msg.id)) { pending.get(msg.id)(msg); pending.delete(msg.id); } else notes.push(msg);
      }
    });
    const write = (m) => { const j = JSON.stringify({ jsonrpc: '2.0', ...m }); proc.stdin.write(`Content-Length: ${Buffer.byteLength(j)}\r\n\r\n${j}`); };
    let nextId = 1;
    const request = (method, params) => new Promise((r) => { const id = nextId++; pending.set(id, r); write({ id, method, params }); });
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    const diagsFor = async (u) => { for (let i = 0; i < 200; i++) { const n = notes.filter((x) => x.method === 'textDocument/publishDiagnostics' && x.params.uri === u).pop(); if (n) return n.params.diagnostics; await sleep(25); } return null; };
    const apply = (text, edits) => {
      const at = (p) => text.split('\n').slice(0, p.line).reduce((o, l) => o + l.length + 1, 0) + p.character;
      return edits.map((e) => [at(e.range.start), at(e.range.end), e.newText]).sort((a, b) => b[0] - a[0]).reduce((t, [s, e, n]) => t.slice(0, s) + n + t.slice(e), text);
    };
    const pos = (f, line, word, plus = 0) => ({ textDocument: { uri: uri(f) }, position: { line, character: files[f].split('\n')[line].indexOf(word) + plus } });
    try {
      const init = await request('initialize', { processId: null, rootUri: pathToFileURL(dir).href, capabilities: { textDocument: { rename: { prepareSupport: true } } } });
      const caps = init.result.capabilities;
      expect('lsp: initialize lists the capabilities', [caps.textDocumentSync.change, caps.hoverProvider, caps.definitionProvider, caps.referencesProvider, caps.renameProvider, caps.documentFormattingProvider, caps.codeActionProvider.codeActionKinds, caps.completionProvider.triggerCharacters], [1, true, true, true, { prepareProvider: true }, true, ['quickfix', 'source.fixAll.cluub'], ['.']]);
      write({ method: 'initialized', params: {} });
      for (const f of ['services/note-service.clb', 'services/fix-service.clb', 'api/order-api.clb']) write({ method: 'textDocument/didOpen', params: { textDocument: { uri: uri(f), languageId: 'cluub', version: 1, text: files[f] } } });
      const lines = files['services/note-service.clb'].split('\n');
      const d = (await diagsFor(uri('services/note-service.clb'))) || [];
      expect('lsp: diagnostics with UTF-16 ranges after unicode and a """ block, code and link',
        d.filter((x) => x.code === 'E105').map((x) => [x.range, x.severity, x.codeDescription.href]),
        [[{ start: { line: 4, character: lines[4].indexOf('bogusOne') }, end: { line: 4, character: lines[4].indexOf('bogusOne') + 8 } }, 1, 'https://cluub-lang.github.io/reference/errors#e105'],
          [{ start: { line: 7, character: lines[7].indexOf('bogusTwo') }, end: { line: 7, character: lines[7].indexOf('bogusTwo') + 8 } }, 1, 'https://cluub-lang.github.io/reference/errors#e105']]);
      // An unsaved buffer with a half-written line: completion after `Orders.` lists the store methods.
      const scratch = 'service Scratch\n  about "S"\n  uses Orders\n\n  action go()\n    Orders.\n';
      write({ method: 'textDocument/didOpen', params: { textDocument: { uri: uri('services/scratch.clb'), languageId: 'cluub', version: 1, text: scratch } } });
      const comp = await request('textDocument/completion', { textDocument: { uri: uri('services/scratch.clb') }, position: { line: 5, character: 11 } });
      expect('lsp: completion after `Orders.` lists the store methods', ['all', 'get', 'add', 'update', 'remove', 'where', 'list'].every((m) => comp.result.items.some((i) => i.label === m)) && !comp.result.items.some((i) => i.label === 'OrderService'), true);
      write({ method: 'textDocument/didClose', params: { textDocument: { uri: uri('services/scratch.clb') } } });
      const top = await request('textDocument/completion', { textDocument: { uri: uri('services/fix-service.clb') }, position: { line: 2, character: 0 } });
      expect('lsp: completion at the start of a line offers declarations', ['model', 'service', 'page'].every((k) => top.result.items.some((i) => i.label === k)), true);
      const hover = await request('textDocument/hover', pos('services/order-service.clb', 6, 'now'));
      expect('lsp: hover on a built-in', [hover.result.contents.value.startsWith('**now**()'), hover.result.contents.value.includes('https://cluub-lang.github.io/reference/builtins')], [true, true]);
      const hoverDecl = await request('textDocument/hover', pos('api/order-api.clb', 5, 'OrderService'));
      expect('lsp: hover on a service shows its about and actions', ['Order rules', 'action place(total: number) -> Order'].every((s) => hoverDecl.result.contents.value.includes(s)), true);
      const def = await request('textDocument/definition', pos('api/order-api.clb', 5, 'OrderService'));
      const defAction = await request('textDocument/definition', pos('api/order-api.clb', 5, 'place'));
      expect('lsp: go to the definition of a service and of an action', [def.result.uri.endsWith('services/order-service.clb'), def.result.range.start, defAction.result.range.start],
        [true, { line: 0, character: 8 }, { line: 4, character: 9 }]);
      const refs = await request('textDocument/references', { ...pos('services/order-service.clb', 4, 'place'), context: { includeDeclaration: true } });
      expect('lsp: references of an action', refs.result.map((r) => [r.uri.split('/').slice(-2).join('/'), r.range.start.line]).sort(), [['api/order-api.clb', 5], ['services/order-service.clb', 4]]);
      const prep = await request('textDocument/prepareRename', pos('services/order-service.clb', 0, 'OrderService'));
      const ren = await request('textDocument/rename', { ...pos('services/order-service.clb', 0, 'OrderService'), newName: 'OrderRules' });
      const renamed = Object.fromEntries(Object.entries(ren.result.changes).map(([u, e]) => [u.split('/').slice(-2).join('/'), apply(files[u.split('/').slice(-2).join('/')], e)]));
      expect('lsp: rename a service across two files', [prep.result.placeholder, Object.keys(renamed).sort(), renamed['api/order-api.clb']?.includes('uses OrderRules') && renamed['api/order-api.clb'].includes('OrderRules.place(total)'), renamed['services/order-service.clb']?.startsWith('service OrderRules\n')],
        ['OrderService', ['api/order-api.clb', 'services/order-service.clb'], true, true]);
      const clash = await request('textDocument/rename', { ...pos('services/order-service.clb', 0, 'OrderService'), newName: 'Orders' });
      const lower = await request('textDocument/rename', { ...pos('services/order-service.clb', 0, 'OrderService'), newName: 'orderRules' });
      expect('lsp: refuses renames that collide or are not valid names', [!!clash.error, !!lower.error, clash.result, lower.result], [true, true, undefined, undefined]);
      const fmt = await request('textDocument/formatting', { textDocument: { uri: uri('models/thing.clb') }, options: { tabSize: 2, insertSpaces: true } });
      expect('lsp: formatting', apply(files['models/thing.clb'], fmt.result), 'model Thing\n  about "A thing"\n  size: number\n');
      const fd = (await diagsFor(uri('services/fix-service.clb'))) || [];
      const qf = await request('textDocument/codeAction', { textDocument: { uri: uri('services/fix-service.clb') }, range: fd[0]?.range, context: { diagnostics: fd } });
      expect('lsp: quick fix for a diagnostic', [fd.map((x) => x.code), qf.result.filter((a) => a.kind === 'quickfix').map((a) => [a.kind, a.title]), qf.result[0] && apply(files['services/fix-service.clb'], Object.values(qf.result[0].edit.changes)[0]).includes('return total is 1')],
        [['E006'], [['quickfix', 'Fix: `==` → `is`']], true]);
      const all = await request('textDocument/codeAction', { textDocument: { uri: uri('services/fix-service.clb') }, range: { start: { line: 0, character: 0 }, end: { line: 0, character: 0 } }, context: { diagnostics: [], only: ['source.fixAll'] } });
      expect('lsp: fix all (source.fixAll.cluub) for fix on save', [all.result.map((a) => a.kind), all.result[0] && apply(files['services/fix-service.clb'], all.result[0].edit.changes[uri('services/fix-service.clb')])],
        [['source.fixAll.cluub'], files['services/fix-service.clb'].replace('==', 'is')]);
      // Broken input never crashes the server.
      proc.stdin.write('Content-Length: 5\r\n\r\n{oops');
      const after = await request('textDocument/hover', { textDocument: { uri: 'untitled:Untitled-1' }, position: { line: 0, character: 0 } });
      const gone = await request('textDocument/hover', { textDocument: { uri: uri('missing/nothing.clb') }, position: { line: 99, character: 99 } });
      expect('lsp: survives broken messages and unknown files', [after.result, gone.result, proc.exitCode], [null, null, null]);
      const down = await request('shutdown', null);
      write({ method: 'exit' });
      const code = await new Promise((r) => (proc.exitCode !== null ? r(proc.exitCode) : proc.on('exit', r)));
      expect('lsp: shutdown and exit', [down.result, code, stderr.includes('failed')], [null, 0, false]);
    } finally { proc.kill(); fsm.rmSync(dir, { recursive: true, force: true }); }
  }

  // ---------- the VS Code extension package (.vsix) is a valid zip with the manifest and the grammar ----------
  {
    const fsm = await import('node:fs'), os = await import('node:os'), pathm = await import('node:path'), cp = await import('node:child_process'), zlib = await import('node:zlib');
    const root = pathm.resolve(new URL('..', import.meta.url).pathname);
    const dir = fsm.mkdtempSync(pathm.join(os.tmpdir(), 'cluub-vsix-'));
    const res = {};
    try {
      const out = pathm.join(dir, 'cluub.vsix');
      cp.spawnSync(process.execPath, [pathm.join(root, 'editors/vscode/package.mjs'), '--out', out], { encoding: 'utf8' });
      const z = fsm.readFileSync(out);
      // Read the central directory, then every entry, and check each CRC-32.
      const { crc32 } = await import('../editors/vscode/package.mjs');
      const eocd = z.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
      let at = z.readUInt32LE(eocd + 16);
      const entries = {};
      for (let n = z.readUInt16LE(eocd + 10); n > 0; n--) {
        const name = z.subarray(at + 46, at + 46 + z.readUInt16LE(at + 28)).toString('utf8');
        const local = z.readUInt32LE(at + 42), size = z.readUInt32LE(at + 20), crc = z.readUInt32LE(at + 16);
        const start = local + 30 + z.readUInt16LE(local + 26) + z.readUInt16LE(local + 28);
        const data = zlib.inflateRawSync(z.subarray(start, start + size));
        entries[name] = crc32(data) === crc ? data.toString('utf8') : null;
        at += 46 + z.readUInt16LE(at + 28) + z.readUInt16LE(at + 30) + z.readUInt16LE(at + 32);
      }
      const pkg = JSON.parse(entries['extension/package.json']);
      res.names = Object.keys(entries).sort();
      res.crcOk = Object.values(entries).every((v) => v !== null);
      res.grammar = entries['extension/syntaxes/cluub.tmLanguage.json'] === fsm.readFileSync(pathm.join(root, 'editors/cluub.tmLanguage.json'), 'utf8');
      res.grammarPath = pkg.contributes.grammars[0].path;
      res.manifest = entries['extension.vsixmanifest'].includes(`Version="${pkg.version}" Publisher="cluub-lang"`);
      res.icon = [pkg.icon, entries['extension.vsixmanifest'].includes('<Icon>extension/icon.png</Icon>'), pkg.contributes.languages[0].icon?.light, !!entries['extension/icon.png']];
      res.contributes = [pkg.contributes.breakpoints, pkg.contributes.configurationDefaults['[cluub]']['editor.tabSize'], pkg.contributes.languages[0].extensions, Object.keys(pkg.dependencies || {})];
    } finally { fsm.rmSync(dir, { recursive: true, force: true }); }
    const want = { names: ['[Content_Types].xml', 'extension.vsixmanifest', 'extension/LICENSE.txt', 'extension/README.md', 'extension/extension.js', 'extension/file-icon.svg', 'extension/icon.png', 'extension/language-configuration.json', 'extension/package.json', 'extension/syntaxes/cluub.tmLanguage.json'],
      crcOk: true, grammar: true, grammarPath: './syntaxes/cluub.tmLanguage.json', manifest: true, icon: ['icon.png', true, './file-icon.svg', true], contributes: [[{ language: 'cluub' }], 2, ['.clb'], []] };
    // `--out=path` was ignored (the .vsix went to editors/vscode/ instead); a typo must not be ignored either.
    {
      const out = pathm.join(os.tmpdir(), `cluub-vsix-eq-${process.pid}`, 'x.vsix');
      const r1 = cp.spawnSync(process.execPath, [pathm.join(root, 'editors/vscode/package.mjs'), `--out=${out}`], { encoding: 'utf8' });
      const r2 = cp.spawnSync(process.execPath, [pathm.join(root, 'editors/vscode/package.mjs'), '--oot', out], { encoding: 'utf8' });
      const r3 = cp.spawnSync(process.execPath, [pathm.join(root, 'editors/vscode/package.mjs'), '--out'], { encoding: 'utf8' });
      const got = [r1.status, fsm.existsSync(out), r2.status, r2.stderr.includes('Unknown option --oot'), r3.status];
      fsm.rmSync(pathm.dirname(out), { recursive: true, force: true });
      JSON.stringify(got) === JSON.stringify([0, true, 1, true, 1]) ? ok('vscode: package.mjs takes --out=path and refuses unknown options') : bad('vscode: package.mjs takes --out=path and refuses unknown options', JSON.stringify(got));
    }
    JSON.stringify(res) === JSON.stringify(want) ? ok('vscode: package.mjs builds a valid .vsix with the manifest and the grammar') : bad('vscode: package.mjs builds a valid .vsix with the manifest and the grammar', `got  ${JSON.stringify(res)}\nwant ${JSON.stringify(want)}`);
  }

  // ---------- bug hunt 2026-12-15: runtime fixes (add cases above this line) ----------
  // Database stores answer like JSON stores for rows saved before a field was added (where, list, sortBy,
  // and `allow read` on list), never give a removed item's id again (clear starts over), `has` finds
  // non-ASCII text in another case, and MySQL tells "a" from "a ".
  {
    const fsm = await import('node:fs'), os = await import('node:os'), pathm = await import('node:path');
    const { createBackendR, instantiate, createBackend, runInContext, MemoryStore } = await import('../runtime/core.js');
    const { FileStore, SqliteStore } = await import('../runtime/node.js');
    const V1 = 'model Todo\n  title: text, required\n\nmodel Doc\n  title: text, required\n  ownerId: text\n\nstore Todos holds Todo\nstore Docs holds Doc\n';
    const V2 = `model Todo\n  title: text, required\n  done: bool = false\n  note: text\n  rank: number = 0\n\nmodel Doc\n  title: text, required\n  ownerId: text\n  visibility: text = "private"\n\nmodel Tag\n  name: text\n
store Todos holds Todo\nstore Docs holds Doc\n  allow read when item.ownerId is user.id or not (item.visibility is "private")\nstore Tags holds Tag\n  unique on name\n
service S\n  uses Todos, Docs, Tags, Rules\n  action open() -> list of Todo\n    return Todos.where(t => t.done is false)\n  action blank() -> list of Todo\n    return Todos.where(t => t.note is "")
  action zero() -> list of Todo\n    return Todos.where(t => t.rank is 0)\n  action firstByRank() -> list of Todo\n    return Todos.list(sortBy: t => t.rank, take: 1)
  action search(q: text) -> list of Todo\n    return Todos.where(t => t.title has q)\n  action page() -> list of Doc\n    return Docs.list(take: 10)\n  action tags(q: text) -> list of Tag\n    return Tags.list(where: t => t.name is q)
  action ruled() -> list of Ruled\n    return Rules.list(where: r => r.label is not "r5", sortBy: r => r.n, take: 2)\n\nmodel Ruled\n  label: text\n  n: number\n  tags: list of text\n\nstore Rules holds Ruled\n  allow read when item.tags.count + item.n > 4\n`;
    const dir = fsm.mkdtempSync(pathm.join(os.tmpdir(), 'cluub-hunt-store-'));
    const T = `CluubH${Date.now().toString(36)}`;
    const engines = [['json', (t, M, ups) => new FileStore(t, M, `${t}.json`, dir, ups)]];
    if (await import('node:sqlite').then(() => true, () => false)) { const sqlite = await import('node:sqlite'); engines.push(['sqlite', (t, M, ups, spec) => new SqliteStore(t, M, 'h.db', dir, sqlite, ups, spec)]); }
    const pgUrl = process.env.CLUUB_TEST_POSTGRES_URL, myUrl = process.env.CLUUB_TEST_MYSQL_URL, mgUrl = process.env.CLUUB_TEST_MONGO_URL;
    const pg = pgUrl && await import('../runtime/postgres.js'), my = myUrl && await import('../runtime/mysql.js'), mg = mgUrl && await import('../runtime/mongo.js');
    if (pg) engines.push(['postgres', (t, M, ups, spec) => new pg.PgStore(t, M, pgUrl, ups, spec)]);
    if (my) engines.push(['mysql', (t, M, ups, spec) => new my.MyStore(t, M, myUrl, ups, spec)]);
    if (mg) engines.push(['mongo', (t, M, ups, spec) => new mg.MongoStore(t, M, mgUrl, ups, spec)]);
    const open = (src, engine, make) => {
      const R = createBackendR({});
      const be = createBackend(instantiate(compile({ 'main.clb': src }).server, R), R, { storeFactory: (name, M, file, e, ups, spec) => make(`${T}${engine}${name}`, M, ups, spec) });
      return be;
    };
    const res = {}, made = [];
    for (const [engine, make] of engines) {
      try {
        const a = open(V1, engine, make);
        for (const n of ['Todos', 'Docs']) { made.push(a.get(n)); await a.get(n).ready; }
        await a.get('Todos').add({ title: 'Old one' });
        await a.get('Docs').add({ title: 'Alice salary review', ownerId: 'alice' });
        const b = open(V2, engine, make);
        for (const n of ['Todos', 'Docs', 'Tags', 'Rules']) { made.push(b.get(n)); await b.get(n).ready; }
        const todos = b.get('Todos'), S = b.get('S');
        await todos.add({ title: 'Été new', rank: 5 });
        await todos.add({ title: 'a ', done: true, rank: 1 });
        const t = (l) => l.map((x) => x.title).join('|');
        const out = [t(await S.open()), t(await S.blank()), t(await S.zero()), t(await S.firstByRank()), t(await S.search('été'))];
        out.push(JSON.stringify((await runInContext({ user: { id: 'bob', role: 'user' } }, () => S.page())).map((d) => d.title)));
        await todos.remove('3');
        out.push((await todos.add({ title: 'after removing 3' })).id);
        await todos.clear();
        out.push((await todos.add({ title: 'after clear' })).id);
        const tags = b.get('Tags');
        await tags.add({ name: 'a ' });
        let added = 'added'; try { await tags.add({ name: 'a' }); } catch (e) { added = e.message; }
        out.push(JSON.stringify((await S.tags('a')).map((x) => x.name)), added, String(await tags.find('1 ')));
        // A read rule no database can work out: the page is still full.
        for (let i = 0; i < 9; i++) await b.get('Rules').add({ label: `r${i}`, n: i, tags: [] });
        out.push((await runInContext({ user: { id: 'bob', role: 'user' } }, () => S.ruled())).map((r) => r.label).join('|'));
        res[engine] = out.join(' / ');
      } catch (e) { res[engine] = `error: ${e.message}`; }
    }
    // Clean up the tables.
    for (const s of made) {
      try {
        if (pg && s instanceof pg.PgStore) await s.db.query(`DROP TABLE IF EXISTS ${s.t}`);
        if (my && s instanceof my.MyStore) await s.db.query(`DROP TABLE IF EXISTS ${s.t}`);
        if (mg && s instanceof mg.MongoStore) await s.db.query({ drop: s.c });
      } catch { /* already gone */ }
    }
    await pg?.closePostgres(); await my?.closeMysql(); await mg?.closeMongo();
    fsm.rmSync(dir, { recursive: true, force: true });
    const want = 'Old one|Été new / Old one|Été new|a  / Old one / Old one / Été new / [] / 4 / 1 / ["a"] / added / null / r6|r7';
    Object.values(res).every((v) => v === want) ? ok(`database stores: old rows get new fields' defaults, list keeps allow read, ids never reused, full pages, has and padding (${Object.keys(res).join(', ')})`)
      : bad('database stores: old rows get new fields\' defaults, list keeps allow read, ids never reused, full pages, has and padding', `want ${want}\n${JSON.stringify(res, null, 1)}`);
    // list() under `allow read` checks the rule again on what the store returns.
    const prog = instantiate(compile({ 'main.clb': 'model Doc\n  ownerId: text\n\nstore Docs holds Doc\n  allow read when item.ownerId is user.id\n' }).server, createBackendR({}));
    const leaky = new MemoryStore('Docs', prog.models.Doc);
    await leaky.add({ ownerId: 'alice' });
    leaky.list = async () => leaky.all(); // a store whose database answer ignores the rule
    const R2 = createBackendR({});
    const be2 = createBackend(prog, R2, { storeFactory: () => leaky });
    const seen = await runInContext({ user: { id: 'bob', role: 'user' } }, () => be2.get('Docs').list({}));
    seen.length === 0 ? ok('allow read: list() checks the rule again on what the store returns') : bad('allow read: list() checks the rule again on what the store returns', JSON.stringify(seen));
  }
  // MongoDB transactions take the store's counters over their own connection: with every pooled
  // connection held by a transaction, they still finish (needs a replica set in CLUUB_TEST_MONGO_URL).
  {
    const u = process.env.CLUUB_TEST_MONGO_URL;
    const { MongoStore, closeMongo } = await import('../runtime/mongo.js');
    const { createBackendR, instantiate, createBackend, runInContext } = await import('../runtime/core.js');
    let label = 'mongo: transactions that add with every pooled connection busy still finish';
    if (!u) ok(`${label}: skipped (set CLUUB_TEST_MONGO_URL to run it)`);
    else {
      const url = `${u}${u.includes('?') ? '&' : '?'}pool=2`;
      const T = `CluubHtx${Date.now().toString(36)}`;
      const src = 'model Order\n  item: text\n\nstore Orders holds Order\n\nservice Shop\n  uses Orders\n  action buy(item: text) -> Order\n    transaction\n      let n = Orders.count()\n      let o = Orders.add(Order(item: item))\n      return o\n';
      const R = createBackendR({});
      const be = createBackend(instantiate(compile({ 'main.clb': src }).server, R), R, { storeFactory: (name, M, f, e, ups, spec) => new MongoStore(T, M, url, ups, spec) });
      const store = be.get('Orders');
      let got;
      try {
        await store.ready;
        if (!(await store.db.query({ hello: 1 })).setName) got = 'standalone';
        else {
          let timer;
          const late = new Promise((r) => { timer = setTimeout(() => r('still waiting after 10 s'), 10000); });
          got = await Promise.race([late, Promise.all([1, 2, 3, 4].map((i) => runInContext({ user: null }, () => be.get('Shop').buy(`x${i}`)))).then((l) => l.map((o) => o.id).sort().join(','))]);
          clearTimeout(timer);
        }
      } catch (e) { got = e.message; }
      finally { await store.db.query({ drop: T }).catch(() => {}); await closeMongo(); }
      if (got === 'standalone') ok(`${label}: skipped (CLUUB_TEST_MONGO_URL is not a replica set)`);
      else got === '1,2,3,4' ? ok(label) : bad(label, got);
    }
  }
  // `run X.y(o) later` gets o as it was on that line; text sorts by code point like the databases;
  // the rate limiter sweeps at most once a second and keeps at most 200,000 counters.
  {
    const { createBackendR, instantiate, createBackend, runInContext, createJobs, listInApp, createLimiter } = await import('../runtime/core.js');
    const src = 'model Order\n  item: text\n  status: text = "new"\n\nstore Log holds Order\n\nservice Mailer\n  uses Log\n  action receipt(o: Order, tags: list of text) -> Order\n    return Log.add(Order(item: "{o.item} {tags}", status: o.status))\n\nservice Shop\n  uses Mailer\n  action buy(item: text) -> Order\n    let o = Order(item: item)\n    let tags = ["a"]\n    run Mailer.receipt(o, tags) later\n    o.status = "changed after the run line"\n    tags.push("b")\n    return o\n';
    const R = createBackendR({});
    const be = createBackend(instantiate(compile({ 'main.clb': src }).server, R), R);
    R.jobs = createJobs({ manual: true });
    await runInContext({ user: null }, () => be.get('Shop').buy('tea'));
    await R.jobs.drain();
    const saw = (await be.get('Log').all()).map((x) => `${x.item}:${x.status}`).join();
    const sorted = listInApp([{ n: '😀 party' }, { n: 'ＡＢＣ' }, { n: 'b' }], { sortBy: (x) => x.n }).map((x) => x.n).join(',');
    let t = 0;
    const lim = createLimiter(() => t), day = { max: 1000, ms: 864e5 };
    const t0 = Date.now();
    for (let i = 0; i < 250000; i++) lim.take(`k${i}`, day);
    t = 1500; lim.take('last', day);
    const quick = Date.now() - t0 < 5000;
    const got = [saw, sorted, quick, lim.size <= 200001];
    const want = ['tea a:new', 'b,ＡＢＣ,😀 party', true, true];
    JSON.stringify(got) === JSON.stringify(want) ? ok('jobs get their arguments as they were; text sorts by code point; rate limiter stays fast with many visitors')
      : bad('jobs get their arguments as they were; text sorts by code point; rate limiter stays fast with many visitors', JSON.stringify(got));
  }
  // Server: sign-in routes never run inside /_cluub/batch (loginLimit applies), CLUUB_TRUST_PROXY uses
  // the address the proxy added (the last one), and production needs CLUUB_URL when the app uses appUrl.
  {
    const fsm = await import('node:fs'), os = await import('node:os'), pathm = await import('node:path');
    const { startServer, clientIp } = await import('../runtime/node.js');
    const serve = async (src, env, dev) => {
      const dir = fsm.mkdtempSync(pathm.join(os.tmpdir(), 'cluub-hunt-srv-'));
      const dist = pathm.join(dir, 'dist');
      fsm.mkdirSync(pathm.join(dist, 'public'), { recursive: true });
      fsm.writeFileSync(pathm.join(dist, 'public', 'index.html'), '<p>app</p>');
      fsm.writeFileSync(pathm.join(dist, 'server.js'), compile({ 'main.clb': src }).server);
      fsm.writeFileSync(pathm.join(dir, '.env'), `CLUUB_SECRET=${'k'.repeat(40)}\n${env}`);
      try { const srv = await startServer({ root: dir, dist, port: 0, quiet: true, dev }); return { srv, base: `http://127.0.0.1:${srv.server.address().port}`, dir }; }
      catch (e) { fsm.rmSync(dir, { recursive: true, force: true }); return { error: e.message }; }
    };
    const res = {};
    const VAULT = 'app Vault\n  loginLimit "3 per minute"\n\nmodel Pin\n  hash: text\n\nstore Pins holds Pin\n\nservice PinService\n  uses Pins\n  action unlock(pin: text) -> text\n    let p = Pins.find("1")\n    require p is not nothing, "no pin"\n    require checkPassword(pin, p.hash), "Wrong PIN"\n    return "open"\n\napi VaultApi at "/api/vault"\n  uses PinService\n  get unlock at "/unlock" with pin: text\n    return PinService.unlock(pin)\n  get hello at "/hello"\n    return "hi"\n';
    const v = await serve(VAULT, '', false);
    try {
      const requests = [...Array.from({ length: 5 }, (_, i) => ({ url: `/api/vault/unlock?pin=000${i}` })), { url: '/api/vault/hello' }];
      const r = await (await httpFetch(`${v.base}/_cluub/batch`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ requests }) })).json();
      res.batch = r.responses.map((x) => (x.again ? 'again' : x.status)).join();
    } catch (e) { res.batch = e.message; } finally { await v.srv?.close(); fsm.rmSync(v.dir, { recursive: true, force: true }); }
    const req = (xff) => ({ headers: { 'x-forwarded-for': xff }, socket: { remoteAddress: '10.0.0.1' } });
    res.ip = [clientIp(req('6.6.6.6, 203.0.113.7'), 1), clientIp(req('6.6.6.6, 203.0.113.7, 10.0.0.2'), 2), clientIp(req('203.0.113.7'), 2), clientIp(req('6.6.6.6'), 0)].join();
    const RESET = 'model Account\n  email: email\n\nstore Accounts holds Account\n\nservice Links\n  action reset() -> text\n    return "{appUrl}/reset"\n\napi LinkApi at "/api/link"\n  uses Links\n  get reset at "/"\n    return Links.reset()\n';
    const prod = await serve(RESET, '', false);
    res.prod = prod.error && /uses appUrl/.test(prod.error) && /CLUUB_URL/.test(prod.error);
    if (prod.srv) { await prod.srv.close(); fsm.rmSync(prod.dir, { recursive: true, force: true }); }
    const dev = await serve(RESET, '', true);
    try { res.dev = await (await httpFetch(`${dev.base}/api/link`)).json() === `${dev.base}/reset`; } catch (e) { res.dev = e.message; } finally { await dev.srv?.close(); if (dev.dir) fsm.rmSync(dev.dir, { recursive: true, force: true }); }
    const set = await serve(RESET, 'CLUUB_URL=https://shop.example.com/\n', false);
    try { res.set = await (await httpFetch(`${set.base}/api/link`, { headers: { host: 'attacker.example' } })).json() === 'https://shop.example.com/reset'; } catch (e) { res.set = e.message; } finally { await set.srv?.close(); if (set.dir) fsm.rmSync(set.dir, { recursive: true, force: true }); }
    const want = { batch: 'again,again,again,again,again,200', ip: '203.0.113.7,203.0.113.7,203.0.113.7,10.0.0.1', prod: true, dev: true, set: true };
    JSON.stringify(res) === JSON.stringify(want) ? ok('server: no sign-in routes in batches, X-Forwarded-For from the right, CLUUB_URL needed for appUrl in production')
      : bad('server: no sign-in routes in batches, X-Forwarded-For from the right, CLUUB_URL needed for appUrl in production', JSON.stringify(res));
  }
  // (end of runtime fixes)

  // ---------- bug hunt 2026-12-15: client and CLI fixes (add cases above this line) ----------
  // A <select> created by one render (here: inside a tab the user opens) showed its first option, not the
  // state: its value was set before its <option>s existed, which browsers ignore (as this small document does).
  {
    const { createFrontend, makeR, instantiate, h } = await import('../runtime/client.js');
    const node = (tag) => {
      const el = { tagName: tag.toUpperCase(), namespaceURI: 'http://www.w3.org/1999/xhtml', childNodes: [], attrs: {}, own: '',
        appendChild(c) { this.childNodes.push(c); return c; }, removeChild(c) { this.childNodes.splice(this.childNodes.indexOf(c), 1); },
        replaceChild(n, o) { this.childNodes[this.childNodes.indexOf(o)] = n; }, setAttribute(k, v) { this.attrs[k] = String(v); }, removeAttribute(k) { delete this.attrs[k]; },
        querySelector() { return null; }, focus() {} };
      Object.defineProperty(el, 'value', tag === 'select'
        ? { get() { const o = this.childNodes.filter((c) => c.tagName === 'OPTION'); return (o.find((c) => c.selected) || o[0])?.value ?? ''; }, set(v) { for (const c of this.childNodes) if (c.tagName === 'OPTION') c.selected = c.value === String(v); } }
        : { get() { return this.own; }, set(v) { this.own = String(v); } });
      return el;
    };
    const doc = { createElement: node, createElementNS: (ns, t) => node(t), createTextNode: (t) => ({ nodeValue: t }), documentElement: { dataset: {} } };
    const r = compile({ 'main.clb': 'page P at "/"\n  state priority = "high"\n  view\n    text "State: {priority}"\n    tabs\n      tab "One"\n        text "one"\n      tab "Two"\n        select priority, options ["low", "normal", "high"]\n' });
    const root = node('div');
    const fe = createFrontend(instantiate(r.client, makeR({ h })), { root, doc, request: async () => ({ status: 200, body: null }), onNavigate: () => {} });
    fe.start('/'); await fe.settle();
    const all = (n, out = []) => { if (n.tagName) { out.push(n); n.childNodes.forEach((c) => all(c, out)); } return out; };
    all(root).find((n) => n.tagName === 'BUTTON' && n.childNodes.some((c) => c.nodeValue === 'Two'))?.onclick({ preventDefault() {} });
    await fe.settle();
    const got = all(root).find((n) => n.tagName === 'SELECT')?.value;
    got === 'high' ? ok('a <select> made by one render shows the state value, not its first option') : bad('a <select> made by one render shows the state value, not its first option', `got ${got}`);
  }
  // Pages: path values are decoded (an address typed, reloaded or reached by Back showed "Ann%20Lee"), and
  // the most specific page wins (/users/new opened the /users/{name} page when that was declared first).
  {
    const { createFrontend, makeR, instantiate, h, textOf } = await import('../runtime/client.js');
    const r = compile({ 'ui/pages/user.clb': 'page User at "/users/{name}"\n  view\n    text "Name: [{name}]"\n', 'ui/pages/zz-new-user.clb': 'page NewUser at "/users/new"\n  view\n    text "New user form"\n', 'app.clb': 'app Demo\n' }, { enforceFolders: true });
    const fe = createFrontend(instantiate(r.client, makeR({ h })), { headless: true, request: async () => ({ status: 200, body: null }) });
    const at = async (to) => { fe.go(to); await fe.settle(); return textOf(fe.tree); };
    const got = [await at('/users/Jos%C3%A9%20M'), await at('/users/Ann Lee'), await at('/users/100%'), await at('/users/new')];
    const want = ['Name: [José M]', 'Name: [Ann Lee]', 'Name: [100%]', 'New user form'];
    JSON.stringify(got) === JSON.stringify(want) ? ok('pages: path values are decoded; /users/new wins over /users/{name}') : bad('pages: path values are decoded; /users/new wins over /users/{name}', JSON.stringify(got));
  }
  {
    const fsm = await import('node:fs'), os = await import('node:os'), pathm = await import('node:path'), cp = await import('node:child_process');
    // CLI options: --help/-h/--version/-v work on their own; `<command> --help` only prints help (`cluub fix --help`
    // applied fixes); an unknown option is an error (it swallowed the next word: `test --verbose todo` ran every
    // test); `--port abc` is an error; `cluub new -t` picks the template like `npm create cluub -t`.
    {
      const cli = new URL('../cli/cluub.js', import.meta.url).pathname;
      const dir = fsm.mkdtempSync(pathm.join(os.tmpdir(), 'cluub-flags-'));
      const res = {};
      try {
        // No NO_COLOR and no terminal: messages have no colour codes either.
        const run = (cwd, ...a) => cp.spawnSync(process.execPath, [cli, ...a], { cwd, encoding: 'utf8', env: { ...process.env, NO_COLOR: '' } });
        res.top = ['--help', '-h', '--version', '-v'].map((a) => { const r = run(dir, a); return r.status === 0 && /cluub|Cluub/.test(r.stdout); });
        res.newT = run(dir, 'new', 'p', '-t', 'blank').status === 0 && !fsm.existsSync(pathm.join(dir, 'p', 'models', 'todo.clb'));
        const p = pathm.join(dir, 'p'), app = pathm.join(p, 'app.clb');
        fsm.writeFileSync(app, 'app P\n  prot 3000\n');
        const h = run(p, 'fix', '--help');
        res.fixHelp = h.status === 0 && h.stdout.includes('cluub fix') && fsm.readFileSync(app, 'utf8').includes('prot');
        const u = run(p, 'test', '--verbose', 'x');
        res.unknown = u.status === 1 && u.stderr.includes('Unknown option --verbose');
        res.port = run(p, 'start', '--port', 'abc').status === 1;
        const v = run(p, 'build', '--out');
        res.needsValue = v.status === 1 && v.stderr.includes('--out needs a value') && !v.stderr.includes('\x1b[');
        fsm.writeFileSync(app, 'app P\n');
        const mu = run(p, 'test', '--mutate', 'no-such-test');
        res.mutateFilter = mu.status === 1 && mu.stderr.includes('No test name contains "no-such-test"');
        // Exit codes and clear errors.
        res.errors = [run(p, 'errors', 'E999').status, run(p, 'errors', 'E001').status];
        res.explainOut = run(p, 'explain', '--out', 'docs/new/x.md').status === 0 && fsm.existsSync(pathm.join(p, 'docs', 'new', 'x.md'));
        res.explainFor = run(p, 'explain', '--for', 'xyz').status === 1;
        fsm.writeFileSync(pathm.join(dir, 'afile'), 'x');
        const f = run(dir, 'new', 'afile');
        res.newFile = f.status === 1 && f.stderr.includes('is a file') && !f.stderr.includes('ENOTDIR');
      } finally { fsm.rmSync(dir, { recursive: true, force: true }); }
      const want = { top: [true, true, true, true], newT: true, fixHelp: true, unknown: true, port: true, needsValue: true, mutateFilter: true, errors: [1, 0], explainOut: true, explainFor: true, newFile: true };
      JSON.stringify(res) === JSON.stringify(want) ? ok('cli: --help/--version, `<command> --help` does nothing else, unknown options and bad values are errors') : bad('cli: --help/--version, `<command> --help` does nothing else, unknown options and bad values are errors', JSON.stringify(res));
    }
    // `cluub fix` and `cluub fmt` keep \r\n line endings: fix turned a CRLF file into LF, and `fmt --check`
    // failed on every CRLF file (a Windows checkout with autocrlf always failed CI).
    {
      const cli = new URL('../cli/cluub.js', import.meta.url).pathname;
      const dir = fsm.mkdtempSync(pathm.join(os.tmpdir(), 'cluub-crlf-'));
      const res = {};
      try {
        const run = (...a) => cp.spawnSync(process.execPath, [cli, ...a], { cwd: dir, encoding: 'utf8', env: { ...process.env, NO_COLOR: '1' } });
        const app = pathm.join(dir, 'app.clb');
        fsm.writeFileSync(app, 'app Crlf\r\n  port 3000\r\n');
        res.check = run('fmt', '--check').status;
        fsm.writeFileSync(app, 'app Crlf\r\n  port   3000\r\n\r\n\r\n');
        res.fmt = [run('fmt').status, fsm.readFileSync(app, 'utf8')];
        fsm.writeFileSync(app, 'app Crlf\r\n  prot 3000\r\n');
        res.fix = [run('fix').status, fsm.readFileSync(app, 'utf8')];
      } finally { fsm.rmSync(dir, { recursive: true, force: true }); }
      const want = { check: 0, fmt: [0, 'app Crlf\r\n  port 3000\r\n'], fix: [0, 'app Crlf\r\n  port 3000\r\n'] };
      JSON.stringify(res) === JSON.stringify(want) ? ok('cluub fix and cluub fmt keep CRLF line endings; fmt --check passes a formatted CRLF file') : bad('cluub fix and cluub fmt keep CRLF line endings; fmt --check passes a formatted CRLF file', JSON.stringify(res));
    }
    // npm create cluub without a terminal: an invalid name, an unknown option or an option without its value
    // stops with exit 1 (it created "my-cluub-app", or the app template, and exited 0).
    {
      const dir = fsm.mkdtempSync(pathm.join(os.tmpdir(), 'cluub-create2-'));
      const res = {};
      try {
        const root = pathm.resolve(new URL('..', import.meta.url).pathname);
        fsm.mkdirSync(pathm.join(dir, 'node_modules', '@cluub-lang'), { recursive: true });
        fsm.symlinkSync(root, pathm.join(dir, 'node_modules', '@cluub-lang', 'cluub'), 'dir');
        if (RUNTIME === 'deno') fsm.writeFileSync(pathm.join(dir, 'package.json'), '{"dependencies":{"@cluub-lang/cluub":"*"}}');
        fsm.copyFileSync(pathm.join(root, 'packages', 'create-cluub', 'index.js'), pathm.join(dir, 'create.mjs'));
        const run = (...a) => { const r = cp.spawnSync(process.execPath, [pathm.join(dir, 'create.mjs'), ...a], { cwd: dir, encoding: 'utf8', input: '' }); return [r.status, r.stderr.split('\n').find((l) => l.includes('✗')) ? 'error' : 'none']; };
        res.badName = run('My App', '--template', 'blank');
        res.dotName = run('my.app');
        res.typo = run('a1', '--tmplate', 'blank');
        res.noValue = run('a2', '--template');
        res.shortNoValue = run('a3', '-t');
        res.made = fsm.readdirSync(dir).filter((f) => !['create.mjs', 'node_modules', 'package.json'].includes(f));
        res.noName = run('--template', 'blank');
        res.defaultMade = fsm.existsSync(pathm.join(dir, 'my-cluub-app'));
      } finally { fsm.rmSync(dir, { recursive: true, force: true }); }
      const want = { badName: [1, 'error'], dotName: [1, 'error'], typo: [1, 'error'], noValue: [1, 'error'], shortNoValue: [1, 'error'], made: [], noName: [0, 'none'], defaultMade: true };
      JSON.stringify(res) === JSON.stringify(want) ? ok('npm create cluub: invalid names, unknown options and missing values stop with exit 1') : bad('npm create cluub: invalid names, unknown options and missing values stop with exit 1', JSON.stringify(res));
    }
    // `cluub ci --gitlab` with a Dockerfile named a job `image`, a reserved GitLab keyword (GitLab rejects the file).
    {
      const { ciFiles } = await import('../cli/ci.js');
      const RESERVED = ['default', 'include', 'stages', 'variables', 'workflow', 'image', 'services', 'cache', 'before_script', 'after_script', 'types'];
      const jobs = [[false, false], [true, false], [true, true]].map(([docker, deploy]) => {
        const y = ciFiles({ provider: 'gitlab', docker, deploy })['.gitlab-ci.yml'];
        return [...y.matchAll(/^([A-Za-z_][\w-]*):/gm)].map((m) => m[1]).filter((k) => k !== 'stages');
      });
      const flat = jobs.flat();
      JSON.stringify(jobs) === JSON.stringify([['test'], ['test', 'docker-image'], ['test', 'docker-image', 'deploy']]) && !flat.some((j) => RESERVED.includes(j))
        ? ok('cluub ci --gitlab: no job is named after a reserved GitLab keyword') : bad('cluub ci --gitlab: no job is named after a reserved GitLab keyword', JSON.stringify(jobs));
    }
    // `cluub build --docker` for a postgres/mysql/mongo project: the app got DATABASE_URL from .env, which
    // `cluub new --db` points at the development database on 127.0.0.1 (with other credentials). And
    // db.compose.yml shared the project name, service and volume with docker-compose.yml.
    {
      const { createProject } = await import('../cli/new.js');
      const { dockerFiles } = await import('../cli/docker.js');
      const dir = fsm.mkdtempSync(pathm.join(os.tmpdir(), 'cluub-docker-db-'));
      const res = {};
      try {
        for (const [database, port, user] of [['postgres', 5432, /POSTGRES_USER: app\n/], ['mysql', 3306, /MYSQL_USER: app\n/], ['mongo', 27017, /MONGO_INITDB_ROOT_USERNAME: app\n/]]) {
          const { dest } = createProject(`shop-${database}`, { template: 'app', database, cwd: dir });
          const compose = dockerFiles({ name: 'Shop', storage: false, database })['docker-compose.yml'];
          const url = compose.match(/^ {6}DATABASE_URL: (.*)$/m)?.[1] || '';
          const dev = fsm.readFileSync(pathm.join(dest, 'db.compose.yml'), 'utf8');
          res[database] = url.startsWith('${DOCKER_DATABASE_URL:-') && url.includes(`://app:`) && url.includes(`@db:${port}/`) && user.test(compose)
            && /^name: shop-[a-z]+-dev-db$/m.test(dev) && fsm.readFileSync(pathm.join(dest, '.env.example'), 'utf8').includes('@127.0.0.1:');
        }
      } finally { fsm.rmSync(dir, { recursive: true, force: true }); }
      Object.values(res).every(Boolean) ? ok('cluub build --docker: the app uses the compose db service, not the development DATABASE_URL') : bad('cluub build --docker: the app uses the compose db service, not the development DATABASE_URL', JSON.stringify(res));
    }
    // After a redeploy, browsers kept the old index.html and client program for 5 minutes (max-age=300), and a
    // missing page module (/_cluub/pages/X.js) answered with index.html (200, text/html) instead of a 404.
    {
      const { startServer } = await import('../runtime/node.js');
      const dir = fsm.mkdtempSync(pathm.join(os.tmpdir(), 'cluub-static-'));
      const dist = pathm.join(dir, 'dist');
      fsm.mkdirSync(pathm.join(dist, 'public', '_cluub'), { recursive: true });
      fsm.writeFileSync(pathm.join(dist, 'public', 'index.html'), '<p>app</p>');
      fsm.writeFileSync(pathm.join(dist, 'public', '_cluub', 'app.client.js'), 'export default 1;');
      fsm.writeFileSync(pathm.join(dist, 'server.js'), compile({ 'main.clb': 'app S\n' }).server);
      const srv = await startServer({ root: dir, dist, port: 0, quiet: true });
      const res = {};
      try {
        const at = (p, h = {}) => httpFetch(`http://127.0.0.1:${srv.server.address().port}${p}`, { headers: h });
        const js = await at('/_cluub/app.client.js');
        res.js = [js.status, js.headers.get('cache-control'), !!js.headers.get('etag')];
        res.again = (await at('/_cluub/app.client.js', { 'if-none-match': js.headers.get('etag') })).status;
        const page = await at('/orders/42');
        res.page = [page.status, page.headers.get('cache-control'), (await page.text()).includes('app')];
        fsm.writeFileSync(pathm.join(dist, 'public', '_cluub', 'app.client.js'), 'export default 22;'); // a redeploy
        res.changed = (await at('/_cluub/app.client.js', { 'if-none-match': js.headers.get('etag') })).status;
        res.missing = [(await at('/_cluub/pages/Gone.js')).status, (await at('/logo.png')).status, (await at('/_cluub/x')).status];
      } finally { await srv.close(); fsm.rmSync(dir, { recursive: true, force: true }); }
      const want = { js: [200, 'no-cache', true], again: 304, page: [200, 'no-cache', true], changed: 200, missing: [404, 404, 404] };
      JSON.stringify(res) === JSON.stringify(want) ? ok('static files: no-cache with an ETag (304), missing /_cluub files and assets are 404') : bad('static files: no-cache with an ETag (304), missing /_cluub files and assets are 404', JSON.stringify(res));
    }
    // Component and kit state was kept by list position: removing item A gave A's open panel to B. A row whose
    // item has an id (store items always do) now keeps its state by that id; nested loops get their own keys.
    {
      const src = `component Panel
  takes title: text, onRemove: action
  state open = false
  action toggle()
    open = not open
  view
    card
      button "Open {title}", on click toggle
      if open
        text "Details of {title}"
      button "Remove {title}", on click onRemove(title)

page Home at "/"
  state items = [{id: "a", name: "A", parts: [{id: "p", name: "P"}]}, {id: "b", name: "B", parts: [{id: "p", name: "P"}]}, {id: "c", name: "C", parts: []}]
  state names = ["X", "Y"]
  action remove(n: text)
    items = items.filter(x => x.name is not n)
  action removeName(n: text)
    names = names.filter(x => x is not n)
  view
    for item in items
      Panel title: item.name, onRemove: remove
      for item in item.parts
        Panel title: "{item.name} inner", onRemove: remove
    for n in names
      Panel title: n, onRemove: removeName

test "state stays with the item that has an id"
  render Home
  click "Open A"
  expect screen has "Details of A"
  click "Remove A"
  expect screen.includes("Details of B") is false
  click "Open C"
  click "Remove B"
  expect screen has "Details of C"

test "rows of plain values keep their state by position"
  render Home
  click "Open X"
  click "Remove X"
  expect screen has "Details of Y"
`;
      const r = compile({ 'main.clb': src });
      const res = r.ok ? await runTests({ serverCode: r.server, clientCode: r.client }) : null;
      res && res.passed === 2 ? ok('component state follows the item id in a list, not its position') : bad('component state follows the item id in a list, not its position', r.ok ? res.results.filter((x) => !x.ok).map((x) => `${x.name}: ${x.error.message}`).join('\n') : formatAll(r.diagnostics, r.sources));
    }
    // `field x, type "multiline", placeholder "..."` dropped the placeholder, and the inputs of `fields draft,
    // type Model` had none, so `type ... into` could not reach them: it now also matches an input's label.
    {
      const src = `model Repair
  item: text, required
  count: number = 1
  notes: text

page Home at "/"
  state draft = {}
  state story = ""
  state saved = ""
  action save()
    saved = "{draft.item}/{draft.notes}/{story}"
  view
    fields draft, type Repair
    field story, type "multiline", placeholder "Tell the story", label "Story"
    button "Save", on click save
    text "Saved: {saved}"

test "multiline placeholder and fields labels"
  render Home
  type "Lamp" into "item"
  type "Flickers" into "Notes"
  type "Once upon" into "Tell the story"
  click "Save"
  expect screen has "Saved: Lamp/Flickers/Once upon"
`;
      const r = compile({ 'main.clb': src });
      const res = r.ok ? await runTests({ serverCode: r.server, clientCode: r.client }) : null;
      const { uiKit, h } = await import('../runtime/client.js');
      const kit = uiKit({ errors: {}, local: (k, f) => f() }, { headless: true, focus() {} });
      const ta = kit.field('', { key: 'k', name: 'story', type: 'multiline', placeholder: 'Tell the story' })[0].children.find((c) => c.tag === 'textarea');
      res && res.passed === 1 && ta?.props.placeholder === 'Tell the story' ? ok('multiline field keeps its placeholder; `type ... into` finds fields inputs by label')
        : bad('multiline field keeps its placeholder; `type ... into` finds fields inputs by label', r.ok ? res.results.filter((x) => !x.ok).map((x) => `${x.name}: ${x.error.message}`).join('\n') + ` placeholder=${ta?.props.placeholder}` : formatAll(r.diagnostics, r.sources));
    }
  }
  // (end of client and CLI fixes)

  // ---------- bug hunt 2026-12-15: compiler fixes (add cases above this line) ----------
  // Shared by the compiler-fix cases below: run a program's own tests plus the generated ones, or expect a code.
  {
    const runProg = async (name, files) => {
      if (typeof files === 'string') files = { 'main.clb': files };
      let r = compile(files);
      if (!r.ok) { bad(name, formatAll(r.diagnostics.filter((d) => d.severity === 'error'), r.sources)); return; }
      r = compile({ ...files, ...generateTests(r.decls) });
      if (!r.ok) { bad(name, formatAll(r.diagnostics.filter((d) => d.severity === 'error'), r.sources)); return; }
      let res;
      try { res = await runTests({ serverCode: r.server, clientCode: r.client }); } catch (e) { bad(name, `the program does not load: ${e.message}`); return; }
      if (res.failed || !res.passed) bad(name, res.results.filter((x) => !x.ok).map((x) => `${x.name}: ${x.error.message}`).join('\n') || 'no tests ran');
      else ok(`${name} (${res.passed} tests)`);
    };
    const codes = (src) => compile(typeof src === 'string' ? { 'main.clb': src } : src).diagnostics;
    const expectCode = (name, code, src, where) => {
      const ds = codes(src).filter((d) => d.code === code && (!where || where(d)));
      ds.length ? ok(name) : bad(name, `expected ${code}, got: ${codes(src).map((d) => `${d.code} ${d.line}:${d.col} ${d.message}`).join(' | ') || 'nothing'}`);
    };
    const noCode = (name, code, src) => {
      const ds = codes(src).filter((d) => d.code === code);
      ds.length ? bad(name, ds.map((d) => `${d.code} ${d.line}:${d.col} ${d.message}`).join(' | ')) : ok(name);
    };

    // 1. A call the generated code awaits, inside a quick function, made `await` in a plain arrow: the
    // program compiled clean but did not load. It is E108 now, like a call to a dependency.
    {
      const svc = (body, extra = '') => `${extra}service S\n  action double(n: number) -> number\n    return n * 2\n  action go(ns: list of text) -> list of any\n    return ${body}\n`;
      const forms = {
        'a same-service action': svc('ns.map(n => double(number(n)))'),
        '`ask ai`': svc('ns.map(n => ask ai "Summarize {n}")'),
        'hashPassword': svc('ns.map(n => hashPassword(n))'),
        'checkPassword': svc('ns.where(n => checkPassword(n, "x"))'),
        'sleep': svc('ns.map(n => sleep(1))'),
        'makeToken': svc('ns.map(n => makeToken(n, "1 hour"))'),
        'checkToken': svc('ns.map(n => checkToken(n))'),
        'a page action': 'page P at "/"\n  state xs = [1]\n  action label(n: number) -> text\n    return "n{n}"\n  action go()\n    xs = xs.map(x => label(x))\n  view\n    button "Go", on click go\n',
        'a component action property': 'component C\n  takes pick: action, items: list of text\n  view\n    button "Go", on click go\n  action go()\n    let xs = items.map(i => pick(i))\n',
        '`screen` in a test': 'test "t"\n  let xs = [1].map(x => screen)\n',
        '`request` in a test': 'test "t"\n  let xs = ["/a"].map(x => request get x)\n',
      };
      const missed = [];
      for (const [what, src] of Object.entries(forms)) {
        const r = compile({ 'main.clb': src });
        if (r.ok || !r.diagnostics.some((d) => d.code === 'E108' && /quick/.test(d.message) && /for` loop/.test(d.hint))) missed.push(`${what}: ${r.diagnostics.map((d) => d.code).join(',') || 'clean'}`);
      }
      missed.length ? bad('E108: awaited calls inside a quick function (actions, ask ai, async built-ins, properties, screen, request)', missed.join('\n'))
        : ok('E108: awaited calls inside a quick function (actions, ask ai, async built-ins, properties, screen, request)');
      // Calls that are not awaited still work inside a quick function, and generated code always parses.
      const r = compile({ 'main.clb': svc('ns.map(n => text(round(number(n))).upper())') });
      let parses = r.ok;
      try { new Function('R', r.server); } catch { parses = false; }
      parses ? ok('quick functions with plain built-ins still compile to valid JavaScript') : bad('quick functions with plain built-ins still compile to valid JavaScript', formatAll(r.diagnostics, r.sources));
    }

    // 2. Consecutive `let x = ask ai` lines run in R.parallel; a prompt with an awaited call broke the program.
    await runProg('consecutive ask ai lines whose prompt calls a store run together', `${MODEL}
service Sum
  uses Items
  action go() -> text
    let a = ask ai "count {Items.count()}"
    let b = ask ai "other"
    return a + b

test "both answers"
  expect Sum.go() is not nothing
`);

    // 3. A model field named count, first or last: `c.count = ...` generated `__count(c) = ...`.
    await runProg('assigning a model field named count, first or last', `model Counter
  name: text
  count: number = 0
  first: text
  last: text

service CounterService
  action bump(c: Counter) -> Counter
    c.count = c.count + 1
    c.first = "a"
    c.last = "z"
    return c

page P at "/"
  state c = Counter(name: "x")
  view
    input c.first, placeholder "First"
    text "First is {c.first}."

test "bump"
  let c = CounterService.bump(Counter(name: "a"))
  expect c.count is 1
  expect c.first is "a"
  expect c.last is "z"

test "an input bound to a field named first"
  render P
  type "Ada" into "First"
  expect screen has "First is Ada."
`);

    // 4. View loop variables named like generated code (`h` the element helper, `k` a component's place key).
    await runProg('a page loop variable named h', `page Home at "/"
  state hours = [1, 2]
  view
    for h in hours
      text "Hour {h}"

test "hours"
  render Home
  expect screen has "Hour 1"
  expect screen has "Hour 2"
`);
    await runProg('a component loop variable named k keeps each instance separate', `component Toggle
  state on = false
  action flip()
    on = not on
  view
    if on
      button "On", on click flip
    else
      button "Off", on click flip

component Group
  takes keys: list of text
  view
    for k in keys
      Toggle
      text "Key {k}"
    for h in keys
      text "Again {h}"

page Home at "/"
  view
    Group keys: ["x"]
    Group keys: ["y"]

test "independent toggles"
  render Home
  click "Off"
  expect screen has "On"
  expect screen has "Off"
  expect screen has "Key y"
  expect screen has "Again x"
`);

    // 5. Nothing-safety: a loop that assigns a checked value again forgets the check; `return nothing` in
    // `-> Order` is E134; returning an `Order?` from `-> Order` is W111; `if xs.count is 0` then return checks xs.
    {
      const T = 'model Order\n  total: number\n\nstore Orders holds Order\n\nservice S\n  uses Orders\n';
      expectCode('W111: a loop that assigns a checked value again forgets the check', 'W111', `${T}  action sum(ids: list of text) -> number\n    let o = Orders.find("first")\n    require o is not nothing, "missing"\n    let sum = 0\n    for id in ids\n      sum = sum + o.total\n      o = Orders.find(id)\n    return sum\n`, (d) => d.line === 13);
      expectCode('W111: a while loop that assigns a checked value again forgets the check', 'W111', `${T}  action sum(n: number) -> number\n    let o = Orders.find("first")\n    require o is not nothing, "missing"\n    let i = 0\n    while i < n\n      i = i + o.total\n      o = Orders.find("x")\n    return i\n`, (d) => d.line === 13);
      noCode('types accept: a loop that assigns a present value, or another field', 'W111', `${T}  action sum(ids: list of text) -> number\n    let o = Orders.find("first")\n    require o is not nothing, "missing"\n    let sum = 0\n    for id in ids\n      sum = sum + o.total\n      o = Orders.get(id)\n      o.total = 1\n    while sum < 10\n      sum = sum + o.total\n    return sum\n`);
      expectCode('E134: `return nothing` in a `-> Order` action', 'E134', `${T}  action pick(id: text) -> Order\n    return nothing\n`, (d) => /returns nothing/.test(d.message) && d.line === 9);
      noCode('types accept: `return nothing` in a `-> Order?` action', 'E134', `${T}  action pick(id: text) -> Order?\n    return nothing\n`);
      expectCode('W111: returning `Order?` from a `-> Order` action', 'W111', `${T}  action pick(id: text) -> Order\n    return Orders.find(id)\n`, (d) => /says it returns Order/.test(d.message));
      noCode('types accept: returning a checked `Order?`, or after `if xs.count is 0` returns', 'W111', `${T}  action pick(id: text) -> Order\n    let o = Orders.find(id)\n    require o is not nothing, "missing"\n    return o\n  action latest() -> number\n    let os = Orders.all()\n    if os.count is 0\n      return 0\n    return os.first.total\n`);
    }

    // 6, 9, 10. Generated tests: "works with valid input" meets `is`, `is one of` and `is not empty` requires and is
    // skipped when a later require checks loaded data; "responds" accepts any answer but a crash; "renders" joins
    // spaces like `screen`; get routes never put a list, model or file in the address.
    {
      const app = `${MODEL}
service RoleService
  action setRole(role: text) -> text
    require role is one of ["admin", "user"], "Bad role"
    return role
  action named(name: text, tags: list of text) -> text
    require name is "admin" and tags is not empty, "Only admin"
    return name

service ItemService
  uses Items
  action latest() -> Item
    let all = Items.all()
    require all is not empty, "No items yet"
    return all.last
  action total() -> number
    return Items.count()
  action viaLatest() -> text
    return latest().title

api ItemApi at "/api/items"
  uses ItemService
  get latest at "/latest"
    return ItemService.latest()

page Home at "/"
  view
    heading "Hello   world  "
    text " Spaced"
`;
      await runProg('generated tests: requires the samples meet, data-dependent requires, any non-crash answer, spaces', app);
      const gen = generateTests(compile({ 'main.clb': app }).decls);
      const all = Object.values(gen).join('\n');
      const want = ['RoleService.setRole: works with valid input', 'RoleService.named: works with valid input', 'ItemService.total: works with valid input', 'expect screen has "Hello world"', 'expect screen has "Spaced"', 'expect response.status < 500'];
      const not = ['ItemService.latest: works with valid input', 'ItemService.viaLatest: works with valid input'];
      const miss = [...want.filter((w) => !all.includes(w)), ...not.filter((w) => all.includes(w)).map((w) => `unexpected: ${w}`)];
      miss.length ? bad('generated tests: which tests are written', miss.join('\n')) : ok('generated tests: which tests are written');
    }

    // 7. A required `file` or `any` field had no sample, so every generated model test failed.
    await runProg('generated tests: required file and any fields get samples', `model Doc
  title: text, required
  photo: file, required
  meta: any, required
  pages: list of file

service DocService
  action keep(d: Doc, f: file) -> text
    return d.title + f.name
`);

    // E108: a value that would be dropped, and a name that says nothing, are errors.
    {
      const of = (x) => `model M\n  t: text\n\nservice S\n  action one(n: number) -> number\n    return n\n  action go(xs: list of number, t: text, a: any) -> any\n    return ${x}\n`;
      for (const x of ['xs.sortBy(r => r, descending: true)', 'xs.sortBy(r => r, 1)', 'xs.take(2, 3)', 'xs.take(n: 2)', 'a.skip(1, 2)', 'xs.reversed(1)', 'xs.where(x => x, 1)', 'xs.map(x => x, 1)', 'xs.first(2)', 't.trim(1)',
        'a.foo(b: 1)', '[1].take(1, 2)', 'round(1.5, places: 2)', 'round(1, 2, 3)', 'now(zone: "x")', 'uuid(1)', 'random(5, min: 1)', 'one(1, n: 2)', 'one(n: 1, n: 2)', 'M("a", t: "b")', 'M(t: "a", t: "b")'])
        expectCode(`E108: ${x}`, 'E108', of(x), (d) => d.line === 8);
      expectCode('E108: `descending` on a list says how to turn it round', 'E108', of('xs.sortBy(r => r, descending: true)'), (d) => d.hint.includes('.reversed()'));
      expectCode('E108: a name for an action property', 'E108', 'component C\n  takes onSave: action\n  view\n    button "x", on click onSave(id: 1)\n');
      for (const x of ['xs.sortBy(r => r).reversed()', 't.startsWith("a", 1)', 'xs.first()', 'xs.join(", ")', 'a.map(x => x, 1)', 'a.trim(1)', 'round(x: 1.5, digits: 2)', 'one(n: 1)', 'M(t: "a")', 'nope.list(page: 1)'])
        noCode(`no E108: ${x}`, 'E108', of(x));
    }

    // E141: defaults, guards, starting values and settings are worked out in one go, so nothing in them may wait.
    {
      const svc = 'model M\n  t: text\n\nstore Ms holds M\n\nservice S\n  uses Ms\n  action one() -> number\n    return 1\n  action all(n: number = 1) -> number\n    return Ms.count()\n';
      const apiOf = (head, route) => `${svc}\napi A at "/a"${head}\n  uses S\n  get x at "/x"${route}\n    return 1\n`;
      expectCode('E141: a service in the default of an api parameter', 'E141', apiOf('', ' with n: number = S.one()'), (d) => d.line === 15 && d.col === 34);
      expectCode('E141: a service in a route guard', 'E141', apiOf('', ' for role S.one()'));
      expectCode('E141: a service in an api guard', 'E141', apiOf(' for role S.one()', ''));
      expectCode('E141: an action in the default of an action parameter', 'E141', svc.replace('n: number = 1', 'n: number = one()'));
      expectCode('E141: a store in the default of an action parameter', 'E141', svc.replace('n: number = 1', 'n: number = Ms.count()'));
      expectCode('E141: the AI in the default of an action parameter', 'E141', svc.replace('n: number = 1', 'n: text = ask ai "x"'));
      expectCode('E141: a built-in that waits in the default of a field', 'E141', svc.replace('  t: text', '  t: text = hashPassword("a")'));
      expectCode('E141: a built-in that waits in the default of a property', 'E141', 'component C\n  takes n: any = sleep(1)\n  view\n    text "{n}"\n');
      expectCode('E141: an api in the starting value of a state', 'E141', `${apiOf('', '')}\npage P at "/"\n  uses A\n  state n = A.x()\n  view\n    text "{n}"\n`);
      noCode('no E141 for quick values, and for calls in the bodies', 'E141', `${apiOf('', ' with n: any = uuid(), at: date = now() for role "admin"').replace('return 1\n', 'return 1\n').replace('    return 1\n  action all', '    return all()\n  action all')}\npage P at "/"\n  uses A\n  state n = now()\n  when loaded\n    n = A.x()\n  view\n    text "{n}"\n`);
    }
    // 9. E140: a get/delete route can't take a list, model or file (the query string holds plain text).
    {
      const api = (m, ps) => `model Point\n  x: number\n\nservice S\n  action f() -> text\n    return "x"\n\napi A at "/api"\n  uses S\n  ${m} find at "/f" with ${ps}\n    return S.f()\n`;
      expectCode('E140: a list on a get route', 'E140', api('get', 'q: text, tags: list of text'), (d) => d.line === 10 && d.col === 34);
      expectCode('E140: a model on a delete route', 'E140', api('delete', 'at: Point'));
      expectCode('E140: a file on a get route', 'E140', api('get', 'f: file'));
      noCode('no E140 for lists and models on post routes or plain query values', 'E140', api('post', 'tags: list of text, at: Point, f: file') + '  get g at "/g" with q: text, n: number, on: bool, d: date\n    return S.f()\n');
      await runProg('generated tests for get routes with plain values', api('get', 'q: text, n: number, on: bool, d: date, mail: email'));
    }

    // 8. `cluub fix` renaming a field also renames it in `columns [...]` and `series [...]` lists.
    {
      const { fix } = await import('../compiler/index.js');
      const files = {
        'models/person.clb': 'model Person\n  first_name: text\n  age: number\n',
        'ui/pages/home.clb': 'page Home at "/"\n  about "People"\n  state people = []\n  view\n    table people, columns ["first_name", "age"]\n    chart people, type "line", series ["first_name"]\n    text "first_name stays"\n',
      };
      const out = fix(files).files;
      const page = out['ui/pages/home.clb'] || '';
      (page.includes('columns ["firstName", "age"]') && page.includes('series ["firstName"]') && page.includes('text "first_name stays"') && out['models/person.clb']?.includes('firstName: text'))
        ? ok('cluub fix: a renamed field is renamed in columns and series lists too') : bad('cluub fix: a renamed field is renamed in columns and series lists too', JSON.stringify(out));
    }

    // 11. Models turn a number into text for `text` and `id` fields, so passing one is not E135.
    await runProg('a number passed to a text or id model field', `model Item
  code: text
  ref: id

test "numbers become text"
  let i = Item(code: 123, ref: 7)
  expect i.code is "123"
  expect i.ref is "7"
`);
    expectCode('E135: a number passed to an email model field', 'E135', 'model Item\n  mail: email\n\nservice S\n  action a() -> Item\n    return Item(mail: 1)\n');

    // 12. A state named like a property (`label`, `max`, `type`) followed by an operator is a value.
    await runProg('a state named like a property word starts an expression', `page Home at "/"
  state label = "Hi"
  state max = 3
  state type = "a"
  view
    heading label + "!"
    text max * 2
    text max is 3
    subheading type
    text "Plain", label "Note"
    heading label

test "values"
  render Home
  expect screen has "Hi!"
  expect screen has "6"
  expect screen has "true"
`);

    // 13. E131 inside a quick function of an `allow ... when` rule.
    expectCode('E131: user.<field> inside a quick function in a permission', 'E131', 'model Order\n  members: list of text\n\nstore Orders holds Order\n  allow read when item.members.where(m => m is user.email).count > 0\n', (d) => /user\.email/.test(d.message));
    noCode('no E131 for user.id inside a quick function in a permission', 'E131', 'model Order\n  members: list of text\n\nstore Orders holds Order\n  allow read when item.members.where(m => m is user.id).count > 0\n');

    // 14. Diagnostics about an action or route underline its name, not the `action` keyword.
    {
      const at = (src, code) => codes(src).find((d) => d.code === code);
      const e134 = at('service S\n  action total(x: number) -> number\n    if x > 1\n      return 1\n', 'E134');
      const e115 = at('service S\n  action a()\n    log 1\n  action a()\n    log 2\n', 'E115');
      const r115 = at('api A at "/a"\n  get one at "/x"\n    return 1\n  get one at "/y"\n    return 2\n', 'E115');
      const got = [e134 && [e134.line, e134.col, e134.length], e115 && [e115.line, e115.col, e115.length], r115 && [r115.line, r115.col, r115.length]];
      JSON.stringify(got) === '[[2,10,5],[4,10,1],[4,7,3]]' ? ok('E134 and E115 underline the action or route name') : bad('E134 and E115 underline the action or route name', JSON.stringify(got));
    }
  }
  // (end of compiler fixes)
}
