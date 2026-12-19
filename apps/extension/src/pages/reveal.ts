import type { Payload } from '../engine/types';
import { t } from '../i18n';
import { EngineClient } from '../shared/worker-client';
import {
  SourcePanel,
  codeOf,
  errorMessage,
  initPage,
  renderWorking,
  wirePasswordToggle,
} from './common';
import { $, h, icon } from './dom';
import { scrambleInto } from './scramble';

initPage();

const engine = new EngineClient();
const form = $('#reveal-form') as HTMLFormElement;
const password = $('#password') as HTMLInputElement;
const button = $('#reveal-btn') as HTMLButtonElement;
const result = $('#result');
let downloadUrl: string | null = null;

wirePasswordToggle($('.pw-toggle') as HTMLButtonElement);

const source = new SourcePanel($('#source'), engine, (loaded) => {
  form.hidden = !loaded;
  result.replaceChildren();
  if (loaded) password.focus();
});
void source.start();

function showPayload(p: Payload): void {
  if (downloadUrl) URL.revokeObjectURL(downloadUrl);
  downloadUrl = null;
  if (p.kind === 'text') {
    const copy = h(
      'button',
      { type: 'button', class: 'btn', id: 'copy-btn' },
      icon('copy'),
      t('copy'),
    );
    copy.addEventListener('click', () => {
      void navigator.clipboard.writeText(p.text).then(() => {
        copy.replaceChildren(icon('copy'), t('copied'));
      });
    });
    const pre = h('pre', { class: 'found-text', id: 'found-text', tabindex: '0' });
    result.replaceChildren(
      h(
        'div',
        { class: 'found' },
        h('h2', {}, t('revealText')),
        pre,
        h('div', { class: 'row' }, copy),
      ),
    );
    scrambleInto(pre, p.text, result);
    return;
  }
  const name = p.name; // already passed through the core's safeFileName in the worker
  downloadUrl = URL.createObjectURL(
    new Blob([p.bytes as BlobPart], { type: 'application/octet-stream' }),
  );
  result.replaceChildren(
    h(
      'div',
      { class: 'found' },
      h('h2', {}, t('revealFile')),
      h('p', { class: 'mono' }, icon('file'), ` ${name} · ${p.bytes.length.toLocaleString()} B`),
      h(
        'a',
        { class: 'btn', href: downloadUrl, download: name, id: 'download-file' },
        icon('download'),
        t('download'),
      ),
    ),
  );
}

form.addEventListener('submit', (ev) => {
  ev.preventDefault();
  const pw = password.value;
  if (!pw) {
    password.focus();
    return;
  }
  button.disabled = true;
  const progress = renderWorking(result, t('revealWorking'));
  engine
    .call({ op: 'reveal', password: pw }, (f) => progress(f))
    .then((payload) => {
      result.setAttribute('aria-busy', 'false');
      password.value = '';
      showPayload(payload);
    })
    .catch((e: unknown) => {
      result.setAttribute('aria-busy', 'false');
      const code = codeOf(e);
      if (code === 'NO_MESSAGE') {
        result.replaceChildren(
          h(
            'div',
            { class: 'notice notice-error', role: 'alert', id: 'nothing-found' },
            icon('warn'),
            h('span', {}, h('strong', {}, t('revealNothing')), ' ', t('revealNothingHint')),
          ),
        );
      } else {
        result.replaceChildren(
          h('p', { class: 'notice notice-error', role: 'alert' }, icon('warn'), errorMessage(code)),
        );
      }
      password.select();
    })
    .finally(() => {
      button.disabled = false;
    });
});
