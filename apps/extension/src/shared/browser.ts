/**
 * Minimal, hand-written types for the WebExtension APIs this extension uses.
 * Chrome MV3 (`chrome.*`) and Firefox (`browser.*`) both return promises for these.
 * Keeping the surface explicit makes it easy to mock in tests and to audit.
 */

export interface MessageSender {
  id?: string;
  url?: string;
  tab?: { id?: number };
}

export interface ContextMenuInfo {
  menuItemId: string | number;
  srcUrl?: string;
  pageUrl?: string;
  mediaType?: string;
}

export interface Tab {
  id?: number;
  windowId?: number;
  url?: string;
}

export interface BrowserApi {
  runtime: {
    id: string;
    getURL(path: string): string;
    sendMessage(message: unknown): Promise<unknown>;
    onInstalled: { addListener(cb: () => void): void };
    onStartup?: { addListener(cb: () => void): void };
    onMessage: {
      addListener(
        cb: (
          msg: unknown,
          sender: MessageSender,
          sendResponse: (r: unknown) => void,
        ) => boolean | undefined,
      ): void;
    };
  };
  contextMenus: {
    create(props: { id: string; title: string; contexts: string[] }): unknown;
    removeAll(): Promise<void> | void;
    onClicked: { addListener(cb: (info: ContextMenuInfo, tab?: Tab) => void): void };
  };
  windows?: {
    create(props: {
      url: string;
      type?: 'popup' | 'normal';
      width?: number;
      height?: number;
      focused?: boolean;
    }): Promise<{ id?: number; tabs?: Tab[] }>;
  };
  tabs: {
    create(props: { url: string; active?: boolean }): Promise<Tab>;
    getCurrent?(): Promise<Tab | undefined>;
  };
  permissions: {
    contains(p: { origins: string[] }): Promise<boolean>;
    request(p: { origins: string[] }): Promise<boolean>;
  };
  i18n: {
    getMessage(name: string, subs?: string | string[]): string;
    getUILanguage(): string;
  };
}

/** `browser` in Firefox, `chrome` in Chromium. Undefined outside an extension (e.g. unit tests). */
export function getBrowser(): BrowserApi | undefined {
  const g = globalThis as unknown as { browser?: BrowserApi; chrome?: BrowserApi };
  if (g.browser?.runtime?.id) return g.browser;
  if (g.chrome?.runtime?.id) return g.chrome;
  return undefined;
}

export function requireBrowser(): BrowserApi {
  const b = getBrowser();
  if (!b) throw new Error('Not running inside a browser extension');
  return b;
}
