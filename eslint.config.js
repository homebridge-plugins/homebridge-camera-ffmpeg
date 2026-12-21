import antfu from '@antfu/eslint-config'

// The rule for one block replaces the rule for another, so each block that restricts imports lists this.
const ONVIF_LIBRARY = { name: 'onvif', message: 'Only src/onvif/adapter.ts imports the ONVIF library; use src/onvif/client.ts.' }

export default antfu(
  {
    // The settings page's tsconfig files: the rules below are not all written for JSON.
    // The decoder's files are built elsewhere and kept as they came (scripts/build-libav.sh).
    // The camera catalogue is written by scripts/build-catalog.mjs.
    ignores: ['api-docs', 'dist', 'docs', 'src/**/tsconfig*.json', 'src/homebridge-ui/public/vendor', 'src/homebridge-ui/app/catalog/catalog.generated.json'],
    jsx: false,
    typescript: true,
    formatters: {
      markdown: true,
    },
    rules: {
      'antfu/consistent-list-newline': 'off',
      'antfu/reasonable-newline': 'off',
      'curly': ['error', 'multi-line'],
      'import/order': 0,
      'jsdoc/check-alignment': 'error',
      'jsdoc/check-line-alignment': 'error',
      'perfectionist/sort-exports': 'error',
      'perfectionist/sort-imports': [
        'error',
        {
          groups: [
            'type-builtin',
            'type-external',
            'type-internal',
            ['type-parent', 'type-sibling', 'type-index'],
            'builtin',
            'external',
            'internal',
            ['parent', 'sibling', 'index'],
            'unknown',
          ],
          order: 'asc',
          type: 'natural',
        },
      ],
      'perfectionist/sort-named-exports': 'error',
      'perfectionist/sort-named-imports': 'error',
      'sort-imports': 0,
      'style/brace-style': ['error', '1tbs', { allowSingleLine: true }],
      'style/quote-props': ['error', 'consistent-as-needed'],
      'test/no-only-tests': 'error',
      'unicorn/no-useless-spread': 'error',
      'unused-imports/no-unused-vars': ['error', { caughtErrors: 'none' }],
      'no-new': 0, // Disable the no-new rule
      'new-cap': 0, // Disable the new-cap rule
      'no-undef': 0, // Disable the no-undef rule
    },
  },
  {
    // The ONVIF library is behind src/onvif/client.ts, so that it can be swapped in one file.
    files: ['src/**/*.{ts,tsx}'],
    ignores: ['src/onvif/adapter.ts'],
    rules: {
      'ts/no-restricted-imports': ['error', { paths: [ONVIF_LIBRARY] }],
    },
  },
  {
    // The settings page runs these in the browser: no Node, no Homebridge, and none of the
    // plugin's modules that load either. Types are fine, TypeScript removes them.
    files: ['src/config/**/*.ts', 'src/homebridge-ui/app/**/*.{ts,tsx}', 'src/onvif/client.ts', 'src/onvif/streams.ts', 'src/onvif/topics.ts', 'src/onvif/match.ts'],
    ignores: ['**/*.test.*'],
    rules: {
      'ts/no-restricted-imports': ['error', {
        paths: [ONVIF_LIBRARY],
        patterns: [{
          group: ['node:*', 'homebridge', 'ffmpeg-for-homebridge', '**/settings.js', '**/platform.js', '**/logger.js', '**/runtimeFacts.js'],
          allowTypeImports: true,
          message: 'This module also runs in the browser.',
        }],
      }],
    },
  },
)
