// Builds the page's UI: the Meridian screens (from the app checkout) plus the stand-ins in shims/,
// as one classic script and one stylesheet, which build.py inlines into dist/pay-gap.html.
//   MERIDIAN_FRONTEND  the app's frontend directory (default: ../pay-equity-app/frontend, a sibling
//                      checkout of this repository); its node_modules provide vite, vue and the rest.
import { createRequire } from 'node:module'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const REPO = path.resolve(HERE, '../../..')
const FRONTEND = path.resolve(process.env.MERIDIAN_FRONTEND || path.join(REPO, '../pay-equity-app/frontend'))
const req = createRequire(path.join(FRONTEND, 'package.json'))
const load = async (name) => (await import(pathToFileURL(req.resolve(name)).href))
const { defineConfig } = await load('vite')
const vue = (await load('@vitejs/plugin-vue')).default

const theme = fs.readFileSync(path.join(HERE, 'theme.template.css'), 'utf8')
  .replaceAll('@@FRONTEND@@', FRONTEND)
fs.writeFileSync(path.join(HERE, 'theme.css'), theme)

// App modules that cannot work in the page, swapped for the stand-ins in shims/.
const SHIMS = {
  'services/AnalysisWorkerService.js': 'engine.js',
  'i18n.js': 'i18n.js',
  'utils/locale.js': 'locale.js',
  'services/ProjectRegistryService.js': 'inert.js',
  'services/sqlite/SqliteWorkerService.js': 'inert.js',
  'services/compiler.js': 'inert.js',
  'services/RecordToAnalysisBridge.js': 'inert.js',
  'services/persistence.js': 'inert.js',
  'services/PdfReportService.js': 'inert.js',
  'modules/evaluation/gridSchema.js': 'inert.js',
  'modules/organization/store.js': 'inert.js',
  'modules/compensation/store.js': 'inert.js',
  'modules/evaluation/store.js': 'inert.js',
  'modules/audit/store.js': 'inert.js',
  'modules/journal/store.js': 'inert.js',
  'modules/legislative/store.js': 'inert.js',
  'stores/auth.store.js': 'inert.js',
}
const srcRoot = path.join(FRONTEND, 'src') + path.sep
const shimPlugin = {
  name: 'pay-gap-shims',
  enforce: 'pre',
  async resolveId(source, importer, opts) {
    if (!importer || !(source.startsWith('.') || source.startsWith('/') || source.startsWith('@app/'))) return null
    const r = await this.resolve(source, importer, { ...opts, skipSelf: true })
    if (!r || !r.id.startsWith(srcRoot)) return null
    const rel = r.id.slice(srcRoot.length).split(path.sep).join('/')
    return SHIMS[rel] ? path.join(HERE, 'shims', SHIMS[rel]) : null
  },
}

export default defineConfig({
  root: HERE,
  base: './',
  plugins: [shimPlugin, vue()],
  resolve: {
    alias: [{ find: /^@app\//, replacement: path.join(FRONTEND, 'src') + '/' }],
    dedupe: ['vue', 'pinia', 'vue-i18n'],
  },
  css: { postcss: FRONTEND },
  define: { __VUE_OPTIONS_API__: true, __VUE_PROD_DEVTOOLS__: false, __VUE_PROD_HYDRATION_MISMATCH_DETAILS__: false, __INTLIFY_PROD_DEVTOOLS__: false },
  esbuild: { drop: ['debugger'], pure: ['console.log', 'console.debug'] },
  build: {
    outDir: path.join(REPO, 'target/pay-gap-app'),
    emptyOutDir: true,
    target: 'es2020',
    cssCodeSplit: false,
    assetsInlineLimit: 100_000_000,
    chunkSizeWarningLimit: 100_000,
    modulePreload: false,
    rollupOptions: {
      input: path.join(HERE, 'main.js'),
      output: { format: 'iife', inlineDynamicImports: true, entryFileNames: 'app.js', assetFileNames: 'app[extname]' },
    },
  },
  server: { fs: { allow: [REPO, FRONTEND] } },
})
