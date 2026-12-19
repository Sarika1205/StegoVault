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

/** Pick a target from a package.json "exports" entry (browser build, ESM preferred). */
function pickCondition(e) {
  if (typeof e === 'string') return e;
  if (Array.isArray(e)) {
    for (const x of e) {
      const r = pickCondition(x);
      if (r) return r;
    }
    return null;
  }
  if (e && typeof e === 'object') {
    for (const k of ['browser', 'import', 'module', 'default']) {
      if (k in e) {
        const r = pickCondition(e[k]);
        if (r) return r;
      }
    }
  }
  return null;
}

/** Resolve "pkg" or "pkg/sub" from node_modules above the importer (the core's npm deps). */
function resolvePackage(spec, importer) {
  const m = /^((?:@[^/]+\/)?[^/.][^/]*)(\/.*)?$/.exec(spec);
  if (!m || !importer) return null;
  const name = m[1];
  const sub = `.${m[2] ?? ''}`;
  for (let dir = path.dirname(importer); ;) {
    const pkgDir = path.join(dir, 'node_modules', name);
    const pj = path.join(pkgDir, 'package.json');
    if (isFile(pj)) {
      const pkg = JSON.parse(readFileSync(pj, 'utf8'));
      let target;
      if (pkg.exports !== undefined) {
        const ex =
          typeof pkg.exports === 'string' ||
          Array.isArray(pkg.exports) ||
          !Object.keys(pkg.exports).some((k) => k.startsWith('.'))
            ? { '.': pkg.exports }
            : pkg.exports;
        let entry = ex[sub];
        if (entry === undefined) {
          for (const [k, v] of Object.entries(ex)) {
            const [a, b] = k.split('*');
            if (b !== undefined && sub.startsWith(a) && sub.endsWith(b)) {
              const star = sub.slice(a.length, sub.length - b.length);
              entry = JSON.parse(JSON.stringify(v).replaceAll('*', star));
              break;
            }
          }
        }
        target = pickCondition(entry);
      } else {
        target = sub === '.' ? (pkg.module ?? pkg.main ?? 'index.js') : sub;
      }
      return target ? pick(path.join(pkgDir, target)) : null;
    }
    const up = path.dirname(dir);
    if (up === dir) return null;
    dir = up;
  }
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
      if (!importer) return null;
      if (!(clean.startsWith('./') || clean.startsWith('../'))) {
        const hit = resolvePackage(clean, importer.split('?')[0]);
        return hit ? hit + q : null;
      }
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
