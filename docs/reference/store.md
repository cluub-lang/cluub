# store

A `store` is the data layer. It holds values of one model, gives each one an `id`, and lets services list, find, add, change and remove them. A store keeps its items in memory. With `saved in "file.json"` it also writes them to a JSON file, so they survive a restart; with `saved in sqlite "app.db"` it keeps them in a SQLite database instead. Stores always hand out **copies**, so changing a value you got from a store does not change what is saved. To save a change, call `update`. Only services (and tests) can use stores.

## Syntax

```cluub
model Order
  customerId: id, required
  total: number, min 0

store Orders holds Order saved in "storage/orders.json"
  about "Every order ever placed"
```

The full shape:

```text
store Name holds ModelName [saved in "path/to/file.json" | saved in sqlite "path/to/app.db" | saved in postgres|mysql|mongo env.DATABASE_URL]
  [about "description"]
  [allow read|add|update|remove, ... [when condition]]
```

## Members / options

| Member | What it does | Required? | Default |
|---|---|---|---|
| `holds ModelName` | The model this store keeps. Every item is a valid value of this model. | Yes | none |
| `saved in sqlite "path"` | SQLite database file (see [SQLite stores](#sqlite-stores)). Several stores can share one file. | No | memory only |
| `saved in postgres ADDRESS` | PostgreSQL database, usually `env.DATABASE_URL` (see [PostgreSQL stores](#postgresql-stores)). | No | memory only |
| `saved in "path"` | JSON file to load from at server start and write to after every change. The path is relative to the project root. | No | memory only |
| `about "text"` | Describes the store. | No | none |
| `upgrade N` | Steps that bring rows saved by an older version of the model up to date. See [Upgrades](#upgrades). | No | none |
| `index on a, b` | Makes `where` on these fields fast in SQLite and PostgreSQL. See [Queries and indexes](#queries-and-indexes). | No | none |
| `unique on email` | Refuses a second item with the same non-empty value (409). Works for every kind of store. | No | none |
| `seed` | Items to add when the store is empty, one per line. See [Seeding](#seeding). | No | none |
| `allow read, update when ...` | Who may read, add, update or remove items. Once a store has an `allow` line, everything not allowed is refused. See [Permissions](#permissions). | No | everything allowed |

### Methods

Services call these on the store by name, for example `Orders.get(id)`. Every call is awaited for you.

| Method | Returns | Fails with |
|---|---|---|
| `all()` | A list of copies of every item, in insertion order. | never |
| `find(id)` | A copy of the item, or `nothing` if there is none. | never |
| `get(id)` | A copy of the item. | 404 `Order "7" was not found` |
| `add(item)` | The saved item, with its `id` filled in. | 400 if the item breaks a model rule; 409 `Order "3" already exists` if the `id` is taken |
| `update(id, changes)` | The updated item. `changes` is an object (`{done: true}`) or a model value; its fields are merged over the current item and the result is validated again. The `id` never changes. | 404 if missing; 400 if the result breaks a rule or `changes` has an unknown field |
| `remove(id)` | `true` | 404 if missing |
| `where(x => condition)` | A list of copies of the items for which the condition is true. | never |
| `list(where:, sortBy:, descending:, skip:, take:)` | A page of items: those for which `where` is true (all items without it), sorted by `sortBy` (smallest first, or largest first with `descending: yes`), then `skip` items left out and at most `take` kept. Every option is named and optional. See [Sorting and paging](#sorting-and-paging). | 400 if `skip` or `take` is not a whole number from 0 |
| `count()` | The number of items. | never |
| `clear()` | Removes every item and restarts ids at `1`. | never |

## Behaviour

**IDs.** `add` keeps an `id` you pass (turned into text). Otherwise it assigns the next number as text: `"1"`, `"2"`, `"3"`… The counter always moves past the highest numeric id seen (of at most 15 digits), so adding `id: "10"` makes the next automatic id `"11"`, and it never goes back: removing the item with the highest id does not free that id for the next `add` (SQLite, PostgreSQL, MySQL and MongoDB keep the counter in a `_cluub_counters` table or collection, so this holds across restarts too). `clear()` starts again from `"1"`. A JSON file store works the counter out from the file when the server starts, so there an id removed from the top can come back after a restart. Ids are compared as text, so `get(1)` and `get("1")` find the same item.

**Validation.** `add` builds a new model value from the item you pass (a model value or a plain object), so every model rule runs. `update` merges `changes` over the current item and builds a new value, so the rules run again on the result.

**Copies.** Every method returns copies. This does nothing to the stored item:

<!-- demo
service Example
  uses Orders

  action example() -> any
    {{example}}
    return {copy: order.total, saved: Orders.get("1").total}
-->
```text
let order = Orders.get("1")
order.total = 0          # changes only the local copy
Orders.update("1", {total: 0})   # this saves it
```

**Persistence (`saved in`).** When the app runs with `cluub dev` or `cluub start`:

1. At startup, if the file exists, every record is loaded and validated with the model. If the file is not valid JSON, the server refuses to start with `Could not load storage/orders.json for store Orders: … Fix the file, or move it away to start empty.`; if a record breaks a rule, the message ends with ``If the model changed, add an `upgrade` block to the store (see "Store upgrades" in the docs), or fix the file.`` instead.
2. After every `add`, `update`, `remove` and `clear`, the whole store is written to the file (to a temporary file first, then renamed, so a crash cannot leave half a file). Missing folders are created.

The file is a JSON array of objects, one per item, each with its `id`.

**In tests every store is in memory and starts empty** (apart from its `seed` items), even if it has `saved in`. Each test starts with fresh stores, so tests never touch your data files.

**Layer rules.** Only a `service` may list a store in `uses` ([E201](/reference/errors#e201) otherwise). Tests may use stores directly without `uses`. Calling a store method that does not exist is [E107](/reference/errors#e107). Store calls cannot appear inside a quick `x => ...` function ([E108](/reference/errors#e108)); the function you pass to `where` can only look at the item it is given.

**Folder and naming.** Stores live in `data/` ([E301](/reference/errors#e301)). Names are PascalCase; a plural of the model name (`Orders` for `Order`) is the convention.

**Errors and statuses.** `get`, `update` and `remove` on a missing id throw a not-found error (status 404, code `not_found`). A duplicate id in `add` throws status 409 (code `failed`). Rule violations throw a `ValidationError` (status 400). Inside an api these become HTTP responses with those statuses.

## SQLite stores

```cluub
model Order
  item: text, required
  qty: number = 1

store Orders holds Order saved in sqlite "storage/app.db"
store Archive holds Order saved in sqlite "storage/app.db"
```

A SQLite store uses Node's built-in `node:sqlite` (Node 22.13 or newer), so it adds no dependencies. Use it when a JSON file gets slow: a JSON store rewrites the whole file on every change, while SQLite writes only the changed row.

* **Layout.** Each store is a table named after the store, with an `id` text primary key and a `data` column holding the model as JSON. Stores in the same file share the database.
* **Changing the model.** Rows are validated against the current model when they are read, so adding a field with a default or an optional field just works. When the store opens, rows saved before the field existed get its default (or its type's empty value) written into them, the value the app reads for them, so `where`, `list` and `sortBy` in the database give the same answers as in the app (the same happens in PostgreSQL, MySQL and MongoDB). For anything else add an [`upgrade` block](#upgrades); a row that no longer fits fails with `A Order row in the Orders table no longer fits the model: <reason>`.
* **Ids** come from a counter that never goes back, also after a restart (see [IDs](#behaviour)).
* **Durability.** The database runs in WAL mode with a 5 second busy timeout. Keep `storage/` on a volume in Docker (`cluub build --docker` does this).
* **Tests** still use fresh in-memory stores, so they stay fast and independent.
* `where` runs in SQLite for simple conditions; see [Queries and indexes](#queries-and-indexes).

## Seeding

```cluub
model Plan
  name: text, required
  price: number = 0

store Plans holds Plan saved in sqlite "storage/app.db"
  seed
    Plan(name: "Free")
    Plan(name: "Pro", price: 10)
```

When the server starts, each store with a `seed` block that is **empty** gets those items, in order. A store that already has items is left alone, so seeds never duplicate or overwrite data. Every test also starts with the seeded stores. Each line creates one item of the stored model (**E127** otherwise).

## Permissions

`allow` lines say who may do what to the items of a store. The server checks them on every store call made while handling a request or running a test, whichever api, service or page led there.

```cluub
model Order
  item: text, required
  ownerId: text

store Orders holds Order saved in sqlite "storage/app.db"
  allow read when item.ownerId is user.id or user.role is "admin"
  allow add when user is not nothing
  allow update, remove when item.ownerId is user.id
```

* **Operations**: `read`, `add`, `update` and `remove`, one or more per line. Each operation appears once (**E131**); join conditions with `or`.
* **The condition** (after `when`, optional) is a plain condition, not a quick function (`when item.ownerId is user.id`; `when o => ...` is **E131**). It can use `item`, the stored item, with its fields and nested model fields (`item.home.city`; **E109** for a field the model lacks), and `user`, the signed-in user: `user.id` and `user.role` only (**E131** for other fields; keep what you need on the item, such as `ownerId`). Without `when` the operation is always allowed.
* **Deny by default**: a store without `allow` lines works as before. Once it has one, an operation with no `allow` line is refused.
* **Signed out**: `user` is `nothing`, and `user.id` and `user.role` match nothing, not even an empty field, so `item.ownerId is user.id` is never true for a visitor. Test for visitors with `user is nothing`.
* **A condition that fails** (for example `number(item.code) > 0` on a code that isn't a number) counts as not allowed.

What each store method does for a user the rules don't allow:

| Method | Rule checked | When not allowed |
|---|---|---|
| `all`, `where`, `list`, `count` | `read` | Items the user may not read are left out, before `skip` / `take`, so counts and pages match what the user sees. |
| `find`, `get` | `read` | Behave as if the item doesn't exist (`nothing` / 404 "not found"), so other users' ids reveal nothing. |
| `add` | `add`, on the new item | 403 `forbidden`: "You don't have permission to add to Orders." |
| `update` | `read`, then `update` on the item **as it is and as it would be after the change** | Not found when it can't be read, else 403. Checking both stops a user from editing someone else's item and from handing their own to someone else (`{ownerId: "other"}`). |
| `remove` | `read`, then `remove` | Not found when it can't be read, else 403. |
| `clear` | `read` and `remove` on every item | 403. |

**Code with no request skips the rules**: `seed` blocks, `upgrade` steps, backups and restores, and `transaction` blocks started outside a request. Inside a request or a test the signed-in user is the one checked, and a test that hasn't used `sign in` is a visitor (`user` is `nothing`), so sign in as each user you want to test:

```cluub
model Note
  text: text
  ownerId: text

store Notes holds Note
  allow read, update, remove when item.ownerId is user.id
  allow add when user is not nothing

test "users only see their own notes"
  expect Notes.add(Note(text: "hi")) fails with "permission"
  sign in {id: "1"}
  let mine = Notes.add(Note(text: "mine", ownerId: "1"))
  sign in {id: "2"}
  expect Notes.all().count is 0
  expect Notes.get(mine.id) fails with "not found"
```

**Database stores** also put the `read` rule into the query: SQLite, PostgreSQL, MySQL and MongoDB stores add it to the `WHERE` (or filter) with the same rules as [`where`](#queries-and-indexes), with `user.id` and `user.role` filled in for the signed-in user, so the database only returns the user's rows. Parts it can't express are checked in the app, and every row is checked in the app again.

Permissions protect the data whatever route reaches it; [route guards](/guide/auth) (`for signed in`, `for role "admin"`) decide who may call an api at all. Use both. `cluub explain --for ba` lists every store's permissions.

## Backups

`cluub backup` writes every saved store (JSON, SQLite, PostgreSQL, MySQL or MongoDB) as a plain JSON file, `backups/<date>/Orders.json`, plus a copy of uploaded files kept on disk, while the app can keep running. `cluub restore backups/<date>` loads such a backup back:

* Restore refuses to add to a store that already has items; add `--replace` to empty those stores first.
* A restore is all or nothing: every row is checked against the models first, and a backup that doesn't fit leaves the stores as they were.
* A backup is not tied to the kind of store: back up a JSON-file app and restore it into the same app saved in PostgreSQL to move your data.
* Ids, and therefore links between items, are kept. Seeds don't run during backup or restore.
* Uploaded files in S3 are not copied; use your provider's versioning or replication. For large PostgreSQL databases, also use `pg_dump`.

## Transactions

A `transaction` block in a service makes a group of store changes all or nothing:

```cluub
model Account
  name: text, required
  balance: number = 0

store Accounts holds Account saved in sqlite "storage/app.db"

service Bank
  uses Accounts
  action transfer(from: text, to: text, amount: number) -> number
    transaction
      let a = Accounts.get(from)
      require a.balance >= amount, "Not enough money"
      Accounts.update(from, {balance: a.balance - amount})
      let b = Accounts.get(to)
      Accounts.update(to, {balance: b.balance + amount})
      return a.balance - amount
```

* **PostgreSQL** runs the block as a real database transaction on a connection of its own, so other requests keep working and see the data as it was until the block commits.
* **SQLite, JSON and memory stores** share one app-wide lock: the block takes it at its first store call, and other requests' store calls wait until the block ends. SQLite uses `BEGIN IMMEDIATE` / `COMMIT`; JSON and memory stores keep a copy of what they held before their first change and put it back on failure. A JSON file is written once, when the block ends.
* **Keep blocks short.** While a SQLite, JSON or memory transaction runs, every other store call in the app waits, so don't call an AI or another server inside one.
* **The same item at the same moment.** An item a block reads by id (`get`, `find`) stays as it is until the block ends, so checking a balance and then changing it is safe: a second block that wants the item waits (PostgreSQL, MySQL), or fails with **409** `Another change to the same Order data happened at the same moment. Try again.` (MongoDB). Two blocks that wait for each other's items: one of them gets that 409. Items read with `where`, `list` and `all` are not held.
* **Caught errors.** When the database itself refuses a store call inside the block (PostgreSQL: any error; MySQL: two blocks that wait for each other), nothing in the block can be saved any more, also when a `try` caught the error: the block fails at its end.
* **Several databases.** A block that changes stores in two databases (say SQLite and PostgreSQL) undoes both on failure, but the two commits at the end happen one after the other, not as one step.
* **Waiting has an end.** A block that waits for an item another block holds gets **409** ("Another change to the same data happened at the same moment. Try again.") after 10 seconds in PostgreSQL and 50 seconds in MySQL.
* `transaction` works only in services and tests (**E201** elsewhere).

## Queries and indexes

In SQLite, PostgreSQL, MySQL and MongoDB stores, `where` runs in the database when it can, so only matching rows are read:

```cluub
model Order
  item: text, required
  status: text = "open"
  total: number = 0
  rush: bool = false
  email: email

store Orders holds Order saved in sqlite "storage/app.db"
  index on status
  index on status, total
  unique on email

service OrderService
  uses Orders
  action open(min: number) -> list of Order
    return Orders.where(o => o.status is "open" and o.total > min and not o.rush)
```

* **What runs in SQL.** Conditions on the item's own fields (`o.status`, `o.total`, `o.id`) joined with `and`, `or` and `not`: `is` (also `is nothing`), `is one of [...]`, `<`, `>`, `<=`, `>=` on numbers, `has` on text, and a bool field on its own (`o.rush`). The value side can be anything that doesn't mention the item: a parameter, `env.X`, a calculation.
* **Always the same answer.** Parts SQL can't express (a nested field, a function call, text compared with `<`) are left to the app, and the condition is checked again on every row the database returns. Results never differ from an in-memory store; only the speed does.
* **`index on`** creates a database index on those fields (several fields make one combined index). Add one for fields you filter on often. JSON stores ignore indexes.
* **`unique on email`** refuses `add` or `update` when another item already has that value (empty and missing values don't count): `Order with this email already exists` (409). SQLite and PostgreSQL also back it with a unique index, so two requests at the same moment can't both win. In SQLite, PostgreSQL and MongoDB, adding `unique on` to a store whose saved data already has duplicates stops startup with a message naming the field; JSON stores load such data as it is and only check new changes.
* Fields must be in the model (**E109**) and hold one value: text, number, bool, email, url, date or id (**E126**).

### Automatic indexes

The compiler sees every query in the app, so it also adds the indexes they need. For each store, a field the code looks rows up by (`o.status is ...` or `o.status is one of [...]` in a `where` or a `list(where: ...)`, joined with `and`) or sorts by (`list(sortBy: o => o.total)`) gets its own index, named like a hand-written one (`Orders__status`), unless an `index on` or `unique on` already starts with that field. Fields of other types (lists, models, files) are skipped. They are created when the server starts, like `index on`; in PostgreSQL with `CREATE INDEX CONCURRENTLY`, so a big table keeps taking writes while it is built. Write `index on` yourself for combined indexes (`index on status, total`) and range conditions. `autoIndexes "off"` in `app.clb` turns automatic indexes off. JSON and memory stores have no indexes.

## Sorting and paging

`list` filters, sorts and pages in one call; in SQLite, PostgreSQL, MySQL and MongoDB it runs in the database when it can:

```cluub
model Order
  item: text, required
  status: text = "open"
  total: number = 0

store Orders holds Order saved in sqlite "storage/app.db"
  index on status, total

service OrderService
  uses Orders
  action page(n: number) -> list of Order
    return Orders.list(where: o => o.status is "open", sortBy: o => o.total, descending: yes, skip: n * 20, take: 20)
  action newest() -> list of Order
    return Orders.list(take: 10)
```

* **Order.** `sortBy` gives the value to sort on. Items without a value (`nothing`) come last, also with `descending: yes`. Items with the same value keep the order they were added in, and without `sortBy` the order is the order they were added in. Text sorts by Unicode code point (`"B"` before `"a"`, and `"ＡＢＣ"` before `"😀"`), the same everywhere.
* **What runs in SQL.** A plain field (`sortBy: o => o.total`) becomes `ORDER BY`; `skip` and `take` become `LIMIT` / `OFFSET` when the `where` condition runs completely in SQL (see [what runs in SQL](#queries-and-indexes)). Otherwise the database still filters what it can and the app sorts and pages the rest, so the answer is the same in every store; only the speed differs.
* **Paging.** `skip` and `take` are whole numbers from 0; anything else fails with 400 (`` `take` must be a whole number from 0, not -1 ``). Pass the page number from the api: `skip: page * 20, take: 20`.

## PostgreSQL stores

```cluub
model Order
  item: text, required
  qty: number = 1

store Orders holds Order saved in postgres env.DATABASE_URL
```

```text
# .env
DATABASE_URL=postgres://app:secret@db.example.com:5432/shop?sslmode=require
```

Cluub talks to PostgreSQL itself (the wire protocol over `node:net` and `node:tls`), so there is still nothing to install.

* **Layout.** Like SQLite: one table per store, named after the store, with `id` (text primary key), `data` (the model as `JSONB`) and `seq` (insertion order). The tables are created on start. Upgrade versions live in `_cluub_versions`.
* **Address.** `postgres://user:password@host:port/database`. Keep it in `.env` or the environment, never in the code: a literal address with a password is **E401**. Special characters in the password must be URL-encoded.
* **Encryption.** `?sslmode=require` encrypts the connection without checking the certificate (like `psql`); `verify-full` also checks it against the trusted certificates (use it with managed databases that have a public certificate); without `sslmode` the connection is not encrypted, which is only fine on a private network.
* **Sign-in.** SCRAM-SHA-256 (the PostgreSQL default), MD5 and plain passwords are supported. Client certificates are not.
* **Startup.** The server connects, creates the tables and runs [upgrades](#upgrades) (in one transaction per store) before it accepts requests. Servers that start at the same moment take turns, so upgrades and `seed` blocks run once (also with MySQL and MongoDB). A wrong password or an unreachable server stops startup with the reason: `Store Orders: password authentication failed for user "app"`. A server that accepts the connection but doesn't answer counts as unreachable after 10 seconds (`?connect_timeout=5` in the address changes it; for MongoDB `?connectTimeoutMS=5000`, for each host).
* **Connections.** Stores with the same address share a pool of up to 5 connections (`?pool=10` in the address changes it). Ordinary queries go to the least busy connection, and each `transaction` gets a connection of its own. Values are always sent as query parameters, never pasted into SQL.
* **Ids.** When two requests add an item at the same moment, the one that loses the race takes the next id instead of failing.
* **Ids** come from a counter that never goes back, as in SQLite. `where` runs in PostgreSQL for simple conditions, as with SQLite ([Queries and indexes](#queries-and-indexes)).
* **Tests** use fresh in-memory stores, so `cluub test` doesn't need a database.

## MySQL stores

```cluub
model Order
  item: text, required
  qty: number = 1

store Orders holds Order saved in mysql env.DATABASE_URL
```

```text
# .env
DATABASE_URL=mysql://app:secret@db.example.com:3306/shop?ssl-mode=required
```

Like PostgreSQL, Cluub speaks the MySQL protocol itself (MySQL 8.0.17 or newer; tested with 8.4), so nothing is installed.

* **Layout.** One table per store with `id`, `data` (the model as `JSON`) and `seq`, in `utf8mb4_0900_bin`, so text compares and sorts by code point exactly as in the app, and trailing spaces count (`"a"` and `"a "` are different). Upgrade versions live in `_cluub_versions`, id counters in `_cluub_counters`.
* **Tables made by earlier versions of Cluub** use `utf8mb4_bin`, which ignores trailing spaces when comparing ids (`get("1 ")` finds item `"1"`). Field values are compared correctly either way. Cluub does not rebuild existing tables on its own; to switch one over, run `ALTER TABLE Orders CONVERT TO CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_bin;` once while the app is stopped (it rebuilds the table, and can't create duplicates).
* **Address.** `mysql://user:password@host:port/database`, kept in `.env` (a literal address with a password is **E401**). `?ssl-mode=required` encrypts without checking the certificate, `verify-full` also checks it; `?pool=10` changes the pool size (default 5).
* **Numbers.** MySQL reads JSON numbers of 16 or 17 digits with a tiny error now and then: 0.9622321563171279 can come back as 0.962232156317128. Prices and whole numbers up to 15 digits are exact.
* **Sign-in.** `caching_sha2_password` (the MySQL 8 default; over an unencrypted connection the password is sent encrypted with the server's RSA key) and `mysql_native_password`.
* **Queries.** `where` and `list` run in MySQL as in PostgreSQL ([Queries and indexes](#queries-and-indexes), [Sorting and paging](#sorting-and-paging)), with values sent as prepared-statement parameters. Sessions use `READ COMMITTED`, like PostgreSQL, and `transaction` blocks work the same way.
* **Indexes.** `index on` creates a functional index (named `Orders__status`, with `__255` at the end when it holds a text field) when the server starts. MySQL can't index long text, so a text field's index holds its first 255 characters: a `where` with `field is value` on the first field of an index looks rows up in it, and the full value still decides. `unique on` creates a unique index on a hash of the whole value (`Orders__u_email`), so two requests at the same moment can't both save the same email; empty text and `nothing` may repeat. Saved rows that already share a value stop startup with `some saved Order items share the same email. Fix those rows first.`

## MongoDB stores

```cluub
model Order
  item: text, required
  qty: number = 1

store Orders holds Order saved in mongo env.DATABASE_URL
```

```text
# .env
DATABASE_URL=mongodb://app:secret@db.example.com:27017/shop?authSource=admin&tls=true
```

Cluub speaks the MongoDB protocol itself (OP_MSG and BSON, MongoDB 5.0 or newer; tested with 7.0).

* **Layout.** One collection per store, named after it, with documents `{_id: id, seq: insertion order, data: the item}`. Upgrade versions live in `_cluub_versions` and insertion counters in `_cluub_counters`.
* **Address.** `mongodb://user:password@host:port/database`, with `?authSource=admin` when the user was created in `admin` (as with the Docker image's root user) and `?tls=true` to encrypt (`tlsInsecure=true` skips the certificate check). Without a database name the data goes to `cluub`. A replica set can be listed (`mongodb://a:27017,b:27017,c:27017/shop?replicaSet=rs0`): Cluub connects to the primary, trying each host and following a secondary's hint. `mongodb+srv://user:password@cluster0.abc.mongodb.net/shop` (MongoDB Atlas) looks up the hosts in DNS (`_mongodb._tcp.` SRV records, ignoring hosts outside the address's domain) and the `authSource` in its TXT record, and turns TLS on unless the address says `tls=false`.
* **Sign-in.** SCRAM-SHA-256.
* **Queries.** `where` and `list` become MongoDB filters and an aggregation (`$match`, `$sort`, `$skip`, `$limit`) with the same rules as SQL: only parts that give exactly the app's answer, nothing sorts last. `index on` and `unique on` create MongoDB indexes (`unique on` ignores empty values).
* **Transactions.** A `transaction` block runs in one MongoDB session and multi-document transaction (snapshot reads, majority commit), like PostgreSQL: other requests see the state from before it until it commits. MongoDB only has transactions on a replica set or a sharded cluster (Atlas, or `mongod --replSet rs0` with `rs.initiate()`); on a single stand-alone server the block fails with `MongoDB transactions need a replica set (or a sharded cluster).` New ids inside a transaction are reserved outside it, so two transactions adding to the same store at once both succeed (an aborted one leaves a gap in the numbers). Two transactions changing the *same* item at the same moment: the second fails with **409** `Another change to the same Order data happened at the same moment. Try again.`
* **Upgrades** write item by item, so a failure part way can leave some items upgraded; the check before writing catches most problems.

## Upgrades

When you change a model, data saved with the old model may no longer fit: a field was renamed, a required field was added, or a value changed type. Describe the change in an `upgrade` block on the store, and Cluub upgrades the saved rows once, when the server starts:

<!-- demo old='{"Orders": [{"id": "1", "item": "Tea", "state": "open", "total": "20", "legacy": true}, {"id": "2", "item": "Coffee", "state": "shipped", "total": "45"}]}' -->
```cluub
model Order
  item: text, required
  status: text, required
  priority: text, required
  total: number = 0

store Orders holds Order saved in "storage/orders.json"
  upgrade 1
    rename state to status
  upgrade 2
    fill priority with "normal"
    change total with t => number(t)
    remove legacy
```

| Step | What it does to each saved row |
|---|---|
| `rename old to new` | Moves the value of `old` to `new` (unless `new` already has a value) and removes `old`. |
| `remove field` | Removes the field. Needed for a field you deleted from the model, because a row with an unknown field doesn't fit it. |
| `fill field with value` | Sets the field when it is missing, `nothing` or empty. The value is any expression, such as `"normal"` or `now()`. |
| `change field with x => ...` | Replaces the field's value with the result of the quick function, when the field has a value. |

* **Versions.** The store remembers the last upgrade it ran: a JSON file becomes `{"version": 2, "items": [...]}`, and SQLite and PostgreSQL keep it in a `_cluub_versions` table. On start, only the upgrades above that number run, in order. A store saved before it had any upgrades counts as version 0.
* **Add, never edit.** Number upgrades 1, 2, 3, ... and put each new one at the end. Once an upgrade has run on real data, don't change or renumber it; add another one instead (**E124** if they're out of order).
* **All or nothing.** After the steps run, every row is checked against the model. If any row still doesn't fit, the server doesn't start and nothing is written: ``Could not upgrade storage/orders.json (store Orders) from version 0 to 2: Order "1" doesn't fit the model after upgrading: Order has no field "legacy". Add `remove legacy` (or `rename legacy to ...`) to a new upgrade block. Nothing was changed.`` SQLite and PostgreSQL upgrades run in one transaction.
* **Backups.** A JSON store keeps the file it upgraded from as `storage/orders.json.v0.bak`. Delete it once you're happy.
* **Newer data.** If the saved data is at a higher version than the program knows (you rolled back to an older release), the server refuses to start rather than misread it.
* **Only saved stores.** A store without `saved in` starts empty every time, so `upgrade` on it is **E124**. Fields that steps write (`rename ... to`, `fill`, `change`) must be in the model (**E109**).
* **Tests** use fresh in-memory stores, so upgrades don't run there. Check an upgrade by starting the app on a copy of your data.

## Errors

| Code | Message (example) | Fix |
|---|---|---|
| [E010](/reference/errors#e010) | ``Expected `holds` but found the end of the line.`` (hint: ``Stores look like `store Todos holds Todo`.``) | Add `holds ModelName`. |
| [E012](/reference/errors#e012) | `` `max` is not allowed inside a store. `` (hint: `A store can contain: about, upgrade, index, unique, seed.`) | A store body may only have `about`, `upgrade`, `index on`, `unique on` and `seed`. |
| [E101](/reference/errors#e101) | `"Orders" is declared twice (…)` | Rename one. |
| [E102](/reference/errors#e102) | `"orders" should be PascalCase (…)` | Rename the store. |
| [E105](/reference/errors#e105) | `Store Orders holds "Ordr", which is not a model.` (hint: `Did you mean "Order"?`) | Hold a declared model. |
| [E106](/reference/errors#e106) | `OrderService uses Orders but doesn't declare it.` | Add `uses Orders` to the service. |
| [E107](/reference/errors#e107) | `Orders has no store method "fetch".` (hint: `Available: all, find, get, add, update, remove, where, count, clear, list.`) | Use one of the listed methods. |
| [E108](/reference/errors#e108) | `Orders.get is missing the value for "id".` | Pass the argument. |
| [E201](/reference/errors#e201) | `A backend api (OrderApi) can't use the data layer directly (Orders is a store).` | Call a service from the api; let the service use the store. |
| [E126](/reference/errors#e126) | ``"tags" is a list, which can't be indexed.`` | Index single-value fields only. |
| [E124](/reference/errors#e124) | ``Store Orders keeps nothing between runs, so it has nothing to upgrade.`` | Add `saved in "..."`, keep `upgrade` numbers increasing, give each at least one step. |
| [E301](/reference/errors#e301) | `A store belongs in the "data" folder, but "Orders" is in models/order.clb.` | Move it to `data/`. |

## Examples

**1. An in-memory store used by a service.**

```cluub
model Note
  body: text, required

store Notes holds Note

service NoteService
  about "Writing notes"
  uses Notes

  action write(body: text) -> Note
    return Notes.add(Note(body: body))

  action list() -> list of Note
    return Notes.all()
```

**2. A saved store with updates, lookups and removal.**

```cluub
model Task
  title: text, required, min 3
  done: bool = false

store Tasks holds Task saved in "storage/tasks.json"

service TaskService
  about "Managing tasks"
  uses Tasks

  action toggle(id: text) -> Task
    about "Mark a task done or not done"
    let task = Tasks.get(id)
    return Tasks.update(id, {done: not task.done})

  action open() -> list of Task
    return Tasks.where(t => not t.done)

  action rename(id: text, title: text) -> Task
    return Tasks.update(id, {title: title})

  action discard(id: text)
    Tasks.remove(id)
```

**3. Store behaviour pinned down in tests.**

```cluub
model Task
  title: text, required, min 3
  done: bool = false

store Tasks holds Task

test "ids are assigned in order"
  let a = Tasks.add(Task(title: "Write"))
  let b = Tasks.add(Task(title: "Read"))
  expect a.id is "1"
  expect b.id is "2"

test "find gives nothing, get fails with 404"
  expect Tasks.find("9") is nothing
  expect Tasks.get("9") fails with "was not found"

test "update merges and validates"
  let t = Tasks.add(Task(title: "Write"))
  let u = Tasks.update(t.id, {done: true})
  expect u.title is "Write"
  expect u.done is true
  expect Tasks.update(t.id, {title: "x"}) fails with "title must be at least 3 characters"

test "stores hand out copies"
  let t = Tasks.add(Task(title: "Write"))
  t.title = "Changed"
  expect Tasks.get(t.id).title is "Write"

test "counting"
  Tasks.add(Task(title: "Write"))
  Tasks.add(Task(title: "Read"))
  expect Tasks.count() is 2
  Tasks.clear()
  expect Tasks.count() is 0
```

## Edge cases & limits

* **Memory and JSON stores keep everything in memory**, and `saved in "x.json"` rewrites the whole file on every change. This suits prototypes and small apps (thousands of items); use [SQLite](#sqlite-stores) or [PostgreSQL](#postgresql-stores) for more.
* **One process per JSON or SQLite file.** Two servers writing the same JSON file overwrite each other. PostgreSQL is safe with several processes.
* **Sorting in SQL needs a plain field.** `list(sortBy: o => o.item.length)` works, but sorts in the app after reading every matching row ([Sorting and paging](#sorting-and-paging)).
* **In memory and JSON stores, `where` runs your condition on copies of every item**, so cost grows with store size.
* **`clear()` restarts ids at 1**, which can reuse ids that other data still refers to.
* **Records loaded from a file must still match the model.** Adding a `required` field to a model can stop the server from starting until old records are fixed.
* **`update` cannot remove a field**; pass `nothing` for optional fields instead.
* **No `saved in` in the browser or tests**: persistence only happens in the Node server.

## See also

* [model](/reference/model)
* [service](/reference/service)
* [Models & data guide](/guide/data)
* [Project structure & layers](/guide/structure)
