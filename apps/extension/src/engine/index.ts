/**
 * Engine boundary. The whole extension imports the core only through this file.
 *
 * To switch to the real core, change the next line to:
 *   import * as impl from '@stegovault/core';
 */
import * as impl from './stub-core';
import type { Engine, StegoErrorCode } from './types';

export type * from './types';

export const engine: Engine = impl;

/** True while the fake engine is wired in; the UI shows a warning banner. */
export const IS_STUB: boolean = 'IS_STUB' in impl;

const CODES: readonly StegoErrorCode[] = [
  'NO_MESSAGE',
  'TOO_LARGE',
  'IMAGE_TOO_LARGE',
  'IMAGE_TOO_SMALL',
  'BAD_INPUT',
  'WEAK_PASSWORD',
  'SAME_PASSWORD',
  'UNSUPPORTED_FORMAT',
];

/** Extract a StegoError code from anything thrown (duck-typed so it works across realms). */
export function errorCode(e: unknown): StegoErrorCode | 'INTERNAL' {
  const code = (e as { code?: unknown } | null)?.code;
  return typeof code === 'string' && (CODES as readonly string[]).includes(code)
    ? (code as StegoErrorCode)
    : 'INTERNAL';
}
