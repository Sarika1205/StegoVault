/**
 * Worker-side request handler, kept separate from worker.ts so it can be unit
 * tested in Node with any CoreApi implementation.
 */
import type {
  CoreApi,
  EngineErrorCode,
  Estimate,
  FromWorker,
  HideOutput,
  ImageInfo,
  MarkOutput,
  Payload,
  ProgressStage,
  Request,
  ResponseMap,
  RgbaImage,
  ToWorker,
} from './types';

/** Hard limits applied before any pixel buffer is allocated (decompression-bomb guard). */
export const MAX_FILE_BYTES = 80 * 1024 * 1024;
export const MAX_PIXELS = 50_000_000;
/** Payload files bigger than this are refused before they reach the core. */
export const MAX_PAYLOAD_FILE_BYTES = 64 * 1024 * 1024;

class EngineError extends Error {
  constructor(
    public code: EngineErrorCode,
    message = code,
  ) {
    super(message);
  }
}

const ABORT = () => new EngineError('ABORTED');

export function sniffFormat(b: Uint8Array): { format: string; lossy: boolean } {
  const at = (i: number, s: string) => [...s].every((ch, k) => b[i + k] === ch.charCodeAt(0));
  if (b[0] === 0x89 && at(1, 'PNG')) return { format: 'png', lossy: false };
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return { format: 'jpeg', lossy: true };
  if (at(0, 'RIFF') && at(8, 'WEBP')) return { format: 'webp', lossy: !at(12, 'VP8L') };
  if (at(0, 'GIF8')) return { format: 'gif', lossy: false };
  if (at(0, 'BM')) return { format: 'bmp', lossy: false };
  return { format: 'other', lossy: true };
}

/** Read width/height from a PNG IHDR without decoding. */
export function pngDims(b: Uint8Array): { w: number; h: number } | null {
  if (b.length < 24) return null;
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  return { w: v.getUint32(16), h: v.getUint32(20) };
}

async function browserDecode(bytes: Uint8Array, mime: string): Promise<RgbaImage> {
  if (typeof createImageBitmap === 'undefined' || typeof OffscreenCanvas === 'undefined') {
    throw new EngineError('DECODE_FAILED');
  }
  let bmp: ImageBitmap;
  try {
    bmp = await createImageBitmap(
      new Blob([bytes as BlobPart], { type: mime || 'application/octet-stream' }),
      {
        colorSpaceConversion: 'none',
        premultiplyAlpha: 'none',
      },
    );
  } catch {
    throw new EngineError('DECODE_FAILED');
  }
  const { width, height } = bmp;
  if (width * height > MAX_PIXELS) {
    bmp.close();
    throw new EngineError('IMAGE_TOO_LARGE');
  }
  const canvas = new OffscreenCanvas(width, height);
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) throw new EngineError('DECODE_FAILED');
  ctx.drawImage(bmp, 0, 0);
  bmp.close();
  const id = ctx.getImageData(0, 0, width, height);
  return { width, height, data: id.data };
}

/**
 * Changed-pixel map in the app's palette: unchanged pixels are a faint dark
 * ghost of the cover, changed ones glow signal green (#3DFF8B), brighter the
 * larger the change after amplification.
 */
export function signalHeatmap(a: RgbaImage, b: RgbaImage, amplify = 255): RgbaImage {
  const out = new Uint8ClampedArray(a.data.length);
  for (let i = 0; i < a.data.length; i += 4) {
    let d = 0;
    for (let c = 0; c < 3; c++)
      d = Math.max(d, Math.abs((a.data[i + c] ?? 0) - (b.data[i + c] ?? 0)));
    if (d === 0) {
      const lum =
        ((a.data[i] ?? 0) * 0.299 + (a.data[i + 1] ?? 0) * 0.587 + (a.data[i + 2] ?? 0) * 0.114) /
        255;
      out[i] = 7 + lum * 30;
      out[i + 1] = 9 + lum * 38;
      out[i + 2] = 10 + lum * 33;
    } else {
      const t = 0.55 + 0.45 * Math.min(1, (d * amplify) / 255);
      out[i] = 0x3d * t;
      out[i + 1] = 0xff * t;
      out[i + 2] = 0x8b * t;
    }
    out[i + 3] = 255;
  }
  return { width: a.width, height: a.height, data: out };
}

async function toBitmap(img: RgbaImage): Promise<ImageBitmap | null> {
  if (typeof createImageBitmap === 'undefined' || typeof ImageData === 'undefined') return null;
  const data = new ImageData(img.data as Uint8ClampedArray<ArrayBuffer>, img.width, img.height);
  return createImageBitmap(data, { premultiplyAlpha: 'none', colorSpaceConversion: 'none' });
}

