import { applyI18n, t, type MessageKey } from '../i18n';
import { getBrowser } from '../shared/browser';
import {
  loadImageFromUrl,
  MAX_IMAGE_BYTES,
  baseNameFromUrl,
  type SourceResult,
} from '../shared/image-source';
import {
  FROM_MENU_PARAM,
  FROM_MENU_VALUE,
  type GetPendingResponse,
  type Handoff,
} from '../shared/messages';
import { WorkerError, type EngineClient } from '../shared/worker-client';
import type { LoadedInfo, WorkerErrorCode } from '../worker/protocol';
import { $, h, icon } from './dom';

export function initPage(): void {
  document.documentElement.lang = 'en';
  applyI18n();
}

export function errorMessage(code: WorkerErrorCode | string): string {
  const map: Partial<Record<string, MessageKey>> = {
    IMAGE_TOO_LARGE: 'errImageTooLarge',
    IMAGE_TOO_SMALL: 'errImageTooSmall',
    UNSUPPORTED_FORMAT: 'errUnsupported',
    BAD_INPUT: 'errUnsupported',
  };
  return t(map[code] ?? 'errInternal');
}

export function codeOf(e: unknown): WorkerErrorCode {
  return e instanceof WorkerError ? e.code : 'INTERNAL';
}

async function askForHandoff(): Promise<Handoff | null> {
  const params = new URLSearchParams(location.search);
  if (params.get(FROM_MENU_PARAM) !== FROM_MENU_VALUE) return null;
  const b = getBrowser();
  if (!b) return null;
  try {
    const r = (await b.runtime.sendMessage({ type: 'sv:get-pending' })) as
      GetPendingResponse | undefined;
    return r && r.ok ? r.handoff : null;
  } catch {
    return null;
  }
}

export interface Loaded {
  info: LoadedInfo;
  name: string;
}

type State =
  | { s: 'loading' }
  | { s: 'drop'; error?: string }
  | { s: 'blocked'; origin: string; pattern: string; srcUrl: string; denied?: boolean }
  | { s: 'loaded'; info: LoadedInfo; previewUrl: string; host?: string };

/**
 * The "where does the image come from" panel shared by the reveal and hide pages:
 * context-menu handoff, origin permission fallback, drag-drop, file picker and paste.
 */
export class SourcePanel {
  private state: State = { s: 'loading' };
  private previewUrl: string | null = null;
  private readonly fileInput: HTMLInputElement;

  constructor(
    private readonly root: HTMLElement,
    private readonly engine: EngineClient,
    private readonly onLoaded: (l: Loaded | null) => void,
  ) {
    this.fileInput = h('input', {
      type: 'file',
      accept: 'image/png,image/webp,image/bmp,image/gif,image/jpeg,.png,.webp,.bmp',
      class: 'visually-hidden',
      id: 'file-input',
      tabindex: '-1',
    });
    this.fileInput.addEventListener('change', () => {
      const f = this.fileInput.files?.[0];
      if (f) void this.useFile(f);
      this.fileInput.value = '';
    });
    document.addEventListener('paste', (ev) => {
      const f = Array.from(ev.clipboardData?.files ?? []).find((x) => x.type.startsWith('image/'));
      if (f) {
        ev.preventDefault();
        void this.useFile(f);
      }
    });
    document.addEventListener('dragover', (ev) => ev.preventDefault());
    document.addEventListener('drop', (ev) => {
      ev.preventDefault();
      const f = ev.dataTransfer?.files?.[0];
      if (f) void this.useFile(f);
    });
  }

  async start(): Promise<void> {
    this.render();
    const handoff = await askForHandoff();
    if (handoff) await this.useUrl(handoff.srcUrl);
    else this.set({ s: 'drop' });
  }

  private set(state: State): void {
    this.state = state;
    this.render();
  }

