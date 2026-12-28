// The one way a demo is compiled, in the docs, in the plan and in the self-test. A demo with a file name follows the
// folder rules; the others are one file, as in the playground.
export const compileDemo = (compile, demo, code) => compile({ [demo.file || 'main.clb']: code }, { enforceFolders: !!demo.file });

// The window's document. It has no network at all and an origin of its own, so a demo can't reach the docs page, its
// storage or any server.
export const frameHtml = ({ js, themeCss, frameCss }) => `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline' 'unsafe-eval'; style-src 'unsafe-inline'; img-src data: blob:; media-src data: blob:; form-action 'none'; base-uri 'none'">
<style id="theme-css">${themeCss.replace(/<\/style/gi, '')}</style><style>${frameCss}</style></head>
<body><div id="top" hidden></div><div id="app"></div><div id="tests" hidden></div><div id="bottom"></div>
<script>${js.replace(/<\/script/gi, '<\\/script').replace(/<!--/g, '<\\!--')}</script></body></html>`;
