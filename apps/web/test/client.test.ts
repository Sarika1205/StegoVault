import { describe, expect, it } from 'vitest';
import { EngineClient, EngineError, type WorkerLike } from '../src/engine/client';
import { createHandler } from '../src/engine/handler';
import * as stub from '../src/engine/stub-core';
import type { FromWorker, RgbaImage, ToWorker } from '../src/engine/types';

/** An in-process "worker" that runs the real handler with the stub core. */
function inProcessWorker() {
  const listeners: Array<(ev: MessageEvent<FromWorker>) => void> = [];
  const sent: ToWorker[] = [];
  const emit = (msg: FromWorker) =>
    queueMicrotask(() => listeners.forEach((l) => l({ data: msg } as MessageEvent<FromWorker>)));
  const handler = createHandler(stub, (msg) => emit(msg));
  const worker: WorkerLike = {
    postMessage(msg: ToWorker) {
      sent.push(msg);
      void handler.run(msg);
    },
    addEventListener(type: string, fn: (ev: never) => void) {
      if (type === 'message') listeners.push(fn as (ev: MessageEvent<FromWorker>) => void);
    },
    terminate() {},
  };
  emit({ kind: 'ready', stub: true });
  return { worker, handler, sent };
}

function texture(w: number, h: number): RgbaImage {
  const data = new Uint8ClampedArray(w * h * 4);
  let s = 12345;
  for (let i = 0; i < data.length; i++) {
    s = (s * 1103515245 + 12345) >>> 0;
    data[i] = i % 4 === 3 ? 255 : (s >>> 16) & 255;
  }
  return { width: w, height: h, data };
}

