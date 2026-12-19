# Core API contract

`@stegovault/core` (TypeScript, `packages/core`) and `stegovault` (Python, `python/`)
expose the same operations. Apps (web, extension) talk only to this API, and in the
browser only from a Web Worker.

## TypeScript

```ts
// ---- images ----
export interface RgbaImage { width: number; height: number; data: Uint8ClampedArray } // length = 4*w*h

export function decodePng(bytes: Uint8Array): RgbaImage;          // exact, no colour management
export function encodePng(img: RgbaImage): Uint8Array;            // strips ancillary chunks; RGB if opaque
export function validateDimensions(w: number, h: number): void;   // throws StegoError('IMAGE_TOO_LARGE' | 'IMAGE_TOO_SMALL')

// ---- payloads ----
export type Payload =
  | { kind: 'text'; text: string }
  | { kind: 'file'; name: string; mime: string; bytes: Uint8Array };

// ---- stealth format v2 (docs/FORMAT.md) ----
export interface EmbedOptions {
  password: string;
  payload: Payload;
  decoy?: { password: string; payload: Payload }; // deniable mode: lanes 1 + 2
  compress?: 'auto' | 'never';                    // default 'auto'
  unsafeFixedSaltForTests?: Uint8Array;           // 16 bytes; vectors only. Never wire to UI/worker messages
  unsafeChaffMasterForTests?: Uint8Array;         // 32 bytes; vectors only (single-message chaff key)
  unsafeChaffPayloadForTests?: Uint8Array;        // vectors only
  laneForReal?: 1 | 2;                            // TESTS ONLY; default random
  onProgress?: (fraction: number, stage: 'kdf' | 'encrypt' | 'embed') => void;
}
export interface EmbedResult {
  image: RgbaImage;          // new buffer; cover untouched
  changedSlots: number;      // values actually modified
  bitsWritten: number;
  psnr: number;              // measured, dB (Infinity if identical)
  fill: number;              // bitsWritten / N_lane
}
export function embed(cover: RgbaImage, opts: EmbedOptions): Promise<EmbedResult>;
export function extract(img: RgbaImage, password: string,
  opts?: { onProgress?: (f: number, stage: 'kdf' | 'extract') => void }): Promise<Payload>;
  // throws StegoError('NO_MESSAGE') for wrong password / no message / tampering — never more detail

export function capacity(width: number, height: number): number; // max payload bytes per message (= capacity of lane 2)
export function payloadSize(payload: Payload, compress?: 'auto' | 'never'): Promise<number>; // encoded payload bytes

// ---- live estimates (cheap, synchronous, no crypto) ----
export function estimatePsnr(width: number, height: number, payloadBytes: number): number;
export function riskLevel(fill: number): { level: 'low' | 'moderate' | 'high'; advice: string };

// ---- steganalysis (packages/core/src/analysis) ----
export interface AnalysisReport {
  chiSquare: { pValue: number; suspicious: boolean };       // Westfeld–Pfitzmann pairs-of-values
  rs: { estimatedRate: number; suspicious: boolean };       // Fridrich RS, per-channel mean
  lsbEntropy: number;                                       // bits
}
export function analyze(img: RgbaImage): AnalysisReport;
export function diffHeatmap(a: RgbaImage, b: RgbaImage, amplify?: number): RgbaImage;

// ---- robust watermark (packages/core/src/watermark), M4 ----
export function watermarkEmbed(img: RgbaImage, key: string, id: Uint8Array /* ≤ 8 bytes */,
  opts?: { strength?: number }): Promise<{ image: RgbaImage; psnr: number }>;
export function watermarkDetect(img: RgbaImage, key: string):
  Promise<{ found: boolean; id?: Uint8Array; confidence: number }>;

// ---- password policy ----
export function passwordStrength(pw: string): { score: 0 | 1 | 2 | 3 | 4; blocked: boolean; feedback: string };

export class StegoError extends Error { code: StegoErrorCode }
export type StegoErrorCode =
  | 'NO_MESSAGE' | 'TOO_LARGE' | 'IMAGE_TOO_LARGE' | 'IMAGE_TOO_SMALL'
  | 'BAD_INPUT' | 'WEAK_PASSWORD' | 'SAME_PASSWORD' | 'UNSUPPORTED_FORMAT';
```

## Python

```python
from stegovault import embed, extract, capacity, Payload, StegoError
from stegovault.image import load_rgba, save_png   # numpy uint8 (H, W, 4)

res = embed(cover_rgba, password, payload, decoy=None, compress="auto")  # test-only: unsafe_fixed_salt_for_tests=...
payload = extract(stego_rgba, password)            # raises StegoError("NO_MESSAGE")
```

CLI: `stegovault hide|reveal|capacity|analyze|watermark ...` (see `stegovault --help`).
