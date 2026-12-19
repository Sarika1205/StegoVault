/** Capacity and cheap live estimates (no crypto). */
import {
  HEADER_CT_BYTES,
  laneCapacity,
  SALT_BITS,
  TAG_BYTES,
  validateDimensions,
} from './layout.js';
import { encodePayload, paddedLength, type CompressMode, type Payload } from './payload.js';

/**
 * Max payload bytes per message (FORMAT.md §7): capacity_bytes(2), the smaller lane, since
 * both lanes are always written.
 */
export function capacity(width: number, height: number): number {
  validateDimensions(width, height);
  return laneCapacity(width, height, 2);
}

/**
 * Encoded payload size in bytes *before* padding (this is what must be ≤ capacity).
 * The bytes actually written are `paddedPayloadSize`.
 */
export async function payloadSize(
  payload: Payload,
  compress: CompressMode = 'auto',
): Promise<number> {
  return encodePayload(payload, compress).length;
}

/** Padded payload length per lane (§5.5) for an unpadded size, capped at capacity. */
export function paddedPayloadSize(width: number, height: number, payloadBytes: number): number {
  return paddedLength(payloadBytes, capacity(width, height));
}

/** Bits written for an image: salt + both lanes, each carrying `paddedBytes` of payload. */
export function streamBits(paddedBytes: number): number {
  return SALT_BITS + 2 * 8 * (HEADER_CT_BYTES + paddedBytes + TAG_BYTES);
}

function padForEstimate(width: number, height: number, payloadBytes: number): number {
  const cap = laneCapacity(width, height, 2);
  return paddedLength(Math.min(Math.max(0, payloadBytes), cap), Math.max(cap, 0));
}

/**
 * Expected PSNR (dB) over RGB samples: each written bit needs a ±1 change with probability
 * 1/2, so MSE ≈ (bits / 2) / (3·W·H). `payloadBytes` is the unpadded size; both lanes
 * (real + chaff/decoy) are padded and counted.
 */
export function estimatePsnr(width: number, height: number, payloadBytes: number): number {
  const samples = 3 * width * height;
  if (samples <= 0 || payloadBytes < 0) return Infinity;
  const mse = streamBits(padForEstimate(width, height, payloadBytes)) / 2 / samples;
  return 10 * Math.log10((255 * 255) / mse);
}

/** Expected fill (bitsWritten / 3·W·H) for an unpadded payload of `payloadBytes`. */
export function estimateFill(width: number, height: number, payloadBytes: number): number {
  return streamBits(padForEstimate(width, height, payloadBytes)) / (3 * width * height);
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
