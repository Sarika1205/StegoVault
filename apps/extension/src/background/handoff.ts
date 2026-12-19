import type { BrowserApi, ContextMenuInfo, MessageSender } from '../shared/browser';
import {
  FROM_MENU_PARAM,
  FROM_MENU_VALUE,
  MENU_HIDE,
  MENU_REVEAL,
  isGetPendingRequest,
  type GetPendingResponse,
  type Handoff,
  type Mode,
} from '../shared/messages';

const TTL_MS = 60_000;

interface Entry {
  handoff: Handoff;
  expires: number;
}

/**
 * In-memory, one-shot handoff of a context-menu target to the extension page that was
 * opened for it. Keyed by the tab id of that page. Nothing is persisted.
 */
export class HandoffStore {
  private readonly entries = new Map<number, Entry>();
  private readonly waiters = new Map<number, (h: Handoff | null) => void>();

  constructor(private readonly now: () => number = Date.now) {}

  put(tabId: number, handoff: Handoff): void {
    const waiter = this.waiters.get(tabId);
    if (waiter) {
      this.waiters.delete(tabId);
      waiter(handoff);
      return;
    }
    this.prune();
    this.entries.set(tabId, { handoff, expires: this.now() + TTL_MS });
  }

  /** Returns and removes the handoff for `tabId`, waiting up to `waitMs` if it has not arrived yet. */
  take(tabId: number, waitMs: number): Promise<Handoff | null> {
    this.prune();
    const e = this.entries.get(tabId);
    if (e) {
      this.entries.delete(tabId);
      return Promise.resolve(e.handoff);
    }
    if (waitMs <= 0) return Promise.resolve(null);
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        if (this.waiters.get(tabId) === done) this.waiters.delete(tabId);
        resolve(null);
      }, waitMs);
      const done = (h: Handoff | null): void => {
        clearTimeout(timer);
        resolve(h);
      };
      this.waiters.get(tabId)?.(null);
      this.waiters.set(tabId, done);
    });
  }

  get size(): number {
    return this.entries.size;
  }

  private prune(): void {
    const t = this.now();
    for (const [k, v] of this.entries) if (v.expires <= t) this.entries.delete(k);
  }
}

/** Only http(s), data: and blob: image URLs are handed off; anything else is dropped. */
export function acceptableSrcUrl(src: string | undefined): src is string {
  if (!src || src.length > 8 * 1024 * 1024) return false;
  return /^(https?:|data:image\/|blob:)/i.test(src);
}

export function pagePath(mode: Mode, fromMenu: boolean): string {
  const base = mode === 'reveal' ? 'pages/reveal.html' : 'pages/hide.html';
  return fromMenu ? `${base}?${FROM_MENU_PARAM}=${FROM_MENU_VALUE}` : base;
}

/** True when `sender` is one of this extension's own pages (not a content script or another extension). */
export function isOwnPage(api: BrowserApi, sender: MessageSender): boolean {
  return (
    sender.id === api.runtime.id &&
    typeof sender.url === 'string' &&
    sender.url.startsWith(api.runtime.getURL(''))
  );
}

export interface Background {
  store: HandoffStore;
  /** Opens the page for `mode` and hands it `srcUrl`. Same path as a context-menu click. */
  open(mode: Mode, srcUrl: string, pageUrl?: string): Promise<void>;
  createMenus(): Promise<void>;
}

export function setupBackground(api: BrowserApi, store = new HandoffStore()): Background {
  const msg = (key: string, fallback: string): string => api.i18n.getMessage(key) || fallback;

  async function createMenus(): Promise<void> {
    await api.contextMenus.removeAll();
    api.contextMenus.create({
      id: MENU_REVEAL,
      title: msg('menuReveal', 'Reveal hidden message'),
      contexts: ['image'],
    });
    api.contextMenus.create({
      id: MENU_HIDE,
      title: msg('menuHide', 'Hide a message in this image'),
      contexts: ['image'],
    });
  }

  async function open(mode: Mode, srcUrl: string, pageUrl?: string): Promise<void> {
    if (!acceptableSrcUrl(srcUrl)) return;
    const url = api.runtime.getURL(pagePath(mode, true));
    const handoff: Handoff = pageUrl ? { mode, srcUrl, pageUrl } : { mode, srcUrl };
    let tabId: number | undefined;
    if (api.windows) {
      const win = await api.windows.create({
        url,
        type: 'popup',
        width: 560,
        height: 820,
        focused: true,
      });
      tabId = win.tabs?.[0]?.id;
    } else {
      tabId = (await api.tabs.create({ url, active: true })).id;
    }
    if (typeof tabId === 'number') store.put(tabId, handoff);
  }

  api.runtime.onInstalled.addListener(() => void createMenus());
  api.runtime.onStartup?.addListener(() => void createMenus());

  api.contextMenus.onClicked.addListener((info: ContextMenuInfo) => {
    const mode: Mode | null =
      info.menuItemId === MENU_REVEAL ? 'reveal' : info.menuItemId === MENU_HIDE ? 'hide' : null;
    if (!mode || !acceptableSrcUrl(info.srcUrl)) return;
    void open(mode, info.srcUrl, info.pageUrl);
  });

  api.runtime.onMessage.addListener((m, sender, sendResponse) => {
    if (!isGetPendingRequest(m)) return;
    const tabId = sender.tab?.id;
    if (!isOwnPage(api, sender) || typeof tabId !== 'number') {
      sendResponse({ ok: false } satisfies GetPendingResponse);
      return;
    }
    void store
      .take(tabId, 5000)
      .then((handoff) => sendResponse({ ok: true, handoff } satisfies GetPendingResponse));
    return true; // async response
  });

  return { store, open, createMenus };
}
