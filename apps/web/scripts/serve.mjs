#!/usr/bin/env node
/* global process, console, URL */
/**
 * Tiny static server for dist/ (used by the Playwright e2e tests and for local
 * previews where `vite preview` is unavailable). Serves under a sub-path to
 * mimic GitHub Pages (/<repo>/), so relative-base bugs show up in tests.
 *
 *   node scripts/serve.mjs [port] [dir] [base]
 */
import { createReadStream, existsSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { extname, join, normalize, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = fileURLToPath(new URL('.', import.meta.url));
const port = Number(process.argv[2] ?? 4173);
const root = resolve(process.argv[3] ?? join(here, '../dist'));
const base = process.argv[4] ?? '/stegovault/';

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.webmanifest': 'application/manifest+json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
};

createServer((req, res) => {
  const url = new URL(req.url ?? '/', 'http://x');
  if (url.pathname === '/' || !url.pathname.startsWith(base)) {
    res.writeHead(302, { location: base });
    return res.end();
  }
  let rel = decodeURIComponent(url.pathname.slice(base.length)) || 'index.html';
  const file = normalize(join(root, rel));
  if (!file.startsWith(root)) {
    res.writeHead(403);
    return res.end();
  }
  let path = file;
  if (existsSync(path) && statSync(path).isDirectory()) path = join(path, 'index.html');
  if (!existsSync(path)) {
    res.writeHead(404, { 'content-type': 'text/plain' });
    return res.end('not found');
  }
  res.writeHead(200, {
    'content-type': TYPES[extname(path)] ?? 'application/octet-stream',
    'cache-control': 'no-cache',
    'x-content-type-options': 'nosniff',
  });
  createReadStream(path).pipe(res);
}).listen(port, '127.0.0.1', () =>
  console.warn(`serving ${root} at http://127.0.0.1:${port}${base}`),
);
