import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { engine } from '../engine/client';
import {
  MARK_DEFAULT_STRENGTH,
  MARK_MAX_ID_BYTES,
  type MarkOutput,
  type WatermarkDetection,
} from '../engine/types';
import { useI18n } from '../i18n';
import { Icon } from './icons';
import { idAsText, type IdMode, parseMarkId, toHex } from './markId';
import { Entry, Note, PasswordField } from './parts';
import { ImageMeta, ImagePicker } from './picker';
import { Compare } from './result';
import { useImage } from './useImage';
import { baseName, codeOf, isAbort, useObjectUrl } from './util';

type Part = 'embed' | 'detect';

export interface MarkApi {
  load: (file: Blob, name: string) => void;
}

/** Keyboard-operable two-way radio group (same pattern as Text / File on the hide page). */
function Seg<T extends string>(props: {
  label: string;
  value: T;
  options: { v: T; label: string; icon?: 'image' | 'eye' | 'paste' | 'key' }[];
  onChange: (v: T) => void;
  disabled?: boolean;
  testid?: string;
}) {
  const move = (e: KeyboardEvent) => {
    if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(e.key)) return;
    e.preventDefault();
    const i = props.options.findIndex((o) => o.v === props.value);
    const step = e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? -1 : 1;
    const next = props.options[(i + step + props.options.length) % props.options.length];
    if (!next) return;
    props.onChange(next.v);
    const group = (e.currentTarget as HTMLElement).parentElement;
    requestAnimationFrame(() =>
      (group?.querySelector('[aria-checked="true"]') as HTMLElement | null)?.focus(),
    );
  };
  return (
    <div class="seg" role="radiogroup" aria-label={props.label} data-testid={props.testid}>
      {props.options.map((o) => (
        <button
          key={o.v}
          type="button"
          role="radio"
          class="seg-btn"
          aria-checked={props.value === o.v}
          tabIndex={props.value === o.v ? 0 : -1}
          disabled={props.disabled}
          onClick={() => props.onChange(o.v)}
          onKeyDown={move}
        >
          {o.icon && <Icon name={o.icon} size={18} />}
          {o.label}
        </button>
      ))}
    </div>
  );
}

/** Strength slider value, set via CSSOM for the fill (no style attributes). */
function StrengthSlider(props: { value: number; onInput: (v: number) => void; disabled: boolean }) {
  const { t, num } = useI18n();
  const ref = useRef<HTMLInputElement>(null);
  const min = 0.25;
  const max = 4;
  useEffect(() => {
    ref.current?.style.setProperty('--f', String((props.value - min) / (max - min)));
  }, [props.value]);
  return (
    <div class="field">
      <div class="row gap-s field-row">
        <label class="field-label" for="mark-strength">
          {t('mark.strength')}
        </label>
        <output class="mono small" for="mark-strength" data-testid="mark-strength-value">
          {t('mark.strengthValue', { n: num(props.value, 2) })}
        </output>
      </div>
      <input
        ref={ref}
        id="mark-strength"
        class="range"
        type="range"
        min={min}
        max={max}
        step={0.25}
        value={props.value}
        disabled={props.disabled}
        aria-describedby="mark-strength-hint"
        onInput={(e) => props.onInput(Number(e.currentTarget.value))}
      />
      <p class="small muted" id="mark-strength-hint">
        {t('mark.strengthHint')}
      </p>
    </div>
  );
}

export function MarkPage(props: { register: (api: MarkApi) => void }) {
  const { t } = useI18n();
  const [part, setPart] = useState<Part>('embed');
  const embedImg = useImage();
  const detectImg = useImage();

  useEffect(
    () =>
      props.register({
        load: (f, n) => (part === 'embed' ? embedImg.load(f, n) : detectImg.load(f, n)),
      }),
    [part, embedImg.load, detectImg.load],
  );

  return (
    <div class="page-grid page-grid--narrow" data-page="mark">
      <div class="col-main">
        <Note icon="alert" id="mark-honest">
          <p class="mark-honest">{t('mark.honest')}</p>
        </Note>
        <Seg
          label={t('mark.part')}
          value={part}
          onChange={setPart}
          testid="mark-part"
          options={[
            { v: 'embed', label: t('mark.part.embed'), icon: 'image' },
            { v: 'detect', label: t('mark.part.detect'), icon: 'eye' },
          ]}
        />
        <div hidden={part !== 'embed'}>
          <EmbedPart img={embedImg} />
        </div>
        <div hidden={part !== 'detect'}>
          <DetectPart img={detectImg} />
        </div>
      </div>
    </div>
  );
}

