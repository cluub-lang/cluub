// The docs build: finds the examples while the pages are rendered, wraps each one in <CluubDemo>, and gives the
// component its programs (one small file per page, loaded when a demo comes into view) and the window's code.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { planPage, pagesOf, DOCS } from './plan.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const RUNTIME = path.resolve(HERE, '../../../runtime');
const MARKER = /^<!--\s*(demo-setup|demo-css|demo|no-demo)(?![\w-])/;

// Plans are kept until the page changes.
const kept = new Map();
function planOf(page) {
  const at = fs.statSync(path.join(DOCS, page)).mtimeMs, had = kept.get(page);
  if (had?.at === at) return had.plan;
  const plan = planPage(page);
  kept.set(page, { at, plan });
  return plan;
}

// markdown-it: `<!-- demo ... -->` comments leave the page, and every example gets its window.
export function demoMarkdown(md) {
  md.core.ruler.push('cluub-demos', (state) => {
    const page = state.env.relativePath;
    if (!page || !fs.existsSync(path.join(DOCS, page))) return;
    let n = 0, marked = false;
    state.tokens = state.tokens.filter((t) => {
      const marker = t.type === 'html_block' && t.content.trim().match(MARKER);
      if (marker) { marked ||= !/^demo-(setup|css)$/.test(marker[1]); return false; }
      if (t.type === 'fence') { if (marked || /^cluub\b/.test(t.info.trim())) t.meta = { ...t.meta, demo: { page, n: n++ } }; marked = false; }
      return true;
    });
  });
  const fence = md.renderer.rules.fence;
  md.renderer.rules.fence = (tokens, i, ...rest) => {
    const html = fence(tokens, i, ...rest), at = tokens[i].meta?.demo;
    if (!at) return html;
    const demo = planOf(at.page).demos[at.n];
    if (!demo) throw new Error(`docs/${at.page}: example ${at.n + 1} has no demo (see demos/plan.mjs)`);
    if (demo.mode === 'none') return html;
    return `<CluubDemo page="${md.utils.escapeHtml(at.page)}" :n="${at.n}">${html}</CluubDemo>\n`;
  };
}

// Pages with demos use the room of the outline beside them (see custom.css).
export function demoPageData(pageData) {
  const page = pageData.relativePath;
  if (!fs.existsSync(path.join(DOCS, page)) || !planOf(page).demos.some((d) => d.mode !== 'none')) return;
  pageData.frontmatter.pageClass = [pageData.frontmatter.pageClass, 'has-demos'].filter(Boolean).join(' ');
}

const PROGRAMS = 'virtual:cluub-demos', WINDOW = 'virtual:cluub-demo-window';
export function demoVite() {
  return {
    name: 'cluub-demos',
    resolveId: (id) => (id === WINDOW || id === PROGRAMS || id.startsWith(`${PROGRAMS}/`) ? `\0${id}` : null),
    async load(id) {
      if (id === `\0${WINDOW}`) {
        const out = await build({ entryPoints: [path.join(HERE, 'demo-frame.js')], bundle: true, write: false, minify: true, format: 'iife', target: 'es2022', charset: 'utf8', legalComments: 'none', metafile: true });
        for (const f of Object.keys(out.metafile.inputs)) this.addWatchFile(path.resolve(f));
        const css = (f) => { this.addWatchFile(f); return fs.readFileSync(f, 'utf8'); };
        return `export default ${JSON.stringify({ js: out.outputFiles[0].text, themeCss: css(path.join(RUNTIME, 'theme.css')), frameCss: css(path.join(HERE, 'frame.css')) })}`;
      }
      if (id === `\0${PROGRAMS}`) {
        const pages = pagesOf().filter((p) => planOf(p).demos.length);
        return `export default {\n${pages.map((p) => `${JSON.stringify(p)}: () => import(${JSON.stringify(`${PROGRAMS}/${p.replace(/\.md$/, '')}`)}),`).join('\n')}\n}`;
      }
      if (id.startsWith(`\0${PROGRAMS}/`)) {
        const page = `${id.slice(PROGRAMS.length + 2)}.md`;
        this.addWatchFile(path.join(DOCS, page));
        const { css, demos } = planOf(page);
        // A page's own styles, without the fonts they import from other sites.
        return `export default ${JSON.stringify({ css: css.replace(/@import[^;]*;/g, ''), demos: demos.map(({ page: _p, n: _n, line: _l, reason: _r, ...d }) => d) })}`;
      }
      return null;
    },
  };
}
