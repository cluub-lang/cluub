// Creates a new Cluub project from a template. Shared by `cluub new` and
// `npm create cluub` (the create-cluub package).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HOME = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const VERSION = JSON.parse(fs.readFileSync(path.join(HOME, 'package.json'), 'utf8')).version;
export const TEMPLATES = {
  app: 'Full-stack todos: layout, components, file storage, AI summary, tests',
  'ai-chat': 'An AI chat assistant with memory and structured AI output',
  blank: 'The folder structure and one page',
  showcase: 'A team task board that shows most of Cluub: sign-in, database, UI kit, themes, live updates, AI',
};

// Where the template's stores keep their data. `json` keeps the template as it is.
export const DATABASES = {
  json: 'JSON files in storage/ (simplest; good for prototypes)',
  sqlite: 'SQLite in storage/app.db (built into Node 22.13+)',
  postgres: 'PostgreSQL (DATABASE_URL; includes a Docker Compose file to run one locally)',
  mysql: 'MySQL 8 (DATABASE_URL; includes a Docker Compose file to run one locally)',
  mongo: 'MongoDB (DATABASE_URL; includes a Docker Compose file to run one locally)',
};
const DB_LABEL = { sqlite: 'SQLite', postgres: 'PostgreSQL', mysql: 'MySQL', mongo: 'MongoDB' };

// A local database for development, as a Docker Compose file: the service and the address the app uses.
export function localDatabase(database, name) {
  const db = name.toLowerCase().replace(/[^a-z0-9_]/g, '_');
  const pw = `${db}-dev-password`;
  if (database === 'postgres') return { url: `postgres://${db}:${pw}@127.0.0.1:5432/${db}`, service: `    image: postgres:18-alpine
    restart: unless-stopped
    environment:
      POSTGRES_USER: ${db}
      POSTGRES_PASSWORD: ${pw}
      POSTGRES_DB: ${db}
    ports:
      - "127.0.0.1:5432:5432"
    volumes:
      - db:/var/lib/postgresql
` };
  if (database === 'mysql') return { url: `mysql://${db}:${pw}@127.0.0.1:3306/${db}`, service: `    image: mysql:8.4
    restart: unless-stopped
    environment:
      MYSQL_USER: ${db}
      MYSQL_PASSWORD: ${pw}
      MYSQL_DATABASE: ${db}
      MYSQL_RANDOM_ROOT_PASSWORD: "yes"
    ports:
      - "127.0.0.1:3306:3306"
    volumes:
      - db:/var/lib/mysql
` };
  if (database === 'mongo') return { url: `mongodb://${db}:${pw}@127.0.0.1:27017/${db}?authSource=admin`, service: `    image: mongo:7
    restart: unless-stopped
    environment:
      MONGO_INITDB_ROOT_USERNAME: ${db}
      MONGO_INITDB_ROOT_PASSWORD: ${pw}
    ports:
      - "127.0.0.1:27017:27017"
    volumes:
      - db:/data/db
` };
  return null;
}

export function validateName(name) {
  if (!name) return 'Give your project a name, e.g. my-app.';
  if (!/^[a-z0-9][a-z0-9-_]*$/i.test(name)) return 'Project names can use letters, numbers, - and _ (and must start with a letter or number).';
  return null;
}

