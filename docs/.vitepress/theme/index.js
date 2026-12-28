import DefaultTheme from 'vitepress/theme';
import { defineAsyncComponent } from 'vue';
import CluubDemo from './CluubDemo.vue';
import './custom.css';

// Loaded on the playground page only: it brings the compiler and the runtime with it.
const Playground = defineAsyncComponent(() => import('./Playground.vue'));

export default {
  extends: DefaultTheme,
  enhanceApp({ app }) { app.component('Playground', Playground); app.component('CluubDemo', CluubDemo); },
  setup() {
    // Old links under /home/ (the docs' previous address) go to the same page at the root.
    if (typeof window !== 'undefined' && window.location.pathname.startsWith('/home/')) {
      window.location.replace(window.location.pathname.slice(5) + window.location.search + window.location.hash);
    }
  },
};
