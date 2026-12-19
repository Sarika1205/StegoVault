import type { PasswordStrength } from '../engine/types';
import { t, type MessageKey } from '../i18n';
import { EngineClient } from '../shared/worker-client';
import type { Estimate } from '../worker/protocol';
import {
  SourcePanel,
  codeOf,
  errorMessage,
  initPage,
  renderWorking,
  wirePasswordToggle,
  type Loaded,
} from './common';
import { $, h, icon, safeFileName } from './dom';

initPage();

const engine = new EngineClient();
const form = $('#hide-form') as HTMLFormElement;
const message = $('#message') as HTMLTextAreaElement;
const password = $('#password') as HTMLInputElement;
const confirmPw = $('#confirm') as HTMLInputElement;
const button = $('#hide-btn') as HTMLButtonElement;
const formError = $('#form-error');
const result = $('#result');
const capFill = $('#cap-fill');
const capValue = $('#cap-value');
const psnrValue = $('#psnr-value');
const riskLevel = $('#risk-level');
const riskAdvice = $('#risk-advice');
const strengthBar = $('.strength');
const strengthText = $('#strength-text');
const confirmText = $('#confirm-text');

let loaded: Loaded | null = null;
let estimate: Estimate | null = null;
let strength: PasswordStrength | null = null;
let resultUrl: string | null = null;

wirePasswordToggle($('.pw-toggle') as HTMLButtonElement);

const source = new SourcePanel($('#source'), engine, (l) => {
  loaded = l;
  form.hidden = !l;
  result.replaceChildren();
  if (l) {
    void refreshEstimate();
    message.focus();
  }
});
void source.start();

/** Coalesce rapid keystrokes: at most one estimate in flight, always ending on the latest text. */
let estimateSeq = 0;
async function refreshEstimate(): Promise<void> {
  if (!loaded) return;
  const seq = ++estimateSeq;
  try {
    const e = await engine.call({ op: 'estimate', payload: { kind: 'text', text: message.value } });
    if (seq !== estimateSeq) return;
    estimate = e;
    renderEstimate(e);
  } catch {
    /* image changed underneath; the next load re-runs this */
  }
}

function renderEstimate(e: Estimate): void {
  const ratio = e.capacity > 0 ? e.payloadBytes / e.capacity : 1;
  capFill.style.inlineSize = `${Math.min(100, ratio * 100).toFixed(1)}%`;
  capFill.dataset.over = String(ratio > 1);
  capValue.textContent = t('meterCapacityValue', {
    used: e.payloadBytes.toLocaleString(),
    cap: e.capacity.toLocaleString(),
  });
  psnrValue.textContent = Number.isFinite(e.psnr)
    ? t('meterPsnrValue', { db: e.psnr.toFixed(1) })
    : '∞';
  const key: Record<Estimate['risk']['level'], MessageKey> = {
    low: 'riskLow',
    moderate: 'riskModerate',
    high: 'riskHigh',
  };
  riskLevel.dataset.level = e.risk.level;
  riskLevel.textContent = t(key[e.risk.level]);
  riskAdvice.textContent = e.risk.advice;
}

/** "Fair. Add another word." without repeating the label when the feedback already says it. */
function strengthLine(label: string, feedback: string): string {
  const f = feedback.trim();
  if (!f || f.replace(/\.$/, '').toLowerCase() === label.toLowerCase()) return `${label}.`;
  return `${label}. ${f}`;
}

let strengthSeq = 0;
async function refreshStrength(): Promise<void> {
  const seq = ++strengthSeq;
  const s = await engine.call({ op: 'strength', password: password.value });
  if (seq !== strengthSeq) return;
  strength = s;
  strengthBar.dataset.score = password.value ? String(s.score) : '';
  strengthText.textContent = password.value
    ? strengthLine(t(`strength${s.score}` as MessageKey), s.feedback)
    : '';
  refreshConfirm();
}

function refreshConfirm(): void {
  confirmText.textContent =
    confirmPw.value && confirmPw.value !== password.value ? t('mismatch') : '';
}

message.addEventListener('input', () => void refreshEstimate());
password.addEventListener('input', () => void refreshStrength());
confirmPw.addEventListener('input', refreshConfirm);

function fail(key: MessageKey | string, focus?: HTMLElement): void {
  formError.hidden = false;
  formError.replaceChildren(icon('warn'), key);
  focus?.focus();
}

form.addEventListener('submit', (ev) => {
  ev.preventDefault();
  formError.hidden = true;
  if (!loaded) return;
  if (!message.value) return fail(t('hideEmpty'), message);
  if (estimate && estimate.payloadBytes > estimate.capacity)
    return fail(t('hideTooLarge'), message);
  if (!strength || strength.blocked || !password.value) return fail(t('hideWeak'), password);
  if (password.value !== confirmPw.value) return fail(t('mismatch'), confirmPw);

  const name = safeFileName(loaded.name, 'image');
  button.disabled = true;
  const progress = renderWorking(result, t('hideWorking'));
  engine
    .call(
      { op: 'hide', password: password.value, payload: { kind: 'text', text: message.value } },
      (f) => progress(f),
    )
    .then((r) => {
      password.value = '';
      confirmPw.value = '';
      strengthBar.dataset.score = '';
      strengthText.textContent = '';
      if (resultUrl) URL.revokeObjectURL(resultUrl);
      resultUrl = URL.createObjectURL(new Blob([r.png as BlobPart], { type: 'image/png' }));
      const fileName = `${name}.png`;
      result.replaceChildren(
        h(
          'div',
          { class: 'found' },
          h('h2', {}, t('hideDone')),
          h(
            'p',
            { class: 'mono', id: 'hide-stats' },
            t('hideStats', {
              psnr: Number.isFinite(r.psnr) ? r.psnr.toFixed(1) : '∞',
              changed: r.changedSlots.toLocaleString(),
            }),
          ),
          h(
            'a',
            { class: 'btn btn-primary', href: resultUrl, download: fileName, id: 'download-png' },
            icon('download'),
            `${t('download')} ${fileName}`,
          ),
          h(
            'ul',
            { class: 'notes' },
            h('li', {}, t('notePageUnchanged')),
            h('li', {}, t('noteRecompress')),
          ),
        ),
      );
      ($('#download-png') as HTMLAnchorElement).focus();
    })
    .catch((e: unknown) => {
      const code = codeOf(e);
      result.replaceChildren();
      if (code === 'TOO_LARGE') fail(t('hideTooLarge'), message);
      else if (code === 'WEAK_PASSWORD') fail(t('hideWeak'), password);
      else if (code === 'SAME_PASSWORD') fail(t('hideSamePw'), password);
      else fail(errorMessage(code));
    })
    .finally(() => {
      button.disabled = false;
    });
});
