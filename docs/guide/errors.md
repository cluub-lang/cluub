# Errors & suggestions

Every problem Cluub reports has:

1. a **code** (look it up with `cluub errors E201` or in the [error reference](/reference/errors)),
2. the **exact file, line and column**, with the code underlined,
3. a **plain-English message**, and
4. a **hint** that tells you how to fix it.

<!-- demo error=E105
page Shop at "/shop"
  state items = [{name: "Tea"}, {name: "Coffee"}]

  view
    for item in items
      text itme.name
-->
```text
error E105 ui/pages/shop.clb:14:12
  I don't know what "itme" is.
  13 |     for item in items
  14 |       text itme.name
     |            ^^^^
  hint: Did you mean "item"?
```

## Three levels

| Level | Meaning | Blocks the build? |
|---|---|---|
| **error** (`E…`) | the program is wrong or breaks the architecture | yes |
| **warning** (`W…`) | it works, but it will hurt later (unused dependency, oversized action) | no |
| **suggestion** | a habit that helps the team (add an `about` line) | no |

`cluub dev` and `cluub check` show all three every time you save, so you get suggestions **while you code**.

## Suggestions that teach good design

* **W102**: *Action "checkout" has 31 statements.* Hint: split it into smaller actions that each do one thing (Single Responsibility Principle).
* **W103**: *OrderService has 11 actions. Large services are hard to test and change.*
* **W101**: *"Mailer" is listed in `uses` but never used.*
* **E401**: *This looks like a secret key written directly in the code. Put it in the .env file and read it with env.MY_KEY.*

## Automatic fixes

`cluub fix` makes the fixes that are certain, and `cluub dev --fix` makes them on every save:

- `==`, `!=`, `&&`, `||`, `!` become `is`, `is not`, `and`, `or`, `not` (E006), and tabs used for indentation become 2 spaces (E001).
- A misspelling with exactly one "Did you mean" suggestion is corrected (unknown names, types, dependencies, fields, actions, routes, store methods, parameters, view elements, chart types, design tokens, app settings).
- A missing `uses X` line is added (E106) when the layer rules allow it.
- A name that isn't PascalCase (E102) or camelCase (E103) is renamed everywhere in the project, unless the new name is already taken. Field names written as text in `columns [...]` and `series [...]` lists are renamed too. Data already saved keeps the old field name: when you rename a field of a model in a `saved in` store, add an [`upgrade` step](/reference/store#upgrades) `rename old_name to newName` to the store.
- A file that holds one declaration in the wrong folder moves to the right one (E301).

After each fix the project is checked again; a fix is kept only when there are fewer errors than before. `cluub fix --dry-run` lists the fixes without making them. `cluub fmt` formats every `.clb` file in one style (spacing, blank lines, a final newline); it never changes text, comments or what the code means, and leaves a file with a syntax error alone. Run `cluub fmt --check` in CI.

## Runtime errors are precise too

| Situation | What the user / caller sees |
|---|---|
| Invalid input to an api | `400` *"total must be a number (got "abc")"* with the field name |
| `require` fails | `400` with your message |
| Missing item | `404` *"Order "17" was not found"* |
| AI without a key | `502` *"No API key for claude. Run "cluub ai set claude" (or add ANTHROPIC_API_KEY=... to .env). Never put keys in code."* |
| Outside API down | `502` *"Weather.forecast failed: GET https://… returned 503 Service Unavailable"* |
| A bug in your code | `500` *"Something went wrong on the server."* to users; full details in the server log |

In production, AI and outside-API errors also reach users as a short, safe message (*"The AI service is not available right now. Please try again."*); the details go to the server log. Messages from `require`, `fail` and validation are always shown.

In development the server log names the `.clb` line of a bug (`(at services/orders.clb:12)`), and its stack trace lists `.clb` files and lines instead of generated JavaScript. To stop on a line and look at the values, run `cluub dev --inspect` and set a breakpoint in the `.clb` file: see [Debugging](/guide/debugging).

In the browser, these messages appear automatically as a toast. You don't write any error-handling code unless you want to (`try … catch`).
