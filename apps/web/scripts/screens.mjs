#!/usr/bin/env node
/* global process, console, localStorage, URL */
/**
 * Design review screenshots: desktop light, desktop dark, mobile, plus the
 * result state. Needs a server on :4173 (node scripts/serve.mjs) and a build.
 *
 *   node scripts/screens.mjs [outDir]
 */
import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, devices } from '@playwright/test';

const out = resolve(process.argv[2] ?? fileURLToPath(new URL('../docs-screens', import.meta.url)));
mkdirSync(out, { recursive: true });
const URL_ = process.env.SV_URL ?? 'http://127.0.0.1:4173/stegovault/';
const browser = await chromium.launch(
  process.env.PW_CHANNEL ? { channel: process.env.PW_CHANNEL } : {},
);

async function session(
  name,
  ctxOpts,
  { dark = false, result = false, intro = false, tab = 'hide', lang = 'en', full = true } = {},
) {
  const ctx = await browser.newContext({ ...ctxOpts, colorScheme: dark ? 'dark' : 'light' });
  await ctx.addInitScript(
    ([intro, lang]) => {
      if (!intro) localStorage.setItem('sv.intro.v1', 'done');
      localStorage.setItem('sv.lang', lang);
    },
    [intro, lang],
  );
  const page = await ctx.newPage();
  page.on('console', (m) => m.type() === 'error' && console.error('console:', m.text()));
  await page.goto(URL_ + `#/${tab}`);
  if (intro) {
    await page.waitForSelector('dialog[open]');
    await page.screenshot({ path: resolve(out, `${name}.jpg`), type: 'jpeg', quality: 80 });
    return ctx.close();
  }
  if (tab === 'hide') {
    await page
      .getByRole('button', { name: /sample/i })
      .click()
      .catch(() => page.locator('[data-page="hide"] .drop .btn--quiet').click());
    await page.waitForSelector('.print canvas');
    await page
      .locator('#hide-text')
      .fill('Meet at the north gate, Thursday 06:40. Bring the blue folder and nothing else.');
    await page.locator('#hide-pw').fill('copper lantern orchard midnight');
    await page.locator('#hide-pw2').fill('copper lantern orchard midnight');
    await page.waitForTimeout(600);
    if (result) {
      await page.getByTestId('hide-btn').click();
      await page.waitForSelector('[data-testid="detect-table"]', { timeout: 30000 });
      await page.waitForTimeout(300);
    }
  }
  if (tab === 'mark') {
    await page.getByRole('button', { name: /sample/i }).click();
    await page.waitForSelector('[data-page="mark"] .print canvas');
    await page.locator('#mark-key').fill('ledger sparrow 19');
    await page.locator('#mark-id').fill('ACME-07');
    await page.getByTestId('mark-btn').click();
    await page.waitForSelector('[data-testid="mark-verified"]', { timeout: 30000 });
    await page.waitForSelector('[data-testid="mark-download-jpeg"]', { timeout: 30000 });
    await page.waitForTimeout(300);
  }
  await page.screenshot({
    path: resolve(out, `${name}.jpg`),
    fullPage: full,
    type: 'jpeg',
    quality: 80,
  });
  await ctx.close();
}

const desktop = { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 };
await session('desktop-light', desktop);
await session('desktop-dark', desktop, { dark: true });

await session('desktop-result', desktop, { result: true });
await session('desktop-result-dark', desktop, { result: true, dark: true });
await session('desktop-reveal', desktop, { tab: 'reveal' });
await session('desktop-how', desktop, { tab: 'how' });
await session('mark-light', desktop, { tab: 'mark' });
await session('desktop-intro', desktop, { intro: true });
await session('desktop-tamil', desktop, { lang: 'ta' });
await session('mobile', { ...devices['Pixel 7'], deviceScaleFactor: 2 });
await session('mobile-result', { ...devices['Pixel 7'], deviceScaleFactor: 2 }, { result: true });
await browser.close();
console.warn('screens in', out);
