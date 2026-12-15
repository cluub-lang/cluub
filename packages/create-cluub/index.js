#!/usr/bin/env node
// npm create cluub@latest [name] [--template app|ai-chat|blank|showcase] [--db json|sqlite|postgres|mysql|mongo] [--fix]
// Also works with: pnpm create cluub, yarn create cluub, bun create cluub.
import { stdin, stdout, argv, env, exit, versions } from 'node:process';

// Check the Node version before loading anything that needs a modern Node.
if (Number(versions.node.split('.')[0]) < 18) {
  console.error(`Cluub needs Node.js 18 or newer, but this is Node ${versions.node}.\nInstall a newer version from https://nodejs.org (or run: nvm install 22 && nvm use 22), then try again.`);
  exit(1);
}
const readline = await import('node:readline/promises');
const { createProject, validateName, TEMPLATES, DATABASES, VERSION } = await import('@cluub-lang/cluub/new');

const useColor = stdout.isTTY && !env.NO_COLOR;
const paint = (code) => (s) => (useColor ? `\x1b[${code}m${s}\x1b[0m` : s);
const bold = paint(1), dim = paint(2), green = paint(32), cyan = paint(36), red = paint(31);

// Options may come before or after the project name: `--template app`, `--template=app`, `-t app`,
// `--db sqlite`, `--fix` (a switch: it never takes the next word, so it can't swallow the name).
// An unknown option, or one without its value, stops with an error (a typo must not pick another template).
const usage = 'npm create cluub@latest [name] -- [--template|-t app|ai-chat|blank|showcase] [--db json|sqlite|postgres|mysql|mongo] [--fix]';
const stop = (m) => { console.error(red(`✗ ${m}`)); exit(1); };
const args = argv.slice(2);
let name, template, database, autofix;
for (let i = 0; i < args.length; i++) {
  if (args[i] === '--') continue;
  const m = args[i].match(/^--?([A-Za-z][\w-]*)(?:=(.*))?$/);
  if (!m) { if (name === undefined) name = args[i]; else stop(`Give one project name (got "${name}" and "${args[i]}").`); continue; }
  const key = { t: 'template', h: 'help' }[m[1]] || m[1];
  const value = () => {
    const v = m[2] ?? (args[i + 1] !== undefined && !/^--?[A-Za-z]/.test(args[i + 1]) ? args[++i] : undefined);
    if (v === undefined || v === '') stop(`${args[i].split('=')[0]} needs a value, like --${key} ${key === 'db' ? 'sqlite' : 'showcase'}.`);
    return v;
  };
  if (key === 'template') template = value();
  else if (key === 'db') database = value();
  else if (key === 'fix') autofix = m[2] === undefined || !/^(no|n|false|0)$/i.test(m[2]);
  else if (key === 'no-fix') autofix = false;
  else if (key === 'help') { console.log(`Usage: ${usage}`); exit(0); }
  else stop(`Unknown option ${args[i].split('=')[0]}. Usage: ${usage}`);
}

const pm = (env.npm_config_user_agent || 'npm').split('/')[0];
const run = (script) => (pm === 'npm' ? `npm run ${script}` : `${pm} ${script}`);

async function main() {
  console.log(`\n${bold('Cluub')} ${dim(`v${VERSION}`)}: one language for frontend, backend and AI\n`);
  const interactive = stdin.isTTY && stdout.isTTY;
  const rl = interactive ? readline.createInterface({ input: stdin, output: stdout }) : null;
  try {
    while (!name || validateName(name)) {
      if (name && rl) console.log(red(`  ${validateName(name)}`));
      // No terminal to ask in: a name that was given must be valid; with none, the default is used.
      if (!rl) { if (name) throw new Error(validateName(name)); name = 'my-cluub-app'; break; }
      name = (await rl.question(`${cyan('?')} Project name ${dim('(my-cluub-app)')}: `)).trim() || 'my-cluub-app';
    }
    if (!template) {
      const keys = Object.keys(TEMPLATES);
      if (rl) {
        console.log(`${cyan('?')} Pick a template:`);
        keys.forEach((k, i) => console.log(`  ${bold(String(i + 1))}. ${k.padEnd(8)} ${dim(TEMPLATES[k])}`));
        const answer = (await rl.question(`  Number ${dim('(1)')}: `)).trim() || '1';
        template = keys[Number(answer) - 1] || (keys.includes(answer) ? answer : 'app');
      } else template = 'app';
    }
    // Older Cluub versions have no database choice; skip the question there.
    if (!database && DATABASES && template !== 'blank') {
      const keys = Object.keys(DATABASES);
      if (rl) {
        console.log(`${cyan('?')} Where should the data live?`);
        keys.forEach((k, i) => console.log(`  ${bold(String(i + 1))}. ${k.padEnd(8)} ${dim(DATABASES[k])}`));
        const answer = (await rl.question(`  Number ${dim('(1)')}: `)).trim() || '1';
        database = keys[Number(answer) - 1] || (keys.includes(answer) ? answer : 'json');
      } else database = 'json';
    }
    if (autofix === undefined) {
      autofix = rl ? /^y(es)?$/i.test((await rl.question(`${cyan('?')} Fix problems automatically when you save? ${dim('(y/N)')}: `)).trim()) : false;
    }
  } finally { rl?.close(); }

  const { dest } = createProject(name, { template, ...(database ? { database } : {}), autofix });
  console.log(`\n${green('✓')} Created ${bold(name)} with the ${cyan(template)} template${database && database !== 'json' ? ` and ${cyan(database)}` : ''} in ${dim(dest)}\n`);
  console.log(`Next steps:\n\n  cd ${name}\n  ${pm} install\n${['postgres', 'mysql', 'mongo'].includes(database) ? `  cp .env.example .env\n  docker compose -f db.compose.yml up -d\n` : ''}  ${run('dev')}\n`);
  console.log(`Then open ${cyan('http://localhost:3000')}. Edit any .clb file and the page reloads${autofix ? ' (safe problems are fixed on every save)' : ''}.`);
  if (template !== 'blank') console.log(`AI features use ${bold('your own key')}: ${cyan('npx cluub ai set claude')} (or openai / gemini).`);
  console.log(`\nDocs: ${cyan('https://cluub-lang.github.io/')}\n`);
}

main().catch((e) => { console.error(red(`✗ ${e.message}`)); exit(1); });
