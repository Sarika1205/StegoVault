/**
 * Draws the StegoVault mark (an eye-shaped aperture whose pupil is a keyhole) as SVG and
 * rasterises it to 16/32/48/128 px PNGs. Pure JS: analytic shapes, 8×8 supersampling,
 * PNG written with node:zlib. Output is deterministic and committed.
 *
 *   node scripts/icons.mjs
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateSync } from 'node:zlib';

const here = dirname(fileURLToPath(import.meta.url));
const outDir = join(here, '..', 'public', 'icons');

const INK = [27, 26, 23];
const PAPER = [243, 235, 221];
const ACCENT = [214, 64, 36];

// Geometry on a 128-unit canvas.
const R_CORNER = 26;
const EYE = { x0: 14, x1: 114, cy: 64, r: 60 }; // two arcs of radius 60 through (14,64),(114,64)
const EYE_OFF = Math.sqrt(EYE.r ** 2 - ((EYE.x1 - EYE.x0) / 2) ** 2); // centre offset from the chord
const IRIS = { cx: 64, cy: 64, r: 23 };
const KEY_HEAD = { cx: 64, cy: 58, r: 8.5 };
const KEY_STEM = { y0: 62, y1: 79, top: 3.5, bottom: 7.5 }; // half-widths

const inCircle = (x, y, cx, cy, r) => (x - cx) ** 2 + (y - cy) ** 2 <= r * r;

function inRoundRect(x, y) {
  const r = R_CORNER;
  const cx = Math.min(Math.max(x, r), 128 - r);
  const cy = Math.min(Math.max(y, r), 128 - r);
  return x >= 0 && x <= 128 && y >= 0 && y <= 128 && (x - cx) ** 2 + (y - cy) ** 2 <= r * r;
}
function inEye(x, y) {
  return inCircle(x, y, 64, EYE.cy + EYE_OFF, EYE.r) && inCircle(x, y, 64, EYE.cy - EYE_OFF, EYE.r);
}
function inKeyhole(x, y) {
  if (inCircle(x, y, KEY_HEAD.cx, KEY_HEAD.cy, KEY_HEAD.r)) return true;
  if (y < KEY_STEM.y0 || y > KEY_STEM.y1) return false;
  const t = (y - KEY_STEM.y0) / (KEY_STEM.y1 - KEY_STEM.y0);
  const half = KEY_STEM.top + t * (KEY_STEM.bottom - KEY_STEM.top);
  return Math.abs(x - 64) <= half;
}

/** Topmost colour at (x, y) in canvas units, or null for transparent. */
function colourAt(x, y) {
  if (!inRoundRect(x, y)) return null;
  if (inKeyhole(x, y)) return INK;
  if (inCircle(x, y, IRIS.cx, IRIS.cy, IRIS.r)) return ACCENT;
  if (inEye(x, y)) return PAPER;
  return INK;
}

function rasterise(size) {
  const SS = 8;
  const px = new Uint8Array(size * size * 4);
  const scale = 128 / size;
  for (let py = 0; py < size; py++) {
    for (let pxl = 0; pxl < size; pxl++) {
      let r = 0,
        g = 0,
        b = 0,
        a = 0;
      for (let sy = 0; sy < SS; sy++) {
        for (let sx = 0; sx < SS; sx++) {
          const c = colourAt((pxl + (sx + 0.5) / SS) * scale, (py + (sy + 0.5) / SS) * scale);
          if (!c) continue;
          r += c[0];
          g += c[1];
          b += c[2];
          a += 1;
        }
      }
      const o = (py * size + pxl) * 4;
      if (a > 0) {
        px[o] = Math.round(r / a);
        px[o + 1] = Math.round(g / a);
        px[o + 2] = Math.round(b / a);
      }
      px[o + 3] = Math.round((255 * a) / (SS * SS));
    }
  }
  return px;
}

const CRC = new Uint32Array(256).map((_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
function crc32(buf) {
  let c = 0xffffffff;
  for (const v of buf) c = CRC[(c ^ v) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}
function png(size, rgba) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  const raw = Buffer.alloc(size * (size * 4 + 1));
  for (let y = 0; y < size; y++) {
    raw[y * (size * 4 + 1)] = 0;
    Buffer.from(rgba.buffer, y * size * 4, size * 4).copy(raw, y * (size * 4 + 1) + 1);
  }
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

const hex = (c) =>
  '#' +
  c
    .map((v) => v.toString(16).padStart(2, '0'))
    .join('')
    .toUpperCase();
const f = (n) => Number(n.toFixed(3));
const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128" width="128" height="128">
  <title>StegoVault</title>
  <rect width="128" height="128" rx="${R_CORNER}" fill="${hex(INK)}"/>
  <path d="M${EYE.x0} ${EYE.cy}A${EYE.r} ${EYE.r} 0 0 1 ${EYE.x1} ${EYE.cy}A${EYE.r} ${EYE.r} 0 0 1 ${EYE.x0} ${EYE.cy}Z" fill="${hex(PAPER)}"/>
  <circle cx="${IRIS.cx}" cy="${IRIS.cy}" r="${IRIS.r}" fill="${hex(ACCENT)}"/>
  <circle cx="${KEY_HEAD.cx}" cy="${KEY_HEAD.cy}" r="${KEY_HEAD.r}" fill="${hex(INK)}"/>
  <path d="M${f(64 - KEY_STEM.top)} ${KEY_STEM.y0}H${f(64 + KEY_STEM.top)}L${f(64 + KEY_STEM.bottom)} ${KEY_STEM.y1}H${f(64 - KEY_STEM.bottom)}Z" fill="${hex(INK)}"/>
</svg>
`;

mkdirSync(outDir, { recursive: true });
writeFileSync(join(outDir, 'icon.svg'), svg);
for (const size of [16, 32, 48, 128]) {
  writeFileSync(join(outDir, `icon-${size}.png`), png(size, rasterise(size)));
}
process.stdout.write(`icons written to ${outDir}\n`);
