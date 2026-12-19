/// <reference lib="webworker" />
/**
 * All image decoding and all crypto run here, off the UI thread.
 * The worker keeps the decoded cover image; pages only send bytes, text and passwords.
 */
import { engine, errorCode, type Payload, type RgbaImage } from '../engine';
import { isPng, sniffImage } from '../shared/image-sniff';
import type { Estimate, LoadedInfo, Request, WorkerErrorCode, WorkerMessage } from './protocol';

declare const self: DedicatedWorkerGlobalScope;

let image: RgbaImage | null = null;

async function decodeWithBrowser(bytes: Uint8Array): Promise<RgbaImage> {
  // Raw sample values: no colour management, no premultiplication (docs/FORMAT.md §3).
  const bitmap = await createImageBitmap(new Blob([bytes as BlobPart]), {
    colorSpaceConversion: 'none',
    premultiplyAlpha: 'none',
  });
  try {
    engine.validateDimensions(bitmap.width, bitmap.height);
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) throw new Error('no 2d context');
    ctx.drawImage(bitmap, 0, 0);
    const id = ctx.getImageData(0, 0, bitmap.width, bitmap.height);
    return { width: id.width, height: id.height, data: id.data };
  } finally {
    bitmap.close();
  }
}

async function load(bytes: Uint8Array): Promise<LoadedInfo> {
  image = null;
  const s = sniffImage(bytes);
  if (!s) throw Object.assign(new Error('unsupported'), { code: 'UNSUPPORTED_FORMAT' });
  engine.validateDimensions(s.width, s.height); // before any pixel allocation
  let img: RgbaImage | null = null;
  if (isPng(bytes)) {
    try {
      img = engine.decodePng(bytes);
    } catch (e) {
      if (errorCode(e) !== 'UNSUPPORTED_FORMAT') throw e;
    }
  }
  img ??= await decodeWithBrowser(bytes).catch((e: unknown) => {
    if (errorCode(e) !== 'INTERNAL') throw e;
    throw Object.assign(new Error('decode failed'), { code: 'UNSUPPORTED_FORMAT' });
  });
  engine.validateDimensions(img.width, img.height);
  image = img;
  return { width: img.width, height: img.height, format: s.format, lossy: s.lossy };
}

function requireImage(): RgbaImage {
  if (!image) throw Object.assign(new Error('no image'), { code: 'NO_IMAGE' });
  return image;
}

async function estimate(payload: Payload, decoy?: Payload): Promise<Estimate> {
  const img = requireImage();
  // Both lanes are padded to the larger message, so that one drives the estimate.
  const payloadBytes = Math.max(
    await engine.payloadSize(payload),
    decoy ? await engine.payloadSize(decoy) : 0,
  );
  const cap = engine.capacity(img.width, img.height);
  const fill = Math.min(1, engine.estimateFill(img.width, img.height, Math.min(payloadBytes, cap)));
  return {
    payloadBytes,
    capacity: cap,
    fill,
    psnr: engine.estimatePsnr(img.width, img.height, payloadBytes),
    risk: engine.riskLevel(fill),
  };
}

async function handle(
  req: Request,
  progress: (f: number, stage: string) => void,
): Promise<unknown> {
  switch (req.op) {
    case 'load':
      return load(req.bytes);
    case 'estimate':
      return estimate(req.payload, req.decoy);
    case 'strength':
      return engine.passwordStrength(req.password);
    case 'hide': {
      // The core leaves password policy to callers; enforce it here, not only in the page.
      const blocked = (pw: string): boolean => engine.passwordStrength(pw).blocked;
      if (blocked(req.password) || (req.decoy && blocked(req.decoy.password)))
        throw Object.assign(new Error('weak'), { code: 'WEAK_PASSWORD' });
      // Only these fields cross into the core: never any unsafe* test option.
      const res = await engine.embed(requireImage(), {
        password: req.password,
        payload: req.payload,
        ...(req.decoy
          ? { decoy: { password: req.decoy.password, payload: req.decoy.payload } }
          : {}),
        onProgress: progress,
      });
      const png = engine.encodePng(res.image);
      return { png, psnr: res.psnr, fill: res.fill, changedSlots: res.changedSlots };
    }
    case 'reveal': {
      const p = await engine.extract(requireImage(), req.password, { onProgress: progress });
      // Sender-chosen name and type are untrusted: sanitize the name, offer only raw bytes.
      return p.kind === 'file'
        ? {
            ...p,
            name: engine.safeFileName(p.name, 'hidden-file'),
            mime: 'application/octet-stream',
          }
        : p;
    }
  }
}

function codeOf(e: unknown): WorkerErrorCode {
  const c = errorCode(e);
  if (c !== 'INTERNAL') return c;
  const raw = (e as { code?: unknown } | null)?.code;
  return raw === 'NO_IMAGE' ? 'NO_IMAGE' : 'INTERNAL';
}

self.onmessage = (ev: MessageEvent<{ id: number; req: Request }>) => {
  const { id, req } = ev.data;
  const post = (m: WorkerMessage, transfer: Transferable[] = []): void =>
    self.postMessage(m, transfer);
  handle(req, (fraction, stage) => post({ id, kind: 'progress', fraction, stage }))
    .then((value) => {
      const transfer =
        req.op === 'hide' ? [(value as { png: Uint8Array }).png.buffer as ArrayBuffer] : [];
      post({ id, kind: 'result', value }, transfer);
    })
    .catch((e: unknown) => {
      const code = codeOf(e);
      if (code === 'INTERNAL') console.error(e);
      post({ id, kind: 'error', code });
    });
};
