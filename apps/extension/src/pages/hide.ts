import type { PasswordStrength, Payload } from '../engine/types';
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
const messageField = $('#message-field');
const fileField = $('#file-field');
const payloadFile = $('#payload-file') as HTMLInputElement;
const fileText = $('#file-text');
const decoy = $('#decoy') as HTMLDetailsElement;
const decoyPassword = $('#decoy-password') as HTMLInputElement;
const decoyMessage = $('#decoy-message') as HTMLTextAreaElement;
const decoyPwText = $('#decoy-pw-text');

let loaded: Loaded | null = null;
let estimate: Estimate | null = null;
let strength: PasswordStrength | null = null;
let resultUrl: string | null = null;
let file: Extract<Payload, { kind: 'file' }> | null = null;

function kind(): 'text' | 'file' {
  return (form.elements.namedItem('kind') as RadioNodeList).value === 'file' ? 'file' : 'text';
}

/** What will be hidden, or null when nothing has been entered yet. */
function realPayload(): Payload | null {
  if (kind() === 'file') return file;
  return message.value ? { kind: 'text', text: message.value } : null;
}

/** The decoy, when either decoy field has been filled in. */
function decoyInput(): { password: string; text: string } | null {
  if (!decoy.open || (!decoyPassword.value && !decoyMessage.value)) return null;
  return { password: decoyPassword.value, text: decoyMessage.value };
}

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
    const d = decoyInput();
    const e = await engine.call({
      op: 'estimate',
      payload: realPayload() ?? { kind: 'text', text: '' },
      ...(d ? { decoy: { kind: 'text', text: d.text } as const } : {}),
    });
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
decoyMessage.addEventListener('input', () => void refreshEstimate());
decoy.addEventListener('toggle', () => void refreshEstimate());
decoyPassword.addEventListener('input', () => {
  decoyPwText.textContent =
    decoyPassword.value && decoyPassword.value === password.value ? t('decoySamePw') : '';
  void refreshEstimate();
});
form.addEventListener('change', (ev) => {
  if ((ev.target as HTMLInputElement).name !== 'kind') return;
  const isFile = kind() === 'file';
  messageField.hidden = isFile;
  fileField.hidden = !isFile;
  void refreshEstimate();
});
payloadFile.addEventListener('change', () => {
  const f = payloadFile.files?.[0];
  file = null;
  fileText.textContent = '';
  if (!f) return void refreshEstimate();
  void f.arrayBuffer().then((buf) => {
    if (payloadFile.files?.[0] !== f) return;
    file = {
      kind: 'file',
      name: f.name,
      mime: f.type || 'application/octet-stream',
      bytes: new Uint8Array(buf),
    };
    fileText.textContent = t('fileChosen', { name: f.name, size: f.size.toLocaleString() });
    void refreshEstimate();
  });
});
password.addEventListener('input', () => void refreshStrength());
confirmPw.addEventListener('input', refreshConfirm);

function fail(key: MessageKey | string, focus?: HTMLElement): void {
  formError.hidden = false;
  formError.replaceChildren(icon('warn'), key);
  focus?.focus();
}

form.addEventListener('submit', (ev) => {
  ev.preventDefault();
  void submit();
});

async function submit(): Promise<void> {
  formError.hidden = true;
  if (!loaded) return;
  const payload = realPayload();
  if (!payload)
    return kind() === 'file' ? fail(t('hideNoFile'), payloadFile) : fail(t('hideEmpty'), message);
  const payloadInput = kind() === 'file' ? payloadFile : message;
  if (estimate && estimate.payloadBytes > estimate.capacity)
    return fail(t('hideTooLarge'), payloadInput);
  if (!strength || strength.blocked || !password.value) return fail(t('hideWeak'), password);
  if (password.value !== confirmPw.value) return fail(t('mismatch'), confirmPw);
  const d = decoyInput();
  if (d) {
    if (!d.password) return fail(t('decoyIncomplete'), decoyPassword);
    if (!d.text) return fail(t('decoyIncomplete'), decoyMessage);
    if (d.password === password.value) return fail(t('decoySamePw'), decoyPassword);
    const ds = await engine.call({ op: 'strength', password: d.password });
    if (ds.blocked) return fail(t('decoyWeak'), decoyPassword);
  }

  const name = safeFileName(loaded.name, 'image');
  button.disabled = true;
  const progress = renderWorking(result, t('hideWorking'));
  engine
    .call(
      {
        op: 'hide',
        password: password.value,
        payload,
        ...(d ? { decoy: { password: d.password, payload: { kind: 'text', text: d.text } } } : {}),
      },
      (f) => progress(f),
    )
    .then((r) => {
      password.value = '';
      confirmPw.value = '';
      decoyPassword.value = '';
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
      if (code === 'TOO_LARGE') fail(t('hideTooLarge'), payloadInput);
      else if (code === 'WEAK_PASSWORD') fail(t('hideWeak'), password);
      else if (code === 'SAME_PASSWORD') fail(t('decoySamePw'), decoyPassword);
      else fail(errorMessage(code));
    })
    .finally(() => {
      result.setAttribute('aria-busy', 'false');
      button.disabled = false;
    });
}
