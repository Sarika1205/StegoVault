import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  HandoffStore,
  acceptableSrcUrl,
  isOwnPage,
  pagePath,
  setupBackground,
} from '../src/background/handoff';
import type { BrowserApi, ContextMenuInfo, MessageSender, Tab } from '../src/shared/browser';
import { MENU_HIDE, MENU_REVEAL } from '../src/shared/messages';

const EXT = 'chrome-extension://abcdefghijklmnop/';

function mockBrowser(opts: { windows?: boolean } = {}) {
  const listeners = {
    installed: [] as (() => void)[],
    clicked: [] as ((info: ContextMenuInfo, tab?: Tab) => void)[],
    message: [] as ((
      m: unknown,
      s: MessageSender,
      r: (x: unknown) => void,
    ) => boolean | undefined)[],
  };
  let nextTab = 100;
  const menus: { id: string; title: string; contexts: string[] }[] = [];
  const api = {
    runtime: {
      id: 'abcdefghijklmnop',
      getURL: (p: string) => EXT + p,
      sendMessage: vi.fn(),
      onInstalled: { addListener: (cb: () => void) => listeners.installed.push(cb) },
      onMessage: {
        addListener: (cb: (typeof listeners.message)[number]) => listeners.message.push(cb),
      },
    },
    contextMenus: {
      create: vi.fn((p: { id: string; title: string; contexts: string[] }) => menus.push(p)),
      removeAll: vi.fn(async () => {
        menus.length = 0;
      }),
      onClicked: {
        addListener: (cb: (typeof listeners.clicked)[number]) => listeners.clicked.push(cb),
      },
    },
    windows:
      opts.windows === false
        ? undefined
        : {
            create: vi.fn(
              async (p: { url: string }) => (void p, { id: 1, tabs: [{ id: nextTab++ }] }),
            ),
          },
    tabs: { create: vi.fn(async (p: { url: string }) => (void p, { id: nextTab++ })) },
    permissions: { contains: vi.fn(async () => false), request: vi.fn(async () => false) },
    i18n: {
      getMessage: (k: string) => (k === 'menuReveal' ? 'Reveal hidden message' : ''),
      getUILanguage: () => 'en',
    },
  } satisfies BrowserApi;
  return { api, listeners, menus };
}

function ask(
  listeners: ReturnType<typeof mockBrowser>['listeners'],
  sender: MessageSender,
  msg: unknown = { type: 'sv:get-pending' },
): Promise<unknown> {
  return new Promise((resolve) => {
    const r = listeners.message[0]?.(msg, sender, resolve);
    if (r !== true) setTimeout(() => resolve('no-async-response'), 0);
  });
}

describe('HandoffStore', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('is one-shot', async () => {
    const s = new HandoffStore();
    s.put(7, { mode: 'reveal', srcUrl: 'https://a.example/x.png' });
    await expect(s.take(7, 0)).resolves.toEqual({
      mode: 'reveal',
      srcUrl: 'https://a.example/x.png',
    });
    await expect(s.take(7, 0)).resolves.toBeNull();
  });

  it('waits for a handoff that arrives after the page asks', async () => {
    const s = new HandoffStore();
    const p = s.take(3, 5000);
    s.put(3, { mode: 'hide', srcUrl: 'data:image/png;base64,AA==' });
    await expect(p).resolves.toEqual({ mode: 'hide', srcUrl: 'data:image/png;base64,AA==' });
    expect(s.size).toBe(0);
  });

  it('gives up after the wait time', async () => {
    const s = new HandoffStore();
    const p = s.take(3, 5000);
    vi.advanceTimersByTime(5001);
    await expect(p).resolves.toBeNull();
  });

  it('expires entries nobody picked up', async () => {
    let now = 0;
    const s = new HandoffStore(() => now);
    s.put(1, { mode: 'reveal', srcUrl: 'https://a.example/1.png' });
    now = 61_000;
    await expect(s.take(1, 0)).resolves.toBeNull();
  });

  it('keeps handoffs for different tabs apart', async () => {
    const s = new HandoffStore();
    s.put(1, { mode: 'reveal', srcUrl: 'https://a.example/1.png' });
    s.put(2, { mode: 'hide', srcUrl: 'https://a.example/2.png' });
    await expect(s.take(2, 0)).resolves.toMatchObject({ srcUrl: 'https://a.example/2.png' });
    await expect(s.take(1, 0)).resolves.toMatchObject({ srcUrl: 'https://a.example/1.png' });
  });
});