  private async useUrl(srcUrl: string): Promise<void> {
    this.set({ s: 'loading' });
    const b = getBrowser();
    const res: SourceResult = await loadImageFromUrl(srcUrl, {
      fetch: (u, init) => fetch(u, init),
      hasOrigin: (pattern) =>
        b ? b.permissions.contains({ origins: [pattern] }) : Promise.resolve(false),
    });
    if (res.ok) {
      let host: string | undefined;
      try {
        host = new URL(srcUrl).hostname || undefined;
      } catch {
        host = undefined;
      }
      await this.useBytes(res.bytes, res.name || baseNameFromUrl(srcUrl), host);
      return;
    }
    switch (res.reason) {
      case 'needs-permission':
        this.set({ s: 'blocked', origin: res.origin, pattern: res.pattern, srcUrl });
        return;
      case 'unsupported-scheme':
        this.set({ s: 'drop', error: t('srcUnsupported') });
        return;
      case 'too-large':
        this.set({ s: 'drop', error: t('srcTooLargeFile') });
        return;
      case 'http-error':
        this.set({ s: 'drop', error: t('srcHttpError', { status: res.status }) });
        return;
      case 'unreachable':
        this.set({ s: 'drop', error: t('srcUnreachable') });
        return;
    }
  }

  private async requestOrigin(pattern: string, srcUrl: string, origin: string): Promise<void> {
    const b = getBrowser();
    let granted: boolean;
    try {
      // Must run synchronously inside the click handler's user gesture.
      granted = b ? await b.permissions.request({ origins: [pattern] }) : false;
    } catch {
      granted = false;
    }
    if (granted) await this.useUrl(srcUrl);
    else this.set({ s: 'blocked', origin, pattern, srcUrl, denied: true });
  }

  private async useFile(f: File): Promise<void> {
    if (f.size > MAX_IMAGE_BYTES) {
      this.set({ s: 'drop', error: t('srcTooLargeFile') });
      return;
    }
    this.set({ s: 'loading' });
    const bytes = new Uint8Array(await f.arrayBuffer());
    await this.useBytes(bytes, f.name.replace(/\.[A-Za-z0-9]{1,5}$/, '') || 'image');
  }

  private async useBytes(bytes: Uint8Array, name: string, host?: string): Promise<void> {
    this.onLoaded(null);
    const preview = new Blob([bytes as BlobPart]);
    try {
      const info = await this.engine.call({ op: 'load', bytes });
      if (this.previewUrl) URL.revokeObjectURL(this.previewUrl);
      this.previewUrl = URL.createObjectURL(preview);
      this.set(
        host
          ? { s: 'loaded', info, previewUrl: this.previewUrl, host }
          : { s: 'loaded', info, previewUrl: this.previewUrl },
      );
      this.onLoaded({ info, name });
    } catch (e) {
      this.set({ s: 'drop', error: errorMessage(codeOf(e)) });
    }
  }

  private dropZone(): HTMLElement {
    const choose = h('button', { type: 'button', class: 'linklike' }, t('srcChoose'));
    choose.addEventListener('click', () => this.fileInput.click());
    const zone = h(
      'div',
      { class: 'drop', id: 'drop' },
      icon('drop', 'icon icon-lg'),
      h('p', { class: 'drop-title' }, t('srcDropTitle')),
      h('p', { class: 'drop-hint' }, t('srcDropHint'), ' ', choose, '.'),
      this.fileInput,
    );
    zone.addEventListener('dragenter', () => zone.classList.add('is-over'));
    zone.addEventListener('dragleave', () => zone.classList.remove('is-over'));
    zone.addEventListener('drop', () => zone.classList.remove('is-over'));
    return zone;
  }

