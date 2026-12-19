import type { PasswordStrength, Payload, Risk } from '../engine/types';
import type { ImageFormat } from '../shared/image-sniff';

export interface LoadedInfo {
  width: number;
  height: number;
  format: ImageFormat | 'unknown';
  lossy: boolean;
}

export interface Estimate {
  /** Unpadded size of the larger message (real or decoy); each must fit `capacity`. */
  payloadBytes: number;
  capacity: number;
  fill: number;
  psnr: number;
  risk: Risk;
}

export interface HideResult {
  png: Uint8Array;
  psnr: number;
  fill: number;
  changedSlots: number;
}

export type Request =
  | { op: 'load'; bytes: Uint8Array }
  | { op: 'estimate'; payload: Payload; decoy?: Payload }
  | { op: 'strength'; password: string }
  | {
      op: 'hide';
      password: string;
      payload: Payload;
      decoy?: { password: string; payload: Payload };
    }
  | { op: 'reveal'; password: string };

export interface ResponseMap {
  load: LoadedInfo;
  estimate: Estimate;
  strength: PasswordStrength;
  hide: HideResult;
  reveal: Payload;
}

export type WorkerErrorCode =
  | 'NO_MESSAGE'
  | 'TOO_LARGE'
  | 'IMAGE_TOO_LARGE'
  | 'IMAGE_TOO_SMALL'
  | 'BAD_INPUT'
  | 'WEAK_PASSWORD'
  | 'SAME_PASSWORD'
  | 'UNSUPPORTED_FORMAT'
  | 'NO_IMAGE'
  | 'INTERNAL';

export type WorkerMessage =
  | { id: number; kind: 'result'; value: unknown }
  | { id: number; kind: 'error'; code: WorkerErrorCode }
  | { id: number; kind: 'progress'; fraction: number; stage: string };
