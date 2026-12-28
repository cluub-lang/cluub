// Starts a compiled demo: the whole program, backend and frontend, in one place without a server. The window beside
// each example uses it (demo-frame.js), and so does the self-test (tests/demos.js), which has no browser.
import { createBackendR, instantiate, createBackend, makeR, ctxFromHeaders, upgradeRows } from '../../../runtime/core.js';
import { createFrontend, h } from '../../../runtime/client.js';
import { standIn, PACKAGES, ENV, PROFILES } from './stand-ins.js';

export const NOBODY = 'nobody';
export const visitor = (who) => (who === NOBODY ? null : { id: '1', email: 'ada@example.com', name: 'Ada Lovelace', role: who });

// demo: { server, client, items, old, auth }. onLog(text): what `log` writes. onError(error): a program error.
export async function startDemo(demo, { onLog = () => {}, onError = () => {}, fetchImpl = standIn(150) } = {}) {
  const settings = {};
  const R = createBackendR({ env: { ...ENV }, settings, fakeAI: true, fetchImpl });
  R.authSecret = `demo-${Math.random()}`;
  R.npm = PACKAGES; // see stand-ins.js
  R.log = (...a) => onLog(a.map((x) => (x && typeof x === 'object' ? JSON.stringify(x) : String(x))).join(' '));
  const prog = instantiate(demo.server, R);
  Object.assign(settings, prog.app.settings);
  const backend = createBackend(prog, R, { dev: true, fetchImpl, onError });
  // Rows saved by an older version of the program, brought up to date as `cluub start` does.
  for (const [name, rows] of Object.entries(demo.old || {})) {
    const s = prog.stores[name];
    for (const row of upgradeRows(rows, s.upgrades, 0, prog.models[s.model])) await backend.get(name).add(row);
  }
  await backend.seedStores();
  for (const [name, items] of Object.entries(demo.items || {})) {
    const store = backend.get(name);
    if (!(await store.count())) for (const item of items) await store.add(item);
  }

  // Who is signed in: a real browser keeps this in a cookie.
  const session = { user: visitor(demo.auth?.as || NOBODY) };
  const changed = new Set();
  const request = async (method, url, body, headers) => {
    const before = session.user, ctx = { ...ctxFromHeaders(headers), user: before };
    const res = await backend.dispatch(method, url, body, ctx);
    if (res.session !== undefined) session.user = ctx.user;
    if (session.user !== before) for (const f of changed) f(session.user);
    return res;
  };
  const clientR = makeR({ h }), clientProg = instantiate(demo.client, clientR);
  clientR.models = clientProg.models;
  const schedules = Object.entries(prog.services).flatMap(([service, s]) => (s.schedules || []).map((x) => ({ service, action: x.method })));

  return {
    R, settings, session, request, schedules, pages: clientProg.pages, routes: backend.routes,
    open: (options) => createFrontend(clientProg, { request, live: (cb) => R.live.subscribe(cb), ...options }),
    // Where to start: the address asked for if the program has a page there, else its front page, else its first page.
    first(...wanted) {
      return [...wanted, '/'].find((to) => to && this.hasPage(to)) || clientProg.pages[0]?.path.replace(/\{\w+\}/g, '1') || '/';
    },
    hasPage: (to) => clientProg.pages.some((p) => new RegExp(`^${p.path.replace(/\{\w+\}/g, '[^/]+')}$`).test(to.split(/[?#]/)[0])),
    onSession: (f) => changed.add(f),
    become(who) { session.user = visitor(who); },
    runSchedule: (s) => backend.runSchedule(s.service, s.action),
    // The visit to the sign-in provider and back: a made-up person says yes. Gives the address to go to, or null when
    // `path` is no such route.
    async signIn(path) {
      const r = backend.routes.find((x) => x.oauth === 'start' && x.re.test(path));
      if (!r) return null;
      const before = session.user;
      await backend.runOAuth(r.provider, { ...(PROFILES[r.provider] || PROFILES.any) }, session);
      if (session.user !== before) for (const f of changed) f(session.user);
      return r.redirect || '/';
    },
  };
}
