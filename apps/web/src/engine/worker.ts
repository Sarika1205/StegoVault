/// <reference lib="webworker" />
/**
 * The engine worker. All image decoding, crypto, embedding and analysis runs
 * here so the UI thread never blocks. The UI talks to it only through
 * ./client.ts.
 */
import * as core from '@stegovault/core';
import { handle } from './handler';
import type { CoreApi, FromWorker, ToWorker } from './types';

const api: CoreApi = core;
const scope = self as unknown as DedicatedWorkerGlobalScope;
const post = (msg: FromWorker, transfer: Transferable[] = []) => scope.postMessage(msg, transfer);
const run = handle(api, post);

scope.onmessage = (ev: MessageEvent<ToWorker>) => run(ev.data);
post({ kind: 'ready', stub: 'IS_STUB' in core });
