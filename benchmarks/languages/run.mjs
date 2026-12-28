// Cluub next to Go, Rust, JavaScript and Python: node benchmarks/languages/run.mjs [--only programs|servers]
// Needs go and rustc (and python3 for the programs). Not part of the published packages. Takes about a minute and a half.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { compile } from '../../compiler/index.js';
import { createBackendR, instantiate, createBackend, useNumbers } from '../../runtime/core.js';
import { numberServices } from '../../compiler/numbers.js';
import * as js from './programs.js';

const HERE = path.dirname(fileURLToPath(import.meta.url)), CLI = path.join(HERE, '..', '..', 'cli', 'cluub.js');
const only = process.argv.includes('--only') ? process.argv[process.argv.indexOf('--only') + 1] : null;
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cluub-languages-'));
const median = (l) => [...l].sort((a, b) => a - b)[l.length >> 1];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const sh = (cmd, ...args) => execFileSync(cmd, args, { cwd: HERE, encoding: 'utf8' });
const bin = (n) => path.join(dir, n);
try {
  if (only !== 'servers') await programs();
  if (only !== 'programs') await servers();
} finally { fs.rmSync(dir, { recursive: true, force: true }); }

// Each program runs once to warm up, then 5 times; the median counts. Every language must give the same answer.
async function programs() {
  const N = { primes: 300000, fib: 32, lists: 200000 }, table = {}, answers = {};
  const add = (lang, name, ms, answer) => { (table[name] ||= {})[lang] = `${Number(ms) < 10 ? Number(ms).toFixed(2) : Number(ms).toFixed(1)} ms`; (answers[name] ||= new Set()).add(String(answer)); };
  const time = async (lang, name, f) => { await f(); const l = []; let v; for (let i = 0; i < 5; i++) { const t = performance.now(); v = await f(); l.push(performance.now() - t); } add(lang, name, median(l), v); };
  const r = compile({ 'programs.clb': fs.readFileSync(path.join(HERE, 'programs.clb'), 'utf8') });
  const R = createBackendR({ env: {} }), prog = instantiate(r.server, R);
  useNumbers(prog.services, numberServices(r.decls)); // as in an app made by `cluub build`
  const S = createBackend(prog, R).get('Programs');
  for (const [name, n] of Object.entries(N)) { await time('Cluub', name, () => S[name](n)); await time('JavaScript', name, () => js[name](n)); }
  sh('go', 'build', '-o', bin('go'), 'programs.go'); sh('rustc', '--edition', '2021', '-O', '-o', bin('rs'), 'programs.rs');
  const args = Object.values(N).map(String);
  for (const [lang, out] of [['Go', sh(bin('go'), ...args)], ['Rust', sh(bin('rs'), ...args)], ['Python', sh('python3', 'programs.py', ...args)]]) for (const line of out.trim().split('\n')) add(lang, ...line.split(' '));
  console.table(table);
  for (const [name, set] of Object.entries(answers)) if (set.size !== 1) throw new Error(`${name}: different answers ${[...set]}`);
}

// The same two routes on every server, in turns, 3 rounds, 64 connections.
async function servers() {
  sh('go', 'build', '-o', bin('load'), 'load.go'); sh('go', 'build', '-o', bin('go-server'), 'server.go'); sh('rustc', '--edition', '2021', '-O', '-o', bin('rs-server'), 'server.rs');
  for (const kept of [true, false]) {
    const app = bin(kept ? 'kept' : 'worked-out');
    fs.cpSync(path.join(HERE, 'app'), app, { recursive: true, filter: (f) => path.basename(f) !== 'dist' });
    if (!kept) fs.appendFileSync(path.join(app, 'app.clb'), '  autoCache "off"\n');
    execFileSync(process.execPath, [CLI, 'build'], { cwd: app, stdio: 'pipe' });
  }
  const cluub = (app, workers) => ({ cmd: [process.execPath, path.join(bin(app), 'dist', 'start.mjs')], cwd: bin(app), env: { CLUUB_WORKERS: String(workers), CLUUB_LOG: 'off' }, fills: workers * 2 });
  const runs = {
    'Cluub, 1 worker': cluub('kept', 1), 'Cluub, 1 worker, autoCache "off"': cluub('worked-out', 1), 'Go, one core': { cmd: [bin('go-server')], env: { GOMAXPROCS: '1' } },
    'Cluub, 4 workers': cluub('kept', 4), 'Cluub, 4 workers, autoCache "off"': cluub('worked-out', 4), 'Go, all cores': { cmd: [bin('go-server')], env: {} }, 'Rust (standard library), all cores': { cmd: [bin('rs-server')], env: {} },
  };
  const paths = { hello: '/api/hello', 'top 20 of 5,000 rows': '/api/top?group=g3' }, got = {}, answers = new Set();
  let port = 21000 + Math.floor(Math.random() * 10000);
  for (let round = 0; round < 3; round++) for (const [name, s] of Object.entries(runs)) {
    port++;
    const child = spawn(s.cmd[0], s.cmd.slice(1), { cwd: s.cwd, env: { ...process.env, ...s.env, PORT: String(port) }, stdio: 'ignore' }), base = `http://127.0.0.1:${port}`;
    try {
      for (let i = 0; !(await fetch(`${base}/api/hello`).then((r) => r.ok, () => false)); i++) { if (i > 100) throw new Error(`${name} did not start`); await sleep(50); }
      for (let i = 0; i < (s.fills || 0); i++) await fetch(`${base}/api/fill`, { method: 'POST', headers: { connection: 'close' } }); // every worker has its own rows
      answers.add(JSON.stringify((await (await fetch(base + paths['top 20 of 5,000 rows'])).json()).map((x) => [x.id, x.label, x.group, x.score])));
      for (const [k, p] of Object.entries(paths)) {
        const out = execFileSync(bin('load'), [`127.0.0.1:${port}`, p, '64', '700'], { encoding: 'utf8' }), m = /^(\d+) req\/s p50 (\d+)us p99 (\d+)us bad (\d+)/.exec(out);
        if (m[4] !== '0') throw new Error(`${name} ${p}: ${out}`);
        ((got[name] ||= {})[k] ||= []).push(Number(m[1]));
      }
    } finally { child.kill(); await sleep(150); }
  }
  console.table(Object.fromEntries(Object.entries(got).map(([n, o]) => [n, Object.fromEntries(Object.entries(o).map(([k, l]) => [k, `${median(l).toLocaleString('en')} req/s`]))])));
  if (answers.size !== 1) throw new Error(`different answers: ${[...answers].map((a) => a.slice(0, 200)).join('\n')}`);
}
