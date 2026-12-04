---
name: cluub-debug
description: Diagnose and fix problems in a running Cluub app - compile errors, failing tests, server errors, blank pages, AI and network failures. Use when something is broken and the cause is unknown.
---

# Debugging a Cluub app

1. **Compile first**: `cluub check`. Fix errors top to bottom; each has a code (`cluub errors E201`) and a hint.
2. **Tests**: `cluub test <filter>` narrows to one area; failure output shows got/expected and `file:line`.
3. **Server errors**: run `cluub dev` and read the terminal: every request is logged; 5xx errors print the action, the message, `(at file.clb:line)` and a stack trace whose frames are `.clb` files and lines (Node 20+). Reproduce with `curl` or a test using `request`.
4. **Step through it**: `cluub dev --inspect` (or `cluub test --inspect <filter>`, which waits for the debugger) opens the Node debugger on 127.0.0.1:9229. Attach VS Code ("attach", port 9229, `sourceMaps: true`; with the Cluub VS Code extension `.clb` files take breakpoints, without it set `"debug.allowBreakpointsEverywhere": true`) or Chrome (`chrome://inspect`), set a breakpoint on the `.clb` line, and inspect the values. See the Debugging guide.
5. **Blank page or crash box**: in `cluub dev` the toast or crash box ends with `(at ui/pages/x.clb:12)`, and dev tools show the `.clb` files (source maps); the browser console shows the error; usually reading a field of `nothing` (guard with `if x is not nothing`) or a missing `when loaded` result.
6. **AI**: `cluub ai` shows which keys are set; `cluub ai test <provider>` checks one; Ollama needs `ollama serve`.
7. **Network clients**: check the base URL and parameters; failures arrive as `NetworkError` (502).
8. **Node version**: Cluub needs Node 18+ (`node --version`).

Write a regression test for the bug before fixing (see `cluub-fix-issue`), then explain the root cause.
