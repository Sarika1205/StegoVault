/** Capacity and cheap live estimates (no crypto). */
import { HEADER_CT_BYTES, laneCapacity, SALT_BITS, TAG_BYTES, validateDimensions } from './layout.js';
import { encodePayload, type CompressMode, type Payload } from './payload.js';

/** Max payload bytes per message (FORMAT.md §7). Deniable: the smaller lane (2). */
export function capacity(width: number, height: number, deniable = false): number {
  validateDimensions(width, height);
  return deniable ? laneCapacity(width, height, 2) : laneCapacity(width, height, 0);
}

/** Exact encoded payload size (container bytes) for this payload. */
export async function payloadSize(payload: Payload, compress: CompressMode = 'auto'): Promise<number> {
  return encodePayload(payload, compress).length;
}

/** Bits written for one message of `payloadBytes`, including the salt. */
export function streamBits(payloadBytes: number): number {
  return SALT_BITS + 8 * (HEADER_CT_BYTES + payloadBytes + TAG_BYTES);
}

/**
 * Expected PSNR (dB) over RGB samples: each written bit needs a ±1 change with probability
 * 1/2, so MSE ≈ (bits / 2) / (3·W·H).
 */
export function estimatePsnr(width: number, height: number, payloadBytes: number): number {
  const samples = 3 * width * height;
  if (samples <= 0 || payloadBytes < 0) return Infinity;
  const mse = streamBits(payloadBytes) / 2 / samples;
  return 10 * Math.log10((255 * 255) / mse);
}

/** Fill fraction for a single message of `payloadBytes` (bitsWritten / 3·W·H). */
export function estimateFill(width: number, height: number, payloadBytes: number): number {
  return streamBits(payloadBytes) / (3 * width * height);
}

export type RiskLevel = 'low' | 'moderate' | 'high';

export function riskLevel(fill: number): { level: RiskLevel; advice: string } {
  const pct = Number.isFinite(fill) ? fill * 100 : 100;
  if (pct < 5) {
    return {
      level: 'low',
      advice: 'Low fill. Statistical tests are unlikely to notice changes this small.',
    };
  }
  if (pct < 20) {
    return {
      level: 'moderate',
      advice:
        'Moderate fill. Keep fill under 10% for better stealth: shorten the message or use a larger image.',
    };
  }
  return {
    level: 'high',
    advice:
      'High fill. Steganalysis may detect this. Use a larger, more detailed photo or a shorter message; aim for under 10%.',
  };
}
