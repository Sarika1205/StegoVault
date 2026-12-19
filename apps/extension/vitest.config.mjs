import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';
import { fsResolver } from './scripts/fs-resolver.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  root: here,
  plugins: [fsResolver(here, path.join(here, '../..'))],
  test: {
    include: ['test/**/*.test.ts'],
    environment: 'node',
  },
});