  private render(): void {
    const st = this.state;
    const out: Node[] = [];
    this.root.setAttribute('aria-busy', st.s === 'loading' ? 'true' : 'false');
    if (st.s === 'loading') {
      out.push(
        h(
          'div',
          { class: 'source-loading' },
          h('span', { class: 'ticker', 'aria-hidden': 'true' }),
          h('p', {}, t('srcLoading')),
        ),
      );
    } else if (st.s === 'drop') {
      if (st.error)
        out.push(h('p', { class: 'notice notice-error', role: 'alert' }, icon('warn'), st.error));
      out.push(this.dropZone());
    } else if (st.s === 'blocked') {
      const allow = h(
        'button',
        { type: 'button', class: 'btn btn-primary', id: 'allow-site' },
        icon('key'),
        t('srcAllow', { origin: st.origin }),
      );
      allow.addEventListener(
        'click',
        () => void this.requestOrigin(st.pattern, st.srcUrl, st.origin),
      );
      out.push(
        h(
          'div',
          { class: 'blocked', role: 'region', 'aria-labelledby': 'blocked-h' },
          h('h2', { id: 'blocked-h' }, t('srcBlockedTitle')),
          h('p', {}, t('srcBlockedBody', { origin: st.origin })),
          st.denied
            ? h('p', { class: 'notice notice-error', role: 'alert' }, icon('warn'), t('srcDenied'))
            : null,
          h('div', { class: 'blocked-actions' }, allow),
          h('p', { class: 'fine' }, t('srcAllowNote')),
          h('p', { class: 'rule-label' }, t('srcOrDrop')),
        ),
        this.dropZone(),
      );
    } else {
      const change = h(
        'button',
        { type: 'button', class: 'btn btn-quiet', id: 'change-image' },
        t('srcChange'),
      );
      change.addEventListener('click', () => {
        this.onLoaded(null);
        this.set({ s: 'drop' });
      });
      const fmt = st.info.format === 'unknown' ? '' : st.info.format.toUpperCase();
      out.push(
        h(
          'figure',
          { class: 'specimen' },
          h('img', { src: st.previewUrl, alt: '', id: 'preview' }),
          h(
            'figcaption',
            {},
            h(
              'span',
              { class: 'mono', id: 'image-info' },
              t('srcInfo', { w: st.info.width, h: st.info.height, format: fmt }),
            ),
            st.host ? h('span', { class: 'fine' }, t('srcFrom', { host: st.host })) : null,
            change,
          ),
        ),
      );
      if (st.info.lossy) out.push(h('p', { class: 'notice' }, icon('warn'), t('lossyNote')));
    }
    this.root.replaceChildren(...out);
  }
}

export function byId<T extends HTMLElement>(id: string): T {
  return $(`#${id}`) as T;
}

/** Wire a Show/Hide toggle for one or more password inputs (ids listed in aria-controls). */
export function wirePasswordToggle(btn: HTMLButtonElement): void {
  btn.addEventListener('click', () => {
    const show = btn.getAttribute('aria-pressed') !== 'true';
    btn.setAttribute('aria-pressed', String(show));
    btn.textContent = t(show ? 'hidePassword' : 'showPassword');
    for (const id of (btn.getAttribute('aria-controls') ?? '').split(/\s+/)) {
      const input = document.getElementById(id);
      if (input instanceof HTMLInputElement) input.type = show ? 'text' : 'password';
    }
  });
}

const BAR_CELLS = 20;

/**
 * Progress as terminal log lines: the task, a text bar that fills in, and one line per
 * quarter reached. The bar is decorative; a visually hidden <progress> carries the value
 * for assistive technology, and the region stays aria-busy until the result replaces it.
 */
export function renderWorking(root: HTMLElement, label: string): (fraction: number) => void {
  const bar = h('progress', {
    max: '1',
    value: '0',
    'aria-label': label,
    class: 'visually-hidden',
  });
  const text = h('li', { class: 'log-bar', 'aria-hidden': 'true' });
  const log = h('ol', { class: 'log', id: 'work-log' }, h('li', {}, label));
  log.append(text);
  root.setAttribute('aria-busy', 'true');
  root.replaceChildren(h('div', { class: 'working' }, log, bar));
  let logged = 0;
  const draw = (f: number): void => {
    const filled = Math.round(f * BAR_CELLS);
    text.textContent = `[${'#'.repeat(filled)}${'.'.repeat(BAR_CELLS - filled)}] ${Math.floor(f * 100)}%`;
  };
  draw(0);
  return (f) => {
    const v = Math.max(0, Math.min(1, f));
    bar.value = v;
    draw(v);
    const quarter = Math.floor(v * 4);
    while (logged < quarter) {
      logged++;
      text.before(h('li', {}, t('progressDone', { pct: logged * 25 })));
    }
    if (v >= 1) root.setAttribute('aria-busy', 'false');
  };
}
