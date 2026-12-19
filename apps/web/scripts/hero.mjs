#!/usr/bin/env node
/* global process, console, localStorage, document, window, Event, URL, Buffer */
/**
 * README hero animation: load sample → type message → live readings → hide →
 * slider sweep → heatmap. Playwright screenshots frame by frame, encoded with
 * gifenc (pure JS). Needs a build served on :4173 (node scripts/serve.mjs).
 *
 *   node scripts/hero.mjs [out.gif]
 */
import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { inflateSync } from 'node:zlib';
import { chromium } from '@playwright/test';
import gifenc from 'gifenc';

const { GIFEncoder, quantize, applyPalette } = gifenc;
const out = resolve(
  process.argv[2] ?? fileURLToPath(new URL('../docs-screens/hero.gif', import.meta.url)),
);
const URL_ = process.env.SV_URL ?? 'http://127.0.0.1:4173/stegovault/';

/** Minimal PNG decoder for Chromium screenshots (8-bit RGB/RGBA, not interlaced). */
function decodePng(buf) {
  let p = 8;
  let w = 0,
    h = 0,
    type = 0;
  const idat = [];
  while (p < buf.length) {
    const len = buf.readUInt32BE(p);
    const kind = buf.toString('latin1', p + 4, p + 8);
    const body = buf.subarray(p + 8, p + 8 + len);
    if (kind === 'IHDR') {
      w = body.readUInt32BE(0);
      h = body.readUInt32BE(4);
      type = body[9];
      if (body[8] !== 8 || body[12] !== 0 || (type !== 2 && type !== 6)) throw new Error('png');
    } else if (kind === 'IDAT') idat.push(body);
    else if (kind === 'IEND') break;
    p += 12 + len;
  }
  const bpp = type === 6 ? 4 : 3;
  const raw = inflateSync(Buffer.concat(idat));
  const stride = w * bpp;
  const cur = new Uint8Array(stride);
  let prev = new Uint8Array(stride);
  const rgba = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++) {
    const f = raw[y * (stride + 1)];
    const row = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    for (let i = 0; i < stride; i++) {
      const a = i >= bpp ? cur[i - bpp] : 0;
      const b = prev[i];
      const c = i >= bpp ? prev[i - bpp] : 0;
      let v = row[i];
      if (f === 1) v += a;
      else if (f === 2) v += b;
      else if (f === 3) v += (a + b) >> 1;
      else if (f === 4) {
        const q = a + b - c;
        const pa = Math.abs(q - a),
          pb = Math.abs(q - b),
          pc = Math.abs(q - c);
        v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      }
      cur[i] = v & 255;
    }
    for (let x = 0; x < w; x++) {
      const o = (y * w + x) * 4;
      rgba[o] = cur[x * bpp];
      rgba[o + 1] = cur[x * bpp + 1];
      rgba[o + 2] = cur[x * bpp + 2];
      rgba[o + 3] = 255;
    }
    prev = Uint8Array.from(cur);
  }
  return { w, h, rgba };
}

// Greyscale text antialiasing: subpixel colour fringes waste GIF palette entries.
const browser = await chromium.launch({
  args: ['--disable-lcd-text'],
  ...(process.env.PW_CHANNEL ? { channel: process.env.PW_CHANNEL } : {}),
});
// 1200 CSS px wide (two-column layout) rendered at 0.75 → a 900 px wide GIF.
const ctx = await browser.newContext({
  viewport: { width: 1200, height: 720 },
  deviceScaleFactor: 0.75,
  colorScheme: 'light',
});
await ctx.addInitScript(() => {
  localStorage.setItem('sv.intro.v1', 'done');
  localStorage.setItem('sv.lang', 'en');
});
const page = await ctx.newPage();
await page.goto(URL_ + '#/hide');
await page.evaluate(() => document.fonts.ready);