type Img = ReturnType<typeof useImage>;

type EmbedPhase =
  | { kind: 'idle' }
  | { kind: 'working' }
  | { kind: 'error'; message: string }
  | {
      kind: 'done';
      out: MarkOutput;
      coverId: string;
      coverPreview: ImageBitmap | null;
      name: string;
      strength: number;
      idLabel: string;
    };

function EmbedPart({ img }: { img: Img }) {
  const { t, num, bytes } = useI18n();
  const ready = img.state.status === 'ready' ? img.state : null;
  const [key, setKey] = useState('');
  const [idMode, setIdMode] = useState<IdMode>('text');
  const [idText, setIdText] = useState('');
  const [strength, setStrength] = useState(MARK_DEFAULT_STRENGTH);
  const [phase, setPhase] = useState<EmbedPhase>({ kind: 'idle' });
  const [nudge, setNudge] = useState(false);
  const [jpeg, setJpeg] = useState<Blob | null>(null);
  const head = useRef<HTMLHeadingElement>(null);

  const parsed = parseMarkId(idText, idMode);
  const idBad = !parsed.ok && parsed.reason !== 'empty';
  const canRun = !!ready && !!key && parsed.ok;

  // A new image makes the previous result stale.
  useEffect(() => {
    setPhase((p) => (p.kind === 'done' && p.coverId !== ready?.info.id ? { kind: 'idle' } : p));
  }, [ready?.info.id]);

  const pngBlob = useMemo(
    () => (phase.kind === 'done' ? new Blob([phase.out.png], { type: 'image/png' }) : null),
    [phase],
  );
  const pngUrl = useObjectUrl(pngBlob);
  const jpegUrl = useObjectUrl(jpeg);

  const run = async () => {
    if (!canRun) {
      setNudge(true);
      document
        .getElementById(!ready ? 'mark-image-choose' : !key ? 'mark-key' : 'mark-id')
        ?.focus();
      return;
    }
    setNudge(false);
    setJpeg(null);
    setPhase({ kind: 'working' });
    try {
      const out = await engine().markEmbed({
        imageId: ready.info.id,
        key,
        id: parsed.bytes,
        strength,
      });
      setPhase({
        kind: 'done',
        out,
        coverId: ready.info.id,
        coverPreview: ready.info.preview,
        name: ready.name,
        strength,
        idLabel: idMode === 'text' ? idText.normalize('NFC') : toHex(parsed.bytes),
      });
      setKey('');
      requestAnimationFrame(() => head.current?.focus());
      engine()
        .jpeg(out.markedId, 0.9)
        .then((b) => setJpeg(new Blob([b], { type: 'image/jpeg' })))
        .catch(() => {});
    } catch (e) {
      if (isAbort(e)) return setPhase({ kind: 'idle' });
      const code = codeOf(e);
      setPhase({
        kind: 'error',
        message: code === 'IMAGE_TOO_SMALL' ? t('mark.err.small') : t('mark.err.generic'),
      });
    }
  };

  const working = phase.kind === 'working';
  const idHint = !parsed.ok
    ? parsed.reason === 'tooLong'
      ? t('mark.id.tooLong')
      : parsed.reason === 'badHex'
        ? t('mark.id.badHex')
        : t('mark.id.hint')
    : t('mark.id.hint');

  return (
    <>
      <Entry
        no={1}
        label={t('mark.entry.image')}
        hint={t('mark.hint.image')}
        id="mark-image"
        state={ready ? 'done' : 'active'}
        meta={<ImageMeta state={img.state} showRoom={false} />}
      >
        <ImagePicker
          id="mark-image"
          state={img.state}
          onFile={img.load}
          onSample={img.loadSample}
          disabled={working}
        />
      </Entry>

      <Entry
        no={2}
        label={t('mark.entry.tag')}
        hint={t('mark.hint.tag')}
        id="mark-tag"
        state={key && parsed.ok ? 'done' : 'idle'}
      >
        <form
          class="mark-form"
          onSubmit={(e) => {
            e.preventDefault();
            void run();
          }}
        >
          <PasswordField
            id="mark-key"
            label={t('mark.key')}
            value={key}
            onInput={setKey}
            autoComplete="new-password"
            describedBy="mark-key-hint"
            disabled={working}
          />
          <p class="small muted field-hint" id="mark-key-hint">
            {t('mark.keyHint')}
          </p>
          <div class="field">
            <div class="row gap-s wrap field-row">
              <label class="field-label" for="mark-id">
                {t('mark.id')}
              </label>
              <Seg
                label={t('mark.id.format')}
                value={idMode}
                onChange={setIdMode}
                disabled={working}
                options={[
                  { v: 'text', label: t('mark.id.text') },
                  { v: 'hex', label: t('mark.id.hex') },
                ]}
              />
            </div>
            <input
              id="mark-id"
              class="input mono"
              value={idText}
              onInput={(e) => setIdText(e.currentTarget.value)}
              autoComplete="off"
              spellcheck={false}
              placeholder={idMode === 'text' ? 'ACME-07' : '0a 1b 2c 3d'}
              aria-invalid={idBad ? 'true' : undefined}
              aria-describedby="mark-id-count mark-id-hint"
              disabled={working}
            />
            <p
              class={`small mono ${idBad ? 'signal-text' : 'muted'}`}
              id="mark-id-count"
              data-testid="mark-id-count"
            >
              {t('mark.id.count', { n: num(parsed.count), max: num(MARK_MAX_ID_BYTES) })}
            </p>
            <p class={`small ${idBad ? 'signal-text' : 'muted'}`} id="mark-id-hint">
              {idHint}
            </p>
          </div>
          <StrengthSlider value={strength} onInput={setStrength} disabled={working} />
          <div class="seal-action">
            <button
              type="submit"
              class="btn btn--primary btn--big"
              aria-disabled={!canRun || working}
              data-testid="mark-btn"
            >
              {working ? (
                <span class="spinner spinner--s" aria-hidden="true" />
              ) : (
                <Icon name="image" />
              )}
              {working ? t('mark.working') : t('mark.action')}
            </button>
            <p class="small muted" aria-live="polite">
              {nudge && !canRun ? t('mark.blocked') : ''}
            </p>
            {phase.kind === 'error' && (
              <p class="error-line" role="alert">
                <Icon name="alert" size={18} />
                {phase.message}
              </p>
            )}
          </div>
        </form>
      </Entry>

      {phase.kind === 'done' && (
        <Entry
          no={3}
          label={t('mark.entry.result')}
          hint={t('mark.hint.result')}
          id="mark-result"
          state="done"
        >
          <h3 class="result-title" tabIndex={-1} ref={head}>
            {phase.out.verified ? t('mark.done') : t('mark.doneWeak')}
          </h3>
          <p class="row gap-s wrap">
            {phase.out.verified ? (
              <span class="badge" data-testid="mark-verified">
                <Icon name="check" size={14} />
                {t('mark.verified')}
              </span>
            ) : (
              <span class="badge badge--signal" data-testid="mark-unverified">
                <Icon name="alert" size={14} />
                {t('mark.unverified')}
              </span>
            )}
          </p>
          {!phase.out.verified && (
            <Note icon="alert" tone="signal">
              {t('mark.unverifiedHint')}
            </Note>
          )}
          <Compare
            before={phase.coverPreview}
            after={phase.out.preview}
            coverId={phase.coverId}
            stegoId={phase.out.markedId}
            total={phase.out.width * phase.out.height}
            noteKey="mark.heatmapNote"
          />
          <dl class="meta meta--row">
            <div>
              <dt>{t('result.psnr')}</dt>
              <dd data-testid="mark-psnr">
                {Number.isFinite(phase.out.psnr)
                  ? t('unit.dB', { n: num(phase.out.psnr, 1) })
                  : t('unit.inf')}
              </dd>
            </div>
            <div>
              <dt>{t('mark.id')}</dt>
              <dd class="truncate">{phase.idLabel}</dd>
            </div>
            <div>
              <dt>{t('mark.strength')}</dt>
              <dd>{t('mark.strengthValue', { n: num(phase.strength, 2) })}</dd>
            </div>
          </dl>
          <div class="row gap-s wrap">
            {pngUrl && (
              <a
                class="btn btn--primary"
                href={pngUrl}
                download={`${baseName(phase.name)}-marked.png`}
                data-testid="mark-download"
              >
                <Icon name="download" />
                {t('result.download')}
              </a>
            )}
            {jpegUrl && jpeg ? (
              <a
                class="btn btn--quiet"
                href={jpegUrl}
                download={`${baseName(phase.name)}-marked.jpg`}
                data-testid="mark-download-jpeg"
              >
                <Icon name="download" />
                {t('mark.downloadJpeg', { size: bytes(jpeg.size) })}
              </a>
            ) : null}
          </div>
          <p class="small muted">{t('mark.keyCleared')}</p>
        </Entry>
      )}
    </>
  );
}