// autofix: the `dev` script runs `cluub dev --fix`, which fixes safe problems on every save.
export function createProject(name, { template = 'app', cwd = process.cwd(), database = 'json', autofix = false } = {}) {
  if (!DATABASES[database]) throw new Error(`Unknown database "${database}". Choose ${Object.keys(DATABASES).join(', ')}.`);
  const problem = validateName(name);
  if (problem) throw new Error(problem);
  const src = path.join(HOME, 'templates', template);
  if (!TEMPLATES[template] || !fs.existsSync(src)) throw new Error(`Unknown template "${template}". Available: ${Object.keys(TEMPLATES).join(', ')}.`);
  const dest = path.resolve(cwd, name);
  if (fs.existsSync(dest) && !fs.statSync(dest).isDirectory()) throw new Error(`"${name}" already exists and is a file, not a folder. Choose another name.`);
  if (fs.existsSync(dest) && fs.readdirSync(dest).length) throw new Error(`The folder "${name}" already exists and is not empty.`);
  // my-app -> MyApp, my--app- -> MyApp, 2fa-app -> App2faApp: always a valid PascalCase app name.
  let appName = name.split(/[-_]+/).filter(Boolean).map((p) => p[0].toUpperCase() + p.slice(1)).join('');
  if (!/^[A-Z]/.test(appName)) appName = `App${appName}`;
  const copy = (from, to) => {
    fs.mkdirSync(to, { recursive: true });
    for (const e of fs.readdirSync(from, { withFileTypes: true })) {
      const a = path.join(from, e.name);
      const b = path.join(to, e.name === '_gitignore' ? '.gitignore' : e.name === '_env.example' ? '.env.example' : e.name);
      if (e.isDirectory()) copy(a, b);
      else fs.writeFileSync(b, fs.readFileSync(a, 'utf8').replaceAll('{{AppName}}', appName).replaceAll('{{name}}', name));
    }
  };
  copy(src, dest);
  if (database !== 'json') useDatabase(dest, database, name);
  // package.json, so `npm install` + `npm run dev` work without a global install.
  fs.writeFileSync(path.join(dest, 'package.json'), JSON.stringify({
    name: name.toLowerCase(), private: true, type: 'module',
    scripts: { dev: autofix ? 'cluub dev --fix' : 'cluub dev', test: 'cluub test', build: 'cluub build', start: 'cluub start', check: 'cluub check' },
    devDependencies: { '@cluub-lang/cluub': `^${VERSION}` },
  }, null, 2) + '\n');
  // Claude skills and project rules, so every developer and AI tool works the same way.
  const skills = path.join(HOME, 'skills');
  if (fs.existsSync(skills)) fs.cpSync(skills, path.join(dest, '.claude', 'skills'), { recursive: true });
  fs.writeFileSync(path.join(dest, 'CLAUDE.md'), `# ${appName}: guide for Claude and other AI assistants

This is a Cluub app (\`.clb\` files). Language reference: https://cluub-lang.github.io/reference/language

## Rules
- Follow the folder layout and layers: page -> api -> service -> store / client / ai.
- Run \`cluub fix\` (safe automatic fixes) and \`cluub fmt\` (formatting), then \`cluub check\` (no errors) and \`cluub test\` (all pass) after every change.
- Every business rule and bug fix gets a test in \`tests/\`; never edit \`tests/generated/\`.
- Never put API keys in code; use \`cluub ai set <provider>\`.
- Commit messages follow Conventional Commits; don't push or open PRs without being asked.

## Skills
Use the skills in \`.claude/skills/\`: cluub-feature, cluub-backend, cluub-frontend, cluub-naming, cluub-tests,
cluub-code-review, cluub-review-pr, cluub-fix-issue, cluub-security, cluub-accessibility, cluub-debug.
`);
  const gi = path.join(dest, '.gitignore');
  const ignore = fs.existsSync(gi) ? fs.readFileSync(gi, 'utf8') : '';
  if (!/^node_modules\/?$/m.test(ignore)) fs.writeFileSync(gi, ignore + 'node_modules/\n');
  return { dest, appName, template, database, autofix };
}

// Points every store in data/ at the chosen database and adds what that database needs.
function useDatabase(dest, database, name) {
  const target = database === 'sqlite' ? 'saved in sqlite "storage/app.db"' : `saved in ${database} env.DATABASE_URL`;
  const dataDir = path.join(dest, 'data');
  for (const f of fs.existsSync(dataDir) ? fs.readdirSync(dataDir).filter((x) => x.endsWith('.clb')) : []) {
    const file = path.join(dataDir, f);
    const src = fs.readFileSync(file, 'utf8')
      .replace(/^(store \w+ holds \w+) saved in (?:sqlite |postgres |mysql |mongo )?("[^"]*"|env\.\w+)/gm, `$1 ${target}`)
      .replace(/^(store \w+ holds \w+)\s*$/gm, `$1 ${target}`)
      .replace(/about "(.*?)(?:, kept in memory| \(in memory\)|, saved to a JSON file[^"]*)"/g, `about "$1, saved in ${DB_LABEL[database]}"`);
    fs.writeFileSync(file, src);
  }
  const local = localDatabase(database, name);
  if (local) {
    const envLine = `\n# ${DB_LABEL[database]} for the stores (docker compose -f db.compose.yml up -d starts one locally)\nDATABASE_URL=${local.url}\n`;
    for (const f of ['.env.example', '.env']) {
      const p = path.join(dest, f);
      if (f === '.env.example' || fs.existsSync(path.join(dest, '.env.example'))) fs.writeFileSync(p, (fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : '') + envLine);
    }
    // A compose project of its own, so its container and volume never mix with docker-compose.yml's db
    // service from `cluub build --docker` (which creates another user in its own volume).
    fs.writeFileSync(path.join(dest, 'db.compose.yml'), `# A local ${DB_LABEL[database]} for development: docker compose -f db.compose.yml up -d
name: ${name.toLowerCase().replace(/[^a-z0-9_-]/g, '-')}-dev-db
services:
  db:
${local.service}
volumes:
  db:
`);
  }
}
