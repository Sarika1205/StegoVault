/**
 * Types shared between the UI, the engine worker and @stegovault/core.
 *
 * The first block is copied verbatim from docs/API.md (the cross-package contract).
 * Keep it in sync by hand; when the real core lands these can be re-exported from it.
 * The second block is the web app's own worker protocol.
 */

// ---------------------------------------------------------------------------
// From docs/API.md
// ---------------------------------------------------------------------------

export interface RgbaImage {
  width: number;
  height: number;
  data: Uint8ClampedArray; // length = 4*w*h
}

export type Payload =
  { kind: 'text'; text: string } | { kind: 'file'; name: string; mime: string; bytes: Uint8Array };

export type EmbedStage = 'kdf' | 'encrypt' | 'embed';
export type ExtractStage = 'kdf' | 'extract';

export interface EmbedOptions {
  password: string;
  payload: Payload;
  decoy?: { password: string; payload: Payload };
  compress?: 'auto' | 'never';
  salt?: Uint8Array;
  laneForReal?: 1 | 2;
  onProgress?: (fraction: number, stage: EmbedStage) => void;
}

export interface EmbedResult {
  image: RgbaImage;
  changedSlots: number;
  bitsWritten: number;
  psnr: number;
  fill: number;
}

export interface AnalysisReport {
  chiSquare: { pValue: number; suspicious: boolean };
  rs: { estimatedRate: number; suspicious: boolean };
  lsbEntropy: number;
}

export type RiskLevel = 'low' | 'moderate' | 'high';

export interface PasswordStrength {
  score: 0 | 1 | 2 | 3 | 4;
  blocked: boolean;
  feedback: string;
}

export type StegoErrorCode =
  | 'NO_MESSAGE'
  | 'TOO_LARGE'
  | 'IMAGE_TOO_LARGE'
  | 'IMAGE_TOO_SMALL'
  | 'BAD_INPUT'
  | 'WEAK_PASSWORD'
  | 'SAME_PASSWORD'
  | 'UNSUPPORTED_FORMAT';

/** The subset of @stegovault/core that the worker uses. The stub and the real core both satisfy it. */
export interface CoreApi {
  decodePng(bytes: Uint8Array): RgbaImage;
  encodePng(img: RgbaImage): Uint8Array;
  validateDimensions(w: number, h: number): void;
  embed(cover: RgbaImage, opts: EmbedOptions): Promise<EmbedResult>;
  extract(
    img: RgbaImage,
    password: string,
    opts?: { onProgress?: (f: number, stage: ExtractStage) => void },
  ): Promise<Payload>;
  capacity(width: number, height: number, deniable?: boolean): number;
  payloadSize(payload: Payload, compress?: 'auto' | 'never'): Promise<number>;
  estimatePsnr(width: number, height: number, payloadBytes: number): number;
  riskLevel(fill: number): { level: RiskLevel; advice: string };
  analyze(img: RgbaImage): AnalysisReport;
  diffHeatmap(a: RgbaImage, b: RgbaImage, amplify?: number): RgbaImage;
  passwordStrength(pw: string): PasswordStrength;
  watermarkEmbed(
    img: RgbaImage,
    key: string,
    id: Uint8Array,
    opts?: { strength?: number },
  ): Promise<{ image: RgbaImage; psnr: number; verified: boolean }>;
  watermarkDetect(img: RgbaImage, key: string): Promise<WatermarkDetection>;
}

/** Robust watermark detection (docs/WATERMARK.md §7). */
export interface WatermarkDetection {
  found: boolean;
  id?: Uint8Array;
  confidence: number;
  rho: number;
}

/** Same value as core's DEFAULT_STRENGTH (checked by a unit test); kept here so the UI bundle doesn't import core. */
export const MARK_DEFAULT_STRENGTH = 1;
export const MARK_MAX_ID_BYTES = 8;

// ---------------------------------------------------------------------------
// Web app worker protocol
// ---------------------------------------------------------------------------

/** Error codes the worker may report. Superset of StegoErrorCode. */
export type EngineErrorCode = StegoErrorCode | 'ABORTED' | 'DECODE_FAILED' | 'INTERNAL';

export interface ImageInfo {
  id: string;
  width: number;
  height: number;
  /** Detected container: png, jpeg, webp, bmp, gif or other. */
  format: string;
  /** Lossy formats cannot carry a stealth message reliably after re-saving. */
  lossy: boolean;
  /** Max payload bytes, normal and deniable (per message). */
  capacity: number;
  capacityDeniable: number;
  preview: ImageBitmap | null;
}

export interface EstimateInput {
  imageId: string;
  payload: Payload | null;
  decoy: Payload | null;
}

export interface Estimate {
  payloadBytes: number;
  decoyBytes: number;
  capacity: number;
  /** Fraction of the lane's capacity used by the larger message, 0..1+ (can exceed 1). */
  fill: number;
  fits: boolean;
  psnr: number;
  risk: RiskLevel;
}

export interface HideInput {
  imageId: string;
  password: string;
  payload: Payload;
  decoy?: { password: string; payload: Payload };
}

export interface HideOutput {
  stegoId: string;
  png: ArrayBuffer;
  preview: ImageBitmap | null;
  psnr: number;
  changedSlots: number;
  bitsWritten: number;
  fill: number;
  width: number;
  height: number;
}

export interface MarkInput {
  imageId: string;
  key: string;
  id: Uint8Array;
  strength: number;
}

export interface MarkOutput {
  markedId: string;
  png: ArrayBuffer;
  preview: ImageBitmap | null;
  psnr: number;
  verified: boolean;
  width: number;
  height: number;
}

export type ProgressStage = EmbedStage | ExtractStage | 'decode';

export type Request =
  | { op: 'load'; bytes: ArrayBuffer; mime: string }
  | { op: 'estimate'; input: EstimateInput }
  | { op: 'strength'; password: string }
  | { op: 'hide'; input: HideInput }
  | { op: 'reveal'; imageId: string; password: string }
  | { op: 'analyze'; imageId: string }
  | { op: 'heatmap'; aId: string; bId: string; amplify: number }
  | { op: 'markEmbed'; input: MarkInput }
  | { op: 'markDetect'; imageId: string; key: string }
  | { op: 'jpeg'; imageId: string; quality: number }
  | { op: 'release'; imageId: string };

export interface ResponseMap {
  load: ImageInfo;
  estimate: Estimate;
  strength: PasswordStrength;
  hide: HideOutput;
  reveal: Payload;
  analyze: AnalysisReport;
  heatmap: { preview: ImageBitmap | null; changed: number };
  markEmbed: MarkOutput;
  markDetect: WatermarkDetection;
  jpeg: ArrayBuffer;
  release: null;
}

export type Op = Request['op'];
export type RequestOf<O extends Op> = Extract<Request, { op: O }>;

/** Main thread → worker. */
export type ToWorker = { kind: 'call'; id: number; req: Request } | { kind: 'cancel'; id: number };

/** Worker → main thread. */
export type FromWorker =
  | { kind: 'result'; id: number; value: unknown }
  | { kind: 'error'; id: number; code: EngineErrorCode; message: string }
  | { kind: 'progress'; id: number; fraction: number; stage: ProgressStage }
  | { kind: 'ready'; stub: boolean };
