<script setup>
import { ref, computed, onMounted, onBeforeUnmount, watch, nextTick } from 'vue';
import { useData } from 'vitepress';
import { compile, formatDiagnostic, generateTests, explain } from '../../../compiler/index.js';
import { runTests } from '../../../runtime/testing.js';
import themeCss from '../../../runtime/theme.css?raw';
import { startDemo, NOBODY } from '../demos/demo-app.js';
import { programStyles } from '../demos/styles.js';
import { standInPictures, leaving, catchLinks } from '../demos/surroundings.js';
import { standIn, PACKAGES, ENV } from '../demos/stand-ins.js';
import { examples } from './examples.js';

const names = Object.keys(examples);
const example = ref(names[1]);
const code = ref(examples[names[1]]);
const tab = ref('preview');
const role = ref('po');
const result = ref(null);
const tests = ref(null);
const testing = ref(false);
const frame = ref(null);
const editor = ref(null);
const path = ref('/');
const note = ref('');
const who = ref(NOBODY);
// The docs example this program came from (`&demo=guide/data.md:3` in the address): how its window starts it.
const demo = ref(null);
const projectCss = ref(''); // the theme.css that the example's page shows with it
const { isDark } = useData();
let demoName = '', running = null, wanted = null, timer = null;
const people = computed(() => (demo.value?.auth ? [[NOBODY, 'nobody'], ['user', 'Ada (user)'], ...demo.value.auth.roles.filter((r) => r !== 'user').map((r) => [r, `Ada (${r})`])] : []));

const errors = computed(() => (result.value?.diagnostics || []).filter((d) => d.severity === 'error'));
const others = computed(() => (result.value?.diagnostics || []).filter((d) => d.severity !== 'error'));
const explainText = computed(() => (result.value?.ok ? explain(result.value.decls, role.value) : ''));
const lineCount = computed(() => code.value.split('\n').length);

// How the program looks, the same as in the window beside an example (see styles.js).
function dress() {
  const sheets = frame.value?.contentDocument?.querySelectorAll('head > style'), r = result.value;
  if (sheets?.length === 2) programStyles({ themeCss, themes: r?.ok ? r.themes : '', css: projectCss.value }, isDark.value).forEach((css, i) => { sheets[i].textContent = css; });
}

let mountId = 0;
async function mount(r) {
  const doc = frame.value?.contentDocument;
  if (!doc) return;
  const mine = ++mountId;
  doc.open();
  doc.write('<!doctype html><html lang="en"><head><meta charset="utf-8"><style></style><style></style></head><body><div id="app"></div></body></html>');
  doc.close();
  dress();
  running?.stop();
  running = null;
  note.value = '';
  if (!r.ok) return;
  // An example of the docs gets the same made-up answers from outside as in its window; other programs use the network.
  const program = { server: r.server, client: r.client }, root = doc.getElementById('app');
  const options = { onError: (e) => console.warn(e), onLog: (t) => console.log('[log]', t), fetchImpl: demo.value ? standIn(150) : undefined };
  let app;
  try {
    // The example's sample items may not fit its stores any more once the code is edited: then it starts without them.
    app = await startDemo({ ...demo.value, ...program }, options).catch((e) => { if (!demo.value) throw e; return startDemo({ ...demo.value, items: {}, old: null, ...program }, options); });
  } catch (e) {
    if (mine === mountId) root.textContent = `This program could not start: ${e.message}`;
    return;
  }
  if (mine !== mountId) return;
  if (!app.pages.length) {
    path.value = '';
    root.innerHTML = '<main class="cluub-page"><p class="muted">This program has no pages. Add a <code>page Home at "/"</code> to see a preview.</p></main>';
    return;
  }
  let fe = null;
  const say = (text) => { note.value = text; };
  const start = (to) => {
    fe?.stop();
    root.replaceChildren();
    path.value = wanted = to;
    fe = app.open({ root, doc, onNavigate: (p) => { path.value = wanted = p; say(''); }, leave: visit }).start(to);
  };
  const visit = leaving({ app: () => app, start, here: () => path.value, say });
  catchLinks(doc, visit);
  standInPictures(doc, () => app.R.files);
  const show = (user) => { who.value = !user ? NOBODY : people.value.some(([x]) => x === user.role) ? user.role : 'user'; };
  show(app.session.user);
  app.onSession(show);
  running = { stop: () => fe.stop(), go: (to) => fe.go(to), become(x) { app.become(x); start(app.first(path.value)); } };
  start(app.first(wanted, demo.value?.open)); // editing the code keeps the open page
}
function goTo() { const to = path.value.trim(); running?.go(to.startsWith('/') ? to : `/${to}`); }

