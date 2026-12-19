import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { engine } from '../engine/client';
import type { Estimate, HideOutput, Payload, ProgressStage } from '../engine/types';
import { useI18n } from '../i18n';
import { Icon } from './icons';
import { Entry, Note, PasswordField, StageProgress, StrengthMeter } from './parts';
import { ImageMeta, ImagePicker } from './picker';
import { Readings } from './readings';
import { Compare, Detectability } from './result';
import { useImage } from './useImage';
import {
  baseName,
  codeOf,
  type FilePayload,
  isAbort,
  readFile,
  useObjectUrl,
  useStrength,
} from './util';

const MAX_PAYLOAD_FILE = 64 * 1024 * 1024;

type Phase =
  | { kind: 'idle' }
  | { kind: 'working'; stage: ProgressStage | null; fraction: number }
  | { kind: 'error'; message: string }
  | {
      kind: 'done';
      out: HideOutput;
      coverId: string;
      coverPreview: ImageBitmap | null;
      name: string;
    };

export interface HideApi {
  load: (file: Blob, name: string) => void;
}

export function HidePage(props: { register: (api: HideApi) => void }) {
  const { t, num, bytes, pct } = useI18n();
  const img = useImage();
  const cover = img.state.status === 'ready' ? img.state : null;

  useEffect(() => props.register({ load: img.load }), [img.load]);

  // ---- message ----
  const [mode, setMode] = useState<'text' | 'file'>('text');
  const [text, setText] = useState('');
  const [file, setFile] = useState<FilePayload | null>(null);
  const [fileProgress, setFileProgress] = useState<number | null>(null);
  const [fileErr, setFileErr] = useState<string | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);

  // ---- keys ----
  const [pw, setPw] = useState('');
  const [pw2, setPw2] = useState('');
  const strength = useStrength(pw);
  const [decoyOn, setDecoyOn] = useState(false);
  const [dpw, setDpw] = useState('');
  const [dtext, setDtext] = useState('');
  const dstrength = useStrength(decoyOn ? dpw : '');

  // ---- live estimate ----
  const payload: Payload | null = useMemo(
    () => (mode === 'text' ? (text ? { kind: 'text', text } : null) : file),
    [mode, text, file],
  );
  const decoyPayload: Payload | null = useMemo(
    () => (decoyOn ? { kind: 'text', text: dtext } : null),
    [decoyOn, dtext],
  );
  const [est, setEst] = useState<Estimate | null>(null);
  const [estPending, setEstPending] = useState(false);
  useEffect(() => {
    if (!cover) {
      setEst(null);
      return;
    }
    const ctl = new AbortController();
    setEstPending(true);
    const h = setTimeout(() => {
      engine()
        .estimate({ imageId: cover.info.id, payload, decoy: decoyPayload }, { signal: ctl.signal })
        .then((e) => {
          setEst(e);
          setEstPending(false);
        })
        .catch((e) => !isAbort(e) && setEstPending(false));
    }, 120);
    return () => {
      clearTimeout(h);
      ctl.abort();
    };
  }, [cover?.info.id, payload, decoyPayload]);

  // ---- checklist ----
  const checks = [
    { key: 'check.cover' as const, ok: !!cover, target: 'hide-cover-choose' },
    {
      key: 'check.message' as const,
      ok: !!payload,
      target: mode === 'text' ? 'hide-text' : 'hide-payload-file',
    },
    { key: 'check.password' as const, ok: !!strength && !strength.blocked, target: 'hide-pw' },
    { key: 'check.match' as const, ok: pw.length > 0 && pw === pw2, target: 'hide-pw2' },
    {
      key: 'check.fits' as const,
      ok: !!est && est.fits && !!payload,
      target: mode === 'text' ? 'hide-text' : 'hide-payload-file',
    },
    ...(decoyOn
      ? [
          {
            key: 'check.decoy' as const,
            ok: !!dtext && !!dstrength && !dstrength.blocked && dpw !== pw,
            target: 'hide-dpw',
          },
        ]
      : []),
  ];
  const ready = checks.every((c) => c.ok);
  const [phase, setPhase] = useState<Phase>({ kind: 'idle' });
  const [nudge, setNudge] = useState(false);
  const abort = useRef<AbortController | null>(null);
  const resultHead = useRef<HTMLHeadingElement>(null);

  const pickFile = async (f: File) => {
    setFileErr(null);
    if (f.size > MAX_PAYLOAD_FILE) {
      setFileErr(t('file.tooBig'));
      return;
    }
    setFileProgress(0);
    try {
      const data = await readFile(f, setFileProgress);
      setFile({
        kind: 'file',
        name: f.name,
        mime: f.type || 'application/octet-stream',
        bytes: data,
      });
    } catch {
      setFileErr(t('drop.err.generic'));
    } finally {
      setFileProgress(null);
    }
  };

  const hide = async () => {
    if (!ready || !cover || !payload) {
      setNudge(true);
      const first = checks.find((c) => !c.ok);
      if (first) document.getElementById(first.target)?.focus();
      return;
    }
    setNudge(false);
    const ctl = new AbortController();
    abort.current = ctl;
    setPhase({ kind: 'working', stage: 'kdf', fraction: 0 });
    try {
      const out = await engine().hide(
        {
          imageId: cover.info.id,
          password: pw,
          payload,
          ...(decoyOn && decoyPayload ? { decoy: { password: dpw, payload: decoyPayload } } : {}),
        },
        {
          signal: ctl.signal,
          onProgress: (fraction, stage) => setPhase({ kind: 'working', stage, fraction }),
        },
      );
      // Secrets do not linger in the page once they have been used.
      setPw('');
      setPw2('');
      setDpw('');
      setPhase({
        kind: 'done',
        out,
        coverId: cover.info.id,
        coverPreview: cover.info.preview,
        name: cover.name,
      });
      requestAnimationFrame(() => {
        resultHead.current?.focus();
        resultHead.current?.scrollIntoView({
          behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth',
          block: 'start',
        });
      });
    } catch (e) {
      if (isAbort(e)) {
        setPhase({ kind: 'error', message: t('hide.cancelled') });
        return;
      }
      const code = codeOf(e);
      const key =
        code === 'WEAK_PASSWORD' || code === 'SAME_PASSWORD' || code === 'TOO_LARGE'
          ? (`hide.err.${code}` as const)
          : 'hide.err.generic';
      setPhase({ kind: 'error', message: t(key) });
    } finally {
      abort.current = null;
    }
  };

  const startOver = () => {
    if (phase.kind === 'done')
      void engine()
        .release(phase.out.stegoId)
        .catch(() => {});
    setPhase({ kind: 'idle' });
    setText('');
    setFile(null);
    setDtext('');
    requestAnimationFrame(() => document.getElementById('hide-text')?.focus());
  };

  // A new cover invalidates an old result (its image was released).
  useEffect(() => {
    setPhase((p) => (p.kind === 'done' && p.coverId !== cover?.info.id ? { kind: 'idle' } : p));
  }, [cover?.info.id]);

  const working = phase.kind === 'working';
  const pngBlob = useMemo(
    () => (phase.kind === 'done' ? new Blob([phase.out.png], { type: 'image/png' }) : null),
    [phase],
  );
  const pngUrl = useObjectUrl(pngBlob);
  const mismatch = pw2.length > 0 && pw !== pw2;
  const decoySame = decoyOn && dpw.length > 0 && dpw === pw;

  return (
    <div class="page-grid" data-page="hide">
      <div class="col-main">
        <Entry
          no={1}
          label={t('hide.entry.cover')}
          hint={t('hide.hint.cover')}
          id="hide-cover"
          state={cover ? 'done' : 'active'}
          meta={<ImageMeta state={img.state} />}
        >
          <ImagePicker
            id="hide-cover"
            state={img.state}
            onFile={img.load}
            onSample={img.loadSample}
            disabled={working}
          />
          {cover?.info.lossy && (
            <p class="small muted note-line">
              {t('drop.lossyNote', { format: cover.info.format.toUpperCase() })}
            </p>
          )}
        </Entry>

        <Entry
          no={2}
          label={t('hide.entry.message')}
          hint={t('hide.hint.message')}
          id="hide-message"
          state={payload ? 'done' : 'idle'}
        >
          <div class="seg" role="radiogroup" aria-label={t('message.kind')}>
            {(['text', 'file'] as const).map((m) => (
              <button
                key={m}
                type="button"
                role="radio"
                class="seg-btn"
                aria-checked={mode === m}
                tabIndex={mode === m ? 0 : -1}
                onClick={() => setMode(m)}
                onKeyDown={(e) => {
                  if (['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(e.key)) {
                    e.preventDefault();
                    const next = mode === 'text' ? 'file' : 'text';
                    setMode(next);
                    requestAnimationFrame(() =>
                      (
                        e.currentTarget.parentElement?.querySelector(
                          '[aria-checked="true"]',
                        ) as HTMLElement | null
                      )?.focus(),
                    );
                  }
                }}
              >
                <Icon name={m === 'text' ? 'paste' : 'file'} size={18} />
                {t(m === 'text' ? 'message.text' : 'message.file')}
              </button>
            ))}
          </div>

          {mode === 'text' ? (
            <div class="field">
              <label class="field-label visually-hidden" for="hide-text">
                {t('message.label')}
              </label>
              <textarea
                id="hide-text"
                class="input lined"
                rows={6}
                value={text}
                placeholder={t('message.placeholder')}
                onInput={(e) => setText(e.currentTarget.value)}
                disabled={working}
                aria-describedby="hide-text-count"
              />
              <p class="small mono muted" id="hide-text-count">
                {t('message.count', {
                  chars: num([...text].length),
                  bytes: bytes(new TextEncoder().encode(text).length),
                })}
              </p>
            </div>
          ) : (
            <div class="field">
              <input
                ref={fileInput}
                id="hide-payload-input"
                type="file"
                class="visually-hidden"
                tabIndex={-1}
                aria-label={t('file.choose')}
                onChange={(e) => {
                  const f = e.currentTarget.files?.[0];
                  if (f) void pickFile(f);
                  e.currentTarget.value = '';
                }}
              />
              {file ? (
                <div class="file-slip">
                  <Icon name="file" size={22} />
                  <div class="file-slip-text">
                    <span class="truncate">{file.name}</span>
                    <span class="small mono muted">
                      {bytes(file.bytes.length)} · {file.mime}
                    </span>
                  </div>
                  <button
                    type="button"
                    class="icon-btn"
                    aria-label={t('file.remove')}
                    title={t('file.remove')}
                    onClick={() => setFile(null)}
                  >
                    <Icon name="close" />
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  id="hide-payload-file"
                  class="btn"
                  onClick={() => fileInput.current?.click()}
                  disabled={fileProgress !== null}
                >
                  <Icon name="upload" />
                  {t('file.choose')}
                </button>
              )}
              {fileProgress !== null && (
                <div
                  class="bar"
                  role="progressbar"
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-valuenow={Math.round(fileProgress * 100)}
                  aria-label={t('file.reading', { pct: pct(fileProgress, 0) })}
                >
                  <span class="bar-fill bar-fill--indeterminate" />
                </div>
              )}
              <p class="small muted">{t('file.hint')}</p>
              {fileErr && (
                <p class="error-line" role="alert">
                  <Icon name="alert" size={18} />
                  {fileErr}
                </p>
              )}
            </div>
          )}
        </Entry>

        <Entry
          no={3}
          label={t('hide.entry.key')}
          hint={t('hide.hint.key')}
          id="hide-key"
          state={strength && !strength.blocked && pw === pw2 ? 'done' : 'idle'}
        >
          <div class="pw-grid">
            <PasswordField
              id="hide-pw"
              label={t('pw.label')}
              value={pw}
              onInput={setPw}
              autoComplete="new-password"
              describedBy="hide-pw-strength"
              invalid={!!strength?.blocked}
              disabled={working}
            />
            <PasswordField
              id="hide-pw2"
              label={t('pw.confirm')}
              value={pw2}
              onInput={setPw2}
              autoComplete="new-password"
              describedBy="hide-pw2-msg"
              invalid={mismatch}
              disabled={working}
            />
          </div>
          <StrengthMeter strength={strength} id="hide-pw-strength" />
          <p class="small signal-text" id="hide-pw2-msg" aria-live="polite">
            {mismatch ? t('pw.mismatch') : ''}
          </p>

          <div class="decoy">
            <label class="check-row">
              <input
                type="checkbox"
                checked={decoyOn}
                onChange={(e) => setDecoyOn(e.currentTarget.checked)}
                disabled={working}
                aria-describedby="decoy-explain"
              />
              <Icon name="mask" size={20} />
              <span>{t('decoy.toggle')}</span>
            </label>
            <p class="small muted decoy-explain" id="decoy-explain">
              {t('decoy.explain')}
            </p>
            {decoyOn && (
              <div class="decoy-fields">
                <PasswordField
                  id="hide-dpw"
                  label={t('decoy.password')}
                  value={dpw}
                  onInput={setDpw}
                  autoComplete="new-password"
                  describedBy="hide-dpw-strength"
                  invalid={decoySame || !!dstrength?.blocked}
                  disabled={working}
                />
                <StrengthMeter strength={dstrength} id="hide-dpw-strength" />
                {decoySame && <p class="small signal-text">{t('decoy.same')}</p>}
                <div class="field">
                  <label class="field-label" for="hide-dtext">
                    {t('decoy.message')}
                  </label>
                  <textarea
                    id="hide-dtext"
                    class="input lined"
                    rows={3}
                    value={dtext}
                    placeholder={t('decoy.placeholder')}
                    onInput={(e) => setDtext(e.currentTarget.value)}
                    disabled={working}
                  />
                </div>
              </div>
            )}
          </div>
        </Entry>

        <div class="readings-inline">
          <Readings
            estimate={est}
            hasImage={!!cover}
            deniable={decoyOn}
            pending={estPending}
            idSuffix="m"
          />
        </div>

        <Entry
          no={4}
          label={t('hide.entry.seal')}
          hint={t('hide.hint.seal')}
          id="hide-seal"
          state={phase.kind === 'done' ? 'done' : ready ? 'active' : 'idle'}
        >
          <div class="seal">
            {phase.kind === 'done' ? (
              <p class="small muted">{t('result.passwordsCleared')}</p>
            ) : (
              <ul class={`checklist${nudge ? ' is-nudged' : ''}`} aria-label={t('check.title')}>
                {checks.map((c) => (
                  <li key={c.key} class={c.ok ? 'ok' : 'todo'}>
                    <Icon name={c.ok ? 'check' : 'empty'} size={18} />
                    <span>{t(c.key)}</span>
                    <span class="visually-hidden">{c.ok ? ' ✓' : ''}</span>
                  </li>
                ))}
              </ul>
            )}
            {working ? (
              <div class="working" role="status" aria-live="polite">
                <StageProgress
                  stages={['kdf', 'encrypt', 'embed']}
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
                  type="button"
                  class="btn btn--primary btn--big"
                  aria-disabled={!ready}
                  aria-describedby="hide-blocked"
                  onClick={hide}
                  data-testid="hide-btn"
                >
                  <Icon name="lock" />
                  {t('action.hide')}
                </button>
                <p class="small muted" id="hide-blocked" aria-live="polite">
                  {!ready && nudge ? t('action.blocked') : ''}
                </p>
                {phase.kind === 'error' && (
                  <p class="error-line" role="alert">
                    <Icon name="alert" size={18} />
                    {phase.message}
                  </p>
                )}
              </div>
            )}
          </div>
        </Entry>

        {phase.kind === 'done' && (
          <Entry
            no={5}
            label={t('hide.entry.result')}
            hint={t('hide.hint.result')}
            id="hide-result"
            state="done"
          >
            <h3 class="result-title" tabIndex={-1} ref={resultHead}>
              {t('result.title')}
            </h3>
            <Compare
              before={phase.coverPreview}
              after={phase.out.preview}
              coverId={phase.coverId}
              stegoId={phase.out.stegoId}
              total={phase.out.width * phase.out.height}
            />
            <dl class="meta meta--row">
              <div>
                <dt>{t('result.psnr')}</dt>
                <dd>
                  {Number.isFinite(phase.out.psnr)
                    ? t('unit.dB', { n: num(phase.out.psnr, 1) })
                    : t('unit.inf')}
                </dd>
              </div>
              <div>
                <dt>{t('result.changed')}</dt>
                <dd>{num(phase.out.changedSlots)}</dd>
              </div>
              <div>
                <dt>{t('result.fill')}</dt>
                <dd>{pct(phase.out.fill)}</dd>
              </div>
            </dl>
            <div class="row gap-s wrap">
              {pngUrl && (
                <a
                  class="btn btn--primary"
                  href={pngUrl}
                  download={`${baseName(phase.name)}.png`}
                  data-testid="download"
                >
                  <Icon name="download" />
                  {t('result.download')}
                </a>
              )}
              <button type="button" class="btn btn--quiet" onClick={startOver}>
                {t('result.again')}
              </button>
            </div>
            <Note icon="alert" tone="signal">
              {t('result.sendAsFile')}
            </Note>
            <p class="small muted">{t('result.passwordsCleared')}</p>
            <Detectability coverId={phase.coverId} stegoId={phase.out.stegoId} />
          </Entry>
        )}
      </div>

      <div class="col-side">
        <Readings
          estimate={est}
          hasImage={!!cover}
          deniable={decoyOn}
          pending={estPending}
          idSuffix="d"
        />
      </div>
    </div>
  );
}
