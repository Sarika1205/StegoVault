/**
 * Builds the extension into dist-chrome/ and dist-firefox/.
 * Deterministic: fixed file names (no hashes), no timestamps, no absolute paths.
 *
 *   node scripts/build.mjs
 *
 * Uses rolldown (the bundler inside Vite 8, resolved through Vite so the versions always
 * match) directly: the extension needs no dev server or HTML transforms, just four ES
 * entry points, one classic background script, a stylesheet and static files.
 * Outputs are generated in memory and written by this script.
 */
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { fsResolver } from './fs-resolver.mjs';
import { buildManifest } from './manifest.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const repoRoot = join(root, '../..');

// Windows + WASI rolldown (Smart App Control blocks the native binding): the WASI binding
// misbehaves when the process cwd is a deep path on the project drive. All paths below are
// absolute, so running from the temp dir changes nothing in the output.
if (process.platform === 'win32' && process.env.NAPI_RS_FORCE_WASI) process.chdir(tmpdir());

const requireFromVite = createRequire(createRequire(join(root, 'package.json')).resolve('vite'));
const { rolldown } = await import(pathToFileURL(requireFromVite.resolve('rolldown')).href);

const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
const chromeDir = join(root, 'dist-chrome');
const firefoxDir = join(root, 'dist-firefox');

const files = new Map(); // fileName -> Buffer

async function bundle(input, output) {
  const b = await rolldown({
    input,
    cwd: root,
    plugins: [fsResolver(root, repoRoot)],
    platform: 'browser',
  });
  try {
    const { output: items } = await b.generate({ minify: true, sourcemap: false, ...output });
    for (const item of items) {
      files.set(item.fileName, Buffer.from(item.type === 'chunk' ? item.code : item.source));
    }
  } finally {
    await b.close();
  }
}

// 1. Pages and the engine worker, each bundled on its own (no shared chunks, so every
//    output name is fixed; the duplicated shared code is a few kilobytes).
for (const [name, entry] of [
  ['popup', 'src/pages/popup.ts'],
  ['reveal', 'src/pages/reveal.ts'],
  ['hide', 'src/pages/hide.ts'],
  ['engine.worker', 'src/worker/engine.worker.ts'],
]) {
  await bundle(
    { [name]: join(root, entry) },
    { format: 'es', entryFileNames: `assets/${name}.js` },
  );
}

// 2. Background: one classic script (a Chrome service worker and a Firefox event page).
await bundle(
  { background: join(root, 'src/background/index.ts') },
  { format: 'iife', entryFileNames: 'background.js' },
);

// 3. Static files: HTML pages and the stylesheet.
for (const page of ['popup', 'reveal', 'hide']) {
  files.set(`pages/${page}.html`, readFileSync(join(root, `pages/${page}.html`)));
}
files.set('assets/style.css', readFileSync(join(root, 'src/pages/style.css')));

// 4. Write both targets: same files, different manifest.
for (const [dir, target] of [
  [chromeDir, 'chrome'],
  [firefoxDir, 'firefox'],
]) {
  rmSync(dir, { recursive: true, force: true });
  cpSync(join(root, 'public'), dir, { recursive: true });
  for (const [name, buf] of files) {
    mkdirSync(dirname(join(dir, name)), { recursive: true });
    writeFileSync(join(dir, name), buf);
  }
  writeFileSync(
    join(dir, 'manifest.json'),
    JSON.stringify(buildManifest(target, pkg.version), null, 2) + '\n',
  );
}
process.stdout.write(
  `built dist-chrome/ and dist-firefox/: ${[...files.keys()].sort().join(', ')}\n`,
);
