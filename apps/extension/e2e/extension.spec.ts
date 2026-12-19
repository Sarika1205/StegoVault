/**
 * End-to-end: load the unpacked Chrome build into Chromium and drive the real pages.
 * Runs against whatever engine src/engine/index.ts wires in (the stub until the core lands).
 */
import { chromium, expect, test, type BrowserContext, type Worker } from '@playwright/test';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { encodePng, STUB_MESSAGE, STUB_PASSWORD } from '../src/engine/stub-core';

const extPath = join(dirname(fileURLToPath(import.meta.url)), '..', 'dist-chrome');
const built = existsSync(join(extPath, 'manifest.json'));

function coverPng(w = 96, h = 96): Buffer {
  const data = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const o = (y * w + x) * 4;
      data[o] = (x * 255) / w;
      data[o + 1] = (y * 255) / h;
      data[o + 2] = ((x ^ y) * 7) & 255;
      data[o + 3] = 255;
    }
  }
  return Buffer.from(encodePng({ width: w, height: h, data }));
}

let server: Server;
let origin = '';
let context: BrowserContext;
let sw: Worker;
let extId = '';
let userDataDir = '';
const COVER = coverPng();

test.beforeAll(async () => {
  test.skip(!built, 'dist-chrome/ is missing: run `npm run build -w @stegovault/extension` first');

  server = createServer((req, res) => {
    if (req.url === '/') {
      res.writeHead(200, { 'content-type': 'text/html' });
      res.end(
        '<!doctype html><title>t</title><img id="cors" src="/cors/cover.png"><img id="nocors" src="/nocors/cover.png">',
      );
    } else if (req.url === '/cors/cover.png') {
      res.writeHead(200, { 'content-type': 'image/png', 'access-control-allow-origin': '*' });
      res.end(COVER);
    } else if (req.url === '/nocors/cover.png') {
      res.writeHead(200, { 'content-type': 'image/png' });
      res.end(COVER);
    } else {
      res.writeHead(404).end();
    }
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const addr = server.address();
  origin = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`;

  userDataDir = mkdtempSync(join(tmpdir(), 'sv-ext-'));
  try {
    context = await chromium.launchPersistentContext(userDataDir, {
      channel: 'chromium', // new headless mode, which supports extensions
      args: [`--disable-extensions-except=${extPath}`, `--load-extension=${extPath}`],
    });
  } catch (e) {
    test.skip(
      true,
      `Chromium could not be launched with the extension on this machine: ${String(e).slice(0, 300)}`,
    );
    return;
  }
  sw =
    context.serviceWorkers()[0] ??
    (await context.waitForEvent('serviceworker', { timeout: 15_000 }));
  extId = new URL(sw.url()).host;
});

test.afterAll(async () => {
  await context?.close();
  server?.close();
  if (userDataDir) rmSync(userDataDir, { recursive: true, force: true });
});

test('manifest permissions are exactly contextMenus + activeTab', async () => {
  const m = (await sw.evaluate(() => chrome.runtime.getManifest())) as {
    permissions?: string[];
    host_permissions?: string[];
    optional_host_permissions?: string[];
    content_security_policy?: { extension_pages?: string };
  };
  expect(m.permissions).toEqual(['contextMenus', 'activeTab']);
  expect(m.host_permissions ?? []).toEqual([]);
  expect(m.optional_host_permissions).toEqual(['<all_urls>']);
  expect(m.content_security_policy?.extension_pages).toBe("script-src 'self'; object-src 'none'");
  const granted = await sw.evaluate(() => chrome.permissions.getAll());
  expect(granted.origins ?? []).toEqual([]);
});

test('hide → download PNG → reveal round trip (file picker path)', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'sv-dl-'));
  try {
    const hide = await context.newPage();
    await hide.goto(`chrome-extension://${extId}/pages/hide.html`);
    await expect(hide.getByRole('heading', { level: 1 })).toHaveText(
      'Hide a message in this image',
    );
    await hide
      .locator('#file-input')
      .setInputFiles({ name: 'cover.png', mimeType: 'image/png', buffer: COVER });
    await expect(hide.locator('#image-info')).toContainText('96 × 96');

    await hide.locator('#message').fill('Meet at the old mill at six.');
    await expect(hide.locator('#cap-value')).toContainText('/');
    await expect(hide.locator('#risk-level')).not.toBeEmpty();

    await hide.locator('#password').fill('password');
    await expect(hide.locator('#strength-text')).toContainText(/weak/i);
    await hide.locator('#password').fill(STUB_PASSWORD);
    await hide.locator('#confirm').fill(STUB_PASSWORD);
    await hide.locator('#hide-btn').click();
    const link = hide.locator('#download-png');
    await expect(link).toBeVisible();
    await expect(hide.getByText('The image on the page is not changed')).toBeVisible();
    await expect(hide.getByText('Messaging apps recompress photos')).toBeVisible();
    const [download] = await Promise.all([hide.waitForEvent('download'), link.click()]);
    expect(download.suggestedFilename()).toBe('cover.png');
    const saved = join(dir, 'stego.png');
    await download.saveAs(saved);
    expect(await hide.locator('#password').inputValue()).toBe(''); // cleared after use

    const reveal = await context.newPage();
    await reveal.goto(`chrome-extension://${extId}/pages/reveal.html`);
    await reveal.locator('#file-input').setInputFiles(saved);
    await expect(reveal.locator('#image-info')).toContainText('96 × 96');

    await reveal.locator('#password').fill('not the password');
    await reveal.locator('#reveal-btn').click();
    await expect(reveal.locator('#nothing-found')).toContainText(
      'Nothing found for this password.',
    );

    await reveal.locator('#password').fill(STUB_PASSWORD);
    await reveal.locator('#reveal-btn').click();
    await expect(reveal.locator('#found-text')).toHaveText(STUB_MESSAGE);
    await reveal.close();
    await hide.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('context-menu path: CORS image on a local page loads straight into the hide page', async () => {
  const site = await context.newPage();
  await site.goto(`${origin}/`);
  await expect(site.locator('#cors')).toHaveJSProperty('complete', true);
  const srcUrl = await site.locator('#cors').evaluate((img: HTMLImageElement) => img.src);

  const [page] = await Promise.all([
    context.waitForEvent('page'),
    sw.evaluate(
      ([u, p]) =>
        (
          globalThis as unknown as {
            stegovault: { open: (m: string, s: string, p: string) => Promise<void> };
          }
        ).stegovault.open('hide', u, p),
      [srcUrl, `${origin}/`] as const,
    ),
  ]);
  await expect(page.locator('#image-info')).toContainText('96 × 96');
  await expect(page.getByText('From 127.0.0.1')).toBeVisible();
  expect(page.url()).not.toContain('cover.png'); // the image URL travels by messaging, not the URL
  await page.close();
  await site.close();
});

test('context-menu path: image without CORS shows the honest two-choice explanation', async () => {
  const [page] = await Promise.all([
    context.waitForEvent('page'),
    sw.evaluate(
      (u) =>
        (
          globalThis as unknown as { stegovault: { open: (m: string, s: string) => Promise<void> } }
        ).stegovault.open('reveal', u),
      `${origin}/nocors/cover.png`,
    ),
  ]);
  await expect(
    page.getByRole('heading', { name: 'This site does not share its images with extensions' }),
  ).toBeVisible();
  await expect(page.locator('#allow-site')).toHaveText(`Allow access to ${origin}`);
  await expect(page.locator('#drop')).toBeVisible();
  // The file fallback works from here.
  await page
    .locator('#file-input')
    .setInputFiles({ name: 'x.png', mimeType: 'image/png', buffer: COVER });
  await expect(page.locator('#image-info')).toContainText('96 × 96');
  await page.close();
});

test('context-menu path: data: URL images are read locally', async () => {
  const dataUrl = `data:image/png;base64,${COVER.toString('base64')}`;
  const [page] = await Promise.all([
    context.waitForEvent('page'),
    sw.evaluate(
      (u) =>
        (
          globalThis as unknown as { stegovault: { open: (m: string, s: string) => Promise<void> } }
        ).stegovault.open('reveal', u),
      dataUrl,
    ),
  ]);
  await expect(page.locator('#image-info')).toContainText('96 × 96');
  await page.close();
});

test('rejects a decompression bomb before decoding', async () => {
  const bomb = Buffer.from(COVER);
  bomb.writeUInt32BE(60_000, 16);
  bomb.writeUInt32BE(60_000, 20);
  const page = await context.newPage();
  await page.goto(`chrome-extension://${extId}/pages/reveal.html`);
  await page
    .locator('#file-input')
    .setInputFiles({ name: 'bomb.png', mimeType: 'image/png', buffer: bomb });
  await expect(page.getByRole('alert')).toContainText('too large');
  await page.close();
});

test('popup offers the full app and the file-based pages', async () => {
  const page = await context.newPage();
  await page.goto(`chrome-extension://${extId}/pages/popup.html`);
  await expect(page.locator('#open-app')).toHaveAttribute(
    'href',
    'https://sarika1205.github.io/hide-text-in-image-steganography-lsb-xor/',
  );
  await expect(page.locator('#reveal-file')).toBeVisible();
  await page.close();
});
