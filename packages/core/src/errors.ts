/** Error codes shared with the Python package (docs/API.md). */
export type StegoErrorCode =
  | 'NO_MESSAGE'
  | 'TOO_LARGE'
  | 'IMAGE_TOO_LARGE'
  | 'IMAGE_TOO_SMALL'
  | 'BAD_INPUT'
  | 'WEAK_PASSWORD'
  | 'SAME_PASSWORD'
  | 'UNSUPPORTED_FORMAT';

const DEFAULT_MESSAGES: Record<StegoErrorCode, string> = {
  NO_MESSAGE: 'No message for this password.',
  TOO_LARGE: 'The message does not fit in this image.',
  IMAGE_TOO_LARGE: 'The image is too large (limit 50 megapixels).',
  IMAGE_TOO_SMALL: 'The image is too small (minimum 16 x 16 pixels).',
  BAD_INPUT: 'Invalid input.',
  WEAK_PASSWORD: 'The password is too weak.',
  SAME_PASSWORD: 'The real and decoy passwords must be different.',
  UNSUPPORTED_FORMAT: 'Unsupported or corrupt image.',
};

/** The only error type thrown by the public API. Messages never contain secrets. */
export class StegoError extends Error {
  readonly code: StegoErrorCode;

  constructor(code: StegoErrorCode, message?: string) {
    super(message ?? DEFAULT_MESSAGES[code]);
    this.name = 'StegoError';
    this.code = code;
  }
}

export function isStegoError(e: unknown): e is StegoError {
  return e instanceof StegoError;
}
