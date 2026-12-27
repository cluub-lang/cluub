# Debugging

Every error already names the `.clb` file and line it came from (see [Source locations](/reference/runtime-errors#source-locations)). When that is not enough, stop the program on a line of your `.clb` code and look around: the values of `let` variables, parameters and `user`, step by step. This works for the backend (services, apis, tests) in VS Code and Chrome DevTools, and for pages in the browser's own dev tools.

## Stack traces name `.clb` lines

The server program carries a source map, so Node's own stack traces point at your files. In `cluub dev`, a program error is logged with three frames:

```text
✗ OrdersApi.total: Cannot read properties of null (reading 'price') (at services/orders.clb:12)
    at services.Orders.total (/home/me/shop/services/orders.clb:12:1)
    at Object.handler (/home/me/shop/api/orders-api.clb:8:1)
    at file:///home/me/shop/node_modules/@cluub-lang/cluub/runtime/core.js:871:59
```

The same holds under `cluub start`, `node dist/start.mjs` and `cluub test`. Lines are exact; the column is the start of the statement. This needs Node 20 or newer; on Node 18 the frames name the generated `dist/server.js`, and the `(at file:line)` part still names the `.clb` line.

## Breakpoints in the backend

Start the dev server with the debugger open:

```bash
cluub dev --inspect          # listens on 127.0.0.1:9229
cluub dev --inspect=9230     # another port
```

The debugger only listens on `127.0.0.1`, so nothing outside your machine can attach. Then attach from your editor or browser and set breakpoints in the `.clb` files themselves.

### VS Code

Add this to `.vscode/launch.json`, start `cluub dev --inspect`, then run **Attach to Cluub** from the Run and Debug view:

```json
{
  "version": "0.2.0",
  "configurations": [
    {
      "name": "Attach to Cluub",
      "type": "node",
      "request": "attach",
      "address": "127.0.0.1",
      "port": 9229,
      "restart": true,
      "sourceMaps": true,
      "resolveSourceMapLocations": ["${workspaceFolder}/**", "!**/node_modules/**"],
      "skipFiles": ["<node_internals>/**", "**/node_modules/@cluub-lang/cluub/runtime/**"]
    }
  ]
}
```

Click in the gutter of a `.clb` file (a service action, an api route, a test) to set a breakpoint, then call the api from the page or with `curl`. VS Code stops on that line and shows the variables. With the [Cluub extension](/guide/editors#vs-code) installed, `.clb` files take breakpoints as they are. Without it, VS Code only offers breakpoints in languages it knows how to debug, so allow them in `.clb` files once, in `.vscode/settings.json`:

```json
{ "debug.allowBreakpointsEverywhere": true }
```

### Chrome DevTools

Open `chrome://inspect`, click **Configure…**, add `127.0.0.1:9229`, and click **inspect** under the Cluub process. Your `.clb` files are listed under **Sources** (press Ctrl+P / Cmd+P and type the file name); click a line number to set a breakpoint.

### After a rebuild

`cluub dev` rebuilds when you save. The new server program has the same name as the old one (`dist/server.js`) and its own source map, so the debugger keeps your breakpoints and moves them with the code. If a breakpoint ever stops on the wrong line after a big edit, remove it and set it again.

## Breakpoints in tests

```bash
cluub test --inspect             # wait for a debugger on 127.0.0.1:9229, then run every test
cluub test --inspect orders      # only the tests whose name contains "orders"
cluub test --inspect=9230
```

`cluub test --inspect` waits until a debugger attaches, so you have time to set breakpoints before the first test runs. Attach as above (VS Code: **Attach to Cluub**). Breakpoints work in tests, services and apis. When the tests are done, Node waits for the debugger to disconnect before it exits.

## Pages

Pages run in the browser, so use the browser's dev tools: under **Sources** they list your `.clb` pages and components (through `/_cluub/app.client.js.map`) and accept breakpoints. `--inspect` is not needed for that.

## Production

`cluub build` writes `dist/server.js.map` next to `dist/server.js`, and maps for the modules `server.mjs` and `client.mjs`, which are what runs after a build. They hold the text of your `.clb` files and stay outside `dist/public/`, so they are never served; stack traces in the server log name `.clb` lines. Never expose the inspector of a production server: `cluub start` has no `--inspect` flag, and Node's own `node --inspect` should only ever listen on `127.0.0.1`.