describe('EngineClient', () => {
  it('reports readiness and whether the stub is running', async () => {
    const { worker } = inProcessWorker();
    const c = new EngineClient(() => worker);
    await c.ready;
    expect(c.stub).toBe(true);
  });

  it('matches out-of-order responses to requests by id', async () => {
    const listeners: Array<(ev: MessageEvent<FromWorker>) => void> = [];
    const calls: Array<{ id: number }> = [];
    const worker: WorkerLike = {
      postMessage: (msg: ToWorker) => msg.kind === 'call' && calls.push({ id: msg.id }),
      addEventListener: (t: string, fn: (ev: never) => void) =>
        t === 'message' && listeners.push(fn as never),
      terminate() {},
    };
    const c = new EngineClient(() => worker);
    const a = c.strength('first');
    const b = c.strength('second');
    const send = (msg: FromWorker) =>
      listeners.forEach((l) => l({ data: msg } as MessageEvent<FromWorker>));
    send({
      kind: 'result',
      id: calls[1]?.id ?? -1,
      value: { score: 4, blocked: false, feedback: 'b' },
    });
    send({
      kind: 'result',
      id: calls[0]?.id ?? -1,
      value: { score: 0, blocked: true, feedback: 'a' },
    });
    expect((await a).feedback).toBe('a');
    expect((await b).feedback).toBe('b');
  });

  it('estimates capacity, PSNR and risk for a payload', async () => {
    const { worker, handler } = inProcessWorker();
    handler.images.set('cover', texture(200, 100));
    const c = new EngineClient(() => worker);
    const e = await c.estimate({
      imageId: 'cover',
      payload: { kind: 'text', text: 'hello' },
      decoy: null,
    });
    expect(e.capacity).toBe(stub.capacity(200, 100));
    expect(e.fits).toBe(true);
    expect(e.risk).toBe('low');
    expect(e.psnr).toBeGreaterThan(60);
    const deniable = await c.estimate({
      imageId: 'cover',
      payload: { kind: 'text', text: 'x' },
      decoy: { kind: 'text', text: 'y' },
    });
    expect(deniable.capacity).toBe(stub.capacity(200, 100, true));
  });

  it('hides and reveals through the worker protocol, with progress events', async () => {
    const { worker, handler } = inProcessWorker();
    handler.images.set('cover', texture(64, 64));
    const c = new EngineClient(() => worker);
    const stages = new Set<string>();
    const out = await c.hide(
      {
        imageId: 'cover',
        password: 'violet harbour engine forty',
        payload: { kind: 'text', text: 'the drop is at noon' },
      },
      { onProgress: (_f, s) => stages.add(s) },
    );
    expect([...stages]).toEqual(expect.arrayContaining(['kdf', 'encrypt', 'embed']));
    expect(out.png.byteLength).toBeGreaterThan(64 * 64 * 3);
    expect(new Uint8Array(out.png, 0, 4)).toEqual(new Uint8Array([0x89, 0x50, 0x4e, 0x47]));
    const p = await c.reveal(out.stegoId, 'violet harbour engine forty');
    expect(p).toEqual({ kind: 'text', text: 'the drop is at noon' });
  });

  it('gives one generic error for a wrong password', async () => {
    const { worker, handler } = inProcessWorker();
    handler.images.set('cover', texture(64, 64));
    const c = new EngineClient(() => worker);
    const out = await c.hide({
      imageId: 'cover',
      password: 'violet harbour engine forty',
      payload: { kind: 'text', text: 'x' },
    });
    await expect(c.reveal(out.stegoId, 'wrong guess entirely here')).rejects.toMatchObject({
      code: 'NO_MESSAGE',
    });
    await expect(c.reveal('cover', 'violet harbour engine forty')).rejects.toMatchObject({
      code: 'NO_MESSAGE',
    });
  });

  it('keeps decoy and real message apart', async () => {
    const { worker, handler } = inProcessWorker();
    handler.images.set('cover', texture(80, 80));
    const c = new EngineClient(() => worker);
    const out = await c.hide({
      imageId: 'cover',
      password: 'violet harbour engine forty',
      payload: { kind: 'text', text: 'real' },
      decoy: { password: 'grocery list tuesday pears', payload: { kind: 'text', text: 'decoy' } },
    });
    expect(await c.reveal(out.stegoId, 'violet harbour engine forty')).toEqual({
      kind: 'text',
      text: 'real',
    });
    expect(await c.reveal(out.stegoId, 'grocery list tuesday pears')).toEqual({
      kind: 'text',
      text: 'decoy',
    });
  });

  it('rejects weak passwords and same-password decoys', async () => {
    const { worker, handler } = inProcessWorker();
    handler.images.set('cover', texture(64, 64));
    const c = new EngineClient(() => worker);
    await expect(
      c.hide({ imageId: 'cover', password: 'password', payload: { kind: 'text', text: 'x' } }),
    ).rejects.toMatchObject({ code: 'WEAK_PASSWORD' });
    const pw = 'violet harbour engine forty';
    await expect(
      c.hide({
        imageId: 'cover',
        password: pw,
        payload: { kind: 'text', text: 'x' },
        decoy: { password: pw, payload: { kind: 'text', text: 'y' } },
      }),
    ).rejects.toMatchObject({ code: 'SAME_PASSWORD' });
  });

  it('cancels: rejects immediately with ABORTED and tells the worker', async () => {
    const { worker, handler, sent } = inProcessWorker();
    handler.images.set('cover', texture(64, 64));
    const c = new EngineClient(() => worker);
    const ctl = new AbortController();
    const p = c.hide(
      {
        imageId: 'cover',
        password: 'violet harbour engine forty',
        payload: { kind: 'text', text: 'x' },
      },
      { signal: ctl.signal },
    );
    ctl.abort();
    await expect(p).rejects.toBeInstanceOf(EngineError);
    await expect(p).rejects.toMatchObject({ code: 'ABORTED' });
    expect(sent.some((m) => m.kind === 'cancel')).toBe(true);
  });

  it('rejects an already-aborted signal without posting', async () => {
    const { worker, sent } = inProcessWorker();
    const c = new EngineClient(() => worker);
    const ctl = new AbortController();
    ctl.abort();
    await expect(c.strength('x', { signal: ctl.signal })).rejects.toMatchObject({
      code: 'ABORTED',
    });
    expect(sent.length).toBe(0);
  });

  it('maps unknown image ids to BAD_INPUT', async () => {
    const { worker } = inProcessWorker();
    const c = new EngineClient(() => worker);
    await expect(c.analyze('nope')).rejects.toMatchObject({ code: 'BAD_INPUT' });
  });
});