const toArrayBuffer = (u: Uint8Array): ArrayBuffer =>
  (u.buffer.byteLength === u.byteLength ? u.buffer : u.slice().buffer) as ArrayBuffer;

/** Lossy re-encode in the worker (OffscreenCanvas). Alpha is flattened by the encoder. */
async function encodeJpeg(img: RgbaImage, quality: number): Promise<ArrayBuffer> {
  if (typeof OffscreenCanvas === 'undefined' || typeof ImageData === 'undefined') {
    throw new EngineError('INTERNAL');
  }
  const canvas = new OffscreenCanvas(img.width, img.height);
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new EngineError('INTERNAL');
  ctx.putImageData(
    new ImageData(img.data as Uint8ClampedArray<ArrayBuffer>, img.width, img.height),
    0,
    0,
  );
  const blob = await canvas.convertToBlob({ type: 'image/jpeg', quality });
  return blob.arrayBuffer();
}

function codeOf(err: unknown): EngineErrorCode {
  if (err instanceof EngineError) return err.code;
  const c = (err as { code?: unknown } | null)?.code;
  const known: EngineErrorCode[] = [
    'NO_MESSAGE',
    'TOO_LARGE',
    'IMAGE_TOO_LARGE',
    'IMAGE_TOO_SMALL',
    'BAD_INPUT',
    'WEAK_PASSWORD',
    'SAME_PASSWORD',
    'UNSUPPORTED_FORMAT',
    'ABORTED',
    'DECODE_FAILED',
  ];
  return typeof c === 'string' && (known as string[]).includes(c)
    ? (c as EngineErrorCode)
    : 'INTERNAL';
}

