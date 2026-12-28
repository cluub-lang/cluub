# Error codes

Run `cluub errors CODE` in a terminal for the same information.

| Code | Problem | How to fix |
|---|---|---|
| <span id="e001">**E001**</span> | Tabs used for indentation | Indent with 2 spaces. |
| <span id="e002">**E002**</span> | Indentation step is not 2 spaces | Indent each nested block by exactly 2 spaces. |
| <span id="e003">**E003**</span> | Indentation does not line up with an outer block | Line up the line with an outer block. |
| <span id="e004">**E004**</span> | Unterminated text | Close the text with ". Use triple quotes for multiple lines. |
| <span id="e005">**E005**</span> | Unexpected character | Remove the character. Text uses double quotes. |
| <span id="e006">**E006**</span> | Symbol operator used where Cluub uses a word | Use is, is not, and, or, not. |
| <span id="e010">**E010**</span> | Unexpected token / syntax error | Read the message: it says what was expected and what was found. |
| <span id="e011">**E011**</span> | Unknown top-level declaration | A file contains declarations: app, model, store, client, service, api, page, component, layout, theme, test. |
| <span id="e012">**E012**</span> | Unknown member inside a declaration | Each declaration kind allows specific members; the hint lists them. |
| <span id="e013">**E013**</span> | Unknown view element | Use a known element, or a Capitalized component name. |
| <span id="e101">**E101**</span> | Duplicate declaration | Rename one of the declarations. |
| <span id="e102">**E102**</span> | Declaration name must be PascalCase | Rename to PascalCase. |
| <span id="e103">**E103**</span> | Field, action, state or parameter name must be camelCase | Rename to camelCase. `constructor` can't be the name of a field, action or route, nor `toJSON` of a field. |
| <span id="e104">**E104**</span> | Unknown dependency in `uses` | Fix the spelling, or declare the dependency. |
| <span id="e105">**E105**</span> | Unknown name | Fix the spelling, or create the value with let. |
| <span id="e106">**E106**</span> | Dependency used without `uses` | Add uses X to the declaration. |
| <span id="e107">**E107**</span> | Unknown action, route or store method | Use an existing action/route/method; the hint lists them. |
| <span id="e108">**E108**</span> | Wrong arguments in a call | Match the parameter names and count, and give each value once. Built-in functions and the methods of lists and text are checked too: `items.sortBy(o => o.total, descending: true)` is an error, because the second value would be ignored (write `.sortBy(o => o.total).reversed()`). Also reported for a call that waits for an answer inside a quick `x => ...` function: a dependency (store, service, api, client), an action of the same service, page or component, an `action` property, `ask ai`, `hashPassword`, `checkPassword`, `sleep`, `makeToken`, `checkToken`, `sampleFile`, and `screen` or `request` in a test. Use a `for` loop instead. |
| <span id="e109">**E109**</span> | Unknown model field | Use a field that exists on the model. Also reported when code reads a field the model doesn't have (`order.totl`), wherever the value's model is known: store results (`Orders.get(id)`, `Orders.where(o => o.totl > 5)`), `.first`, `for` loops, `let` values, action results and typed AI answers. |
| <span id="e110">**E110**</span> | Assignment to a name that was never created | Create it first with let (or state on a page). |
| <span id="e111">**E111**</span> | Name created twice in the same block, or created after the block already used an outer value of that name (`let x = x + 1`) | Use name = value to change an existing value, or another name for a new one. |
| <span id="e112">**E112**</span> | `input`/`checkbox` must be bound to state | Declare page state and bind the input to it. |
| <span id="e113">**E113**</span> | Event handler must be an action call | Events call actions: on click save or on click remove(item.id). |
| <span id="e114">**E114**</span> | Wrong component properties | Pass the properties the component takes. |
| <span id="e115">**E115**</span> | Defined twice | Rename the duplicate, or keep one. For route, action, state and field names, for two parameters of an action, a route, a component or a quick function with the same name, for parts that can exist only once (`view`, `title`, `layout`, `when loaded`, a setting of the app) and for two routes with the same method and path. |
| <span id="e116">**E116**</span> | Unknown layout | Declare the layout or fix its name. |
| <span id="e117">**E117**</span> | Api or action called while a view is drawn | Views only show data. Load it into `state` in `when loaded` or an action, then show the state. |
| <span id="e118">**E118**</span> | Typed AI result is not a model | `ask ai "..." -> X` needs a declared model (or `list of` one). Fix the name, declare `model X`, or use `as text` for a plain value. |
| <span id="e119">**E119**</span> | More than one result form in `ask ai` | Keep one of `-> Model`, `as Type`, `as one of [...]`. |
| <span id="e120">**E120**</span> | Test-only statement used outside a test | Move the statement into a test. |
| <span id="e121">**E121**</span> | Client has no address or npm import | Add `at "https://..."` for a web api, or `import name from npm "package"` for an npm package. An `extern` needs an import in the same client. |
| <span id="e122">**E122**</span> | AI tool is not a service action | `with tools` lists service actions only, written `OrderService.find`. Wrap store or client calls in a service action. |
| <span id="e123">**E123**</span> | Page guard is not fixed | A page guard runs in the browser, so its role must be fixed text (`for role "admin"` or `["admin", "staff"]`) and `else go to` a fixed path to another page. Check data-dependent rules in the api route. |
| <span id="e124">**E124**</span> | Store upgrade is not valid | `upgrade N` blocks belong to stores that are `saved in` a file, are numbered upwards (1, 2, 3, ...), have at least one step, and `change` takes a quick function such as `t => number(t)`. See [Store upgrades](/reference/store#upgrades). |
| <span id="e125">**E125**</span> | Sign-in provider route is not valid | `oauth` routes name a supported provider (`google`, `github`, `microsoft`, `okta`, `saml`), have a fixed path, live in an api without a guard, and `then go to` a fixed path in the app. A test's `sign in with google as {...}` needs an api with an `oauth google` route. |
| <span id="e126">**E126**</span> | Field can not be indexed | `index on` and `unique on` take fields of the stored model that hold one value: text, number, bool, email, url, date or id. Lists and nested models can't be indexed. |
| <span id="e127">**E127**</span> | Seed item is not the stored model | Each line of a store's `seed` block creates one item of the model the store holds, like `Plan(name: "Free")`. |
| <span id="e128">**E128**</span> | Nested page is not valid | A page `inside` another names an existing page (pages can nest any number of levels, but never inside themselves), its path starts with that page's path, and the outer page has a `slot` to draw it in. |
| <span id="e129">**E129**</span> | Theme token is not valid | A `theme` line names a design token (see [theme](/reference/theme)) and gives it fixed text such as `"#7c3aed"` or `"12px"`; `mode` is `"light"` or `"dark"`. |
| <span id="e130">**E130**</span> | Component styles are not valid | A component's `css` block is fixed text in triple quotes holding plain CSS rules: no `{expressions}`, `<`, `\`, `@import` or nested rules, and every `{` closed. See [scoped styles](/reference/component#scoped-styles). |
| <span id="e131">**E131**</span> | Store permission is not valid | An `allow` line names an operation other than `read`, `add`, `update` or `remove`, names one a second time, or its condition is a quick function (which would always count as true) or reads a `user` field other than `id` and `role` (also inside a quick function such as `item.members.where(m => m is user.id)`). Join conditions for one operation with `or`. See [permissions](/reference/store#permissions). |
| <span id="e129">**E129**</span> | Theme token is not valid | A `theme` line names a design token (see [theme](/reference/theme)) and gives it fixed text such as `"#7c3aed"` or `"12px"`; `mode` is `"light"` or `"dark"`. |
| <span id="e134">**E134**</span> | Returned value does not match the declared type | An action or route with `-> T` returns a value of another type (`-> Order` but `return Orders.all()`, a `list of Order`), returns `nothing` (`return nothing`, or a bare `return`), or can reach its end without returning (every path needs a `return` or a `fail`). Return a value of the declared type or change the type. Optional types (`-> T?`) may return nothing. See [Static checking](/reference/types#static-checking). |
| <span id="e135">**E135**</span> | Value of the wrong type | A value that can't be what its place expects: a state assigned a value of another type than it was declared or started with (`state count = 0` then `count = "x"`), a component property given the wrong type (`takes count: number` but `count: "x"`), a service or page action argument of the wrong type, or a model field assigned the wrong type. `any` is never reported, and neither is a value a model converts itself: text for a number, yes/no or date field, a number for a `text` or `id` field. |
| <span id="e136">**E136**</span> | Operator used on the wrong type | Arithmetic on something that isn't a number (`title * 2`; convert with `number(...)`), `+` with a yes/no value, a list or a model, or `has` on a number or yes/no value. `+` with text joins text and is fine. |
| <span id="e137">**E137**</span> | Schedule is not valid | An `every` line in a service needs fixed text Cluub can read: a time between runs (`"30 seconds"`, `"15 minutes"`, `"1 hour"`, `"2 days"`) or a time of day in UTC (`"day at 06:00"`, `"monday at 09:30"`). `every "..." run name` must name an action of the same service that needs no values. `run schedule Reports.cleanup` in a test must name a service with a schedule that runs that action. See [Scheduled tasks](/reference/service#scheduled-tasks-every). |
| <span id="e138">**E138**</span> | `cache` on a route that is not an api `get` | Only reading routes can be cached: put `cache "30 seconds"` on a `get` route of an api, not on `post`, `put`, `patch`, `delete` or a client route. See [Caching answers](/reference/api#caching-answers-cache). |
| <span id="e139">**E139**</span> | `run ... later` does not call a service action | `run ... later` queues a call to a service action, written `run Mailer.welcome(account) later`, where the service is in `uses`. See [`run ... later`](/reference/statements#run-later). |
| <span id="e140">**E140**</span> | List, model or file parameter on a `get` or `delete` route | A `get` or `delete` route reads its values from the address (`?name=value`), which holds only plain text, so `with tags: list of text`, a model or a `file` can never arrive. Send them with `post`, `put` or `patch` (they read a JSON body), or take plain values. See [Edge cases & limits](/reference/api#edge-cases-limits). |
| <span id="e141">**E141**</span> | Call in a default, a role guard, a starting value or a setting | These values are worked out in one go, so they can't call an action, an api, a store, the AI, or a built-in that waits (`sleep`, `hashPassword`, `checkPassword`, `makeToken`, `checkToken`). It covers defaults of parameters, fields and properties, `for role ...`, a state's starting value, the rules of a field (`min`, `max`, `one of` and their messages), a store's `allow ... when`, seed lines, upgrade steps and settings. For a parameter, make it optional and work the value out in the body. For a role, check at the start of the route. For a state, start empty and load it in `when loaded`. `now()`, `uuid()`, `env` and other quick values are fine, except in the rules of a field: they are the same for every visitor, so `env` and `user` can't be in them. |
| <span id="e201">**E201**</span> | Layer rule violated | Follow page → api → service → store/client. `import ... from npm` is only allowed in a `client`. Some statements belong to one layer: `notify`, `send email` and `transaction` in a service, `go to` and `stream ... into` in a page, `use theme` in a page or component. |
| <span id="e202">**E202**</span> | Circular dependency between services | Move shared logic into a third service. |
| <span id="e203">**E203**</span> | Components and layouts cannot use dependencies | Pass data to components with takes. |
| <span id="e204">**E204**</span> | AI called from the UI layer | Call AI from a service and expose it through an api. |
| <span id="e205">**E205**</span> | Environment secret read from the UI layer | Read env in a service; send only what the page needs. |
| <span id="e301">**E301**</span> | Declaration is in the wrong folder | Move the file to the folder for its kind. |
| <span id="e401">**E401**</span> | Hard-coded secret detected | Move the secret to .env and read env.NAME. |
| <span id="w101">**W101**</span> | Unused dependency | Remove the unused dependency. |
| <span id="w102">**W102**</span> | Action is too long (Single Responsibility) | Split the action into smaller ones. |
| <span id="w103">**W103**</span> | Service has too many actions (Single Responsibility / Interface Segregation) | Split the service by responsibility. |
| <span id="w104">**W104**</span> | Missing `about` description | Add an about line. |
| <span id="w105">**W105**</span> | State is never used | Remove the unused state or show it. |
| <span id="w106">**W106**</span> | Page has no view | Add a view block. |
| <span id="w107">**W107**</span> | Layout without exactly one slot | Put one `slot` where the page should appear. With none the page is hidden; with two it appears twice. |
| <span id="w109">**W109**</span> | Deprecated syntax | A form that still works but has a newer spelling, named in the message (`... It is deprecated since Cluub 0.3 and will be removed in 1.0.`). Run `cluub migrate` to rewrite every deprecated form in the project, or change it by hand. See the [deprecation policy](/reference/specification#deprecation-policy). Cluub 0.1 has no deprecated forms. |
| <span id="w112">**W112**</span> | Cache time is not valid | `cache` on a route needs fixed text like `"30 seconds"`, `"5 minutes"` or `"1 hour"`. With anything else the route answers normally and nothing is cached. See [Caching answers](/reference/api#caching-answers-cache). |
| <span id="w108">**W108**</span> | Unknown app setting | Use one of `about`, `port`, `ai`, `aiModel`, `aiKeys`, `lang`, `rateLimit`, `aiLimit`, `aiBudget`, `maxUpload`, `theme`; other settings are ignored. Also shown for a badly written value (`aiKeys` other than "server", "user" or "either", a limit not like "20 per hour", `maxUpload` not like "10 MB"), which is ignored too. |
| <span id="w110">**W110**</span> | Comparison between unrelated types | `a is b` where the two can never be equal, such as text with a number (`order.id is 5`) or two different models; `is` never converts. Compare values of the same type (`text(...)`, `number(...)`). A warning. |
| <span id="w111">**W111**</span> | Value may be nothing | A value that may be `nothing` (a `T?` type, `Store.find(...)`, `.first`, `.last`, `user`) is used as if present: a field read, a method call, arithmetic, passed to an action parameter that isn't optional, or returned from a `-> T` action or route that isn't optional (`return Orders.find(id)` in `-> Order`). Check it first: `if x is not nothing`, `require x is not nothing, "..."`, `if x is nothing` then `return`/`fail`, or `x is not nothing and x.field`. Views are null-safe and not reported. A warning. |

## Type checking examples

Each line below is reported (see [Static checking](/reference/types#static-checking)):

<!-- demo error=E109,E134,E135,E136
model Order
  total: number

store Orders holds Order

service Mistakes
  uses Orders

  action typo(id: text) -> any
    let o = Orders.get(id)
    return o.totl

  action count() -> text
    return 5

  action twice(title: text) -> any
    return title * 2

  action compare(id: text) -> any
    let order = Orders.get(id)
    if order.id is 5
      return order
    return nothing

  action maybe(id: text) -> any
    let o = Orders.find(id)
    return o.total

component Card
  takes count: number
  view
    text "{count}"

page Home at "/"
  state n = 0

  action change()
    n = "x"

  view
    Card count: "x"
-->
```text
let o = Orders.get(id)
return o.totl                      E109  Order has no field "totl". Did you mean "total"?
action count() -> text
  return 5                         E134  This returns number, but the action says it returns text.
state n = 0  ...  n = "x"          E135  State "n" holds number, but this assigns text.
Card count: "x"                    E135  Card takes "count" as number, but this is text.
return title * 2                   E136  `*` needs numbers, but this is text.
if order.id is 5                   W110  This compares id with number, so it is never true.
let o = Orders.find(id)
return o.total                     W111  "o" may be `nothing` here, but `.total` reads a field of it.
```

Codes starting with **E** are errors (the build stops). **W** codes are warnings. Suggestions use W104.
