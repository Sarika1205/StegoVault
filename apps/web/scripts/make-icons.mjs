#!/usr/bin/env node
/* global process, console */
/**
 * Renders the PWA icons from the mark (the same geometry as docs/brand/logo.svg)
 * with headless Chromium, so the PNGs match the SVG exactly.
 *
 *   node scripts/make-icons.mjs
 *
 * Set PW_CHANNEL=msedge (or chrome) to use an installed browser.
 */
import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';

const here = dirname(fileURLToPath(import.meta.url));
const outDir = resolve(here, '../public/icons');
mkdirSync(outDir, { recursive: true });

const BG = '#07090A';
const TEXT = '#D7E4DC';
const ACCENT = '#3DFF8B';

/** The mark (docs/brand/logo.svg, 32 grid) scaled into `box` (fraction of the canvas) and centred. */
function svg(size, { box, radius }) {
  const s = (size * box) / 32;
  const off = (size - 32 * s) / 2;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}">
  <rect width="${size}" height="${size}" rx="${radius * size}" fill="${BG}"/>
  <g transform="translate(${off} ${off}) scale(${s})">
    <rect x="3" y="3" width="26" height="26" rx="3" fill="none" stroke="${TEXT}" stroke-width="2.5"/>
    <path d="M3 22l8-7 6 5 4-3 8 6" fill="none" stroke="${TEXT}" stroke-width="2.5" stroke-linejoin="round" stroke-linecap="round"/>
    <rect x="20" y="8" width="5" height="5" fill="${ACCENT}"/>
  </g>
</svg>`;
}

const jobs = [
  ['icon-192.png', 192, { box: 0.72, radius: 0.18 }],
  ['icon-512.png', 512, { box: 0.72, radius: 0.18 }],
  // maskable: full-bleed background, mark inside the 80% safe circle
  ['maskable-192.png', 192, { box: 0.56, radius: 0 }],
  ['maskable-512.png', 512, { box: 0.56, radius: 0 }],
  ['apple-touch-icon.png', 180, { box: 0.7, radius: 0 }],
];

const browser = await chromium.launch(
  process.env.PW_CHANNEL ? { channel: process.env.PW_CHANNEL } : {},
);
const page = await browser.newPage({ deviceScaleFactor: 1 });
for (const [name, size, opts] of jobs) {
  await page.setViewportSize({ width: size, height: size });
  await page.setContent(
    `<html><body style="margin:0;background:transparent">${svg(size, opts)}</body></html>`,
  );
  await page.locator('svg').screenshot({ path: resolve(outDir, name), omitBackground: true });
  console.warn('wrote', name);
}
await browser.close();
