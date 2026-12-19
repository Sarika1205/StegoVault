import type { Request, ResponseMap, WorkerErrorCode, WorkerMessage } from '../worker/protocol';

export class WorkerError extends Error {
  constructor(readonly code: WorkerErrorCode) {
    super(code);
  }
}

type Pending = {
  resolve: (v: unknown) => void;
  reject: (e: unknown) => void;
  onProgress?: ((f: number, stage: string) => void) | undefined;
};

/** Promise wrapper around the engine worker. One worker per page. */
export class EngineClient {
  private readonly worker: Worker;
  private nextId = 1;
  private readonly pending = new Map<number, Pending>();

  constructor() {
    // Fixed path in the built extension (scripts/build.mjs emits assets/engine.worker.js).
    this.worker = new Worker('/assets/engine.worker.js', {
      type: 'module',
      name: 'engine',
    });
    this.worker.onmessage = (ev: MessageEvent<WorkerMessage>) => {
      const m = ev.data;
      const p = this.pending.get(m.id);
      if (!p) return;
      if (m.kind === 'progress') {
        p.onProgress?.(m.fraction, m.stage);
        return;
      }
      this.pending.delete(m.id);
      if (m.kind === 'result') p.resolve(m.value);
      else p.reject(new WorkerError(m.code));
    };
    this.worker.onerror = () => {
      for (const p of this.pending.values()) p.reject(new WorkerError('INTERNAL'));
      this.pending.clear();
    };
  }

  call<K extends Request['op']>(
    req: Extract<Request, { op: K }>,
    onProgress?: (f: number, stage: string) => void,
    transfer: Transferable[] = [],
  ): Promise<ResponseMap[K]> {
    const id = this.nextId++;
    return new Promise<ResponseMap[K]>((resolve, reject) => {
      this.pending.set(id, { resolve: resolve as (v: unknown) => void, reject, onProgress });
      this.worker.postMessage({ id, req }, transfer);
    });
  }
}
