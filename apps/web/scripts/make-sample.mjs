#!/usr/bin/env node
/* global process, console, Buffer */
/**
 * Renders the built-in sample cover: an original, procedurally generated
 * landscape (layered value-noise ridges, sky, field, film grain). No third-party
 * imagery, so no rights questions. Deterministic: same seed, same bytes.
 *
 *   node scripts/make-sample.mjs [out.png] [width] [height]
 */
import { writeFileSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateSync } from 'node:zlib';

const here = dirname(fileURLToPath(import.meta.url));
const out = resolve(process.argv[2] ?? resolve(here, '../public/samples/field-sample.png'));
const W = Number(process.argv[3] ?? 1200);
const H = Number(process.argv[4] ?? 800);

// ---- deterministic noise ----------------------------------------------------
let seed = 0x5eed1234;
const rand = () => {
  seed ^= seed << 13;
  seed ^= seed >>> 17;
  seed ^= seed << 5;
  return (seed >>> 0) / 4294967296;
};
const PERM = new Uint8Array(512);
{
  const p = [...Array(256).keys()];
  for (let i = 255; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [p[i], p[j]] = [p[j], p[i]];
  }
  for (let i = 0; i < 512; i++) PERM[i] = p[i & 255];
}
const GRAD = Float32Array.from({ length: 256 }, () => rand());
const fade = (t) => t * t * (3 - 2 * t);
const lerp = (a, b, t) => a + (b - a) * t;
function value2(x, y) {
  const xi = Math.floor(x),
    yi = Math.floor(y);
  const xf = x - xi,
    yf = y - yi;
  const h = (i, j) => GRAD[PERM[(PERM[(xi + i) & 255] + yi + j) & 255]];
  const u = fade(xf),
    v = fade(yf);
  return lerp(lerp(h(0, 0), h(1, 0), u), lerp(h(0, 1), h(1, 1), u), v);
}
function fbm(x, y, oct = 5, lac = 2.03, gain = 0.5) {
  let a = 0.5,
    f = 1,
    s = 0,
    n = 0;
  for (let o = 0; o < oct; o++) {
    s += a * value2(x * f, y * f);
    n += a;
    a *= gain;
    f *= lac;
  }
  return s / n;
}
const mix = (c1, c2, t) => [lerp(c1[0], c2[0], t), lerp(c1[1], c2[1], t), lerp(c1[2], c2[2], t)];
const clamp = (v) => (v < 0 ? 0 : v > 255 ? 255 : Math.round(v));
const hex = (s) => [1, 3, 5].map((i) => parseInt(s.slice(i, i + 2), 16));

// ---- scene ------------------------------------------------------------------
const skyTop = hex('#8d9ea6');
const skyLow = hex('#e9d9bd');
const sun = hex('#f6e7c8');
const ridges = [
  { base: 0.5, amp: 0.13, freq: 2.2, col: hex('#9aa39a'), tex: 0.04 },
  { base: 0.58, amp: 0.12, freq: 3.1, col: hex('#7c8a7a'), tex: 0.06 },
  { base: 0.66, amp: 0.1, freq: 4.3, col: hex('#5b6b55'), tex: 0.1 },
  { base: 0.74, amp: 0.07, freq: 6.0, col: hex('#3f4c37'), tex: 0.16 },
];
const field = hex('#8a7a4a');
const fieldDark = hex('#4f4a2a');

const rgb = new Uint8Array(W * H * 3);
const ridgeY = ridges.map((r) =>
  Float32Array.from({ length: W }, (_, x) => {
    const u = x / W;
    return (r.base - r.amp * fbm(u * r.freq + r.base * 10, r.base * 7, 6)) * H;
  }),
);
const fieldTop = Float32Array.from(
  { length: W },
  (_, x) => (0.82 - 0.03 * fbm((x / W) * 3 + 9, 2, 4)) * H,
);

