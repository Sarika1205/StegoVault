/**
 * A plain-JS module resolver for files in this repo. Needed locally on Windows, where the
 * WASI build of rolldown (Smart App Control blocks the native binding) fails to resolve file
 * paths; harmless elsewhere (it only answers for files that exist).
 */
import { existsSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';

const EXTS = ['', '.ts', '.js', '.mjs', '.json'];
const isFile = (p) => existsSync(p) && statSync(p).isFile();

function pick(base) {
  for (const ext of EXTS) if (isFile(base + ext)) return base + ext;
  if (base.endsWith('.js') && isFile(base.slice(0, -3) + '.ts')) return base.slice(0, -3) + '.ts';
  for (const idx of ['index.ts', 'index.js'])
    if (isFile(path.join(base, idx))) return path.join(base, idx);
  return null;
}

/** @param {string} root project root (apps/extension); @param {string} repoRoot */
export function fsResolver(root, repoRoot) {
  const aliases = { '@stegovault/core': path.join(repoRoot, 'packages/core/src/index.ts') };
  return {
    name: 'stegovault:fs-resolver',
    enforce: 'pre',
    resolveId(id, importer) {
      const [clean, query] = id.split('?');
      const q = query ? `?${query}` : '';
      if (!clean || clean.startsWith('\0') || clean.startsWith('/@')) return null;
      if (aliases[clean]) return aliases[clean];
      if (path.isAbsolute(clean) && !clean.startsWith('/')) {
        const hit = pick(clean);
        return hit ? hit + q : null;
      }
      if (clean.startsWith('/')) {
        const hit = isFile(clean) ? clean : pick(path.join(root, clean));
        return hit ? hit + q : null;
      }
      if (!importer || !(clean.startsWith('./') || clean.startsWith('../'))) return null;
      const imp = importer.split('?')[0];
      const hit = pick(path.resolve(path.dirname(imp), clean));
      return hit ? hit + q : null;
    },
    load(id) {
      // Plain files only; ids with a query (?worker_file, ?url, ...) belong to Vite's own plugins.
      if (id.includes('?') || id.startsWith('\0') || !path.isAbsolute(id) || !isFile(id))
        return null;
      return readFileSync(id, 'utf8');
    },
  };
}
