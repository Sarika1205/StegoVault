/**
 * Draws the StegoVault mark (docs/brand/logo.svg: an image frame with a horizon line and one
 * hidden pixel in signal green) and rasterises it to 16/32/48/128 px PNGs. A dark fill sits
 * inside the frame so the light strokes stay visible on light toolbars. Pure JS: analytic
 * shapes, 8×8 supersampling, PNG written with node:zlib. Output is deterministic and committed.
 *
 *   node scripts/icons.mjs
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateSync } from 'node:zlib';

const here = dirname(fileURLToPath(import.meta.url));
const outDir = join(here, '..', 'public', 'icons');

const BG = [7, 9, 10]; // #07090A
const TEXT = [215, 228, 220]; // #D7E4DC
const ACCENT = [61, 255, 139]; // #3DFF8B

// Geometry on the logo's 32-unit canvas.
const UNITS = 32;
const STROKE = 2.5;
const FRAME = { x: 3, y: 3, w: 26, h: 26, r: 3 };
const HORIZON = [
  [3, 22],
  [11, 15],
  [17, 20],
  [21, 17],
  [29, 23],
];
const PIXEL = { x: 20, y: 8, s: 5 };

/** Inside the rounded rectangle [x0,x1]×[y0,y1] with corner radius r. */
function inRoundRect(x, y, x0, y0, x1, y1, r) {
  if (x < x0 || x > x1 || y < y0 || y > y1) return false;
  const cx = Math.min(Math.max(x, x0 + r), x1 - r);
  const cy = Math.min(Math.max(y, y0 + r), y1 - r);
  return (x - cx) ** 2 + (y - cy) ** 2 <= r * r;
}
function inFrame(x, y, grow) {
  const { x: fx, y: fy, w, h, r } = FRAME;
  return inRoundRect(
    x,
    y,
    fx - grow,
    fy - grow,
    fx + w + grow,
    fy + h + grow,
    Math.max(0, r + grow),
  );
}
/** Within half a stroke of the horizon polyline (round joins and caps). */
function onHorizon(x, y) {
  const hw = STROKE / 2;
  for (let i = 1; i < HORIZON.length; i++) {
    const [ax, ay] = HORIZON[i - 1];
    const [bx, by] = HORIZON[i];
    const dx = bx - ax;
    const dy = by - ay;
    const t = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy)));
    if ((x - ax - t * dx) ** 2 + (y - ay - t * dy) ** 2 <= hw * hw) return true;
  }
  return false;
}

/** Topmost colour at (x, y) in canvas units, or null for transparent. */
function colourAt(x, y) {
  const hw = STROKE / 2;
  if (x >= PIXEL.x && x <= PIXEL.x + PIXEL.s && y >= PIXEL.y && y <= PIXEL.y + PIXEL.s)
    return ACCENT;
  if (onHorizon(x, y)) return TEXT;
  if (inFrame(x, y, hw) && !inFrame(x, y, -hw)) return TEXT;
  if (inFrame(x, y, 0)) return BG;
  return null;
}

function rasterise(size) {
  const SS = 8;
  const px = new Uint8Array(size * size * 4);
  const scale = UNITS / size;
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
const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${UNITS} ${UNITS}" width="128" height="128">
  <title>StegoVault</title>
  <rect x="${FRAME.x}" y="${FRAME.y}" width="${FRAME.w}" height="${FRAME.h}" rx="${FRAME.r}" fill="${hex(BG)}" stroke="${hex(TEXT)}" stroke-width="${STROKE}"/>
  <path d="M${HORIZON.map((p) => p.join(' ')).join('L')}" fill="none" stroke="${hex(TEXT)}" stroke-width="${STROKE}" stroke-linejoin="round" stroke-linecap="round"/>
  <rect x="${PIXEL.x}" y="${PIXEL.y}" width="${PIXEL.s}" height="${PIXEL.s}" fill="${hex(ACCENT)}"/>
</svg>
`;

mkdirSync(outDir, { recursive: true });
writeFileSync(join(outDir, 'icon.svg'), svg);
for (const size of [16, 32, 48, 128]) {
  writeFileSync(join(outDir, `icon-${size}.png`), png(size, rasterise(size)));
}
process.stdout.write(`icons written to ${outDir}\n`);
