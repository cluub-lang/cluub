# Contributing to Cluub

Thanks for helping! The full guide (how the compiler works, adding a view element, built-in or diagnostic, publishing) is at **https://cluub-lang.github.io/contributing**.

## Quick start

```bash
git clone https://github.com/cluub-lang/cluub.git && cd cluub
nvm use 22            # Node 18+ is required
npm test              # must print "All good"
npm run docs:dev      # docs with live playground
```

## Ground rules

- **Zero dependencies** for `cluub` and `create-cluub`.
- **Every change has a test**: a regression case in `tests/regressions.js` for bugs, samples that compile for docs.
- **Docs and changelog** (`docs/changelog.md`, `[Unreleased]`) are part of the change.
- **Conventional Commits**: `feat(parser): ...`, `fix(runtime): ...`, `docs: ...`.
- One topic per pull request; fill in the PR template.

## Fuzzing and conformance

`tests/fuzz.js` generates random valid Cluub programs from the grammar and random broken versions of them (deleted, duplicated and swapped tokens and lines, stray characters, tabs, CRLF and lone `\r`, unicode, unterminated text, deep nesting), and checks that `compile()` only ever reports diagnostics (never a JavaScript error), that every diagnostic points inside its file, that valid programs compile and pass their tests, that `format` and `migrate` are idempotent and keep the compiled output, and that the generated JavaScript parses. `npm test` runs a small fixed-seed round; after changing the lexer, parser, checker, codegen or formatter, run a long one:

```bash
node tests/fuzz.js --seed 7 --count 5000     # --mutants 12 for more broken programs per valid one
```

A failure prints its seed, round and program, so it replays exactly. Fix the compiler, and add the smallest program that shows the bug to `tests/regressions.js`.

`tests/conformance/` holds small programs grouped by area of the [specification](https://cluub-lang.github.io/reference/specification#conformance); `node tests/conformance.js` runs them. Add one when you add or change a language rule.

AI assistants: this repo ships Claude skills in `.claude/skills/` and rules in `CLAUDE.md`.
By contributing you agree to the [Code of Conduct](CODE_OF_CONDUCT.md) and to license your work under the [MIT License](LICENSE).
