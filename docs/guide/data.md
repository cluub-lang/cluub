# Models & data

## Models

A model describes the **shape and rules** of your data. Models validate themselves every time one is created or changed: in services, APIs, stores and tests.

<!-- demo-setup
model Address
  street: text, required
  city: text, required
-->

```cluub
model Customer
  about "Someone who buys from us"
  name: text, required, min 2, max 80
  email: email, required "We need an email to send receipts"
  age: number = 0, min 0, max 130
  plan: text = "free", one of ["free", "pro", "team"]
  tags: list of text = []
  company: text?            # optional, may be nothing
  address: Address?         # nested model
```

**Types:** `text`, `number`, `bool`, `email`, `url`, `date`, `id`, `any`, `list of T`, any model name, and `T?` for optional.
**Rules:** `required`, `min N`, `max N` (length for text and lists, value for numbers), `one of [...]`. Add a custom message after any rule.

Create models with named values:

```cluub
let c = Customer(name: "Ada", email: "ada@example.com")
```

Wrong data fails with a precise, user-ready message:

| Code | Message |
|---|---|
| `Customer(name: "A", email: "ada@example.com")` | name must be at least 2 characters |
| `Customer(name: "Ada")` | We need an email to send receipts *(the custom `required` message)* |
| `Customer(name: "Ada", email: "nope")` | email must be a valid email address *(a custom message only replaces the rule it follows)* |
| `Customer(nme: "Ada")` | Customer has no field "nme". *(compile error E109, with the hint: Did you mean "name"?)* |

## Stores (data layer)

A store keeps models. Swap where it saves without touching any service.

```cluub
store Customers holds Customer                               # in memory
store Orders holds Order saved in "storage/orders.json"      # JSON file
```

| Method | Does |
|---|---|
| `all()` | every item |
| `find(id)` | the item, or `nothing` |
| `get(id)` | the item, or fails with 404 *"Customer "7" was not found"* |
| `add(item)` | saves, assigns an `id`, returns the saved item |
| `update(id, changes)` | merges and re-validates |
| `remove(id)` | deletes (404 if missing) |
| `where(c => c.plan is "pro")` | filter |
| `count()`, `clear()` | |

Stores return **copies**, so you can't accidentally change saved data without `update`.

### Saving to SQLite

For more than a few thousand items, save the store in SQLite instead of a JSON file. It is built into Node, so there is nothing to install:

```cluub
model Note
  text: text, required

store Notes holds Note saved in sqlite "storage/app.db"
```

Your services don't change: `Notes.add(...)`, `Notes.all()` and the rest work the same. See [SQLite stores](/reference/store#sqlite-stores).

### Saving to PostgreSQL

For a database server, use PostgreSQL with the address in `.env`:

```cluub
model Note
  text: text, required

store Notes holds Note saved in postgres env.DATABASE_URL
```

Set `DATABASE_URL=postgres://user:password@host:5432/app` (add `?sslmode=require` for a database across the internet). Cluub connects on start and creates the table; services don't change. See [PostgreSQL stores](/reference/store#postgresql-stores).

### Fast queries and unique values

With SQLite, PostgreSQL, MySQL or MongoDB, `Orders.where(o => o.status is "open")` runs in the database, and `Orders.list(sortBy: o => o.total, take: 20)` sorts and pages there. Add an index for fields you search often, and `unique on` for values that must not repeat:

```cluub
model Account
  email: email, required
  plan: text = "free"

store Accounts holds Account saved in sqlite "storage/app.db"
  index on plan
  unique on email
```

See [Queries and indexes](/reference/store#queries-and-indexes).

### Uploaded files

A `file` field holds an uploaded file. Pages get one from an `upload` field:

```cluub
model Profile
  name: text, required
  photo: file

store Profiles holds Profile saved in sqlite "storage/app.db"

service ProfileService
  uses Profiles
  action save(name: text, photo: file) -> Profile
    return Profiles.add(Profile(name: name, photo: photo))

api ProfileApi at "/api/profiles"
  uses ProfileService
  post save at "/" with name: text, photo: file
    return ProfileService.save(name, photo)

page EditProfile at "/profile"
  uses ProfileApi
  state name = ""
  state photo = nothing
  action save()
    ProfileApi.save(name, photo)
  view
    input name, placeholder "Your name"
    upload photo, label "Photo", accept "image/*"
    if photo is not nothing
      image photo.url, alt "Your photo"
    button "Save", on click save
```

Files are kept in `storage/uploads/`, or in S3-compatible storage when `S3_BUCKET` is set. See [Files](/guide/deployment#uploaded-files) for storage and [`upload`](/reference/view-elements#upload) for the field.

### Starting data and backups

A `seed` block gives an empty store its first items (plans, categories, an admin account), and `cluub backup` / `cluub restore` save and load all stores as JSON:

```cluub
model Category
  name: text, required

store Categories holds Category saved in sqlite "storage/app.db"
  seed
    Category(name: "Books")
    Category(name: "Music")
```

See [Seeding](/reference/store#seeding) and [Backups](/reference/store#backups).

### Changes that belong together

Wrap changes that must all happen, or none, in a `transaction` block inside the service:

<!-- demo
model Account
  name: text, required
  balance: number = 0

store Accounts holds Account
  seed
    Account(name: "Ada", balance: 100)
    Account(name: "Grace", balance: 20)

service Bank
  uses Accounts

  {{example}}
-->
```text
action transfer(from: text, to: text, amount: number)
  transaction
    let a = Accounts.get(from)
    require a.balance >= amount, "Not enough money"
    Accounts.update(from, {balance: a.balance - amount})
    Accounts.update(to, {balance: Accounts.get(to).balance + amount})
```

If the `require` fails, nothing changes. See [Transactions](/reference/store#transactions).

### Changing a model later

Adding an optional field or a field with a default needs nothing. For a rename, a new required field or a changed type, tell the store how to upgrade the rows it already saved:

<!-- demo old='{"Orders": [{"id": "1", "state": "open", "total": 20}, {"id": "2", "state": "shipped", "total": 45}]}'
model Order
  total: number
  status: text, required
  priority: text, required
-->
```cluub
store Orders holds Order saved in "storage/orders.json"
  upgrade 1
    rename state to status
    fill priority with "normal"
```

The upgrade runs once when the server starts, and the server refuses to start (changing nothing) if a row still doesn't fit. See [Upgrades](/reference/store#upgrades).

## Clients (network layer)

Call outside APIs with the same route syntax as your own APIs:

```cluub
client Weather at "https://api.open-meteo.com/v1"
  header "User-Agent" "my-app"
  get forecast at "/forecast" with latitude: number, longitude: number, current: text = "temperature_2m"
```

```cluub
service WeatherService
  uses Weather
  action now(lat: number, lon: number) -> number
    let data = Weather.forecast(lat, lon)
    return data.current.temperature_2m
```

Timeouts (15 s) and HTTP errors become precise `NetworkError`s: *"Weather.forecast failed: GET https://… returned 503 Service Unavailable"*. In tests, clients never touch the network.
