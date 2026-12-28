# api

An `api` declares HTTP endpoints. Each route has a method, a name, a path and typed parameters, followed by a short body that usually calls one service action. Before the body runs, Cluub reads every parameter from the path, query string or JSON body, converts it to its declared type and rejects bad input with a 400. The route's return value is sent back as JSON. Errors become the right HTTP status automatically. Pages call routes by name (`OrderApi.list()`), and the compiler checks those calls.

## Syntax

```cluub
api OrderApi at "/api/orders"
  about "Order endpoints"
  uses OrderService

  get list at "/"
    return OrderService.all()

  get one at "/{id}"
    return OrderService.get(id)

  post place at "/" with customerId: text, total: number
    return OrderService.place(customerId, total)

  delete cancel at "/{id}"
    OrderService.cancel(id)
```

The full shape:

```text
api Name at "/base/path"
  [about "description"]
  [uses Service1, Service2]...
  <method> routeName at "/path/{param}" [with param: type [= default], ...] [-> type]
    statements...
```

`<method>` is one of `get`, `post`, `put`, `patch`, `delete`.

## Members / options

| Member | What it does | Required? | Default |
|---|---|---|---|
| `at "/base"` | Base path for every route. Plain text; may contain `{param}`. | Yes | none |
| `about "text"` | Describes the api (W104 if missing). | No (suggested) | none |
| `uses S1, S2` | Services this api calls. | No | none |
| route `get name at "/path"` | Declares a route. The full path is the base joined with the route path (`"/api/orders"` + `"/{id}"` = `/api/orders/{id}`; `"/"` means the base itself). | No | none |
| `with p: type` | Extra parameters, read from the query string (`get`, `delete`) or the JSON body (`post`, `put`, `patch`). | No | none |
| `= default` / `type?` | Makes a parameter optional. With a default, the default is used when the value is missing; with `?`, `nothing` is used. A default can't call a service ([E141](/reference/errors#e141)). | No | required |
| `-> type` | Documents the response type. | No | none |
| `cache "30 seconds"` | `get` routes: keeps the answer for that long, per address and signed-in user, until any store changes. See [Caching answers](#caching-answers-cache). | No | not cached |
| route body | Statements that run for each request. `return value` sets the response. | No | empty body (204) |
| `oauth google at "/google" [then go to "/path"]` | Sign-in with Google, GitHub, Microsoft or Okta (`oauth github`, `oauth microsoft`, `oauth okta`), or SAML single sign-on (`oauth saml`, see [SAML single sign-on](#saml-single-sign-on)). See [Sign-in with Google and GitHub](#sign-in-with-google-and-github). | No | none |

## Guards: `for signed in`, `for role`

Put a guard on a whole api or on one route:

<!-- demo note="Choose who is signed in, then send a request."
api AdminApi at "/api/admin" for role "admin"
  get stats at "/"
    return {visits: 42}

api NoteApi at "/api/notes"
  get mine at "/" for signed in
    return ["My first note"]
  delete remove at "/{id}" for role ["admin", "editor"]
    log "Removed note {id}"
-->
```text
api AdminApi at "/api/admin" for role "admin"
  get stats at "/" ...

api NoteApi at "/api/notes"
  get mine at "/" for signed in
  delete remove at "/{id}" for role ["admin", "editor"]
```

| Guard | Lets through | Otherwise |
|---|---|---|
| `for signed in` | any signed-in user | **401** `unauthorized`: `Please sign in first.` |
| `for role EXPR` | a signed-in user whose role is the text, or one of the list | **401** when nobody is signed in, **403** `forbidden`: `You don't have permission to do this.` |

Guards run before the inputs are checked. An api guard and a route guard both apply. Generated tests check that guarded routes answer 401 without a session. Guards are only for your own api routes, not `client` routes. See [Sign-in and roles](/guide/auth).

## Sign-in with Google and GitHub

An `oauth` route signs visitors in with their Google or GitHub account:

```cluub
model Account
  email: text
  name: text
  googleId: text
  role: text = "user"

store Accounts holds Account saved in sqlite "storage/app.db"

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

api AuthApi at "/api/auth"
  uses AuthService
  oauth google at "/google" then go to "/account"
    AuthService.withGoogle(profile.id, profile.email, profile.name)
```

* **Two addresses.** `GET /api/auth/google` sends the visitor to Google. Google sends them back to `GET /api/auth/google/callback`, which runs the route body with `profile` and then redirects to the `then go to` path (default `/`). Link to the first one from a page: `link "Sign in with Google" to "/api/auth/google"`.
* **`profile`** has `provider` (`"google"`, `"github"`, `"microsoft"`, `"okta"` or `"saml"`), `id` (the account id at the provider, as text), `email` (only when the provider has verified it, else `nothing`), `name` and `picture`. Match accounts on `id`; an email address can change hands.
* **The body decides.** It runs like any route body, so it can look the user up, create an account, refuse with `fail`, and `sign in` the account (through a service). Nobody is signed in unless the body does it.
* **Setup.** Create an OAuth app in the [Google Cloud console](https://console.cloud.google.com/apis/credentials) or under GitHub **Settings → Developer settings → OAuth Apps**, with the callback address `https://your-site/api/auth/google/callback`. Put its keys in `.env`: `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` (or `GITHUB_CLIENT_ID` and `GITHUB_CLIENT_SECRET`). Set `CLUUB_URL` to your public address, such as `https://shop.example.com`; production refuses to start without it. In development the address comes from the request (`http://localhost:3000`).
* **Security.** Cluub uses the authorization code flow with PKCE. The state and the PKCE verifier travel in a signed, HttpOnly cookie that lasts 10 minutes and is only sent to the callback address, so a reply that doesn't match the browser that started the sign-in is refused. Tokens from the provider are used once to read the profile and never stored.
* **When it fails** (the visitor cancels, the state doesn't match, or the provider refuses the code) the visitor is sent to the `then go to` path with `?signin=failed`, and the dev server log says why. Without the client id and secret the first address answers 503 with a message naming the missing variables.
* **Microsoft and Okta** work the same way (`oauth microsoft at "/microsoft"`, `oauth okta at "/okta"`); see [Microsoft and Okta](#microsoft-and-okta).
* **Rules** (**E125**): `google`, `github`, `microsoft`, `okta` or `saml`, a fixed path without `{parameters}`, an api without a guard, and a fixed `then go to` path.
* **Tests.** Generated tests skip `oauth` routes. In your own tests, `sign in with google as {id: "g-1", email: "ada@example.com"}` runs the route body with that profile, as if Google had answered.

### Microsoft and Okta

| Provider | Settings | Email in `profile` |
|---|---|---|
| `microsoft` | `MICROSOFT_CLIENT_ID`, `MICROSOFT_CLIENT_SECRET` (an app registration in Microsoft Entra), and `MICROSOFT_TENANT`: your directory's tenant id or domain, or `common` (the default) for any Microsoft account | only with a specific `MICROSOFT_TENANT`, because then your organization controls the addresses; with `common` it is `nothing` |
| `okta` | `OKTA_CLIENT_ID`, `OKTA_CLIENT_SECRET` and `OKTA_ISSUER`: your authorization server, such as `https://dev-123.okta.com/oauth2/default` (or the org address, `https://dev-123.okta.com`) | when Okta says it is verified |

Both use OpenID Connect with PKCE, exactly like Google; the callback address is the route's path plus `/callback`. Without `OKTA_ISSUER` the first address answers 503 naming the missing variable.

### SAML single sign-on

`oauth saml` signs visitors in through your organization's SAML 2.0 identity provider (Okta, Microsoft Entra ID, Keycloak, Google Workspace, OneLogin, ADFS, ...):

```cluub
api SsoApi at "/api/sso"
  oauth saml at "/saml" then go to "/account"
    log "SAML sign-in for {profile.id}"
```

| Address | What it does |
|---|---|
| `GET /api/sso/saml` | sends the visitor to the identity provider with an `AuthnRequest` (HTTP-Redirect binding) |
| `POST /api/sso/saml/callback` | the Assertion Consumer Service (ACS): the identity provider posts its signed `SAMLResponse` here (HTTP-POST binding, a form) |
| `GET /api/sso/saml/metadata` | the app's service provider metadata (XML), for setting the app up in the identity provider |

| Variable | Meaning |
|---|---|
| `SAML_IDP_SSO_URL` | the identity provider's single sign-on address (HTTP-Redirect binding) |
| `SAML_IDP_CERT` | the identity provider's signing certificate: PEM, or the bare base64 text from its metadata. Several PEM certificates are allowed while the provider rotates keys |
| `SAML_IDP_ENTITY_ID` | the identity provider's entity id (Issuer). Optional but recommended: assertions from any other issuer are refused |
| `SAML_SP_ENTITY_ID` | the app's entity id (Audience). Default: `CLUUB_URL` + the route path + `/metadata`, such as `https://shop.example.com/api/sso/saml/metadata` |

* **`profile`**: `provider` is `"saml"`, `id` is the assertion's NameID, `email` is the NameID when its format is an email address, else the `email` / `mail` (or the standard claim) attribute, and `name` comes from `displayName` / `name` or `givenName` + `surname`. `picture` is `nothing`. `attributes` holds every attribute of the assertion by `Name` (and `FriendlyName`), with its first value: `profile.attributes.department`. The identity provider is the one your organization configured, so its email is passed on as given.
* **What is checked** before the body runs: the XML signature (RSA-SHA256 or RSA-SHA512 with exclusive canonicalization) against `SAML_IDP_CERT` only, never a certificate inside the message; exactly one assertion, read only from the signed element; `Destination` and `Recipient` (the callback address), `Audience` (`SAML_SP_ENTITY_ID`), `Issuer` (`SAML_IDP_ENTITY_ID`), `NotBefore` / `NotOnOrAfter` (3 minutes of clock skew), `InResponseTo` against the request in the visitor's cookie, the `Success` status, and replays (each assertion is accepted once). See [Security](/guide/security#saml-sign-in).
* **Not supported yet:** encrypted assertions (turn encryption off for the app; the connection is already HTTPS), signed `AuthnRequest`s (turn "sign requests" off), sign-ins started at the identity provider (IdP-initiated: there is no request to answer, so they are refused), and single logout. `sign out` ends the Cluub session only.
* **Cookie.** The request id travels in a signed, HttpOnly cookie for 10 minutes, sent only to the callback address. Because the identity provider posts from its own site, the cookie is `SameSite=None; Secure` over HTTPS; on plain `http://` in development it has no `SameSite`, which most browsers still send with that post.
* **Setup** for Okta, Microsoft Entra ID and Keycloak: see [SAML single sign-on](/guide/auth#saml-single-sign-on).
* **Tests:** `sign in with saml as {id: "ada@contoso.com", email: "ada@contoso.com", attributes: {department: "Ops"}}`.

## Behaviour

### Parameters

| Parameter | Read from | Type |
|---|---|---|
| `{name}` in the base or route path | the URL path (URL-decoded) | `text`, unless the same name is listed in `with` with another type |
| `with` parameter on `get` / `delete` | the query string `?total=5` | as declared |
| `with` parameter on `post` / `put` / `patch` | the JSON body `{"total": 5}` | as declared |

For every parameter, in order (path parameters first, then `with` parameters):

1. A value that is missing, `null` or an empty string counts as missing. If the parameter has a default, the default is used; if it is optional (`?`), it becomes `nothing`; otherwise the request fails with 400 `Missing required value "total"`.
2. The value is checked and converted with the same rules as model fields: `"42"` becomes `42` for `number`, `"true"`/`"yes"`/`"false"`/`"no"` become booleans, `email`, `url` and `date` are format-checked, and an object is turned into a model value (with all its rules) when the type is a model name.
3. A wrong value fails with 400, for example `total must be a number (got "abc")`.

Only when every parameter is valid do the services get created and the body run. Inside the body, parameters are available by name.

### Responses

| What happened | Status | Body |
|---|---|---|
| The body returned a value (including `nothing`) | 200 | the value as JSON (model values become plain objects) |
| The body ended without `return` | 204 | empty |
| A parameter was missing or invalid, a `require` failed, or a model rule broke | 400 | `{"error": {"code": "invalid", "field": "...", "message": "..."}}` |
| `fail "msg"` | 400, or the given `status` | `{"error": {"code": "failed", "message": "msg"}}` (`not_found` for 404, `forbidden` for 403) |
| `Store.get` / `update` / `remove` on a missing id | 404 | `{"error": {"code": "not_found", ...}}` |
| `Store.add` with an id that exists | 409 | `{"error": {"code": "failed", ...}}` |
| A client or AI call failed | 502 | code `network` or `ai` |
| Any other error | 500 | code `internal`; in development (`cluub dev`, tests) the message is `Unexpected error in OrderApi.list: …`; with `cluub start` it is `Something went wrong on the server.` |
| No route matches the path | 404 | `No api route matches GET /api/nope` |
| A route matches the path but not the method | 405 | `POST is not allowed on /api/orders/1. Use GET or DELETE.` |

Errors with status 500 or more are also printed on the server console. The Node server (`cluub dev`, `cluub start`) also answers 413 for bodies over 1 MB, 415 for a body that is not sent as `application/json`, and 400 `Request body must be valid JSON.` for broken JSON.

### Caching answers: `cache`

```cluub
api ReportApi at "/api/reports"
  uses ReportService
  get summary at "/summary" for signed in cache "1 minute"
    return ReportService.summary()
```

Many routes need no `cache`: a `get` route that only reads stores, the same way for everyone, is [cached automatically](/guide/performance#automatic-caching) until one of those stores changes. Write `cache` for the others: routes that depend on the signed-in user, on store permissions, on the time, on a client or on a PostgreSQL, MySQL or MongoDB store.

`cache "30 seconds"` (seconds, minutes or hours) on a `get` route keeps its JSON answer in the server's memory, separately for each address (path and query) and each signed-in user. Until the time runs out, the same request gets the kept answer without running the route body. **Any store change clears every cached answer** (and so does `notify`), also changes made by another worker with `--workers`, so an answer is never older than its data. Guards are still checked on every request. Only 200 answers are kept, at most 1,000 per server. The answer carries `Cache-Control: private, max-age=0` and an `ETag`; a browser that sends it back in `If-None-Match` gets `304 Not Modified` while the answer is unchanged. Caching a route that is not an api `get` is [E138](/reference/errors#e138); a time Cluub can't read is warning [W112](/reference/errors#w110) and the route is not cached. Cache routes whose answer is costly to work out and the same for many requests (a dashboard summary, a product list); don't cache routes that read the time or outside services, since only store changes clear the cache.

### Which requests reach the api

The Node server (`cluub dev`, `cluub start`) sends a request to the api dispatcher when its path matches the path of any api route, whatever the method; every other path serves the frontend. So an api `at "/hooks"` works just like one under `/api`. Starting api paths with `/api` is still the convention, because it keeps them apart from page URLs.

### Routing

* Trailing slashes are ignored: `/api/orders/` and `/api/orders` are the same.
* **Fixed segments win over parameters**, whatever the declaration order. With `get one at "/{id}"` and `get stats at "/stats"`, a request for `/api/orders/stats` goes to `stats`, and `/api/orders/7` goes to `one`. This holds across all apis: when several routes match a path, the one with fixed text earliest in the path wins.
* A path parameter matches one path segment (no `/`).
* Two routes with the same method and the same path shape (parameter names ignored, so `/{id}` and `/{key}` are the same) are a compile error ([E115](/reference/errors#e115)), even when they are in different apis.
* When the path matches a route but the method does not, the answer is 405 and lists the methods that would work: `POST is not allowed on /api/orders/stats. Use GET.`

### Calling from pages

A page lists the api in `uses` and calls `OrderApi.place(customerId: "1", total: 20)`. Arguments are matched to the route's parameters in the same order (path parameters, then `with` parameters), checked at compile time ([E107](/reference/errors#e107), [E108](/reference/errors#e108)), sent as path, query or body values, and awaited. An error response is thrown as an error on the page and shown as a toast with the server's message.

### Rules

**Layer rules.** An api may only use services ([E201](/reference/errors#e201) for stores, clients, apis or pages). Using a service without `uses` is [E106](/reference/errors#e106). Keep bodies thin: the logic belongs in the service. `go to` is not allowed ([E201](/reference/errors#e201)); test statements are not allowed ([E120](/reference/errors#e120)). `env.X` and `ask ai` compile in an api, but the convention is to keep them in services.

**Folder and naming.** Apis live in `api/` ([E301](/reference/errors#e301)). The api name is PascalCase; route names are camelCase ([E103](/reference/errors#e103)) and unique within the api ([E115](/reference/errors#e115)).

## Errors

| Code | Message (example) | Fix |
|---|---|---|
| [E010](/reference/errors#e010) | ``Expected `at` but found …`` (hint: ``APIs look like `api TodoApi at "/api/todos"`.``) | Add `at "/api/..."`. |
| [E010](/reference/errors#e010) | `A path must be plain text like "/todos/{id}".` | Use plain text paths; `{name}` only for parameters. |
| [E012](/reference/errors#e012) | `` `fetch` is not allowed inside an api. `` (hint: ``Did you mean `patch`?``) | Use `get`, `post`, `put`, `patch`, `delete`, `oauth`, `about` or `uses`. |
| [E103](/reference/errors#e103) | `The route "List_all" should be camelCase (…)` | Rename. |
| [E104](/reference/errors#e104) | `Unknown dependency "OrderServce".` | Fix the name. |
| [E106](/reference/errors#e106) | `OrderApi uses OrderService but doesn't declare it.` | Add `uses OrderService`. |
| [E107](/reference/errors#e107) | `OrderApi has no route "lst".` (from a page call) | Fix the route name. |
| [E108](/reference/errors#e108) | `OrderApi.place is missing the value for "total".` | Pass every required parameter. |
| [E115](/reference/errors#e115) | `Route "list" is defined twice in OrderApi.` | Rename one route. |
| [E115](/reference/errors#e115) | `AdminApi.find has the same method and path as OrderApi.one (GET /api/orders/{}).` (hint: `Only one route can answer a request; change the path or the method.`) | Change the path or the method of one route. |
| [E201](/reference/errors#e201) | `A backend api (OrderApi) can't use the data layer directly (Orders is a store).` | Call a service instead. |
| [E301](/reference/errors#e301) | `An api belongs in the "api" folder, but "OrderApi" is in services/orders.clb.` | Move it. |

## Examples

**1. A read-only api.**

```cluub
api ProductApi at "/api/products"
  about "Browsing the catalog"
  uses ProductService

  get list at "/" with search: text?
    return ProductService.search(search)

  get one at "/{id}"
    return ProductService.get(id)
```

**2. A full CRUD api with typed parameters and defaults.**

```cluub
model Todo
  title: text, required, min 3
  done: bool = false

store Todos holds Todo

service TodoService
  about "Managing todos"
  uses Todos
  action list(onlyOpen: bool) -> list of Todo
    if onlyOpen
      return Todos.where(t => not t.done)
    return Todos.all()
  action add(title: text) -> Todo
    return Todos.add(Todo(title: title))
  action setDone(id: text, done: bool) -> Todo
    return Todos.update(id, {done: done})
  action remove(id: text)
    Todos.remove(id)

api TodoApi at "/api/todos"
  about "Todo endpoints"
  uses TodoService

  get list at "/" with onlyOpen: bool = false
    return TodoService.list(onlyOpen)

  post add at "/" with title: text
    return TodoService.add(title)

  patch setDone at "/{id}" with done: bool
    return TodoService.setDone(id, done)

  delete remove at "/{id}"
    TodoService.remove(id)

test "adding validates the title"
  let response = request post "/api/todos" with {title: "ab"}
  expect response.status is 400
  expect response.body.error.field is "title"

test "a full round trip"
  let created = request post "/api/todos" with {title: "Buy milk"}
  expect created.status is 200
  let done = request patch "/api/todos/{created.body.id}" with {done: true}
  expect done.body.done is true
  let open = request get "/api/todos?onlyOpen=yes"
  expect open.body is []
  let removed = request delete "/api/todos/{created.body.id}"
  expect removed.status is 204
  let missing = request delete "/api/todos/{created.body.id}"
  expect missing.status is 404
```

**3. Fixed paths, numeric path parameters and model bodies.**

```cluub
model Review
  stars: number, required, min 1, max 5
  comment: text, max 500

store Reviews holds Review

service ReviewService
  about "Product reviews"
  uses Reviews
  action stats() -> any
    let all = Reviews.all()
    return {total: all.count}
  action one(id: number) -> Review
    return Reviews.get(id)
  action add(review: Review) -> Review
    return Reviews.add(review)

api ReviewApi at "/api/reviews"
  about "Reviews"
  uses ReviewService

  get one at "/{id}" with id: number
    return ReviewService.one(id)

  get stats at "/stats"
    return ReviewService.stats()

  post add at "/" with review: Review
    return ReviewService.add(review)

test "fixed paths win over parameters, even when declared later"
  let response = request get "/api/reviews/stats"
  expect response.body.total is 0

test "path parameters can be numbers"
  let response = request get "/api/reviews/abc"
  expect response.status is 400
  expect response.body.error.message is "id must be a number (got \"abc\")"

test "a model body is validated"
  let response = request post "/api/reviews" with {review: {stars: 9, comment: "Great"}}
  expect response.status is 400
  expect response.body.error.message is "stars must be at most 5"
```

## Edge cases & limits

* **An api route hides a page with the same path.** If an api route matches `/orders` and a page is `at "/orders"`, opening `/orders` in the browser gets the api's answer (or a 405) instead of the page. Keep api paths under `/api` to avoid this.
* **The JSON body must be an object.** Parameters are read as `body.name`; a top-level array cannot be received.
* **The query string holds only plain values.** A `get` or `delete` route can't take a list, a model or a `file` (`with tags: list of text` is error [E140](/reference/errors#e140)). Use `post`, `put` or `patch` for them.
* **No headers, cookies or status codes** are available to route code: sessions come through `sign in` and `user`, files through `file` parameters ([uploads](/reference/view-elements#upload)), and `fail "..." status N` is the only way to choose a status. There is no custom status for success.
* **No CORS headers** are sent unless the app lists other sites with [`cors`](/reference/app#members-options); the frontend is served from the same origin.
* **`-> type` is not enforced.** The returned value is serialised as it is.
* **Tests can call routes by name** (`TodoApi.list()`), with the same parameter checks as HTTP; see [test](/reference/test).

## See also

* [service](/reference/service)
* [page](/reference/page): calling routes from the UI
* [test](/reference/test): `request` in tests
* [Services & APIs guide](/guide/backend)
* [Error codes](/reference/errors)
