<script setup>
// The window beside an example: the code (the slot) on one side, the program running on the other.
import { ref, computed, onMounted, onBeforeUnmount, watch } from 'vue';
import { useData, withBase } from 'vitepress';
import { compileDemo, frameHtml } from '../demos/window.js';

const props = defineProps({ page: { type: String, required: true }, n: { type: Number, required: true } });
const { isDark } = useData();
const box = ref(null), frame = ref(null);
const code = ref(null), room = ref(400), state = ref('waiting'); // waiting, ready or broken
const demo = ref(null), html = ref(''), problems = ref([]), broken = ref(''), visit = ref(0), height = ref(0);
let program = null, css = '', watcher = null;

const heading = computed(() => (!demo.value ? 'Result' : demo.value.mode === 'error' ? 'What the compiler says' : demo.value.mode === 'tests' ? 'Test results' : 'Result'));
const notes = computed(() => (demo.value ? [...demo.value.simulated.map((t) => `${t[0].toUpperCase()}${t.slice(1)}.`), ...(demo.value.note ? [demo.value.note] : [])] : []));
const playground = computed(() => {
  const source = demo.value?.source || demo.value?.code;
  // A demo about the folder rules needs its file name, and the playground has one file. The rest say which demo they are,
  // so that the playground starts them the same way: the address, the sample items and who is signed in.
  return source && !demo.value.file ? `${withBase('/playground')}#code=${btoa(unescape(encodeURIComponent(source)))}&demo=${props.page}:${props.n}` : '';
});
const label = `Example ${props.n + 1}`;

async function load() {
  room.value = Math.min(560, Math.max(400, code.value.offsetHeight)); // about as high as the code
  try {
    const [programs, { compile }] = await Promise.all([import('virtual:cluub-demos'), import('../../../compiler/index.js')]);
    const page = (await programs.default[props.page]()).default, d = page.demos[props.n];
    const build = (code) => {
      const r = compileDemo(compile, d, code);
      if (!r.ok && d.mode !== 'error') throw new Error(r.diagnostics.find((x) => x.severity === 'error').message);
      return r;
    };
    if (d.mode === 'error') { problems.value = build(d.code).diagnostics.filter((x) => x.severity === 'error'); demo.value = d; state.value = 'ready'; return; }
    const app = d.mode === 'app' ? build(d.code) : null, tests = d.tests ? build(d.testCode || d.code) : null;
    program = { app: app && { server: app.server, client: app.client }, tests: tests && { server: tests.server, client: tests.client }, themes: (app || tests).themes || '' };
    css = page.css;
    const { default: parts } = await import('virtual:cluub-demo-window');
    demo.value = d;
    html.value = frameHtml(parts);
  } catch (e) { console.error(e); broken.value = e.message; }
}

const send = (message) => frame.value?.contentWindow?.postMessage({ cluubDemo: true, ...message }, '*'); // the window's origin is opaque, so it can't be named
function onMessage(e) {
  if (!e.data?.cluubDemo || !frame.value || e.source !== frame.value.contentWindow) return;
  if (e.data.kind === 'loaded') {
    // Plain copies: what Vue watches can't be sent to a window.
    const { open, generated, auth, items, old } = JSON.parse(JSON.stringify(demo.value));
    send({ kind: 'start', demo: { open, generated, auth, items, old }, ...program, css, dark: isDark.value });
  }
  if (e.data.kind === 'height') height.value = Math.max(0, Number(e.data.height) || 0);
  if (e.data.kind === 'ready') state.value = 'ready';
  if (e.data.kind === 'broken') broken.value = String(e.data.message);
}
function reset() {
  broken.value = '';
  state.value = 'waiting';
  if (!demo.value) { load(); return; }
  visit.value++; // a new window
}

watch(broken, (text) => { if (text) state.value = 'broken'; });
watch(isDark, (dark) => send({ kind: 'theme', dark }));
onMounted(() => {
  addEventListener('message', onMessage);
  watcher = new IntersectionObserver((seen) => { if (seen.some((s) => s.isIntersecting)) { watcher.disconnect(); load(); } }, { rootMargin: '300px 0px' });
  watcher.observe(box.value);
});
onBeforeUnmount(() => { watcher?.disconnect(); removeEventListener('message', onMessage); });
</script>

