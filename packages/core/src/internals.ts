/** Internal building blocks re-exported for interop vectors and diagnostics. */
export { KeystreamPrng, keystreamBits, keystreamBlocks, importAesCtrKey, bitAt } from './prng.js';
export { PartialFisherYates } from './pfy.js';
export {
  deriveMaster,
  deriveLaneKeys,
  hkdfKey,
  laneInfo,
  passwordBytes,
  wipe,
  SCRYPT_N,
  SCRYPT_R,
  SCRYPT_P,
} from './kdf.js';
export type { LaneKeys } from './kdf.js';
export {
  laneSlots,
  laneCapacity,
  laneToGlobal,
  slotOffset,
  publicPermKey,
  publicPmKey,
  publicSlots,
  SlotOrder,
  MIN_SIDE,
  MAX_PIXELS,
  SALT_BITS,
  LANES,
} from './layout.js';
export type { Lane } from './layout.js';
export {
  encodePayload,
  decodePayload,
  inflateCapped,
  paddedLength,
  padPayload,
} from './payload.js';
export {
  embedRaw,
  extractRaw,
  readSalt,
  buildHeader,
  parseHeader,
  measurePsnr,
  samePassword,
} from './stealth.js';
export type { RawMessage, RawExtractResult } from './stealth.js';
export {
  headerAad,
  bodyAad,
  gcmSeal,
  gcmOpen,
  importGcmKey,
  NONCE_HEADER,
  NONCE_BODY,
} from './aead.js';
export { readPngHeader, hasPngSignature } from './png.js';
export { streamBits } from './capacity.js';
