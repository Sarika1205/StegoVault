import { useI18n } from '../i18n';
import { Icon } from './icons';

const REPO = 'https://github.com/Sarika1205/hide-text-in-image-steganography-lsb-xor';

const STEPS = [
  { n: 1, icon: 'key' },
  { n: 2, icon: 'lock' },
  { n: 3, icon: 'image' },
  { n: 4, icon: 'eye' },
] as const;

export function HowPage() {
  const { t } = useI18n();
  return (
    <div class="page-grid page-grid--narrow" data-page="how">
      <div class="col-main prose">
        <p class="lede-s">{t('how.lede')}</p>
        <ol class="how-steps">
          {STEPS.map((s) => (
            <li key={s.n} class="how-step">
              <span class="how-n" aria-hidden="true">
                {s.n}
              </span>
              <div>
                <h3 class="how-title">
                  <Icon name={s.icon} size={20} />
                  {t(`how.${s.n}.title` as 'how.1.title')}
                </h3>
                <p>{t(`how.${s.n}.body` as 'how.1.body')}</p>
              </div>
            </li>
          ))}
        </ol>
        <FlowFigure />
        <p class="row gap-m wrap small">
          <a class="ink-link" href={`${REPO}/blob/main/docs/FORMAT.md`} rel="noopener noreferrer">
            {t('how.spec')}
          </a>
          <a class="ink-link" href={REPO} rel="noopener noreferrer">
            {t('how.source')}
          </a>
        </p>

        <Survives />

        <section class="limits" aria-labelledby="limits-h">
          <h3 class="stamp stamp--signal" id="limits-h">
            {t('limits.title')}
          </h3>
          <ul>
            {[1, 2, 3, 4, 5].map((i) => (
              <li key={i}>{t(`limits.${i}` as 'limits.1')}</li>
            ))}
          </ul>
        </section>
      </div>
    </div>
  );
}

/** [row key, hidden message survives, mark survives] — docs/WATERMARK.md §8 and FORMAT §1. */
const SURVIVES = [
  ['png', true, true],
  ['jpeg', false, true],
  ['webp', false, true],
  ['resize', false, true],
  ['both', false, true],
  ['crop', false, false],
  ['rotate', false, false],
] as const;

function Survives() {
  const { t } = useI18n();
  const cell = (ok: boolean) => (
    <td class="mono">
      <span class={`flag${ok ? '' : ' flag--on'}`}>
        <Icon name={ok ? 'check' : 'cross'} size={14} />
        {ok ? t('survive.yes') : t('survive.no')}
      </span>
    </td>
  );
  return (
    <section class="survives" aria-labelledby="survives-h">
      <h3 class="stamp" id="survives-h">
        {t('survive.title')}
      </h3>
      <table class="ledger" data-testid="survives-table">
        <thead>
          <tr>
            <th scope="col">{t('survive.change')}</th>
            <th scope="col">{t('survive.stealth')}</th>
            <th scope="col">{t('survive.mark')}</th>
          </tr>
        </thead>
        <tbody>
          {SURVIVES.map(([k, stealth, mark]) => (
            <tr key={k}>
              <th scope="row">{t(`survive.row.${k}` as 'survive.row.png')}</th>
              {cell(stealth)}
              {cell(mark)}
            </tr>
          ))}
        </tbody>
      </table>
      <p class="small muted">{t('survive.note')}</p>
    </section>
  );
}

/** A hand-drawn-style diagram of the pipeline (static SVG, no text baked in beyond mono labels). */
function FlowFigure() {
  return (
    <figure class="flow" aria-hidden="true">
      <svg
        viewBox="0 0 640 120"
        class="flow-svg"
        fill="none"
        stroke="currentColor"
        stroke-width="1.5"
        stroke-linecap="round"
        stroke-linejoin="round"
      >
        <g class="flow-box">
          <rect x="8" y="34" width="112" height="52" rx="2" />
          <rect x="176" y="34" width="112" height="52" rx="2" />
          <rect x="344" y="34" width="112" height="52" rx="2" />
          <rect x="512" y="34" width="120" height="52" rx="2" />
        </g>
        <path d="M120 60h52m-8-6 8 6-8 6M288 60h52m-8-6 8 6-8 6M456 60h52m-8-6 8 6-8 6" />
        <g class="flow-txt" stroke="none" fill="currentColor">
          <text x="64" y="65" text-anchor="middle">
            password
          </text>
          <text x="232" y="65" text-anchor="middle">
            scrypt → key
          </text>
          <text x="400" y="65" text-anchor="middle">
            AES-256-GCM
          </text>
          <text x="572" y="65" text-anchor="middle">
            ±1 in LSBs
          </text>
          <text x="64" y="24" text-anchor="middle" class="flow-n">
            01
          </text>
          <text x="232" y="24" text-anchor="middle" class="flow-n">
            02
          </text>
          <text x="400" y="24" text-anchor="middle" class="flow-n">
            03
          </text>
          <text x="572" y="24" text-anchor="middle" class="flow-n">
            04
          </text>
        </g>
        <g class="flow-dots" stroke="none">
          {Array.from({ length: 18 }, (_, i) => (
            <rect
              key={i}
              x={522 + ((i * 37) % 100)}
              y={96 + ((i * 11) % 16)}
              width="3"
              height="3"
            />
          ))}
        </g>
      </svg>
    </figure>
  );
}
