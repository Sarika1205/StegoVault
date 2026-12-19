import { useRef, useState } from 'preact/hooks';
import type { ImageInfo } from '../engine/types';
import { useI18n } from '../i18n';
import { Icon } from './icons';
import { BitmapCanvas } from './parts';
import { imageFromTransfer, pasteShortcut } from './util';

export type PickerState =
  | { status: 'empty' }
  | { status: 'loading'; name: string }
  | { status: 'error'; message: string }
  | { status: 'ready'; info: ImageInfo; name: string };

/**
 * Image input: drop, choose, paste (handled app-wide), or the built-in sample.
 * Shows the loaded picture as a print held by photo corners.
 */
export function ImagePicker(props: {
  id: string;
  state: PickerState;
  onFile: (file: Blob, name: string) => void;
  onSample?: () => void;
  disabled?: boolean;
}) {
  const { t } = useI18n();
  const input = useRef<HTMLInputElement>(null);
  const [over, setOver] = useState(false);
  const { state } = props;

  const choose = () => input.current?.click();
  const onDrop = (e: DragEvent) => {
    e.preventDefault();
    setOver(false);
    const f = imageFromTransfer(e.dataTransfer);
    if (f) props.onFile(f, f.name);
  };
  const dragHandlers = {
    onDragEnter: (e: DragEvent) => {
      e.preventDefault();
      setOver(true);
    },
    onDragOver: (e: DragEvent) => {
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
    },
    onDragLeave: (e: DragEvent) => {
      if (!(e.currentTarget as HTMLElement).contains(e.relatedTarget as Node | null))
        setOver(false);
    },
    onDrop,
  };

  const fileInput = (
    <input
      ref={input}
      id={`${props.id}-file`}
      class="visually-hidden"
      type="file"
      accept="image/png,image/webp,image/bmp,image/jpeg,image/gif,.png,.webp,.bmp,.jpg,.jpeg"
      tabIndex={-1}
      aria-label={t('drop.label')}
      onChange={(e) => {
        const f = e.currentTarget.files?.[0];
        if (f) props.onFile(f, f.name);
        e.currentTarget.value = '';
      }}
    />
  );

  if (state.status === 'ready') {
    const { info } = state;
    return (
      <div class={`print-wrap${over ? ' is-over' : ''}`} {...dragHandlers}>
        <figure class="print">
          <BitmapCanvas bitmap={info.preview} max={1400} class="print-img" label={state.name} />
          <figcaption class="print-caption mono">
            <span class="truncate">{state.name}</span>
          </figcaption>
        </figure>
        <div class="row gap-s">
          <button
            type="button"
            class="btn btn--quiet"
            id={`${props.id}-choose`}
            onClick={choose}
            disabled={props.disabled}
          >
            <Icon name="upload" />
            {t('drop.replace')}
          </button>
        </div>
        {fileInput}
      </div>
    );
  }

  return (
    <div
      class={`drop${over ? ' is-over' : ''}${state.status === 'error' ? ' is-error' : ''}`}
      {...dragHandlers}
      aria-busy={state.status === 'loading'}
    >
      <span class="corner tl" aria-hidden="true" />
      <span class="corner tr" aria-hidden="true" />
      <span class="corner bl" aria-hidden="true" />
      <span class="corner br" aria-hidden="true" />
      {state.status === 'loading' ? (
        <div class="drop-inner" role="status">
          <span class="spinner" aria-hidden="true" />
          <p class="drop-title">{t('drop.loading')}</p>
          <p class="small muted mono truncate">{state.name}</p>
        </div>
      ) : (
        <div class="drop-inner">
          <Icon name="image" size={36} class="drop-icon" />
          <p class="drop-title">{t('drop.title')}</p>
          <p class="small muted">{t('drop.hint', { shortcut: pasteShortcut() })}</p>
          <div class="row gap-s wrap center">
            <button
              type="button"
              class="btn"
              id={`${props.id}-choose`}
              onClick={choose}
              disabled={props.disabled}
            >
              <Icon name="upload" />
              {t('drop.choose')}
            </button>
            {props.onSample && (
              <button
                type="button"
                class="btn btn--quiet"
                onClick={props.onSample}
                disabled={props.disabled}
              >
                <Icon name="arrow" />
                {t('drop.sample')}
              </button>
            )}
          </div>
          {state.status === 'error' && (
            <p class="error-line" role="alert">
              <Icon name="alert" size={18} />
              {state.message}
            </p>
          )}
        </div>
      )}
      {fileInput}
    </div>
  );
}

export function ImageMeta({ state, showRoom = true }: { state: PickerState; showRoom?: boolean }) {
  const { t, num, bytes } = useI18n();
  if (state.status !== 'ready') return null;
  const { info } = state;
  return (
    <dl class="meta">
      <div>
        <dt>{t('meta.size')}</dt>
        <dd>
          {num(info.width)}×{num(info.height)}
        </dd>
      </div>
      <div>
        <dt>{t('meta.format')}</dt>
        <dd>{info.format.toUpperCase()}</dd>
      </div>
      {showRoom && (
        <div>
          <dt>{t('meta.room')}</dt>
          <dd>{bytes(info.capacity)}</dd>
        </div>
      )}
    </dl>
  );
}
