import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import cssInjectedByJsPlugin from 'vite-plugin-css-injected-by-js'
import { resolve } from 'path'

// Build the login widget as a single self-contained IIFE that ships
// alongside the static OnlyBoosts index.html. CSS is injected at
// runtime so consumers only need <script src="login-widget.js">.
export default defineConfig({
  plugins: [react(), cssInjectedByJsPlugin()],
  // Library builds don't substitute `process.env.NODE_ENV` by default —
  // Vite assumes the consumer's bundler will. We're shipping an IIFE to
  // a static page with no further build, so do the substitution here.
  // Also alias `global` to `globalThis` for any deps that reference it.
  define: {
    'process.env.NODE_ENV': JSON.stringify('production'),
    global: 'globalThis',
  },
  // ⚠️ NO EVAL IN THE BUNDLE, SO THE CSP CARRIES NO 'unsafe-eval' (2026-12-16,
  // Chad's security review, M2). NDK's event emitter, tseep, builds its emit
  // functions with eval(funcFactoryCode); its own `ee-safe` build is the same
  // EventEmitter API without it (the one tseep/lib/fallback picks when eval is
  // blocked), wrapped in src/lib/tseep-safe.js so a listener removed while an
  // event is emitted cannot break the emit. test-security.mjs fails if `eval(`
  // reappears in the bundle, and runs that case against the wrapper.
  resolve: {
    alias: [{ find: /^tseep$/, replacement: resolve(__dirname, 'src/lib/tseep-safe.js') }],
  },
  build: {
    lib: {
      entry: resolve(__dirname, 'src/index.jsx'),
      name: 'LBLogin',
      fileName: () => 'login-widget.js',
      formats: ['iife'],
    },
    outDir: resolve(__dirname, '../assets/widgets'),
    emptyOutDir: false,
    copyPublicDir: false,
    rollupOptions: {
      output: { inlineDynamicImports: true },
    },
    minify: 'esbuild',
  },
})
