import { useCallback, useRef, useState } from 'preact/hooks';
import { engine } from '../engine/client';
import { useI18n } from '../i18n';
import type { PickerState } from './picker';
import { codeOf, isAbort } from './util';

const SAMPLE_URL = './samples/field-sample.png';
const SAMPLE_NAME = 'field-sample.png';

/** Loads an image into the engine, tracking picker state and releasing the previous one. */
export function useImage() {
  const { t } = useI18n();
  const [state, setState] = useState<PickerState>({ status: 'empty' });
  const current = useRef<string | null>(null);
  const ctl = useRef<AbortController | null>(null);

  const load = useCallback(
    async (file: Blob, name: string) => {
      ctl.current?.abort();
      const c = new AbortController();
      ctl.current = c;
      if (file.type && !file.type.startsWith('image/')) {
        setState({ status: 'error', message: t('drop.err.notImage') });
        return;
      }
      setState({ status: 'loading', name });
      try {
        const info = await engine().loadImage(file, { signal: c.signal });
        if (current.current)
          void engine()
            .release(current.current)
            .catch(() => {});
        current.current = info.id;
        setState({ status: 'ready', info, name });
      } catch (e) {
        if (isAbort(e)) return;
        const code = codeOf(e);
        const key =
          code === 'DECODE_FAILED' || code === 'IMAGE_TOO_LARGE' || code === 'IMAGE_TOO_SMALL'
            ? (`drop.err.${code}` as const)
            : code === 'UNSUPPORTED_FORMAT'
              ? 'drop.err.DECODE_FAILED'
              : 'drop.err.generic';
        setState({ status: 'error', message: t(key) });
      }
    },
    [t],
  );

  const loadSample = useCallback(async () => {
    setState({ status: 'loading', name: SAMPLE_NAME });
    try {
      const res = await fetch(SAMPLE_URL);
      if (!res.ok) throw new Error('sample');
      await load(await res.blob(), SAMPLE_NAME);
    } catch {
      setState({ status: 'error', message: t('drop.err.generic') });
    }
  }, [load, t]);

  return { state, load, loadSample };
}
