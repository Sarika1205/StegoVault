import type { ComponentChildren } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import type { PasswordStrength, ProgressStage } from '../engine/types';
import { useI18n } from '../i18n';
import { Icon } from './icons';

/** A numbered notebook entry: number and stamp in the margin, body on the page. */
export function Entry(props: {
  no: number;
  label: string;
  id?: string;
  meta?: ComponentChildren;
  children: ComponentChildren;
  state?: 'idle' | 'done' | 'active';
}) {
  const { t, num } = useI18n();
  const headId = `${props.id ?? `entry-${props.no}`}-h`;
  return (
    <section class={`entry entry--${props.state ?? 'idle'}`} id={props.id} aria-labelledby={headId}>
      <header class="entry-margin">
        <span class="entry-no" aria-hidden="true">
          {num(props.no).padStart(2, '0')}
        </span>
        <h3 class="stamp" id={headId}>
          <span class="visually-hidden">{t('entry.no', { n: props.no })} — </span>
          {props.label}
        </h3>
        {props.meta && <div class="entry-meta">{props.meta}</div>}
      </header>
      <div class="entry-body">{props.children}</div>
    </section>
  );
}

/** Draws an ImageBitmap into a canvas, downscaled to at most `max` px on the long side. */
export function BitmapCanvas(props: {
  bitmap: ImageBitmap | null;
  max?: number;
  class?: string;
  label?: string;
  pixelated?: boolean;
}) {
  const ref = useRef<HTMLCanvasElement>(null);
  const max = props.max ?? 1600;
  useEffect(() => {
    const c = ref.current;
    const b = props.bitmap;
    if (!c || !b) return;
    const scale = Math.min(1, max / Math.max(b.width, b.height));
    c.width = Math.max(1, Math.round(b.width * scale));
    c.height = Math.max(1, Math.round(b.height * scale));
    const ctx = c.getContext('2d');
    if (!ctx) return;
    ctx.imageSmoothingEnabled = !props.pixelated;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(b, 0, 0, c.width, c.height);
  }, [props.bitmap, max, props.pixelated]);
  return (
    <canvas
      ref={ref}
      class={props.class}
      {...(props.label ? { role: 'img', 'aria-label': props.label } : { 'aria-hidden': 'true' })}
    />
  );
}

export function PasswordField(props: {
  id: string;
  label: string;
  value: string;
  onInput: (v: string) => void;
  autoComplete: 'new-password' | 'current-password';
  describedBy?: string;
  invalid?: boolean;
  disabled?: boolean;
}) {
  const { t } = useI18n();
  const [shown, setShown] = useState(false);
  return (
    <div class="field">
      <label class="field-label" for={props.id}>
        {props.label}
      </label>
      <div class="pw-row">
        <input
          id={props.id}
          class="input input--pw"
          {...({ type: shown ? 'text' : 'password' } as { type: 'password' })}
          value={props.value}
          onInput={(e) => props.onInput(e.currentTarget.value)}
          autoComplete={props.autoComplete}
          autoCapitalize="off"
          autoCorrect="off"
          spellcheck={false}
          aria-describedby={props.describedBy}
          aria-invalid={props.invalid ? 'true' : undefined}
          disabled={props.disabled}
        />
        <button
          type="button"
          class="icon-btn"
          aria-pressed={shown}
          aria-controls={props.id}
          aria-label={shown ? t('pw.hideIt') : t('pw.show')}
          title={shown ? t('pw.hideIt') : t('pw.show')}
          onClick={() => setShown(!shown)}
        >
          <Icon name={shown ? 'eyeOff' : 'eye'} />
        </button>
      </div>
    </div>
  );
}

export function StrengthMeter({ strength, id }: { strength: PasswordStrength | null; id: string }) {
  const { t } = useI18n();
  const score = strength?.score ?? -1;
  const advice = !strength
    ? t('pw.hint')
    : strength.blocked
      ? t('pw.advice.blocked')
      : score === 2
        ? t('pw.advice.fair')
        : t('pw.advice.good');
  return (
    <div
      class={`strength strength--${strength ? (strength.blocked ? 'blocked' : `s${score}`) : 'none'}`}
      id={id}
    >
      <div class="strength-ticks" aria-hidden="true">
        {[0, 1, 2, 3, 4].map((i) => (
          <span class={`tick${i <= score ? ' on' : ''}`} key={i} />
        ))}
      </div>
      <p class="strength-text" aria-live="polite">
        {strength && (
          <span class="mono strength-label">
            {t('pw.strength', { label: t(`pw.score.${strength.score}` as 'pw.score.0') })} ·{' '}
          </span>
        )}
        {advice}
      </p>
    </div>
  );
}

const STAGE_KEY: Record<
  ProgressStage,
  'stage.kdf' | 'stage.encrypt' | 'stage.embed' | 'stage.extract' | 'stage.decode'
> = {
  kdf: 'stage.kdf',
  encrypt: 'stage.encrypt',
  embed: 'stage.embed',
  extract: 'stage.extract',
  decode: 'stage.decode',
};

/** Staged progress: a row of stages, the current one with a bar. */
export function StageProgress(props: {
  stages: ProgressStage[];
  current: ProgressStage | null;
  fraction: number;
}) {
  const { t, pct } = useI18n();
  const idx = props.current ? props.stages.indexOf(props.current) : -1;
  const overall = props.stages.length
    ? (Math.max(0, idx) + (idx >= 0 ? props.fraction : 0)) / props.stages.length
    : 0;
  return (
    <div class="stages">
      <ol class="stage-list">
        {props.stages.map((s, i) => (
          <li
            class={`stage ${i < idx ? 'done' : i === idx ? 'now' : 'todo'}`}
            key={s}
            aria-current={i === idx ? 'step' : undefined}
          >
            <Icon name={i < idx ? 'check' : 'empty'} size={16} />
            <span>{t(STAGE_KEY[s])}</span>
          </li>
        ))}
      </ol>
      <div
        class="bar"
        role="progressbar"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(overall * 100)}
        aria-valuetext={
          props.current
            ? t('stage.progress', {
                stage: t(STAGE_KEY[props.current]),
                pct: pct(props.fraction, 0),
              })
            : undefined
        }
      >
        <BarFill fraction={overall} />
      </div>
      {props.current === 'kdf' && <p class="small muted">{t('stage.kdfNote')}</p>}
    </div>
  );
}

/** Width set via CSSOM (allowed by the CSP), never via a style attribute. */
export function BarFill({ fraction, class: cls }: { fraction: number; class?: string }) {
  const ref = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    ref.current?.style.setProperty('--f', String(Math.max(0, Math.min(1, fraction))));
  }, [fraction]);
  return <span ref={ref} class={`bar-fill${cls ? ` ${cls}` : ''}`} />;
}

export function Note(props: {
  icon?: 'alert' | 'file' | 'lock' | 'mask';
  tone?: 'signal' | 'plain';
  children: ComponentChildren;
  id?: string;
}) {
  return (
    <div class={`note note--${props.tone ?? 'plain'}`} id={props.id}>
      <Icon name={props.icon ?? 'alert'} size={18} />
      <div>{props.children}</div>
    </div>
  );
}
