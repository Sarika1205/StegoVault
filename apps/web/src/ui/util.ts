import { useEffect, useState } from 'preact/hooks';
import { EngineError, engine } from '../engine/client';
import type { PasswordStrength } from '../engine/types';

export const isAbort = (e: unknown) => e instanceof EngineError && e.code === 'ABORTED';
export const codeOf = (e: unknown) => (e instanceof EngineError ? e.code : 'INTERNAL');

/** Password strength from the engine, debounced; null while empty. */
export function useStrength(pw: string): PasswordStrength | null {
  const [s, setS] = useState<PasswordStrength | null>(null);
  useEffect(() => {
    if (!pw) {
      setS(null);
      return;
    }
    const ctl = new AbortController();
    const h = setTimeout(() => {
      engine()
        .strength(pw, { signal: ctl.signal })
        .then(setS)
        .catch(() => {});
    }, 60);
    return () => {
      clearTimeout(h);
      ctl.abort();
    };
  }, [pw]);
  return s;
}

export interface FilePayload {
  kind: 'file';
  name: string;
  mime: string;
  bytes: Uint8Array;
}

/** Read a file with progress events (large payload files). */
export function readFile(file: File, onProgress: (f: number) => void): Promise<Uint8Array> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onprogress = (e) => e.lengthComputable && onProgress(e.loaded / e.total);
    r.onerror = () => reject(r.error);
    r.onload = () => resolve(new Uint8Array(r.result as ArrayBuffer));
    r.readAsArrayBuffer(file);
  });
}

export function baseName(name: string): string {
  const clean = name.replace(/^.*[\\/]/, '').replace(/\.[^.]+$/, '');
  return clean || 'image';
}

/** Object URL tied to a component's lifetime. */
export function useObjectUrl(blob: Blob | null): string | null {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    if (!blob) {
      setUrl(null);
      return;
    }
    const u = URL.createObjectURL(blob);
    setUrl(u);
    return () => URL.revokeObjectURL(u);
  }, [blob]);
  return url;
}

/** First image file in a DataTransfer (drop or paste). */
export function imageFromTransfer(dt: DataTransfer | null): File | null {
  if (!dt) return null;
  for (const f of Array.from(dt.files)) if (f.type.startsWith('image/') || f.type === '') return f;
  for (const item of Array.from(dt.items ?? [])) {
    if (item.kind === 'file') {
      const f = item.getAsFile();
      if (f) return f;
    }
  }
  return null;
}

export const pasteShortcut = () =>
  typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform) ? '⌘V' : 'Ctrl+V';