function run() {
  const r = compile({ 'main.clb': code.value });
  result.value = r;
  tests.value = null;
  if (!r.ok && tab.value === 'preview') tab.value = 'problems';
  nextTick(() => mount(r));
  if (tab.value === 'tests') runAllTests();
  try { history.replaceState(null, '', '#code=' + btoa(unescape(encodeURIComponent(code.value))) + (demoName ? `&demo=${demoName}` : '')); } catch { /* ignore */ }
}

async function runAllTests() {
  if (!result.value?.ok) { testing.value = false; return; }
  const mine = result.value; // editing the code makes these results old
  testing.value = true;
  try {
    const gen = generateTests(mine.decls);
    const r = compile({ 'main.clb': code.value, ...gen });
    if (!r.ok) { tests.value = { error: r.diagnostics.filter((d) => d.severity === 'error').map((d) => formatDiagnostic(d, r.sources)).join('\n') }; return; }
    const res = await runTests({ serverCode: r.server, clientCode: r.client, ...(demo.value ? { npm: PACKAGES, env: ENV } : {}) });
    if (mine === result.value) tests.value = { ...res, generated: gen };
  } finally { if (mine === result.value) testing.value = false; }
}

function jump(d) {
  const lines = code.value.split('\n');
  let pos = 0;
  for (let i = 0; i < d.line - 1; i++) pos += lines[i].length + 1;
  pos += (d.col || 1) - 1;
  editor.value.focus();
  editor.value.setSelectionRange(pos, pos + (d.length || 1));
}

function onKey(e) {
  if (e.key === 'Tab') {
    e.preventDefault();
    const el = e.target, s = el.selectionStart;
    code.value = code.value.slice(0, s) + '  ' + code.value.slice(el.selectionEnd);
    nextTick(() => el.setSelectionRange(s + 2, s + 2));
  }
  if (e.key === 'Enter') {
    e.preventDefault();
    const el = e.target, s = el.selectionStart;
    const lineStart = code.value.lastIndexOf('\n', s - 1) + 1;
    const line = code.value.slice(lineStart, s);
    let indent = line.match(/^ */)[0];
    if (/^\s*(model|service|api|page|component|layout|test|store|client|app|view|action|if|else|for|while|try|catch|when|row|column|card|box|header|footer|nav|section|grid|list|form)\b/.test(line) && !/,\s*$/.test(line)) indent += '  ';
    code.value = code.value.slice(0, s) + '\n' + indent + code.value.slice(el.selectionEnd);
    nextTick(() => el.setSelectionRange(s + 1 + indent.length, s + 1 + indent.length));
  }
}

function syncScroll(e) { const g = e.target.previousElementSibling; if (g) g.scrollTop = e.target.scrollTop; }

watch(example, (n) => { demo.value = wanted = null; projectCss.value = ''; demoName = ''; code.value = examples[n]; tab.value = 'preview'; });
watch(code, () => { clearTimeout(timer); timer = setTimeout(run, 300); });
watch(tab, (t) => { if (t === 'tests' && !tests.value) runAllTests(); if (t === 'preview') nextTick(() => mount(result.value)); });

