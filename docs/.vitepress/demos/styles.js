// The one place that decides how a program looks in the docs. The window beside an example and the playground both use
// it, so the same program has the same look in both, and the look it has in a real project: Cluub's theme.css, then
// the program's own `theme` and `css`, then the project's theme.css (what the page marks with `demo-css`).

// The pages explorer.mjs writes for examples without one. Nothing here may style anything but `demo-` classes.
const MADE_UP = `
.demo-call { font: 600 13px/1.5 ui-monospace, SFMono-Regular, Menlo, monospace; overflow-wrap: anywhere; }
.demo-answer, .demo-problem, .demo-value { font: 12.5px/1.5 ui-monospace, SFMono-Regular, Menlo, monospace; white-space: pre-wrap; overflow-wrap: anywhere; }
.demo-answer, .demo-problem { padding: 8px 10px; border-radius: 8px; margin-top: 10px; max-height: 260px; overflow: auto; }
.demo-answer { background: color-mix(in srgb, var(--primary) 9%, transparent); }
.demo-problem { background: color-mix(in srgb, var(--danger) 12%, transparent); }
`;

// A program's styles ask for the visitor's system setting; in the docs they follow the site's own light/dark switch.
export const inTheme = (css, dark) => css.replace(/\(\s*prefers-color-scheme\s*:\s*(dark|light)\s*\)/g, (_, k) => ((k === 'dark') === dark ? '(min-width: 0px)' : '(max-width: 0px)'));

// Two style sheets: Cluub's own, and what the program and its project add to it.
export const programStyles = ({ themeCss, themes = '', css = '' }, dark) => [inTheme(themeCss, dark), inTheme(`${MADE_UP}\n${themes}\n${css}`, dark)];

// ---------- rules the self-test checks ----------
const selectorsOf = (css) => [...css.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{};]+)\{/g)].flatMap((m) => m[1].trim().startsWith('@') ? [] : m[1].split(',').map((s) => s.trim()));
export const classesOf = (css) => new Set(selectorsOf(css).flatMap((s) => [...s.matchAll(/\.([\w-]+)/g)].map((m) => m[1])));
// What the docs add around a program must leave the program's own elements alone.
export function lookProblems(frameCss) {
  return [
    ...selectorsOf(MADE_UP).filter((s) => !/^\.demo-[\w-]+$/.test(s)).map((s) => `styles.js styles "${s}": only demo- classes are allowed`),
    ...selectorsOf(frameCss).filter((s) => !/^(:root(\.demo-dark)?|#(app|tests|bottom|top)(\[hidden\])?|\.cluub-page)$/.test(s)).map((s) => `frame.css styles "${s}", so the window would look different from the playground`),
    ...[...frameCss.matchAll(/(--[\w-]+)\s*:/g)].filter((m) => !m[1].startsWith('--demo-')).map((m) => `frame.css sets ${m[1]}, which a program may use: name it --demo-...`),
  ];
}
