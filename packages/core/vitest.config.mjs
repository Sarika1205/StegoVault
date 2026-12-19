import { existsSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

const here = path.dirname(fileURLToPath(import.meta.url));

/**
 * Resolver for relative `.js` → `.ts` specifiers and root-relative ids. Needed locally on
 * Windows, where the WASI build of rolldown (Smart App Control blocks the native binding)
 * fails to resolve file paths; harmless elsewhere. Run vitest with `--configLoader native`.
 * @returns {import('vite').Plugin}
 */
function tsResolver() {
  const isFile = (p) => existsSync(p) && statSync(p).isFile();
  const pick = (base) => {
    for (const c of [base, base.replace(/\.js$/, '.ts'), `${base}.ts`, path.join(base, 'index.ts')]) {
      if (isFile(c)) return c;
    }
    return null;
  };
  return {
    name: 'stegovault:ts-resolver',
    enforce: 'pre',
    resolveId(id, importer) {
      const clean = id.split('?')[0] ?? id;
      if (clean.startsWith('/') && !clean.startsWith('/@')) {
        const hit = isFile(clean) ? clean : pick(path.join(here, clean));
        if (hit) return hit;
      }
      if (!importer || !(clean.startsWith('./') || clean.startsWith('../'))) return null;
      const imp = importer.split('?')[0] ?? importer;
      const dir = imp.startsWith('/') && !isFile(imp) ? path.dirname(path.join(here, imp)) : path.dirname(imp);
      return pick(path.resolve(dir, clean));
    },
  };
}

export default defineConfig({
  root: here,
  plugins: [tsResolver()],
  test: {
    include: ['test/**/*.test.ts'],
    testTimeout: 120_000,
    hookTimeout: 120_000,
  },
});
