import { defineConfig } from 'vite'

/**
 * Builds the settings page into dist/homebridge-ui/public, beside the server that tsc compiles.
 *
 * The Homebridge UI wraps public/index.html in its own document and serves the other files from a
 * path that holds the plugin's name, so index.html is a fragment, every URL is relative, and the
 * file names are fixed. Nothing comes from a CDN: the page's content policy allows its own origin only.
 */
export default defineConfig({
  base: './',
  publicDir: 'src/homebridge-ui/public',
  oxc: { jsx: { runtime: 'automatic', importSource: 'preact' } },
  build: {
    outDir: 'dist/homebridge-ui/public',
    emptyOutDir: true,
    target: 'es2022',
    modulePreload: false,
    cssCodeSplit: false,
    rolldownOptions: {
      input: 'src/homebridge-ui/app/main.tsx',
      output: {
        entryFileNames: 'app.js',
        chunkFileNames: 'assets/[name]-[hash].js',
        assetFileNames: asset => asset.names.some(name => name.endsWith('.css')) ? 'app.css' : 'assets/[name]-[hash][extname]',
      },
    },
  },
})
