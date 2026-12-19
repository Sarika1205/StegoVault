import type { Estimate, RiskLevel } from '../engine/types';
import { useI18n } from '../i18n';
import { Blocks } from './parts';

const LEVELS: RiskLevel[] = ['low', 'moderate', 'high'];

/**
 * Live readings for the hide flow, drawn as a monospace HUD: capacity (a
 * block-character bar), estimated PSNR and detection risk. Numbers update as
 * you type; only changes in the verdict (risk level, fits / doesn't fit) are
 * announced to screen readers.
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
  const headId = `readings-h-${props.idSuffix}`;

  if (!props.hasImage || !e) {
    return (
      <aside class="readings readings--empty" aria-labelledby={headId}>
        <ReadingsHead id={headId} live={false} />
        <dl class="hud">
          {(['capacity', 'psnr', 'risk'] as const).map((k) => (
            <div class="hud-row" key={k}>
              <dt class="hud-label">{t(`readings.${k}`)}</dt>
              <dd class="hud-value muted" aria-hidden="true">
                --
              </dd>
            </div>
          ))}
        </dl>
        <p class="small muted">{t('readings.empty')}</p>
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
    <aside class={`readings${props.pending ? ' is-pending' : ''}`} aria-labelledby={headId}>
      <ReadingsHead id={headId} live />
      <dl class="hud">
        <div class={`hud-row${e.fits ? '' : ' is-over'}`}>
          <dt class="hud-label">{t('readings.capacity')}</dt>
          <dd class="hud-value">
            <span class="hud-num" data-testid="capacity-value">
              {t('readings.capacityValue', { used: bytes(used), total: bytes(e.capacity) })}
            </span>
            <Blocks fraction={ratio} />
            <span class="hud-sub" data-testid="fill-value">
              {e.fits ? (
                t('readings.fill', { pct: pct(ratio) })
              ) : (
                <strong class="danger">
                  {t('readings.over', { over: bytes(used - e.capacity) })}
                </strong>
              )}
            </span>
            {props.deniable && <span class="hud-sub muted">{t('readings.perMessage')}</span>}
          </dd>
        </div>
        <div class="hud-row">
          <dt class="hud-label">{t('readings.psnr')}</dt>
          <dd class="hud-value">
            <span class="hud-big" data-testid="psnr-value">
              {psnr}
            </span>
            <span class="hud-sub muted">{t('readings.psnrHint')}</span>
          </dd>
        </div>
        <div class="hud-row">
          <dt class="hud-label">{t('readings.risk')}</dt>
          <dd class="hud-value">
            <span class={`hud-big risk-word risk-word--${e.risk}`} data-testid="risk-value">
              {t(`risk.${e.risk}`)}
            </span>
            <span class="risk" aria-hidden="true">
              {LEVELS.map((l) => (
                <span
                  key={l}
                  class={`risk-seg risk-seg--${l}${LEVELS.indexOf(l) <= LEVELS.indexOf(e.risk) ? ' on' : ''}`}
                />
              ))}
            </span>
            <span class="hud-sub advice">{t(`risk.advice.${e.risk}`)}</span>
          </dd>
        </div>
      </dl>
      <p class="visually-hidden" role="status">
        {verdict}
      </p>
    </aside>
  );
}

function ReadingsHead({ id, live }: { id: string; live: boolean }) {
  const { t } = useI18n();
  return (
    <div class="readings-head">
      <h3 class="stamp" id={id}>
        {t('readings.title')}
      </h3>
      <span class={`live-dot mono${live ? ' is-live' : ''}`} aria-hidden="true">
        {live ? t('readings.live') : t('readings.idle')}
      </span>
    </div>
  );
}
