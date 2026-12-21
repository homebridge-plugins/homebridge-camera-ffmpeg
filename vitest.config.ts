import { defineConfig } from 'vitest/config'

export default defineConfig({
  // The settings page is written in Preact.
  oxc: { jsx: { runtime: 'automatic', importSource: 'preact' } },
  test: {
    // Vitest 4+ no longer skips dist/ by default; only run the TypeScript sources.
    include: ['src/**/*.test.{ts,tsx}'],
  },
})
