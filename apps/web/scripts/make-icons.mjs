#!/usr/bin/env node
/* global process, console */
/**
 * Renders the PWA icons from the mark (the same geometry as public/logo.svg)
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

const PAPER = '#F3EBDD';
const INK = '#1B1A17';
const SIGNAL = '#B3361C';

/** The mark on a 48 grid, scaled into `box` (fraction of the canvas) and centred. */
function svg(size, { box, radius }) {
  const s = (size * box) / 48;
  const off = (size - 48 * s) / 2;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}">
  <defs><mask id="k"><rect width="48" height="48" fill="#fff"/>
    <circle cx="24" cy="21.6" r="3.1" fill="#000"/><path d="M22.35 23.4h3.3l1.05 7.1h-5.4Z" fill="#000"/></mask></defs>
  <rect width="${size}" height="${size}" rx="${radius * size}" fill="${PAPER}"/>
  <g transform="translate(${off} ${off}) scale(${s})">
    <path d="M3.5 24C9.2 14.6 16.2 10.4 24 10.4S38.8 14.6 44.5 24C38.8 33.4 31.8 37.6 24 37.6S9.2 33.4 3.5 24Z" fill="none" stroke="${INK}" stroke-width="2.6" stroke-linejoin="round"/>
    <path d="M8.6 17.2 5.9 14.4M39.4 17.2l2.7-2.8M24 10.4V6.6" stroke="${INK}" stroke-width="2.2" stroke-linecap="round"/>
    <circle cx="24" cy="24" r="10.2" fill="${INK}" mask="url(#k)"/>
    <circle cx="40.5" cy="35.5" r="1.9" fill="${SIGNAL}"/>
  </g>
</svg>`;
}

const jobs = [
  ['icon-192.png', 192, { box: 0.82, radius: 0.18 }],
  ['icon-512.png', 512, { box: 0.82, radius: 0.18 }],
  // maskable: full-bleed background, mark inside the 80% safe circle
  ['maskable-192.png', 192, { box: 0.6, radius: 0 }],
  ['maskable-512.png', 512, { box: 0.6, radius: 0 }],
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
