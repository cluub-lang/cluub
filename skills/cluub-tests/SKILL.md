---
name: cluub-tests
description: Write and maintain tests for Cluub apps (service rules, api contracts, UI flows) on top of the generated tests. Use when adding tests, when a feature lacks tests, or when tests fail.
---

# Testing Cluub apps

`cluub test` regenerates `tests/generated/` (model rules, `require` rules, api validation, page render, buttons) and runs everything with a fresh in-memory store, fake AI and no network. Never edit generated files; add your own in `tests/<area>.test.clb`.

## What to write

- **Service rules**: one test per business rule and per `fail` path.
  `expect OrderService.cancel("1") fails with "already shipped"`
- **Api contracts**: status codes and messages.
  `let r = request post "/api/orders" with {total: 0}` then `expect r.status is 400`
- **UI flows**: the main happy path per page.
  `render Checkout` → `type "..." into "<placeholder or label>"` → `click "Pay"` → `expect screen has "Thank you"`
- **Regression**: when fixing a bug, first write a test that fails, then fix.

## Rules

- Test names describe behaviour in a sentence.
- One behaviour per test; arrange data inside the test (stores start empty).
- AI is fake: plain prompts return `AI reply to: ...`, `as one of` returns the first option, `as Model` a valid sample. Assert on structure, not on wording.
- Clients return nothing in tests unless faked: `fake Weather.today returns {temp: 21}` tests the code that reads an answer, `fake Weather.today fails "down"` the outage path. Test your code around the outside API, never the API itself.

## Finding weak spots

- `cluub test --coverage` lists the backend lines no test runs (and writes `coverage/lcov.info`). Write a test for each branch under "Not run".
- `cluub test --mutate` (or `--mutate=50` on a big project) changes service and api code one step at a time (`is` ↔ `is not`, `<` ↔ `>=`, `and` ↔ `or`, `+` ↔ `-`, a dropped `require`, `return nothing`) and lists each change no test noticed with its file and line. For each survivor, add an `expect` that tells the original from the change (usually a boundary value or the error of a `require`). `--min-score 80` fails CI below 80 %.

## Done when

`cluub test` passes with no skipped areas, and every new rule or bug fix has its own test.
