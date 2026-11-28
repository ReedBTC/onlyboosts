import { defineConfig } from 'vite'
import { resolve } from 'path'

// Fourth build target: the starter wallet's Spark SDK, on its own, as
// `assets/widgets/spark-wallet.js` (an ES module). The widget is an IIFE with
// every dynamic import inlined, so the SDK cannot be a lazy chunk of it; this
// file is loaded at runtime by lib/starterWallet.js with the widget's own
// `?v=`, only when a starter wallet opens. docs/onboarding.md.
export default defineConfig({
  define: {
    'process.env.NODE_ENV': JSON.stringify('production'),
    global: 'globalThis',
  },
  build: {
    lib: {
      entry: resolve(__dirname, 'src/spark-entry.js'),
      fileName: () => 'spark-wallet.js',
      formats: ['es'],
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
