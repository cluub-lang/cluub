# page

A `page` is one screen of the frontend, shown at a URL. It owns **state** (values that change), **actions** (what users do), an optional `when loaded` block that runs when the page opens, and a **view** that describes what is on screen. Assigning to state redraws the view, so there is no `setState` or hook to call. Pages reach the backend only through apis, by calling routes by name. Every call is awaited, and any error appears as a toast on the page.

## Syntax

<!-- demo from=library -->
```cluub
page Orders at "/orders"
  about "Lists orders and places new ones"
  title "Orders"
  layout Main
  uses OrderApi
  state orders = []
  state total = 0

  when loaded
    orders = OrderApi.list()

  action place()
    OrderApi.place(customerId: "1", total: total)
    total = 0
    orders = OrderApi.list()

  view
    heading "Orders"
    row
      input total, type "number", placeholder "Total"
      button "Place order", on click place, style primary, disabled total is 0
    for order in orders
      text "Order {order.id}: {order.total}"
    if orders is empty
      text "No orders yet."
```

The full shape:

```text
page Name at "/path/{param}"
  [about "description"]
  [title <text expression>]
  [layout LayoutName]
  [uses Api1, Api2]...
  [state name[: type] = <starting value>]...
  [when loaded
    statements...]
  [when "Name" changes
    statements...]...
  [action name[(params)] [-> type]
    statements...]...
  view
    view elements...
```

Members can appear in any order.

## Members / options