<template>
  <div ref="box" class="cluub-demo" :data-state="state">
    <div class="cluub-demo-sides">
      <div class="cluub-demo-code"><div ref="code" class="cluub-demo-stay"><slot /></div></div>
      <section class="cluub-demo-window" :aria-label="`${heading}: ${label}`"><div class="cluub-demo-stay">
        <div class="cluub-demo-bar">
          <span class="cluub-demo-title">{{ heading }}</span>
          <a v-if="playground" :href="playground" :aria-label="`Edit ${label} in the playground`">Edit in playground</a>
          <button v-if="demo?.mode !== 'error'" type="button" :disabled="!demo && !broken" :aria-label="`Reset ${label}`" @click="reset">Reset</button>
        </div>
        <div v-if="demo?.mode === 'error'" class="cluub-demo-errors">
          <div v-for="(d, i) in problems" :key="i" class="cluub-demo-error">
            <b>{{ d.code }}</b> <span>line {{ d.line }}</span>
            <p>{{ d.message }}</p>
            <p v-if="d.hint" class="hint">{{ d.hint }}</p>
          </div>
        </div>
        <iframe v-else-if="html" :key="visit" ref="frame" :title="`${heading} of ${label}, running`" sandbox="allow-scripts" :srcdoc="html" :style="{ height: `${Math.min(Math.max(height, 60), room)}px` }"></iframe>
        <p v-else-if="!broken" class="cluub-demo-wait">The example starts here when you reach it.</p>
        <p v-if="broken" class="cluub-demo-broken" role="alert">This demo stopped: {{ broken }} Press Reset to start it again.</p>
        <p v-if="notes.length" class="cluub-demo-notes">{{ notes.join(' ') }}</p>
      </div></section>
    </div>
  </div>
</template>

<style scoped>
.cluub-demo { container-type: inline-size; margin: 16px 0 24px; }
.cluub-demo-sides { display: grid; grid-template-columns: minmax(0, 1fr); border: 1px solid var(--vp-c-divider); border-radius: 10px; overflow: clip; }
.cluub-demo-code { min-width: 0; background: var(--vp-code-block-bg); }
.cluub-demo-code :deep(div[class*='language-']) { margin: 0; border-radius: 0; }
.cluub-demo-window { min-width: 0; border-top: 1px solid var(--vp-c-divider); background: var(--vp-c-bg); }
.cluub-demo-bar { display: flex; align-items: center; gap: 4px 12px; min-height: 36px; padding: 2px 10px 2px 14px; border-bottom: 1px solid var(--vp-c-divider); font-size: 13px; }
.cluub-demo-title { flex: 1; font-weight: 600; color: var(--vp-c-text-2); }
.cluub-demo-bar a { font-weight: 500; }
.cluub-demo-bar button { padding: 1px 10px; border: 1px solid var(--vp-c-text-3); border-radius: 6px; font-size: 13px; font-weight: 500; }
.cluub-demo-bar button:hover:not(:disabled) { border-color: var(--vp-c-brand-1); color: var(--vp-c-brand-1); }
.cluub-demo-bar button:disabled { opacity: .5; }
.cluub-demo iframe { display: block; width: 100%; border: 0; }
.cluub-demo p { margin: 0; line-height: 1.5; }
.cluub-demo-wait { min-height: 160px; }
.cluub-demo-wait, .cluub-demo-broken { padding: 14px; font-size: 13px; color: var(--vp-c-text-2); }
.cluub-demo-broken { color: var(--vp-c-danger-1); }
.cluub-demo-notes { padding: 6px 14px; border-top: 1px solid var(--vp-c-divider); font-size: 12px; color: var(--vp-c-text-2); }
.cluub-demo-errors { padding: 12px 14px; font-size: 14px; }
.cluub-demo-error + .cluub-demo-error { margin-top: 14px; }
.cluub-demo-error b { color: var(--vp-c-danger-1); font-family: var(--vp-font-family-mono); }
.cluub-demo-error span { color: var(--vp-c-text-2); font-size: 12px; }
.cluub-demo-error p { white-space: pre-wrap; overflow-wrap: anywhere; }
.cluub-demo-error .hint { color: var(--vp-c-text-2); }
@container (min-width: 680px) {
  /* The shorter side stays in view beside the longer one, below the bars at the top of the page. */
  .cluub-demo-stay { position: sticky; top: calc(var(--vp-nav-height) + 56px); }
  .cluub-demo-sides { grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); }
  .cluub-demo-window { border-top: 0; border-left: 1px solid var(--vp-c-divider); }
}
</style>
