import { useEffect, useRef, useState } from 'preact/hooks';
import { useI18n } from '../i18n';
import { Icon, Logo } from './icons';

const KEY = 'sv.intro.v1';
const STEPS = [1, 2, 3, 4] as const;
const ICONS = { 2: 'image', 3: 'lock', 4: 'file' } as const;

export function introSeen(): boolean {
  try {
    return localStorage.getItem(KEY) === 'done';
  } catch {
    return true;
  }
}

function markSeen() {
  try {
    localStorage.setItem(KEY, 'done');
  } catch {
    /* ignore */
  }
}

/** First-run walkthrough: four short cards in a native modal dialog. Skippable; remembered. */
export function Walkthrough(props: { open: boolean; onClose: () => void }) {
  const { t } = useI18n();
  const ref = useRef<HTMLDialogElement>(null);
  const [i, setI] = useState(0);

  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (props.open && !d.open) {
      setI(0);
      d.showModal();
    } else if (!props.open && d.open) d.close();
  }, [props.open]);

  const close = () => {
    markSeen();
    props.onClose();
  };

  const step = STEPS[i] ?? 1;
  const last = i === STEPS.length - 1;
  return (
    <dialog
      ref={ref}
      class="walk"
      aria-labelledby="walk-title"
      aria-describedby="walk-body"
      onClose={close}
      onCancel={close}
    >
      <div class="walk-inner">
        <div class="walk-top">
          <span class="stamp">{t('walk.label')}</span>
          <span class="mono small muted">{t('walk.step', { n: i + 1, total: STEPS.length })}</span>
        </div>
        <div class="walk-art" aria-hidden="true">
          {step === 1 ? <Logo size={72} /> : <Icon name={ICONS[step]} size={56} />}
        </div>
        <h2 class="walk-title" id="walk-title">
          {t(`walk.${step}.title`)}
        </h2>
        <p class="walk-body" id="walk-body">
          {t(`walk.${step}.body`)}
        </p>
        <div class="walk-dots" aria-hidden="true">
          {STEPS.map((s, k) => (
            <span key={s} class={k === i ? 'on' : ''} />
          ))}
        </div>
        <div class="walk-actions">
          <button type="button" class="btn btn--quiet" onClick={close}>
            {t('walk.skip')}
          </button>
          <span class="grow" />
          {i > 0 && (
            <button type="button" class="btn btn--quiet" onClick={() => setI(i - 1)}>
              {t('walk.back')}
            </button>
          )}
          <button
            type="button"
            class="btn btn--primary"
            autoFocus
            onClick={() => (last ? close() : setI(i + 1))}
            data-testid="walk-next"
          >
            {last ? t('walk.done') : t('walk.next')}
            {!last && <Icon name="arrow" size={18} />}
          </button>
        </div>
      </div>
    </dialog>
  );
}
