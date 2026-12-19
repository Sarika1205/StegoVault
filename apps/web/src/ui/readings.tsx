import type { Estimate, RiskLevel } from '../engine/types';
import { useI18n } from '../i18n';
import { BarFill } from './parts';

const LEVELS: RiskLevel[] = ['low', 'moderate', 'high'];

/**
 * Live instrument readings for the hide flow: capacity, estimated PSNR and
 * detection risk. Numbers update as you type; only changes in the verdict
 * (risk level, fits / doesn't fit) are announced to screen readers.
 */
export function Readings(props: {
  estimate: Estimate | null;
  hasImage: boolean;
  deniable: boolean;
  pending: boolean;
  idSuffix: string;
}) {
  const { t, num, pct, bytes } = useI18n();
  const e = props.estimate;

  if (!props.hasImage || !e) {
    return (
      <aside class="readings readings--empty" aria-labelledby={`readings-h-${props.idSuffix}`}>
        <ReadingsHead id={`readings-h-${props.idSuffix}`} />
        <p class="small muted">{t('readings.empty')}</p>
        <div class="gauge-ghost" aria-hidden="true">
          <span />
          <span />
          <span />
        </div>
      </aside>
    );
  }

  const used = Math.max(e.payloadBytes, e.decoyBytes);
  const ratio = e.capacity > 0 ? used / e.capacity : 1;
  const psnr = Number.isFinite(e.psnr) ? t('unit.dB', { n: num(e.psnr, 1) }) : t('unit.inf');
  const verdict = !e.fits
    ? t('readings.over', { over: bytes(used - e.capacity) })
    : `${t('readings.risk')}: ${t(`risk.${e.risk}`)}. ${t(`risk.advice.${e.risk}`)}`;

  return (
    <aside
      class={`readings${props.pending ? ' is-pending' : ''}`}
      aria-labelledby={`readings-h-${props.idSuffix}`}
    >
      <ReadingsHead id={`readings-h-${props.idSuffix}`} />
      <div class="reading">
        <div class="reading-head">
          <span class="reading-label">{t('readings.capacity')}</span>
          <span class="reading-value mono" data-testid="capacity-value">
            {t('readings.capacityValue', { used: bytes(used), total: bytes(e.capacity) })}
          </span>
        </div>
        <div class={`gauge${e.fits ? '' : ' is-over'}`} aria-hidden="true">
          <BarFill fraction={ratio} />
          <span class="gauge-mark" title="10%" />
        </div>
        <div class="gauge-scale mono" aria-hidden="true">
          <span>0</span>
          <span class="gauge-scale-mark">10%</span>
          <span>100%</span>
        </div>
        <p class="small mono" data-testid="fill-value">
          {e.fits ? (
            t('readings.fill', { pct: pct(ratio) })
          ) : (
            <strong class="signal">{t('readings.over', { over: bytes(used - e.capacity) })}</strong>
          )}
        </p>
        {props.deniable && <p class="small muted">{t('readings.perMessage')}</p>}
      </div>

      <div class="reading">
        <div class="reading-head">
          <span class="reading-label">{t('readings.psnr')}</span>
        </div>
        <p class="reading-big mono" data-testid="psnr-value">
          {psnr}
        </p>
        <p class="small muted">{t('readings.psnrHint')}</p>
      </div>

      <div class="reading">
        <div class="reading-head">
          <span class="reading-label">{t('readings.risk')}</span>
          <span
            class={`reading-value mono risk-word risk-word--${e.risk}`}
            data-testid="risk-value"
          >
            {t(`risk.${e.risk}`)}
          </span>
        </div>
        <div class="risk" aria-hidden="true">
          {LEVELS.map((l) => (
            <span
              key={l}
              class={`risk-seg risk-seg--${l}${l === e.risk ? ' on' : ''}${LEVELS.indexOf(l) < LEVELS.indexOf(e.risk) ? ' past' : ''}`}
            >
              {t(`risk.${l}`)}
            </span>
          ))}
        </div>
        <p class="advice">{t(`risk.advice.${e.risk}`)}</p>
      </div>
      <p class="visually-hidden" role="status">
        {verdict}
      </p>
    </aside>
  );
}

function ReadingsHead({ id }: { id: string }) {
  const { t } = useI18n();
  return (
    <div class="readings-head">
      <h3 class="stamp" id={id}>
        {t('readings.title')}
      </h3>
      <span class="live-dot mono" aria-hidden="true">
        {t('readings.live')}
      </span>
    </div>
  );
}