type DetectPhase =
  | { kind: 'idle' }
  | { kind: 'working' }
  | { kind: 'fail' }
  | { kind: 'done'; r: WatermarkDetection };

function DetectPart({ img }: { img: Img }) {
  const { t, pct, num } = useI18n();
  const ready = img.state.status === 'ready' ? img.state : null;
  const [key, setKey] = useState('');
  const [phase, setPhase] = useState<DetectPhase>({ kind: 'idle' });
  const [nudge, setNudge] = useState(false);
  const out = useRef<HTMLDivElement>(null);

  useEffect(() => setPhase({ kind: 'idle' }), [ready?.info.id]);

  const run = async () => {
    if (!ready || !key) {
      setNudge(true);
      document.getElementById(!ready ? 'mark-check-image-choose' : 'mark-check-key')?.focus();
      return;
    }
    setNudge(false);
    setPhase({ kind: 'working' });
    try {
      const r = await engine().markDetect(ready.info.id, key);
      setPhase({ kind: 'done', r });
    } catch (e) {
      setPhase(isAbort(e) ? { kind: 'idle' } : { kind: 'fail' });
    } finally {
      setKey('');
      requestAnimationFrame(() => out.current?.focus());
    }
  };

  const working = phase.kind === 'working';
  const found = phase.kind === 'done' && phase.r.found && phase.r.id ? phase.r : null;
  const asText = found?.id ? idAsText(found.id) : null;

  return (
    <>
      <Entry
        no={1}
        label={t('mark.entry.image')}
        hint={t('mark.hint.checkImage')}
        id="mark-check-image"
        state={ready ? 'done' : 'active'}
        meta={<ImageMeta state={img.state} showRoom={false} />}
      >
        <ImagePicker id="mark-check-image" state={img.state} onFile={img.load} disabled={working} />
      </Entry>

      <Entry
        no={2}
        label={t('mark.key')}
        hint={t('mark.hint.checkKey')}
        id="mark-check-keyentry"
        state={key ? 'done' : 'idle'}
      >
        <form
          class="reveal-form"
          onSubmit={(e) => {
            e.preventDefault();
            void run();
          }}
        >
          <PasswordField
            id="mark-check-key"
            label={t('mark.key')}
            value={key}
            onInput={setKey}
            autoComplete="current-password"
            disabled={working}
          />
          <div class="seal-action">
            <button
              type="submit"
              class="btn btn--primary btn--big"
              aria-disabled={!ready || !key || working}
              data-testid="mark-check-btn"
            >
              {working ? (
                <span class="spinner spinner--s" aria-hidden="true" />
              ) : (
                <Icon name="eye" />
              )}
              {t('mark.check')}
            </button>
            <p class="small muted" aria-live="polite">
              {nudge && (!ready || !key) ? t('reveal.blocked') : ''}
            </p>
          </div>
        </form>
      </Entry>

      <Entry
        no={3}
        label={t('mark.entry.finding')}
        hint={t('mark.hint.finding')}
        id="mark-check-result"
        state={phase.kind === 'done' ? 'done' : 'idle'}
      >
        <div class="outcome" tabIndex={-1} ref={out} aria-live="polite" data-testid="mark-outcome">
          {phase.kind === 'idle' || phase.kind === 'working' ? (
            <p class="slip slip--empty muted">{t('mark.empty')}</p>
          ) : found?.id ? (
            <div class="slip">
              <p class="badge" data-testid="mark-found">
                <Icon name="check" size={14} />
                {t('mark.found')}
              </p>
              <dl class="meta meta--row">
                <div>
                  <dt>{t('mark.id')}</dt>
                  <dd data-testid="mark-found-id">{asText ?? toHex(found.id)}</dd>
                </div>
                {asText !== null && (
                  <div>
                    <dt>{t('mark.id.hex')}</dt>
                    <dd class="mono">{toHex(found.id)}</dd>
                  </div>
                )}
                <div>
                  <dt>{t('mark.confidence')}</dt>
                  <dd data-testid="mark-confidence">{pct(found.confidence, 0)}</dd>
                </div>
                <div>
                  <dt>ρ</dt>
                  <dd class="mono">{num(found.rho, 3)}</dd>
                </div>
              </dl>
              <p class="small muted">{t('mark.foundNote')}</p>
            </div>
          ) : (
            <div class="slip slip--fail" role="alert">
              <p class="slip-fail-title">
                <Icon name="cross" size={22} />
                {t('mark.notFound')}
              </p>
              <p class="small muted">{t('mark.notFoundHint')}</p>
            </div>
          )}
        </div>
      </Entry>
    </>
  );
}