// The program in the address: `#code=...`, from a shared link or from an example of the docs.
let opening = 0;
async function open() {
  const mine = ++opening, m = location.hash.match(/#code=([^&]+)(?:&demo=([\w./-]+):(\d+))?/);
  if (m) {
    let text = code.value, from = null, css = '';
    try { text = decodeURIComponent(escape(atob(m[1]))); } catch { /* ignore */ }
    if (m[2]) try {
      const { default: pages } = await import('virtual:cluub-demos');
      const page = (await pages[m[2]]()).default;
      from = page.demos[m[3]] || null;
      if (from) css = page.css;
    } catch { /* the docs changed since: it starts like any program */ }
    if (mine !== opening) return;
    demo.value = from;
    projectCss.value = css;
    demoName = from ? `${m[2]}:${m[3]}` : '';
    wanted = null;
    code.value = text;
    tab.value = from?.mode === 'tests' ? 'tests' : 'preview';
    await nextTick();
    clearTimeout(timer); // it starts right now
  }
  run();
}
onMounted(() => { open(); addEventListener('hashchange', open); });
watch(isDark, dress);
onBeforeUnmount(() => { removeEventListener('hashchange', open); clearTimeout(timer); mountId++; running?.stop(); });
</script>

<template>
  <div class="pg">
    <div class="pg-bar">
      <select v-model="example" aria-label="Example">
        <option v-for="n in names" :key="n" :value="n">{{ n }}</option>
      </select>
      <span class="pg-status" :class="{ bad: result && !result.ok }">
        <template v-if="result">
          {{ result.ok ? `✓ compiled in ${result.ms}ms` : `✗ ${errors.length} error${errors.length === 1 ? '' : 's'}` }}
          <span v-if="others.length" class="pg-dim"> · {{ others.length }} suggestion{{ others.length === 1 ? '' : 's' }}</span>
        </template>
      </span>
    </div>
    <div class="pg-main">
      <div class="pg-editor">
        <pre class="pg-gutter" aria-hidden="true"><span v-for="n in lineCount" :key="n" :class="{ err: errors.some((d) => d.line === n) }">{{ n }}</span></pre>
        <textarea ref="editor" v-model="code" spellcheck="false" autocapitalize="off" autocomplete="off" @keydown="onKey" @scroll="syncScroll" aria-label="Cluub code"></textarea>
      </div>
      <div class="pg-out">
        <div class="pg-tabs" role="tablist">
          <button v-for="t in [['preview', 'Preview'], ['problems', `Problems${result?.diagnostics.length ? ' (' + result.diagnostics.length + ')' : ''}`], ['tests', 'Tests'], ['explain', 'Explain'], ['js', 'JavaScript']]" :key="t[0]" :class="{ on: tab === t[0] }" role="tab" @click="tab = t[0]">{{ t[1] }}</button>
        </div>
        <div v-show="tab === 'preview'" class="pg-preview">
          <div class="pg-url">
            <input v-model="path" type="text" spellcheck="false" autocapitalize="off" aria-label="Address of the page" @keydown.enter="goTo">
            <label v-if="people.length">Signed in: <select :value="who" @change="running?.become($event.target.value)"><option v-for="[id, name] in people" :key="id" :value="id">{{ name }}</option></select></label>
          </div>
          <iframe ref="frame" title="App preview"></iframe>
          <p v-if="projectCss" class="pg-note">With the <code>theme.css</code> that the docs show next to this example.</p>
          <p v-if="note" class="pg-note" role="status">{{ note }}</p>
        </div>
        <div v-if="tab === 'problems'" class="pg-panel">
          <p v-if="!result?.diagnostics.length" class="pg-ok">No problems. Nice.</p>
          <button v-for="(d, i) in result?.diagnostics" :key="i" class="pg-diag" :class="d.severity" @click="jump(d)">
            <div class="pg-diag-head"><b>{{ d.severity === 'hint' ? 'suggestion' : d.severity }} {{ d.code }}</b> <span>line {{ d.line }}</span></div>
            <div>{{ d.message }}</div>
            <div v-if="d.hint" class="pg-hint">💡 {{ d.hint }}</div>
          </button>
        </div>
        <div v-if="tab === 'tests'" class="pg-panel">
          <p v-if="!result?.ok">Fix the errors first.</p>
          <p v-else-if="testing">Running tests…</p>
          <pre v-else-if="tests?.error">{{ tests.error }}</pre>
          <template v-else-if="tests">
            <p :class="tests.failed ? 'pg-bad' : 'pg-ok'">{{ tests.failed ? `✗ ${tests.failed} failed, ` : '✓ ' }}{{ tests.passed }} passed in {{ tests.ms }}ms</p>
            <div v-for="(t, i) in tests.results" :key="i" class="pg-test" :class="{ fail: !t.ok }">
              <span>{{ t.ok ? '✓' : '✗' }}</span> {{ t.name }} <em v-if="t.generated">generated</em>
              <pre v-if="!t.ok">{{ t.error.message }}</pre>
            </div>
            <details><summary>See the generated test code</summary><pre v-for="(src, f) in tests.generated" :key="f">{{ src }}</pre></details>
            <button class="pg-btn" @click="runAllTests">Run again</button>
          </template>
        </div>
        <div v-if="tab === 'explain'" class="pg-panel">
          <div class="pg-roles">
            <button v-for="r in [['po', 'Product owner'], ['ba', 'Business analyst'], ['qa', 'QA'], ['dev', 'Developer']]" :key="r[0]" :class="{ on: role === r[0] }" @click="role = r[0]">{{ r[1] }}</button>
          </div>
          <pre class="pg-md">{{ explainText || 'Fix the errors first.' }}</pre>
        </div>
        <div v-if="tab === 'js'" class="pg-panel">
          <p class="pg-dim">This is the plain JavaScript Cluub generated. No framework, no dependencies.</p>
          <pre class="pg-code">{{ result?.ok ? `// ---- client ----\n${result.client}\n// ---- server ----\n${result.server}` : 'Fix the errors first.' }}</pre>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.pg { border: 1px solid var(--vp-c-divider); border-radius: 12px; overflow: hidden; background: var(--vp-c-bg); }
.pg-bar { display: flex; gap: 12px; align-items: center; padding: 8px 12px; border-bottom: 1px solid var(--vp-c-divider); background: var(--vp-c-bg-soft); flex-wrap: wrap; }
.pg-bar select { border: 1px solid var(--vp-c-divider); border-radius: 8px; padding: 4px 8px; background: var(--vp-c-bg); color: var(--vp-c-text-1); }
.pg-status { font-size: 13px; color: var(--vp-c-green-1); font-weight: 600; }
.pg-status.bad { color: var(--vp-c-danger-1); }
.pg-dim { color: var(--vp-c-text-2); font-weight: 400; }
.pg-main { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); grid-template-rows: minmax(0, 1fr); height: 640px; }
/* Both columns stay inside the playground; the editor, the panels and the preview scroll inside themselves. */
.pg-main > * { min-height: 0; }
.pg-editor { display: flex; border-right: 1px solid var(--vp-c-divider); background: #0f0f14; min-width: 0; }
.pg-gutter { margin: 0; padding: 12px 8px; color: #8B8B94; font: 13px/20px var(--vp-font-family-mono); text-align: right; user-select: none; overflow: hidden; min-width: 40px; background: #0b0b0f; }
.pg-gutter span { display: block; }
.pg-gutter span.err { color: #D55E00; font-weight: 700; }
.pg-editor textarea { flex: 1; resize: none; border: 0; outline: none; padding: 12px; background: transparent; color: #e5e7eb; font: 13px/20px var(--vp-font-family-mono); white-space: pre; overflow: auto; tab-size: 2; }
.pg-out { display: flex; flex-direction: column; min-width: 0; min-height: 0; overflow: hidden; }
.pg-tabs { display: flex; border-bottom: 1px solid var(--vp-c-divider); overflow-x: auto; }
.pg-tabs button, .pg-roles button { padding: 8px 12px; font-size: 13px; color: var(--vp-c-text-2); border-bottom: 2px solid transparent; white-space: nowrap; }
.pg-tabs button.on, .pg-roles button.on { color: var(--vp-c-brand-1); border-bottom-color: var(--vp-c-brand-1); font-weight: 600; }
.pg-preview { flex: 1; display: flex; flex-direction: column; min-height: 0; }
.pg-note { margin: 0; padding: 6px 12px; font-size: 13px; border-top: 1px solid var(--vp-c-divider); background: var(--vp-c-bg-soft); }
.pg-url input { flex: 1; min-width: 80px; font: inherit; color: inherit; background: transparent; padding: 2px 4px; }
.pg-url label { white-space: nowrap; } .pg-url select { border: 1px solid var(--vp-c-divider); border-radius: 6px; padding: 1px 6px; background: var(--vp-c-bg); color: var(--vp-c-text-1); }
.pg-url { display: flex; gap: 10px; align-items: center; font: 12px var(--vp-font-family-mono); padding: 4px 10px; color: var(--vp-c-text-2); background: var(--vp-c-bg-soft); border-bottom: 1px solid var(--vp-c-divider); }
.pg-preview iframe { flex: 1 1 0; min-height: 0; width: 100%; border: 0; background: #fff; }
.pg-panel { flex: 1 1 0; min-height: 0; overflow: auto; padding: 12px 14px; font-size: 14px; }
.pg-panel pre { white-space: pre-wrap; font-size: 12px; background: var(--vp-c-bg-soft); padding: 10px; border-radius: 8px; overflow: auto; }
.pg-code { white-space: pre !important; }
.pg-md { font-family: var(--vp-font-family-base) !important; font-size: 13px !important; }
.pg-ok { color: var(--vp-c-green-1); font-weight: 600; }
.pg-bad { color: var(--vp-c-danger-1); font-weight: 600; }
.pg-diag { display: block; width: 100%; text-align: left; border-left: 3px solid var(--vp-c-danger-1); background: var(--vp-c-bg-soft); border-radius: 6px; padding: 8px 10px; margin-bottom: 8px; }
.pg-diag.warning { border-left-color: var(--vp-c-warning-1); }
.pg-diag.hint { border-left-color: var(--vp-c-brand-1); }
.pg-diag-head { display: flex; justify-content: space-between; font-size: 12px; text-transform: uppercase; letter-spacing: .03em; color: var(--vp-c-text-2); }
.pg-hint { margin-top: 4px; color: var(--vp-c-text-2); }
.pg-test { padding: 3px 0; }
.pg-test span { color: var(--vp-c-green-1); font-weight: 700; }
.pg-test.fail span { color: var(--vp-c-danger-1); }
.pg-test em { font-size: 11px; color: var(--vp-c-text-2); margin-left: 6px; }
.pg-btn { margin-top: 10px; border: 1px solid var(--vp-c-divider); padding: 4px 12px; border-radius: 8px; }
.pg-roles { display: flex; flex-wrap: wrap; margin-bottom: 8px; border-bottom: 1px solid var(--vp-c-divider); }
@media (max-width: 860px) { .pg-main { grid-template-columns: 1fr; height: auto; } .pg-editor { height: 380px; border-right: 0; border-bottom: 1px solid var(--vp-c-divider); } .pg-out { height: 520px; } }
</style>
