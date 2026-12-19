import { useEffect, useRef, useState } from 'preact/hooks';
import { engine } from '../engine/client';
import type { AnalysisReport } from '../engine/types';
import { useI18n } from '../i18n';
import { Icon } from './icons';
import { BitmapCanvas } from './parts';

/** Before/after comparison with a draggable, keyboard-operable divider, and a changed-pixel map. */
export function Compare(props: {
  before: ImageBitmap | null;
  after: ImageBitmap | null;
  coverId: string;
  stegoId: string;
  total: number;
  /** Caption under the changed-pixel map. */
  noteKey?: 'result.heatmapNote' | 'mark.heatmapNote';
}) {
  const { t, num } = useI18n();
  const [view, setView] = useState<'compare' | 'heatmap'>('compare');
  const [pos, setPos] = useState(50);
  const [heat, setHeat] = useState<{ preview: ImageBitmap | null; changed: number } | null>(null);
  const [heatErr, setHeatErr] = useState(false);
  const box = useRef<HTMLDivElement>(null);

  useEffect(() => {
    box.current?.style.setProperty('--pos', `${pos}%`);
  }, [pos, view]);

  useEffect(() => {
    const ctl = new AbortController();
    setHeat(null);
    setHeatErr(false);
    engine()
      .heatmap(props.coverId, props.stegoId, 255, { signal: ctl.signal })
      .then(setHeat)
      .catch(() => !ctl.signal.aborted && setHeatErr(true));
    return () => ctl.abort();
  }, [props.coverId, props.stegoId]);

  return (
    <div class="compare-block">
      <div class="seg" role="group" aria-label={t('result.view')}>
        <button
          type="button"
          class="seg-btn"
          aria-pressed={view === 'compare'}
          onClick={() => setView('compare')}
        >
          <Icon name="eye" size={18} />
          {t('result.compare')}
        </button>
        <button
          type="button"
          class="seg-btn"
          aria-pressed={view === 'heatmap'}
          onClick={() => setView('heatmap')}
          data-testid="heatmap-toggle"
        >
          <Icon name="image" size={18} />
          {t('result.heatmap')}
        </button>
      </div>

      {view === 'compare' ? (
        <div class="compare print" ref={box} data-testid="compare">
          <BitmapCanvas bitmap={props.before} class="compare-img" label={t('result.before')} />
          <div class="compare-after">
            <BitmapCanvas bitmap={props.after} class="compare-img" label={t('result.after')} />
          </div>
          <span class="compare-tag compare-tag--l mono" aria-hidden="true">
            {t('result.before')}
          </span>
          <span class="compare-tag compare-tag--r mono" aria-hidden="true">
            {t('result.after')}
          </span>
          <input
            class="compare-range"
            type="range"
            min={0}
            max={100}
            step={1}
            value={pos}
            aria-label={t('result.slider')}
            aria-valuetext={`${t('result.before')} ${pos}% · ${t('result.after')} ${100 - pos}%`}
            onInput={(e) => setPos(Number(e.currentTarget.value))}
          />
          <span class="compare-track" aria-hidden="true">
            <span class="compare-handle">
              <span class="compare-knob" />
            </span>
          </span>
        </div>
      ) : (
        <figure class="heat print" data-testid="heatmap">
          {heat ? (
            <BitmapCanvas
              bitmap={heat.preview}
              max={2400}
              class="compare-img"
              label={t('result.heatmap')}
              pixelated
            />
          ) : heatErr ? (
            <p class="error-line" role="alert">
              <Icon name="alert" size={18} />
              {t('detect.error')}
            </p>
          ) : (
            <div class="skeleton" role="status">
              <span class="spinner" aria-hidden="true" />
            </div>
          )}
          {heat && (
            <figcaption class="small mono">
              {t(props.noteKey ?? 'result.heatmapNote', {
                changed: num(heat.changed),
                total: num(props.total),
              })}
            </figcaption>
          )}
        </figure>
      )}
    </div>
  );
}

function fmtP(p: number): string {
  if (p < 0.001) return '<0.001';
  return p.toFixed(3);
}

/** Chi-square and RS on the cover and the result, with a plain-language verdict. */
export function Detectability(props: { coverId: string; stegoId: string }) {
  const { t, pct } = useI18n();
  const [data, setData] = useState<{ cover: AnalysisReport; stego: AnalysisReport } | null>(null);
  const [err, setErr] = useState(false);

  useEffect(() => {
    const ctl = new AbortController();
    setData(null);
    setErr(false);
    Promise.all([
      engine().analyze(props.coverId, { signal: ctl.signal }),
      engine().analyze(props.stegoId, { signal: ctl.signal }),
    ])
      .then(([cover, stego]) => setData({ cover, stego }))
      .catch(() => !ctl.signal.aborted && setErr(true));
    return () => ctl.abort();
  }, [props.coverId, props.stegoId]);

  const flag = (s: boolean) => (
    <span class={`flag ${s ? 'flag--on' : ''}`}>
      <Icon name={s ? 'alert' : 'check'} size={14} />
      {s ? t('detect.flagged') : t('detect.clear')}
    </span>
  );

  return (
    <section class="detect" aria-labelledby="detect-h" aria-busy={!data && !err}>
      <h4 class="sub-h" id="detect-h">
        {t('detect.title')}
      </h4>
      {err ? (
        <p class="error-line" role="alert">
          <Icon name="alert" size={18} />
          {t('detect.error')}
        </p>
      ) : !data ? (
        <p class="small muted loading-line" role="status">
          <span class="spinner spinner--s" aria-hidden="true" />
          {t('detect.loading')}
        </p>
      ) : (
        <>
          <table class="ledger" data-testid="detect-table">
            <thead>
              <tr>
                <th scope="col">{t('detect.test')}</th>
                <th scope="col">{t('detect.cover')}</th>
                <th scope="col">{t('detect.stego')}</th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <th scope="row">
                  {t('detect.chi')}
                  <span class="cell-note">{t('detect.chiExplain')}</span>
                </th>
                <td class="mono">
                  {t('detect.chiValue', { p: fmtP(data.cover.chiSquare.pValue) })}
                  {flag(data.cover.chiSquare.suspicious)}
                </td>
                <td class="mono">
                  {t('detect.chiValue', { p: fmtP(data.stego.chiSquare.pValue) })}
                  {flag(data.stego.chiSquare.suspicious)}
                </td>
              </tr>
              <tr>
                <th scope="row">
                  {t('detect.rs')}
                  <span class="cell-note">{t('detect.rsExplain')}</span>
                </th>
                <td class="mono">
                  {t('detect.rsValue', { rate: pct(data.cover.rs.estimatedRate) })}
                  {flag(data.cover.rs.suspicious)}
                </td>
                <td class="mono">
                  {t('detect.rsValue', { rate: pct(data.stego.rs.estimatedRate) })}
                  {flag(data.stego.rs.suspicious)}
                </td>
              </tr>
            </tbody>
          </table>
          <p class="verdict" role="status">
            {data.stego.chiSquare.suspicious || data.stego.rs.suspicious
              ? t('detect.verdict.flagged')
              : t('detect.verdict.clean')}
          </p>
        </>
      )}
    </section>
  );
}