for (let y = 0; y < H; y++) {
  for (let x = 0; x < W; x++) {
    const u = x / W,
      v = y / H;
    // sky with a low sun glow and soft clouds
    let c = mix(skyTop, skyLow, Math.pow(Math.min(1, v / 0.62), 1.4));
    const dx = u - 0.68,
      dy = v - 0.42;
    const glow = Math.exp(-(dx * dx * 6 + dy * dy * 22));
    c = mix(c, sun, glow * 0.65);
    const cloud = fbm(u * 3.2 + 1.7, v * 9.5, 6);
    const ct = Math.max(0, (cloud - 0.52) * 3.2) * (1 - v) ** 1.5;
    c = mix(c, [246, 238, 224], Math.min(0.55, ct));

    for (let k = 0; k < ridges.length; k++) {
      if (y >= ridgeY[k][x]) {
        const r = ridges[k];
        const depth = (y - ridgeY[k][x]) / H;
        const tex = fbm(u * 40 * (k + 1), v * 40 * (k + 1), 4);
        const shade = 1 - r.tex + 2 * r.tex * tex - depth * 0.6;
        c = r.col.map((ch) => ch * shade);
        // haze toward the sky colour for distant ridges
        c = mix(c, skyLow, (3 - k) * 0.06);
      }
    }
    if (y >= fieldTop[x]) {
      const t = (y - fieldTop[x]) / (H - fieldTop[x]);
      const streak = fbm(u * 220, v * 18, 3);
      const clump = fbm(u * 14 + 3, v * 14, 4);
      c = mix(field, fieldDark, Math.min(1, t * 0.9 + (streak - 0.5) * 0.9 + (clump - 0.5) * 0.6));
    }
    // vignette + grain
    const vig = 1 - 0.22 * ((u - 0.5) ** 2 + (v - 0.5) ** 2) * 2.2;
    const g = (rand() + rand() + rand() - 1.5) * 9;
    const i = (y * W + x) * 3;
    rgb[i] = clamp(c[0] * vig + g);
    rgb[i + 1] = clamp(c[1] * vig + g);
    rgb[i + 2] = clamp(c[2] * vig + g * 0.9);
  }
}

// ---- minimal PNG writer (RGB, adaptive filters, zlib) --------------------------
const CRC = new Uint32Array(256).map((_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc32 = (buf) => {
  let c = 0xffffffff;
  for (const b of buf) c = CRC[(c ^ b) & 255] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};
function chunk(type, data) {
  const out = Buffer.alloc(12 + data.length);
  out.writeUInt32BE(data.length, 0);
  out.write(type, 4, 'ascii');
  data.copy(out, 8);
  out.writeUInt32BE(crc32(out.subarray(4, 8 + data.length)), 8 + data.length);
  return out;
}
const stride = W * 3;
const raw = Buffer.alloc((stride + 1) * H);
const paeth = (a, b, c) => {
  const p = a + b - c,
    pa = Math.abs(p - a),
    pb = Math.abs(p - b),
    pc = Math.abs(p - c);
  return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
};
for (let y = 0; y < H; y++) {
  const row = rgb.subarray(y * stride, (y + 1) * stride);
  const prev = y ? rgb.subarray((y - 1) * stride, y * stride) : new Uint8Array(stride);
  let best = null,
    bestScore = Infinity,
    bestType = 0;
  for (let ft = 0; ft < 5; ft++) {
    const f = new Uint8Array(stride);
    let score = 0;
    for (let i = 0; i < stride; i++) {
      const a = i >= 3 ? row[i - 3] : 0,
        b = prev[i],
        c = i >= 3 ? prev[i - 3] : 0;
      const pred =
        ft === 0 ? 0 : ft === 1 ? a : ft === 2 ? b : ft === 3 ? (a + b) >> 1 : paeth(a, b, c);
      f[i] = (row[i] - pred) & 255;
      score += f[i] < 128 ? f[i] : 256 - f[i];
    }
    if (score < bestScore) [best, bestScore, bestType] = [f, score, ft];
  }
  raw[y * (stride + 1)] = bestType;
  Buffer.from(best).copy(raw, y * (stride + 1) + 1);
}
const ihdr = Buffer.alloc(13);
ihdr.writeUInt32BE(W, 0);
ihdr.writeUInt32BE(H, 4);
ihdr[8] = 8;
ihdr[9] = 2;
const png = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  chunk('IHDR', ihdr),
  chunk('IDAT', deflateSync(raw, { level: 9 })),
  chunk('IEND', Buffer.alloc(0)),
]);
mkdirSync(dirname(out), { recursive: true });
writeFileSync(out, png);
console.warn(`wrote ${out} (${W}×${H}, ${(png.length / 1024).toFixed(0)} KiB)`);
