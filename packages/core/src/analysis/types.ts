/** 8-bit RGBA raster, row-major, 4 bytes per pixel (docs/API.md). */
export interface RgbaImage {
  width: number;
  height: number;
  data: Uint8ClampedArray; // length = 4 * width * height
}

export interface AnalysisReport {
  /** Westfeld–Pfitzmann pairs-of-values test on the pooled R,G,B histogram. */
  chiSquare: { pValue: number; suspicious: boolean };
  /** Fridrich RS analysis, mean estimated embedding rate over R,G,B. */
  rs: { estimatedRate: number; suspicious: boolean };
  /** Entropy of 2x2 LSB patterns, bits per LSB in [0, 1]. */
  lsbEntropy: number;
}
