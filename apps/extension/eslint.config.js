// ESLint 10 looks up the nearest config per file; reuse the repo config and add the
// extension's build outputs and Node scripts.
import rootConfig from '../../eslint.config.js';

export default [
  {
    ignores: [
      'dist-chrome/**',
      'dist-firefox/**',
      'release/**',
      'test-results/**',
      'playwright-report/**',
    ],
  },
  ...rootConfig,
  {
    files: ['scripts/**/*.mjs', 'e2e/**/*.ts', 'playwright.config.ts'],
    languageOptions: {
      globals: { process: 'readonly', Buffer: 'readonly', console: 'readonly', URL: 'readonly' },
    },
  },
];
