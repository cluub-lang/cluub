# Language specification

This page says what the Cluub language **is**, which parts of it are stable, how it changes, and how old code keeps working. It is the entry point to the specification: the details live in the pages it links to, and those pages are normative too.

**Version.** This is the specification of the Cluub language as implemented by `@cluub-lang/cluub` 0.1. Until 1.0 the language is in beta: see [Stability](#stability) for what that promises.

## What is normative

A conforming implementation must accept exactly the programs these pages describe, report the errors they name, and give programs the meaning they describe.

| Part | Specified by |
|---|---|
| Lexical structure: lines, indentation, comments, tokens, text and interpolation | [Grammar: lexical structure](/reference/grammar#lexical-structure), [Expressions: text](/reference/expressions#text-and-interpolation) |
| Syntax: every declaration, statement, expression and view element, in EBNF | [Grammar](/reference/grammar) |
| Declarations and their members | [app](/reference/app), [model](/reference/model), [store](/reference/store), [client](/reference/client), [service](/reference/service), [api](/reference/api), [page](/reference/page), [component](/reference/component), [layout](/reference/layout), [theme](/reference/theme), [test](/reference/test) |
| Types, validation and coercion | [Types & validation](/reference/types) |
| Expressions, operators, precedence, scoping | [Expressions](/reference/expressions) |
| Statements and their effects (`transaction`, `sign in`, `send email`, `notify`, ...) | [Statements](/reference/statements) |
| Built-in functions and values | [Built-ins](/reference/builtins) |
| The UI: view elements, properties and events | [View elements](/reference/view-elements), [Properties & events](/reference/properties-events) |
| AI calls | [ask ai](/reference/ask-ai) |
| Layers and the project layout | [Project structure](/guide/structure), the layer rules E201 to E205 |
| Compile-time diagnostics (codes, meaning, whether they are errors) | [Errors](/reference/errors) |
| Runtime errors (status codes and messages) | [Runtime errors](/reference/runtime-errors) |

**Not normative:** the generated JavaScript, the exact wording of messages and hints (the codes are normative, the text may improve), the HTML and CSS class names the UI kit renders (other than those documented for theming), compile speed, and anything marked *edge case* or *limit* that the page calls an implementation limit.

**Where the pages and the compiler disagree,** that is a bug in one of them. The [Grammar](/reference/grammar) is checked against the parser, and every `cluub` code sample on this site is compiled by the self-test.

## Conformance

* **A conforming program** is a set of `.clb` files that compiles with no errors (warnings and suggestions are allowed). Its meaning is fully defined by the pages above, apart from what is explicitly left to the environment: the time, random ids, the order in which independent requests arrive, and the answers of outside services and AI providers.
* **A conforming implementation** accepts every conforming program, rejects every program with an error and reports at least the error codes this specification names for it, runs programs with the meaning specified, and passes the conformance checks: the templates, the docs samples and the regression programs in the repository's `tests/` (every program there states its expected results in `test` blocks or expected diagnostic codes).
* **Warnings** (W-codes) never stop a program from compiling. Suggestions (hints) are advice.

### The conformance suite

The repository's `tests/conformance/` folder holds small `.clb` programs grouped by area: `lexical`, `declarations`, `types`, `expressions`, `statements`, `views`, `layers` and `errors`. Each program is one check, in one of two forms:

* **A program with `test` blocks** must compile with no errors, and all its tests must pass (at least one must run).
* **A program whose first line is an expectation** must be rejected with exactly the listed error codes (each code counted once, in any order; warnings are ignored):

```text
# expect: E013, E105, E201
```

Run it with `node tests/conformance.js` (it is also part of `npm test`). Another implementation can run the same programs: `node tests/conformance.js --impl path/to/impl.js`, where the module exports `compile(files)` (returning `{ ok, diagnostics: [{ code, severity }], server, client }`) and `runTests({ serverCode, clientCode })` (returning `{ passed, failed, results }`), or call `runConformance({ compile, runTests })` from `tests/conformance.js`.

## Stability

Each part of the language has a stability level. The level is per feature, not per release.

| Level | Promise | Today |
|---|---|---|
| **Stable** | No breaking change without the [deprecation policy](#deprecation-policy). | Everything on the reference pages, unless marked below. |
| **Beta** | May change in a minor release, with a changelog entry under *Changed* and a migration when it can be automatic. | AI calls with `tools`, `stream ai ... then`, live updates (`when "x" changes`, `notify`), themes and component `css`, the UI kit elements (`table`, `chart`, `fields`, ...), `oauth` routes, `extern` clients, MySQL and MongoDB stores. |
| **Experimental** | May change or disappear in any release. Documented as experimental where it appears. | Nothing yet. |

During **0.x (beta)**, a minor release (0.1 → 0.2) may contain breaking changes to stable features, but only through deprecation: a deprecated form keeps compiling, with warning W109, for at least one more minor release. From **1.0** on, stable features change incompatibly only in a major release.

**What counts as breaking:** a conforming program that stops compiling, starts reporting a new *error* where it compiled before, or behaves differently at runtime (other than fixing behaviour that contradicted this specification). New warnings, new keywords used only in new positions (keywords are contextual, so existing names keep working), new built-ins, new optional settings and new error codes for programs that were already wrong are not breaking.

## Deprecation policy

1. **Announce.** A form that is going away is marked deprecated in a release: its reference page says so and names the replacement, and the changelog lists it under *Deprecated*.
2. **Warn, don't break.** The deprecated form keeps compiling and behaving as before. The compiler reports **W109** at each use, naming the replacement, the version that deprecated it and the version that may remove it: `... It is deprecated since Cluub 0.3 and will be removed in 1.0.`
3. **Migrate automatically.** Before a form is deprecated, `cluub migrate` learns to rewrite it. A form is never deprecated without an automatic rewrite unless the rewrite cannot be known (the changelog then says what to do by hand).
4. **Keep it long enough.** A deprecated form stays for at least one further minor release during 0.x, and for at least one major release from 1.0 on.
5. **Remove.** Only in a release whose changelog lists the removal under *Removed*. Its uses then fail with a normal compile error whose hint names the replacement and `cluub migrate`.

Runtime behaviour that changes (a default, a status code) follows the same steps where it can: an app setting keeps the old behaviour for the deprecation period, and the server prints a warning at startup while the old behaviour is in use.

**Cluub 0.1 has no deprecated forms.**

## Migrating code: `cluub migrate`

```text
cluub migrate            # rewrite every deprecated form in the project, then check it
cluub migrate --dry-run  # list what would change, write nothing
```

`cluub migrate` reads every `.clb` file of the project (not `tests/generated/`), rewrites each deprecated form to its replacement, writes the changed files and runs `cluub check`. It works on tokens, so text inside `"strings"`, `"""text blocks"""` and `# comments` is never changed, and it repeats until nothing is left (one rewrite can reveal another). A file with a syntax error is left alone and reported by the check. With nothing to change it says `Nothing to migrate`.

To upgrade an app to a new Cluub version:

1. Commit your work, so the migration is one reviewable diff.
2. Update the package: `npm install -D @cluub-lang/cluub@latest`.
3. Run `npx cluub migrate`, then `npx cluub test`.
4. Read the new version's changelog for anything under *Changed* or *Removed* that `cluub migrate` couldn't do.

## Changing the specification

Language changes are proposed in a GitHub issue or discussion that states the problem, the new syntax or meaning, how it interacts with the layers, and whether it is breaking. An accepted change lands together with its reference pages, its grammar rules, an entry in the changelog, regression programs, and, for breaking changes, the deprecation and its `cluub migrate` rewrite.

## See also

* [Grammar](/reference/grammar): the formal syntax.
* [Errors](/reference/errors): every diagnostic code, including W109.
* [Changelog](/changelog): what changed in each release.
* [Roadmap](/reference/roadmap): what is not done yet.
