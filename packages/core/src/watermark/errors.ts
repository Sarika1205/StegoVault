/** Error codes are a subset of the core StegoErrorCode (docs/API.md). */
export type WatermarkErrorCode = 'BAD_INPUT' | 'IMAGE_TOO_SMALL' | 'IMAGE_TOO_LARGE';

export class WatermarkError extends Error {
  readonly code: WatermarkErrorCode;
  constructor(code: WatermarkErrorCode, message?: string) {
    super(message ? `${code}: ${message}` : code);
    this.name = 'WatermarkError';
    this.code = code;
  }
}
