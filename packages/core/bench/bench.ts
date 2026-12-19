/* eslint-disable no-console -- CLI output */
/**
 * Benchmark: embed + extract on synthetic covers. KDF (scrypt N=2^17) is timed separately;
 * "embed" / "extract" columns are wall time *excluding* scrypt.
 *
 *   npm run bench -w @stegovault/core            (compiles with tsc, runs with node)
 */
import { performance } from 'node:perf_hooks';
import { deriveMaster } from '../src/kdf.js';
import { embed, extract } from '../src/stealth.js';
import { capacity } from '../src/capacity.js';
import type { RgbaImage } from '../src/image.js';

function cover(w: number, h: number): RgbaImage {
  const data = new Uint8ClampedArray(4 * w * h);
  let s = 0x9e3779b9;
  for (let i = 0; i < data.length; i++) {
    s ^= s << 13;
    s ^= s >>> 17;
    s ^= s << 5;
    data[i] = (i & 3) === 3 ? 255 : s & 255;
  }
  return { width: w, height: h, data };
}

function incompressible(n: number): Uint8Array {
  const b = new Uint8Array(n);
  for (let o = 0; o < n; o += 65536)
    globalThis.crypto.getRandomValues(b.subarray(o, Math.min(n, o + 65536)));
  return b;
}

async function main(): Promise<void> {
  const salt = new Uint8Array(16).fill(3);
  const t0 = performance.now();
  await deriveMaster('benchmark password', salt);
  const kdfMs = performance.now() - t0;

  const sizes: [string, number, number][] = [
    ['1 MP', 1000, 1000],
    ['12 MP', 4000, 3000],
  ];
  const payloads: [string, number][] = [
    ['1 KB', 1024],
    ['100 KB', 100 * 1024],
    ['1 MB', 1024 * 1024],
  ];
  const rows: string[] = [];
  for (const [label, w, h] of sizes) {
    const img = cover(w, h);
    for (const [plabel, n] of payloads) {
      const cap = capacity(w, h);
      if (n + 64 > cap) {
        rows.push(
          `| ${label} | ${plabel} | — | — | — | exceeds capacity (${(cap / 1024).toFixed(0)} KiB) |`,
        );
        continue;
      }
      const payload = {
        kind: 'file' as const,
        name: 'b.bin',
        mime: 'application/octet-stream',
        bytes: incompressible(n),
      };
      // Each embed/extract runs scrypt once; its time (first → last 'kdf' progress) is
      // subtracted from the wall time.
      let k0 = 0;
      let k1 = 0;
      const kdfSpan = (f: number, stage: string): void => {
        if (stage !== 'kdf') return;
        const t = performance.now();
        if (k0 === 0) k0 = t;
        if (f >= 1) k1 = t;
      };
      const e0 = performance.now();
      const res = await embed(img, {
        password: 'benchmark password',
        payload,
        compress: 'never',
        onProgress: kdfSpan,
      });
      const embedMs = performance.now() - e0 - (k1 - k0);
      k0 = 0;
      k1 = 0;
      const x0 = performance.now();
      const back = await extract(res.image, 'benchmark password', { onProgress: kdfSpan });
      const extractMs = performance.now() - x0 - (k1 - k0);
      if (back.kind !== 'file' || back.bytes.length !== n) throw new Error('roundtrip failed');
      const total = embedMs + extractMs;
      rows.push(
        `| ${label} | ${plabel} | ${embedMs.toFixed(0)} | ${extractMs.toFixed(0)} | ${total.toFixed(0)} | fill ${(res.fill * 100).toFixed(2)} %, PSNR ${res.psnr.toFixed(1)} dB |`,
      );
    }
  }
  console.log(`Node ${process.version}, ${process.platform}/${process.arch}`);
  console.log(
    `KDF (scrypt N=2^17, r=8, p=1, @noble/hashes): ${kdfMs.toFixed(0)} ms per password\n`,
  );
  console.log(
    '| Image | Payload | Embed ms (excl. KDF) | Extract ms (excl. KDF) | Total ms | Notes |',
  );
  console.log('|---|---|---:|---:|---:|---|');
  for (const r of rows) console.log(r);
}

main().catch((e: unknown) => {
  console.error(e);
  process.exitCode = 1;
});
