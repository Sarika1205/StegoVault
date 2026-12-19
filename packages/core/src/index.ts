/**
 * @stegovault/core — public API (docs/API.md). Format: docs/FORMAT.md (v2).
 */
export type { RgbaImage } from './image.js';
export { decodePng, encodePng } from './png.js';
export { validateDimensions } from './layout.js';

export type { Payload, CompressMode } from './payload.js';

export { embed, extract } from './stealth.js';
export type {
  EmbedOptions,
  EmbedResult,
  ExtractOptions,
  EmbedStage,
  ExtractStage,
} from './stealth.js';

export {
  capacity,
  payloadSize,
  paddedPayloadSize,
  estimatePsnr,
  estimateFill,
  riskLevel,
} from './capacity.js';
export type { RiskLevel } from './capacity.js';

export { safeFileName } from './filename.js';
export { passwordStrength } from './password.js';
export type { PasswordStrength } from './password.js';

export { StegoError, isStegoError } from './errors.js';
export type { StegoErrorCode } from './errors.js';

// Low-level building blocks for interop vectors, diagnostics and tests. Not needed by apps.
export * as internals from './internals.js';

// ---- steganalysis and robust watermark ----
export { analyze, diffHeatmap, DEFAULT_ACCENT } from './analysis/index.js';
export type { AnalysisReport, ChiSquareResult, RsResult } from './analysis/index.js';
export {
  watermarkEmbed,
  watermarkDetect,
  WatermarkError,
  DEFAULT_STRENGTH,
} from './watermark/index.js';
export type {
  WatermarkDetection,
  WatermarkEmbedResult,
  WatermarkErrorCode,
} from './watermark/index.js';
