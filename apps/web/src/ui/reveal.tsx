import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { engine } from '../engine/client';
import type { Payload, ProgressStage } from '../engine/types';
import { useI18n } from '../i18n';
import { Icon } from './icons';
import { Entry, Note, PasswordField, StageProgress } from './parts';
import { ImageMeta, ImagePicker } from './picker';
import { Scramble } from './scramble';
import { useImage } from './useImage';
import { isAbort, useObjectUrl } from './util';

type Phase =
  | { kind: 'idle' }
  | { kind: 'working'; stage: ProgressStage | null; fraction: number }
  | { kind: 'fail' }
  | { kind: 'done'; payload: Payload };

export interface RevealApi {
  load: (file: Blob, name: string) => void;
}

export function RevealPage(props: {
  register: (api: RevealApi) => void;
  shared?: { file: Blob; name: string } | null;
  onUseAsCover?: (file: Blob, name: string) => void;
}) {
  const { t, bytes } = useI18n();
  const img = useImage();
  const ready = img.state.status === 'ready' ? img.state : null;
  const [pw, setPw] = useState('');
  const [phase, setPhase] = useState<Phase>({ kind: 'idle' });
  const [nudge, setNudge] = useState(false);
  const [copied, setCopied] = useState<'no' | 'yes' | 'fail'>('no');
  const abort = useRef<AbortController | null>(null);
  const out = useRef<HTMLDivElement>(null);

  useEffect(() => props.register({ load: img.load }), [img.load]);
  useEffect(() => {
    if (props.shared) img.load(props.shared.file, props.shared.name);
  }, [props.shared]);
  // New image: forget the previous answer.
  useEffect(() => setPhase({ kind: 'idle' }), [ready?.info.id]);

  const reveal = async () => {
    if (!ready || !pw) {
      setNudge(true);
      document.getElementById(!ready ? 'reveal-image-choose' : 'reveal-pw')?.focus();
      return;
    }
    setNudge(false);
    setCopied('no');
    const ctl = new AbortController();
    abort.current = ctl;
    setPhase({ kind: 'working', stage: 'kdf', fraction: 0 });
    try {
      const payload = await engine().reveal(ready.info.id, pw, {
        signal: ctl.signal,
        onProgress: (fraction, stage) => setPhase({ kind: 'working', stage, fraction }),
      });
      setPhase({ kind: 'done', payload });
    } catch (e) {
      // One generic failure, whatever the cause.
      setPhase(isAbort(e) ? { kind: 'idle' } : { kind: 'fail' });
    } finally {
      setPw('');
      abort.current = null;
      requestAnimationFrame(() => out.current?.focus());
    }
  };

  const fileBlob = useMemo(
    () =>
      phase.kind === 'done' && phase.payload.kind === 'file'
        ? new Blob([phase.payload.bytes as BlobPart], {
            type: phase.payload.mime || 'application/octet-stream',
          })
        : null,
    [phase],
  );
  const fileUrl = useObjectUrl(fileBlob);

  const copy = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied('yes');
    } catch {
      setCopied('fail');
    }
  };

  const working = phase.kind === 'working';

  return (
    <div class="page-grid page-grid--narrow" data-page="reveal">
      <div class="col-main">
        {props.shared && ready && (
          <Note icon="file">
            {t('shared.received')}{' '}
            <button
              type="button"
              class="link-btn"
              onClick={() =>
                props.shared && props.onUseAsCover?.(props.shared.file, props.shared.name)
              }
            >
              {t('shared.useAsCover')}
            </button>
          </Note>
        )}
        <Entry
          no={1}
          label={t('reveal.entry.image')}
          hint={t('reveal.hint.image')}
          id="reveal-image"
          state={ready ? 'done' : 'active'}
          meta={<ImageMeta state={img.state} showRoom={false} />}
        >
          <ImagePicker id="reveal-image" state={img.state} onFile={img.load} disabled={working} />
          {ready?.info.lossy && (
            <Note icon="alert" tone="signal">
              {t('reveal.lossyWarn', { format: ready.info.format.toUpperCase() })}
            </Note>
          )}
        </Entry>

        <Entry
          no={2}
          label={t('reveal.entry.key')}
          hint={t('reveal.hint.key')}
          id="reveal-key"
          state={pw ? 'done' : 'idle'}
        >
          <form
            class="reveal-form"
            onSubmit={(e) => {
              e.preventDefault();
              void reveal();
            }}
          >
            <PasswordField
              id="reveal-pw"
              label={t('pw.label')}
              value={pw}
              onInput={setPw}
              autoComplete="current-password"
              disabled={working}
            />
            {working ? (
              <div class="working" role="status">
                <StageProgress
                  stages={['kdf', 'extract']}
                  current={phase.stage}
                  fraction={phase.fraction}
                />
                <button type="button" class="btn btn--quiet" onClick={() => abort.current?.abort()}>
                  <Icon name="close" />
                  {t('action.cancel')}
                </button>
              </div>
            ) : (
              <div class="seal-action">
                <button
                  type="submit"
                  class="btn btn--primary btn--big"
                  aria-disabled={!ready || !pw}
                  data-testid="reveal-btn"
                >
                  <Icon name="key" />
                  {t('reveal.action')}
                </button>
                <p class="small muted" aria-live="polite">
                  {nudge && (!ready || !pw) ? t('reveal.blocked') : ''}
                </p>
              </div>
            )}
          </form>
        </Entry>

        <Entry
          no={3}
          label={t('reveal.entry.result')}
          hint={t('reveal.hint.result')}
          id="reveal-result"
          state={phase.kind === 'done' ? 'done' : 'idle'}
        >
          <div
            class="outcome"
            tabIndex={-1}
            ref={out}
            aria-live="polite"
            data-testid="reveal-outcome"
          >
            {phase.kind === 'idle' || phase.kind === 'working' ? (
              <p class="slip slip--empty muted">
                {phase.kind === 'working' ? t('reveal.decrypting') : t('reveal.empty')}
                <span class="caret" aria-hidden="true" />
              </p>
            ) : phase.kind === 'fail' ? (
              <div class="slip slip--fail" role="alert">
                <p class="slip-fail-title">
                  <Icon name="cross" size={22} />
                  {t('reveal.fail')}
                </p>
                <p class="small muted">{t('reveal.failHint')}</p>
              </div>
            ) : phase.payload.kind === 'text' ? (
              <div class="slip">
                <Scramble text={phase.payload.text} testId="revealed-text" />
                <div class="row gap-s">
                  <button
                    type="button"
                    class="btn btn--quiet"
                    onClick={() => copy((phase.payload as { text: string }).text)}
                  >
                    <Icon name={copied === 'yes' ? 'check' : 'copy'} />
                    {copied === 'yes' ? t('reveal.copied') : t('reveal.copy')}
                  </button>
                  {copied === 'fail' && (
                    <span class="small signal-text">{t('reveal.copyFail')}</span>
                  )}
                </div>
              </div>
            ) : (
              <div class="slip">
                <p class="file-slip">
                  <Icon name="file" size={22} />
                  <span class="file-slip-text">
                    <span class="truncate">{phase.payload.name}</span>
                    <span class="small mono muted">
                      {t('reveal.file')} · {bytes(phase.payload.bytes.length)} ·{' '}
                      {phase.payload.mime}
                    </span>
                  </span>
                </p>
                {fileUrl && (
                  <a
                    class="btn btn--primary"
                    href={fileUrl}
                    download={phase.payload.name || 'hidden-file'}
                  >
                    <Icon name="download" />
                    {t('reveal.download', { name: phase.payload.name })}
                  </a>
                )}
              </div>
            )}
          </div>
        </Entry>
      </div>
    </div>
  );
}
