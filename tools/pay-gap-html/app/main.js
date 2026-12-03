import { createApp, toRaw } from 'vue'
import { createPinia } from 'pinia'
import Toast from 'vue-toastification'
import 'vue-toastification/dist/index.css'
import './theme.css'
import dmSerif from '../vendor/fonts/DMSerifDisplay-Regular-latin.woff2?inline'
import inter from '../vendor/fonts/Inter-Variable-latin.woff2?inline'
import mono from '../vendor/fonts/JetBrainsMono-Regular.woff2?inline'
import i18n from '@app/i18n.js'
import Root from './Root.vue'
import { useDashboardStore } from '@app/stores/dashboard.store'
import { useOptimizationStore } from '@app/stores/optimization.store'
import { engineLog } from './shims/engine.js'

// Velvet's three typefaces, inlined as base64 woff2 and registered from binary data.
function dataBytes(uri) {
  const s = atob(uri.slice(uri.indexOf(',') + 1))
  const a = new Uint8Array(s.length)
  for (let i = 0; i < s.length; i++) a[i] = s.charCodeAt(i)
  return a.buffer
}
for (const [family, uri, weight] of [
  ['DM Serif Display', dmSerif, '400'],
  ['Inter', inter, '100 900'],
  ['JetBrains Mono', mono, '400'],
]) {
  const face = new FontFace(family, dataBytes(uri), { weight, display: 'block' })
  document.fonts.add(face)
  face.load().catch(() => {})
}

const app = createApp(Root)
const pinia = createPinia()
// No persistence plugin: the stores live in memory for this page view and nothing is saved.
app.use(pinia)
app.use(i18n)
app.use(Toast, { position: 'bottom-right', timeout: 5000, newestOnTop: true })
app.mount('#app')

// Read-only view of the last engine output and requests, for the page's own tests. Writes nothing.
const store = useDashboardStore(pinia)
const opt = useOptimizationStore(pinia)
Object.defineProperty(window, '__payGapResults', {
  get: () => store.results
    ? JSON.parse(JSON.stringify({ results: toRaw(store.results), optimization: toRaw(opt.optimizationResults ?? null), requests: engineLog }))
    : null,
})