| Member | What it does | Required? | Default |
|---|---|---|---|
| `at "/path"` | The URL. `{name}` segments become path parameters, readable by name anywhere in the page (as decoded text: `/users/Ann%20Lee` gives `Ann Lee`). When two pages match an address, the more specific one opens: fixed segments win over `{name}` ones, so `/users/new` opens before `/users/{name}` whatever file or order they are declared in. | Yes | none |
| `inside OuterPage` | After `at`: this page is drawn in `OuterPage`'s `slot`. See [Pages inside pages](#pages-inside-pages). | No | a page of its own |
| `for signed in` / `for role "admin"` | After `at`: only signed-in users (or users with that role, or one of a list of roles) see the page. Add `else go to "/signin"` to send other visitors to a page instead of showing a message. See [Guards](#guards). | No | open to everyone |
| `about "text"` | Describes the page (W104 if missing). | No (suggested) | none |
| `title <expr>` | Browser tab title. An expression, so `"Order {id}"` or state can be used. | No | the page name |
| `layout Name` | Wraps the page in a [layout](/reference/layout). | No | no layout |
| `uses Api1, Api2` | Apis this page calls. | No | none |
| `state name = value` | A piece of page state with a starting value. States are set up in the order written, so a starting value can use earlier states (`state total = price * 2`). An optional type (`state user: User = nothing`) documents it. | No | none |
| `when loaded` | Statements run every time the page opens. A page has one (a second is **E115**). | No | none |
| `when "Orders" changes` | Statements run while the page is open whenever that store changes, or a service runs `notify "Orders"`. See [Live updates](#live-updates). | No | none |
| `action name(...)` | An async function the view's events call. Same syntax as service actions. | No | none |
| `view` | The elements on screen. See [View elements](/reference/view-elements) and [Properties & events](/reference/properties-events). | No, but W106 without it | blank page |

## Guards

```cluub
page Admin at "/admin" for role "admin"
  view
    heading "Admin"

page Account at "/account" for signed in else go to "/signin"
  view
    heading "Your account"
```

Before a guarded page opens, the browser asks the server who is signed in (`GET /_cluub/me`, which returns only the user's id and role). Then:

* **Allowed**: the page opens as usual.
* **Not signed in**: the visitor goes to the `else go to` page, or sees "Please sign in" without one.
* **Signed in with another role**: the visitor sees "Not allowed".

The role is fixed text or a list of texts (`for role ["admin", "staff"]`), and `else go to` takes a fixed path to another page; anything else is **E123**. A page guard only decides what the browser shows. The data is protected by the guards on the [api routes](/reference/api#guards-for-signed-in-for-role) the page calls, so guard those too.

Generated tests for a guarded page check that a visitor who isn't signed in is turned away. To test the signed-in view, use `sign in` in a test before `render`.

## Pages inside pages

```cluub
page Settings at "/settings"
  view
    heading "Settings"
    row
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
```

* **The outer page stays.** Moving between `/settings/profile` and `/settings/billing` keeps `Settings` open: its state is kept and its `when loaded` doesn't run again. Going to a page outside `Settings` closes it. Going from `/settings` itself to a page inside it opens a fresh `Settings` (its state starts again).
* **Paths.** An inner page's path starts with the outer page's path (**E128** otherwise), and the outer page's view has a `slot` (**E128**). Both pages can use the path's `{parameters}`.
* **Shared parts.** The outermost page's layout wraps everything. A page's own guard applies; without one, the guard of the nearest outer page that has one applies. The inner page's title is used.
* **More levels.** An inner page can have pages inside it too (`Profile` inside `Settings` inside `Account`). Each outer page stays open while the visitor moves between pages inside it, and closes when they leave it; going from `/account/settings/profile` to `/account/orders` keeps `Account` and closes `Settings`. A page can't end up inside itself (**E128**).

## Query strings

`query` holds the query string of the address as text values: on `/settings/billing?tab=invoices`, `query.tab` is `"invoices"`, and a missing name is `nothing`. Use it in state starting values, `when loaded` or the view, and link to pages with query strings (`link "Page 2" to "/blog?page=2"`, `go to "/shop?q={search}"`). `query` only works in pages (**E201** elsewhere).

## Code splitting

`cluub build` puts each page's code in its own file (`_cluub/pages/Billing.js`), so the browser downloads a page the first time it is visited, not up front. `cluub dev` and tests keep everything in one file. Nothing changes in your code.

## Live updates

A page can follow changes made by other people, other tabs or background work:

```cluub
model Order
  item: text, required
  status: text = "open"

store Orders holds Order

service OrderService
  uses Orders
  action all() -> list of Order
    return Orders.all()

api OrderApi at "/api/orders"
  uses OrderService
  get all at "/"
    return OrderService.all()

page Kitchen at "/kitchen"
  uses OrderApi
  state orders = []
  when loaded
    orders = OrderApi.all()
  when "Orders" changes
    orders = OrderApi.all()
  view
    heading "Open orders"
    for o in orders
      text "{o.item}: {o.status}"
```

* **Names.** Every store reports its own name (`"Orders"`) after `add`, `update`, `remove` and `clear`. A service can report anything else with [`notify "board"`](/reference/statements#notify).
* **Only the name travels.** The server tells the page *that* something changed, never what: the page reloads through its apis, so api guards still decide what each user sees.
* **How.** The first page with a `when ... changes` block opens one WebSocket to `/_cluub/live`; it reconnects by itself and then runs every handler once to catch up. Bursts of changes run each handler once (after 50 ms). Only pages served by the same site may connect.
* **Transactions.** Changes inside a [`transaction`](/reference/statements#transaction) are announced once, after it commits; a failed transaction announces nothing.
* **One server process.** Changes are announced to pages connected to the same process. With several processes behind a load balancer, pages only hear about changes made through their own process.
* **Proxies** must pass WebSocket upgrades for `/_cluub/live` (nginx: `proxy_set_header Upgrade $http_upgrade; proxy_set_header Connection "upgrade";`).
* **Tests.** In `render` tests changes are delivered at once, so `expect screen has ...` right after a change sees the reloaded page.

## Behaviour

**Opening a page.** When the URL changes (first load, a `link`, `go to`, or the browser's back and forward buttons):

1. The pages are matched against the path in declaration order; trailing slashes and the query string are ignored. If none match, a built-in "Page not found" screen is shown.
2. A **fresh** page instance is created: every `state` starts again from its starting value, evaluated now, top to bottom.
3. The view is drawn once (inside the layout, if any) and the tab title is set.
4. `when loaded` runs. Each api call in it is awaited; the view redraws when it finishes and after any state change.

On the first load the server does these steps too and sends the finished HTML with the data, so the visitor sees the loaded page at once ([server rendering](/guide/performance#server-rendering-and-preloading)). In the browser `when loaded` then runs once, with the answers the server sent.

State is not kept when you leave a page and come back.

**State and redrawing.** Assigning a state (`orders = ...`) schedules a redraw. Redraws are batched, so several assignments in a row draw once. A redraw also happens after every action and event handler finishes. `input`, `checkbox` and `select` are two-way bound to the state they name: typing updates the state.

**Actions.** An action runs when an event calls it (`on click place`, `on click remove(order.id)`) or when another action or `when loaded` calls it by name. Actions are async and every api call is awaited. An action can take parameters with types and defaults. Inside actions and `when loaded`, you can use `let`, assignment, `if`, `for`, `while`, `try` / `catch`, `require`, `fail`, `log`, `return` and `go to "/path"`.

**The view only draws.** A view shows state, properties and parameters; it cannot call an api route or a page action while it is drawn ([E117](/reference/errors#e117)). Load data into state in `when loaded` or an action, and call actions from events (`on click save`).

**Calling apis.** `OrderApi.list()` sends a request to the route and returns the parsed JSON. Arguments follow the route's parameter order (path parameters first, then `with` parameters) and may be named. The compiler checks route names and arguments. If the server answers with an error status, the call throws an error carrying the server's message.

**Errors.** Any error thrown during an action, an event or `when loaded` is caught and shown as a toast at the bottom of the screen with the error's message (for example *"title must be at least 3 characters"* from a 400). The rest of that action does not run. The toast disappears after 5 seconds or when clicked, and is cleared on navigation. Unexpected JavaScript errors show *"Something went wrong: …"*. An error while drawing the view replaces the page with *"This page hit an error while drawing: …"*.

**Navigation.** `go to "/orders/{id}"` changes the URL without a reload and opens the matching page. `link "Orders" to "/orders"` does the same on click (external `https://` links and Ctrl/Cmd-click behave normally).

**Layer rules.** A page may only use apis ([E201](/reference/errors#e201) for stores, clients and services). `ask ai` ([E204](/reference/errors#e204)) and `env` ([E205](/reference/errors#e205)) are not allowed in the UI. Test statements are not allowed ([E120](/reference/errors#e120)).

**Folder and naming.** Pages live in `ui/pages/` ([E301](/reference/errors#e301)). The page name is PascalCase; state, action and parameter names are camelCase ([E103](/reference/errors#e103)).

**Suggestions.** W105 for a state that is never used, W106 for a page without a view, W101 for an unused api in `uses`.

## Errors

| Code | Message (example) | Fix |
|---|---|---|
| [E010](/reference/errors#e010) | ``Expected `at` but found …`` (hint: ``Pages look like `page Home at "/"`.``) | Give the page a path. |
| [E010](/reference/errors#e010) | ``Expected `=` but found the end of the line.`` (hint: ``State needs a starting value, e.g. `state count = 0`.``) | Give every state a starting value. |
| [E010](/reference/errors#e010) | ``Expected `loaded` but found `opened`.`` | The `when` blocks are `when loaded` and `when "Name" changes`. |
| [E012](/reference/errors#e012) | `` `takes` is not allowed inside a page. `` (hint lists: about, uses, layout, title, state, when, action, view) | Use a page member. |
| [E013](/reference/errors#e013) | `` `paragraph` is not a view element. `` / `` `slot` only makes sense inside a layout, a component, or a page that other pages are `inside` (it marks where the content goes). `` | Use a listed element. |
| [E103](/reference/errors#e103) | `The state "Bad_name" should be camelCase (…)` | Rename. |
| [E105](/reference/errors#e105) | `"OrderCrad" is not a component.` / `I don't know what "ordrs" is.` | Fix the name. |
| [E106](/reference/errors#e106) | `Orders uses OrderApi but doesn't declare it.` | Add `uses OrderApi`. |
| [E107](/reference/errors#e107) | `OrderApi has no route "lst".` | Fix the route name. |
| [E108](/reference/errors#e108) | `OrderApi.place is missing the value for "total".` | Pass every parameter. |
| [E110](/reference/errors#e110) | `"draft" doesn't exist yet.` (hint: ``... or declare `state draft = ...` on the page.``) | Declare the state. |
| [E112](/reference/errors#e112) | `` `input` must be bound to page state so it can store what the user types. `` | Write `input draft` with `state draft = ""`. |
| [E113](/reference/errors#e113) | ``An event must call an action, like `on click save` or `on click remove(todo.id)`.`` | Point the event at an action. |
| [E114](/reference/errors#e114) | `OrderCard needs "order".` / `OrderCard doesn't take "item".` | Pass exactly the component's `takes`. |
| [E116](/reference/errors#e116) | `Unknown layout "Mian".` | Declare the layout or fix the name. |
| [E117](/reference/errors#e117) | `A view can't call an api or an action while it is being drawn.` (hint: ``Load the data into `state` in `when loaded` or in an action, then show the state in the view.``) | Store the result in state and show the state. |
| [E201](/reference/errors#e201) | `A UI page (Orders) can't use the data layer directly (Orders is a store).` | Go through an api. |
| [E204](/reference/errors#e204) | `AI can only be called from a service, not from the UI.` | Move the AI call to a service. |
| [E205](/reference/errors#e205) | `` `env` holds server secrets and cannot be read in the UI. `` | Read it in a service. |

## Examples

**1. A static page with a layout.**

```cluub
page About at "/about"
  about "Who we are"
  title "About us"
  layout Main
  view
    heading "About us"
    text "We make small tools for small teams."
    link "Back home" to "/"
```

**2. A form with state, validation from the server and navigation.**

<!-- demo with=TodoPage -->
```cluub
page NewTodo at "/todos/new"
  about "Add a todo"
  uses TodoApi
  state draft = ""
  state saving = false

  action save()
    saving = true
    try
      let todo = TodoApi.add(title: draft)
      go to "/todos/{todo.id}"
    catch problem
      saving = false
      fail problem.message

  view
    heading "New todo"
    form
      input draft, placeholder "What needs doing?", on enter save
      button "Save", on click save, style primary, disabled saving or draft is empty
```

If the server rejects the title, `fail problem.message` re-throws the message so it appears as a toast, after `saving` is reset.

**3. A detail page with a path parameter, loading state and a component.**

<!-- demo from=library -->
```cluub
model Order
  customerId: id, required
  total: number, min 0
  status: text = "open", one of ["open", "shipped", "cancelled"]

component OrderSummary
  takes order: Order, onCancel: action
  view
    card
      subheading "Order {order.id}"
      text "Total: {order.total} EUR"
      badge order.status
      if order.status is "open"
        button "Cancel order", on click onCancel(order.id), style danger

page OrderDetail at "/orders/{id}"
  about "One order"
  title "Order {id}"
  uses OrderApi
  state order: Order = nothing
  state loading = true

  when loaded
    order = OrderApi.one(id)
    loading = false

  action cancel(orderId: text)
    order = OrderApi.cancel(orderId)

  view
    if loading
      spinner
    else if order is nothing
      text "This order does not exist."
    else
      OrderSummary order: order, onCancel: cancel
      link "All orders" to "/orders"
```

## Edge cases & limits

* **Starting values can only use earlier states.** `state b = a + 1` works when `a` is declared above `b`. If `a` is declared below (or is `b` itself), it is [E105](/reference/errors#e105): `The state "a" is not set yet here.`
* **Leaving a page ends its work.** An action still waiting for an api call or `sleep` when the visitor leaves can't take them to another page or show its error on the next one. An endless loop (`while yes` without a `return` in it) stops. Everything else is finished, so nothing the visitor saved is lost, and an action that used `go to` itself can go on to another page.
* **Changing a field of a state value** (`user.name = "Ada"`) does not schedule a redraw by itself; the view still updates after the current action or event finishes.
* **Path parameters are always text.** Convert with `number(id)` if needed. They cannot be typed in the page path.
* **Query strings are not matched.** `?tab=x` doesn't choose between pages; read it with [`query`](#query-strings) in the page.
* **Page order matters** when two paths could match the same URL (for example `/orders/new` and `/orders/{id}`): the first declared page wins. Across files, the order depends on the order the compiler reads them, so avoid overlapping paths or keep such pages in one file.
* **Nesting.** Pages can be `inside` pages to any depth; an inner page's own `layout` is ignored (the outermost page's layout is used). Pages load lazily only in `cluub build` ([Code splitting](#code-splitting)).
* **`title` sets the tab title in the browser only**; it is not rendered on the page.
* **Concurrent actions are not cancelled.** Clicking twice runs the action twice; use a `saving` state and `disabled` as in Example 2.
* **State types are not enforced** at runtime.
* **One `view` per page.** If you write two, the last one is used.

## See also

* [component](/reference/component) and [layout](/reference/layout)
* [View elements](/reference/view-elements)
* [Properties & events](/reference/properties-events)
* [api](/reference/api)
* [Pages & components guide](/guide/frontend)
