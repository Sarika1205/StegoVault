/**
 * Typed promise API over the engine worker. Every UI call goes through here.
 *
 * - request ids, so responses can arrive out of order
 * - transferables for large buffers (no copies on the way out)
 * - progress events per request
 * - cancellation via AbortSignal (cooperative in the worker; the promise
 *   rejects immediately with code ABORTED)
 */
import type {
  EngineErrorCode,
  Estimate,
  EstimateInput,
  FromWorker,
  HideInput,
  HideOutput,
  ImageInfo,
  MarkInput,
  MarkOutput,
  PasswordStrength,
  Payload,
  ProgressStage,
  Request,
  ResponseMap,
  AnalysisReport,
  ToWorker,
  WatermarkDetection,
} from './types';

export class EngineError extends Error {
  constructor(
    public code: EngineErrorCode,
    message: string = code,
  ) {
    super(message);
    this.name = 'EngineError';
  }
}

export type ProgressFn = (fraction: number, stage: ProgressStage) => void;

export interface CallOptions {
  signal?: AbortSignal;
  onProgress?: ProgressFn;
  transfer?: Transferable[];
}

/** Minimal Worker surface, so tests can supply a fake. */
export interface WorkerLike {
  postMessage(msg: ToWorker, transfer?: Transferable[]): void;
  addEventListener(type: 'message', fn: (ev: MessageEvent<FromWorker>) => void): void;
  addEventListener(type: 'error', fn: (ev: Event) => void): void;
  terminate(): void;
}

interface Pending {
  resolve: (v: unknown) => void;
  reject: (e: unknown) => void;
  onProgress?: ProgressFn | undefined;
  cleanup: () => void;
}

export class EngineClient {
  private nextId = 1;
  private pending = new Map<number, Pending>();
  private worker: WorkerLike;
  /** True when the worker is running the stub core (set on the 'ready' message). */
  stub: boolean | null = null;
  readonly ready: Promise<void>;
  private markReady!: () => void;

  constructor(factory: () => WorkerLike) {
    this.ready = new Promise((r) => (this.markReady = r));
    this.worker = factory();
    this.worker.addEventListener('message', (ev: MessageEvent<FromWorker>) =>
      this.onMessage(ev.data),
    );
    this.worker.addEventListener('error', () => this.failAll(new EngineError('INTERNAL')));
  }

  private onMessage(msg: FromWorker): void {
    if (msg.kind === 'ready') {
      this.stub = msg.stub;
      this.markReady();
      return;
    }
    const p = this.pending.get(msg.id);
    if (!p) return; // cancelled or unknown: drop
    if (msg.kind === 'progress') {
      p.onProgress?.(msg.fraction, msg.stage);
      return;
    }
    this.pending.delete(msg.id);
    p.cleanup();
    if (msg.kind === 'result') p.resolve(msg.value);
    else p.reject(new EngineError(msg.code, msg.message));
  }

  private failAll(err: EngineError): void {
    for (const [, p] of this.pending) {
      p.cleanup();
      p.reject(err);
    }
    this.pending.clear();
  }

  call<O extends Request['op']>(
    req: Extract<Request, { op: O }>,
    opts: CallOptions = {},
  ): Promise<ResponseMap[O]> {
    const id = this.nextId++;
    const { signal, onProgress, transfer = [] } = opts;
    return new Promise<ResponseMap[O]>((resolve, reject) => {
      if (signal?.aborted) {
        reject(new EngineError('ABORTED'));
        return;
      }
      const onAbort = () => {
        if (!this.pending.has(id)) return;
        this.pending.delete(id);
        this.worker.postMessage({ kind: 'cancel', id });
        reject(new EngineError('ABORTED'));
      };
      signal?.addEventListener('abort', onAbort, { once: true });
      this.pending.set(id, {
        resolve: resolve as (v: unknown) => void,
        reject,
        onProgress,
        cleanup: () => signal?.removeEventListener('abort', onAbort),
      });
      this.worker.postMessage({ kind: 'call', id, req: req as Request }, transfer);
    });
  }

  // ---- convenience wrappers ------------------------------------------------

  /** Decode an image file. The file's bytes are transferred to the worker. */
  async loadImage(file: Blob, opts: CallOptions = {}): Promise<ImageInfo> {
    const bytes = await file.arrayBuffer();
    return this.call({ op: 'load', bytes, mime: file.type }, { ...opts, transfer: [bytes] });
  }

  estimate(input: EstimateInput, opts?: CallOptions): Promise<Estimate> {
    return this.call({ op: 'estimate', input }, opts);
  }

  strength(password: string, opts?: CallOptions): Promise<PasswordStrength> {
    return this.call({ op: 'strength', password }, opts);
  }

  hide(input: HideInput, opts?: CallOptions): Promise<HideOutput> {
    return this.call({ op: 'hide', input }, opts);
  }

  reveal(imageId: string, password: string, opts?: CallOptions): Promise<Payload> {
    return this.call({ op: 'reveal', imageId, password }, opts);
  }

  analyze(imageId: string, opts?: CallOptions): Promise<AnalysisReport> {
    return this.call({ op: 'analyze', imageId }, opts);
  }

  heatmap(
    aId: string,
    bId: string,
    amplify = 255,
    opts?: CallOptions,
  ): Promise<ResponseMap['heatmap']> {
    return this.call({ op: 'heatmap', aId, bId, amplify }, opts);
  }

  markEmbed(input: MarkInput, opts?: CallOptions): Promise<MarkOutput> {
    return this.call({ op: 'markEmbed', input }, opts);
  }

  markDetect(imageId: string, key: string, opts?: CallOptions): Promise<WatermarkDetection> {
    return this.call({ op: 'markDetect', imageId, key }, opts);
  }

  /** Re-encode a loaded image as JPEG (quality 0..1) in the worker. */
  jpeg(imageId: string, quality: number, opts?: CallOptions): Promise<ArrayBuffer> {
    return this.call({ op: 'jpeg', imageId, quality }, opts);
  }

  release(imageId: string): Promise<null> {
    return this.call({ op: 'release', imageId });
  }

  terminate(): void {
    this.failAll(new EngineError('ABORTED'));
    this.worker.terminate();
  }
}

let shared: EngineClient | null = null;

/** The app-wide engine (one worker). */
export function engine(): EngineClient {
  shared ??= new EngineClient(
    () =>
      new Worker(new URL('./worker.ts', import.meta.url), {
        type: 'module',
        name: 'stegovault-engine',
      }),
  );
  return shared;
}
