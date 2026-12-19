/**
 * The subset of the @stegovault/core API (docs/API.md) that the extension uses.
 * Both the stub and the real core must satisfy `Engine`.
 */

export interface RgbaImage {
  width: number;
  height: number;
  data: Uint8ClampedArray; // length = 4*w*h
}

export type Payload =
  { kind: 'text'; text: string } | { kind: 'file'; name: string; mime: string; bytes: Uint8Array };

export interface EmbedOptions {
  password: string;
  payload: Payload;
  decoy?: { password: string; payload: Payload };
  compress?: 'auto' | 'never';
  onProgress?: (fraction: number, stage: 'kdf' | 'encrypt' | 'embed') => void;
}

export interface EmbedResult {
  image: RgbaImage;
  changedSlots: number;
  bitsWritten: number;
  psnr: number;
  fill: number;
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

export interface PasswordStrength {
  score: 0 | 1 | 2 | 3 | 4;
  blocked: boolean;
  feedback: string;
}

export interface Risk {
  level: 'low' | 'moderate' | 'high';
  advice: string;
}

/** Everything the extension calls. `typeof import('@stegovault/core')` must be assignable to this. */
export interface Engine {
  decodePng(bytes: Uint8Array): RgbaImage;
  encodePng(img: RgbaImage): Uint8Array;
  validateDimensions(w: number, h: number): void;
  embed(cover: RgbaImage, opts: EmbedOptions): Promise<EmbedResult>;
  extract(
    img: RgbaImage,
    password: string,
    opts?: { onProgress?: (f: number, stage: 'kdf' | 'extract') => void },
  ): Promise<Payload>;
  /** Max unpadded payload bytes per message (the same for single and deniable mode). */
  capacity(width: number, height: number): number;
  /** Encoded payload size *before* padding. */
  payloadSize(payload: Payload, compress?: 'auto' | 'never'): Promise<number>;
  /** Both take the unpadded size; padding and the second lane are accounted for inside. */
  estimatePsnr(width: number, height: number, payloadBytes: number): number;
  estimateFill(width: number, height: number, payloadBytes: number): number;
  /** Reduce an untrusted (sender-chosen) file name to one safe path component. */
  safeFileName(name: string, fallback?: string): string;
  riskLevel(fill: number): Risk;
  passwordStrength(pw: string): PasswordStrength;
}
