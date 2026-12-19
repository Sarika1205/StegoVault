/// <reference types="vitest/config" />
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig, type Plugin } from 'vite';

/**
 * Dev only: Vite injects CSS as <style> elements during development, which the
 * strict production CSP (style-src 'self') forbids. Relax it for `vite dev` only.
 * Production builds ship the CSP from index.html unchanged.
 */
function devCsp(): Plugin {
  return {
    name: 'stegovault:dev-csp',
    apply: 'serve',
    transformIndexHtml(html) {
      return html
        .replace("style-src 'self'", "style-src 'self' 'unsafe-inline'")
        .replace("connect-src 'self'", "connect-src 'self' ws: wss:");
    },
  };
}

/**
 * Writes dist/sw.js from sw/sw.js, injecting the list of every emitted file
 * (the precache manifest) and a content hash as the cache version.
 */
function serviceWorker(): Plugin {
  let outDir = 'dist';
  return {
    name: 'stegovault:service-worker',
    apply: 'build',
    configResolved(c) {
      outDir = resolve(c.root, c.build.outDir);
    },
    closeBundle(error?: Error) {
      if (error || !existsSync(outDir)) return;
      const files: string[] = [];
      const walk = (dir: string) => {
        for (const name of readdirSync(dir)) {
          const p = join(dir, name);
          if (statSync(p).isDirectory()) walk(p);
          else files.push(relative(outDir, p).split('\\').join('/'));
        }
      };
      walk(outDir);
      const precache = files
        .filter((f) => f !== 'sw.js' && !f.endsWith('.map') && !f.endsWith('.txt'))
        .sort();
      const hash = createHash('sha256');
      for (const f of precache) hash.update(f).update(readFileSync(join(outDir, f)));
      const version = hash.digest('hex').slice(0, 12);
      const template = readFileSync(fileURLToPath(new URL('./sw/sw.js', import.meta.url)), 'utf8');
      const list = JSON.stringify(['./', ...precache.map((f) => `./${f}`)], null, 2);
      const out = template
        .replace('self.__PRECACHE__', list)
        .replace('__VERSION__', version);
      writeFileSync(join(outDir, 'sw.js'), out);
    },
  };
}

export default defineConfig({
  base: './',
  oxc: { jsx: { runtime: 'automatic', importSource: 'preact' } },
  plugins: [devCsp(), serviceWorker()],
  build: {
    target: 'es2022',
    modulePreload: { polyfill: false },
    // Never inline assets as data: URLs (fonts would violate font-src 'self').
    assetsInlineLimit: 0,
    sourcemap: false,
    reportCompressedSize: false,
  },
  worker: { format: 'es' },
  test: {
    include: ['test/**/*.test.ts'],
    environment: 'node',
  },
});