describe('helpers', () => {
  it('accepts only web, data:image and blob: URLs', () => {
    expect(acceptableSrcUrl('https://x.example/a.png')).toBe(true);
    expect(acceptableSrcUrl('http://x.example/a.png')).toBe(true);
    expect(acceptableSrcUrl('data:image/png;base64,AA')).toBe(true);
    expect(acceptableSrcUrl('blob:https://x.example/uuid')).toBe(true);
    expect(acceptableSrcUrl('data:text/html,<script>')).toBe(false);
    expect(acceptableSrcUrl('javascript:alert(1)')).toBe(false);
    expect(acceptableSrcUrl('file:///etc/passwd')).toBe(false);
    expect(acceptableSrcUrl(undefined)).toBe(false);
  });

  it('builds page paths without putting the image URL in them', () => {
    expect(pagePath('reveal', true)).toBe('pages/reveal.html?from=menu');
    expect(pagePath('hide', false)).toBe('pages/hide.html');
  });

  it('recognises only this extension’s own pages', () => {
    const { api } = mockBrowser();
    expect(isOwnPage(api, { id: api.runtime.id, url: EXT + 'pages/reveal.html' })).toBe(true);
    expect(isOwnPage(api, { id: api.runtime.id, url: 'https://evil.example/' })).toBe(false);
    expect(isOwnPage(api, { id: 'otherextension', url: EXT + 'pages/reveal.html' })).toBe(false);
    expect(isOwnPage(api, {})).toBe(false);
  });
});

describe('background wiring', () => {
  it('creates both image context menus on install', async () => {
    const { api, listeners, menus } = mockBrowser();
    setupBackground(api);
    listeners.installed.forEach((cb) => cb());
    await Promise.resolve();
    await Promise.resolve();
    expect(menus.map((m) => [m.id, m.contexts])).toEqual([
      [MENU_REVEAL, ['image']],
      [MENU_HIDE, ['image']],
    ]);
    expect(menus[0]?.title).toBe('Reveal hidden message');
    expect(menus[1]?.title).toBe('Hide a message in this image'); // fallback when no locale string
  });

  it('opens a popup window on click and hands the srcUrl to that tab only', async () => {
    const { api, listeners } = mockBrowser();
    setupBackground(api);
    listeners.clicked[0]?.({
      menuItemId: MENU_REVEAL,
      srcUrl: 'https://img.example/p.png',
      pageUrl: 'https://page.example/',
    });
    await vi.waitFor(() => expect(api.windows?.create).toHaveBeenCalled());
    const arg = api.windows?.create.mock.calls[0]?.[0];
    expect(arg?.url).toBe(EXT + 'pages/reveal.html?from=menu');
    expect(arg?.url).not.toContain('img.example');
  });

  it('gives another tab nothing', async () => {
    vi.useFakeTimers();
    try {
      const { api, listeners } = mockBrowser();
      const bg = setupBackground(api);
      await bg.open('reveal', 'https://img.example/p.png');
      const p = ask(listeners, {
        id: api.runtime.id,
        url: EXT + 'pages/reveal.html',
        tab: { id: 999 },
      });
      await vi.advanceTimersByTimeAsync(5001);
      await expect(p).resolves.toEqual({ ok: true, handoff: null });
      expect(bg.store.size).toBe(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('answers the opened page with its handoff, once', async () => {
    const { api, listeners } = mockBrowser();
    const bg = setupBackground(api);
    await bg.open('hide', 'https://img.example/q.jpg', 'https://page.example/');
    const sender = { id: api.runtime.id, url: EXT + 'pages/hide.html?from=menu', tab: { id: 100 } };
    await expect(ask(listeners, sender)).resolves.toEqual({
      ok: true,
      handoff: {
        mode: 'hide',
        srcUrl: 'https://img.example/q.jpg',
        pageUrl: 'https://page.example/',
      },
    });
    expect(bg.store.size).toBe(0);
  });

  it('refuses requests that do not come from its own pages', async () => {
    const { api, listeners } = mockBrowser();
    const bg = setupBackground(api);
    await bg.open('reveal', 'https://img.example/q.png');
    await expect(
      ask(listeners, { id: 'someone-else', url: 'https://evil.example/', tab: { id: 100 } }),
    ).resolves.toEqual({ ok: false });
    expect(bg.store.size).toBe(1); // still there for the real page
  });

  it('ignores unrelated messages and unsupported image URLs', async () => {
    const { api, listeners } = mockBrowser();
    setupBackground(api);
    await expect(ask(listeners, { id: api.runtime.id }, { type: 'other' })).resolves.toBe(
      'no-async-response',
    );
    listeners.clicked[0]?.({ menuItemId: MENU_HIDE, srcUrl: 'javascript:alert(1)' });
    listeners.clicked[0]?.({ menuItemId: 'unknown', srcUrl: 'https://x.example/a.png' });
    await Promise.resolve();
    expect(api.windows?.create).not.toHaveBeenCalled();
  });

  it('falls back to a tab where windows are unavailable (Firefox for Android)', async () => {
    const { api, listeners } = mockBrowser({ windows: false });
    const bg = setupBackground(api);
    await bg.open('reveal', 'https://img.example/r.png');
    expect(api.tabs.create).toHaveBeenCalledWith({
      url: EXT + 'pages/reveal.html?from=menu',
      active: true,
    });
    await expect(
      ask(listeners, {
        id: api.runtime.id,
        url: EXT + 'pages/reveal.html?from=menu',
        tab: { id: 100 },
      }),
    ).resolves.toMatchObject({ ok: true, handoff: { srcUrl: 'https://img.example/r.png' } });
  });
});
