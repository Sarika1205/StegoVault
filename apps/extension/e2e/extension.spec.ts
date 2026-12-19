/**
 * End-to-end: load the unpacked Chrome build into Chromium and drive the real pages.
 * Runs the real @stegovault/core. scrypt takes ~1.5 s per password, so crypto waits are long.
 */
import { chromium, expect, test, type BrowserContext, type Worker } from '@playwright/test';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { encodePng } from '@stegovault/core';

const PASSWORD = 'correct horse battery staple ledger';
const DECOY_PASSWORD = 'umbrella quartz meadow lantern ferry';
const MESSAGE = 'Meet at the old mill at six.';
/** Generous: embed/extract each run scrypt (~1.5 s, more on a loaded CI box). */
const CRYPTO = { timeout: 30_000 };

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

    await hide.locator('#message').fill(MESSAGE);
    await expect(hide.locator('#cap-value')).toContainText('/');
    await expect(hide.locator('#risk-level')).not.toBeEmpty();

    await hide.locator('#password').fill('password');
    await expect(hide.locator('#strength-text')).toContainText(/weak/i);
    await hide.locator('#password').fill(PASSWORD);
    await hide.locator('#confirm').fill(PASSWORD);
    await hide.locator('#hide-btn').click();
    const link = hide.locator('#download-png');
    await expect(link).toBeVisible(CRYPTO);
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

    // Wrong password: the same generic answer as an image with nothing in it.
    await reveal.locator('#password').fill('not the password');
    await reveal.locator('#reveal-btn').click();
    await expect(reveal.locator('#nothing-found')).toContainText(
      'Nothing found for this password.',
      CRYPTO,
    );
    await expect(reveal.locator('#found-text')).toHaveCount(0);

    await reveal.locator('#password').fill(PASSWORD);
    await reveal.locator('#reveal-btn').click();
    await expect(reveal.locator('#found-text')).toHaveText(MESSAGE, CRYPTO);
    await reveal.close();
    await hide.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('hide a file with a decoy; each password opens its own message', async () => {
  test.setTimeout(120_000);
  const dir = mkdtempSync(join(tmpdir(), 'sv-dl-'));
  try {
    const hide = await context.newPage();
    await hide.goto(`chrome-extension://${extId}/pages/hide.html`);
    await hide
      .locator('#file-input')
      .setInputFiles({ name: 'cover.png', mimeType: 'image/png', buffer: COVER });
    await expect(hide.locator('#image-info')).toContainText('96 × 96');

    await hide.getByLabel('A file').check();
    await expect(hide.locator('#message')).toBeHidden();
    const secret = Buffer.from('ledger: 4 crates, pier 9\n');
    await hide
      .locator('#payload-file')
      .setInputFiles({ name: 'notes.txt', mimeType: 'text/plain', buffer: secret });
    await expect(hide.locator('#file-text')).toContainText('notes.txt');

    await hide.locator('#password').fill(PASSWORD);
    await hide.locator('#confirm').fill(PASSWORD);
    await hide.locator('#decoy summary').click();
    await expect(hide.getByText('nothing in the image shows that a second message')).toBeVisible();
    // The decoy password must differ from the real one.
    await hide.locator('#decoy-password').fill(PASSWORD);
    await hide.locator('#decoy-message').fill('Shopping: eggs, bread.');
    await hide.locator('#hide-btn').click();
    await expect(hide.locator('#form-error')).toContainText('must differ');
    await hide.locator('#decoy-password').fill(DECOY_PASSWORD);
    await hide.locator('#hide-btn').click();
    const link = hide.locator('#download-png');
    await expect(link).toBeVisible(CRYPTO);
    await expect(hide.getByText('The image on the page is not changed')).toBeVisible();
    const [download] = await Promise.all([hide.waitForEvent('download'), link.click()]);
    const saved = join(dir, 'stego.png');
    await download.saveAs(saved);

    const reveal = await context.newPage();
    await reveal.goto(`chrome-extension://${extId}/pages/reveal.html`);
    await reveal.locator('#file-input').setInputFiles(saved);
    await expect(reveal.locator('#image-info')).toContainText('96 × 96');
    await reveal.locator('#password').fill(DECOY_PASSWORD);
    await reveal.locator('#reveal-btn').click();
    await expect(reveal.locator('#found-text')).toHaveText('Shopping: eggs, bread.', CRYPTO);

    await reveal.locator('#password').fill(PASSWORD);
    await reveal.locator('#reveal-btn').click();
    const fileLink = reveal.locator('#download-file');
    await expect(fileLink).toBeVisible(CRYPTO);
    const [fileDl] = await Promise.all([reveal.waitForEvent('download'), fileLink.click()]);
    expect(fileDl.suggestedFilename()).toBe('notes.txt');
    const out = join(dir, 'out.bin');
    await fileDl.saveAs(out);
    expect(readFileSync(out).equals(secret)).toBe(true);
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