export function createHandler(
  core: CoreApi,
  post: (msg: FromWorker, transfer?: Transferable[]) => void,
) {
  const images = new Map<string, RgbaImage>();
  const cancelled = new Set<number>();
  let seq = 0;
  const newId = () => `img${++seq}`;

  const getImage = (id: string): RgbaImage => {
    const img = images.get(id);
    if (!img) throw new EngineError('BAD_INPUT');
    return img;
  };

  /** Progress reporter that also implements cooperative cancellation. */
  const progressFor = (id: number) => {
    let last = -1;
    let lastStage = '';
    return (fraction: number, stage: ProgressStage) => {
      if (cancelled.has(id)) throw ABORT();
      if (stage === lastStage && fraction - last < 0.02 && fraction < 1) return;
      last = fraction;
      lastStage = stage;
      post({ kind: 'progress', id, fraction, stage });
    };
  };

  const ops: {
    [O in Request['op']]: (
      req: Extract<Request, { op: O }>,
      id: number,
    ) => Promise<[ResponseMap[O], Transferable[]]>;
  } = {
    async load(req) {
      if (req.bytes.byteLength > MAX_FILE_BYTES) throw new EngineError('IMAGE_TOO_LARGE');
      const bytes = new Uint8Array(req.bytes);
      const { format, lossy } = sniffFormat(bytes);
      let img: RgbaImage | null = null;
      if (format === 'png') {
        const d = pngDims(bytes);
        if (!d) throw new EngineError('DECODE_FAILED');
        core.validateDimensions(d.w, d.h);
        try {
          img = core.decodePng(bytes);
        } catch (e) {
          if (codeOf(e) !== 'UNSUPPORTED_FORMAT') throw e;
        }
      }
      img ??= await browserDecode(bytes, req.mime);
      core.validateDimensions(img.width, img.height);
      const id = newId();
      images.set(id, img);
      const preview = await toBitmap(img);
      const info: ImageInfo = {
        id,
        width: img.width,
        height: img.height,
        format,
        lossy,
        capacity: core.capacity(img.width, img.height, false),
        capacityDeniable: core.capacity(img.width, img.height, true),
        preview,
      };
      return [info, preview ? [preview] : []];
    },

    async estimate({ input }) {
      const img = getImage(input.imageId);
      const deniable = input.decoy !== null;
      const cap = core.capacity(img.width, img.height, deniable);
      const payloadBytes = input.payload ? await core.payloadSize(input.payload) : 0;
      const decoyBytes = input.decoy ? await core.payloadSize(input.decoy) : 0;
      const laneSlots = deniable
        ? 3 * Math.floor((img.width * img.height) / 2)
        : 3 * img.width * img.height;
      const biggest = Math.max(payloadBytes, decoyBytes);
      const fill = ((biggest + 48) * 8) / laneSlots;
      const totalBytes = payloadBytes + (deniable ? decoyBytes + 48 : 0);
      const est: Estimate = {
        payloadBytes,
        decoyBytes,
        capacity: cap,
        fill,
        fits: payloadBytes <= cap && decoyBytes <= cap,
        psnr: core.estimatePsnr(img.width, img.height, totalBytes),
        risk: core.riskLevel(fill).level,
      };
      return [est, []];
    },

    async strength({ password }) {
      return [core.passwordStrength(password), []];
    },

    async hide({ input }, id) {
      const cover = getImage(input.imageId);
      const onProgress = progressFor(id);
      const res = await core.embed(cover, {
        password: input.password,
        payload: input.payload,
        ...(input.decoy ? { decoy: input.decoy } : {}),
        onProgress,
      });
      if (cancelled.has(id)) throw ABORT();
      const png = core.encodePng(res.image);
      const stegoId = newId();
      images.set(stegoId, res.image);
      const preview = await toBitmap(res.image);
      const buf = png.buffer.byteLength === png.byteLength ? png.buffer : png.slice().buffer;
      const out: HideOutput = {
        stegoId,
        png: buf as ArrayBuffer,
        preview,
        psnr: res.psnr,
        changedSlots: res.changedSlots,
        bitsWritten: res.bitsWritten,
        fill: res.fill,
        width: res.image.width,
        height: res.image.height,
      };
      return [out, preview ? [out.png, preview] : [out.png]];
    },

    async reveal({ imageId, password }, id) {
      const img = getImage(imageId);
      let payload: Payload;
      try {
        payload = await core.extract(img, password, { onProgress: progressFor(id) });
      } catch (e) {
        if (codeOf(e) === 'ABORTED') throw e;
        // One generic failure, never more detail (FORMAT §8).
        throw new EngineError('NO_MESSAGE');
      }
      return [payload, payload.kind === 'file' ? [payload.bytes.buffer as ArrayBuffer] : []];
    },

    async analyze({ imageId }) {
      return [core.analyze(getImage(imageId)), []];
    },

    async heatmap({ aId, bId, amplify }) {
      const a = getImage(aId);
      const b = getImage(bId);
      let changed = 0;
      for (let i = 0; i < a.data.length; i += 4) {
        if (
          a.data[i] !== b.data[i] ||
          a.data[i + 1] !== b.data[i + 1] ||
          a.data[i + 2] !== b.data[i + 2]
        )
          changed++;
      }
      if (a.width !== b.width || a.height !== b.height) core.diffHeatmap(a, b, amplify); // throws BAD_INPUT
      const map = signalHeatmap(a, b, amplify);
      const preview = await toBitmap(map);
      return [{ preview, changed }, preview ? [preview] : []];
    },

    async markEmbed({ input }, id) {
      const cover = getImage(input.imageId);
      const res = await core.watermarkEmbed(cover, input.key, input.id, {
        strength: input.strength,
      });
      if (cancelled.has(id)) throw ABORT();
      const png = toArrayBuffer(core.encodePng(res.image));
      const markedId = newId();
      images.set(markedId, res.image);
      const preview = await toBitmap(res.image);
      const out: MarkOutput = {
        markedId,
        png,
        preview,
        psnr: res.psnr,
        verified: res.verified,
        width: res.image.width,
        height: res.image.height,
      };
      return [out, preview ? [png, preview] : [png]];
    },

    async markDetect({ imageId, key }) {
      const r = await core.watermarkDetect(getImage(imageId), key);
      return [
        { found: r.found, confidence: r.confidence, rho: r.rho, ...(r.id ? { id: r.id } : {}) },
        [],
      ];
    },

    async jpeg({ imageId, quality }) {
      const buf = await encodeJpeg(getImage(imageId), quality);
      return [buf, [buf]];
    },

    async release({ imageId }) {
      images.delete(imageId);
      return [null, []];
    },
  };

  async function run(msg: ToWorker): Promise<void> {
    if (msg.kind === 'cancel') {
      cancelled.add(msg.id);
      return;
    }
    const { id, req } = msg;
    try {
      const op = ops[req.op] as (r: Request, id: number) => Promise<[unknown, Transferable[]]>;
      const [value, transfer] = await op(req, id);
      if (cancelled.has(id)) throw ABORT();
      post({ kind: 'result', id, value }, transfer);
    } catch (err) {
      const code = codeOf(err);
      // Never echo internal messages: they could contain user data.
      post({ kind: 'error', id, code, message: code });
    } finally {
      cancelled.delete(id);
    }
  }

  return { run, images };
}

export function handle(core: CoreApi, post: (msg: FromWorker, transfer?: Transferable[]) => void) {
  return createHandler(core, post).run;
}