const frames = [];
const snap = async (delay) => {
  const png = await page.screenshot({ type: 'png' });
  if (process.env.HERO_DUMP)
    writeFileSync(resolve(process.env.HERO_DUMP, `f${frames.length}.png`), png);
  frames.push({ ...decodePng(png), delay });
};
const scrollTo = async (sel, offset = 24) => {
  await page.evaluate(
    ([s, o]) => {
      const el = document.querySelector(s);
      if (el) window.scrollTo(0, el.getBoundingClientRect().top + window.scrollY - o);
    },
    [sel, offset],
  );
};

await snap(900);
await page.getByRole('button', { name: /sample/i }).click();
await page.waitForSelector('[data-page="hide"] .print canvas');
await page.waitForTimeout(300);
await snap(1000);

await scrollTo('#hide-message', 140);
await page.locator('#hide-text').focus();
await snap(300);
const msg = 'Meet at the north gate, Thursday 06:40.';
for (let i = 0; i < msg.length; i += 3) {
  await page.locator('#hide-text').pressSequentially(msg.slice(i, i + 3));
  await page.waitForTimeout(60);
  await snap(70);
}
await page.waitForTimeout(400);
await snap(1100); // live readings settle
await page.locator('#hide-pw').fill('copper lantern orchard midnight');
await page.locator('#hide-pw2').fill('copper lantern orchard midnight');
await scrollTo('[data-testid="hide-btn"]', 420);
await page.waitForTimeout(300);
await snap(700);
await page.getByTestId('hide-btn').click();
await page.waitForSelector('[data-testid="compare"]', { timeout: 30000 });
await scrollTo('#hide-result', 16);
await page.waitForTimeout(300);
await snap(900);

const setPos = (v) =>
  page.evaluate((x) => {
    const r = document.querySelector('.compare-range');
    r.value = String(x);
    r.dispatchEvent(new Event('input', { bubbles: true }));
  }, v);
const sweep = [
  ...Array.from({ length: 9 }, (_, i) => 50 - i * 5),
  ...Array.from({ length: 17 }, (_, i) => 10 + i * 5),
  ...Array.from({ length: 9 }, (_, i) => 90 - i * 5),
];
for (const v of sweep) {
  await setPos(v);
  await snap(v === 10 || v === 90 ? 300 : 55);
}
await page.getByTestId('heatmap-toggle').click();
await page.waitForSelector('[data-testid="heatmap"] canvas');
await page.waitForTimeout(300);
await snap(2600);
await browser.close();

// One global palette from a sample of key frames; index 255 is transparent so
// unchanged pixels between frames cost almost nothing.
const { w, h } = frames[0];
const keys = [0, 1, Math.floor(frames.length / 2), frames.length - 2, frames.length - 1];
const sample = new Uint8Array(keys.length * Math.ceil((w * h) / 3) * 4);
let s = 0;
for (const k of keys)
  for (let i = 0; i < w * h; i += 3) {
    sample.set(frames[k].rgba.subarray(i * 4, i * 4 + 4), s);
    s += 4;
  }
const palette = quantize(sample.subarray(0, s), 255);
while (palette.length < 255) palette.push([0, 0, 0]);
palette.push([255, 0, 255]);
const T = 255;

const gif = GIFEncoder();
let prev = null;
let total = 0;
for (const f of frames) {
  const idx = applyPalette(f.rgba, palette);
  const full = idx.slice();
  if (prev) for (let i = 0; i < idx.length; i++) if (idx[i] === prev[i]) idx[i] = T;
  gif.writeFrame(idx, w, h, {
    ...(prev ? { transparent: true, transparentIndex: T } : { palette }),
    delay: f.delay,
    dispose: 1,
  });
  prev = full;
  total += f.delay;
}
gif.finish();
writeFileSync(out, gif.bytes());
console.warn(
  `hero: ${frames.length} frames, ${w}×${h}, ${(total / 1000).toFixed(1)} s, ` +
    `${(gif.bytes().length / 1048576).toFixed(2)} MB → ${out}`,
);
