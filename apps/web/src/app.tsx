import { useCallback, useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { engine } from './engine/client';
import { I18nContext, LANGS, type Lang, initialLang, makeI18n, saveLang } from './i18n';
import { type HideApi, HidePage } from './ui/hide';
import { HowPage } from './ui/how';
import { type MarkApi, MarkPage } from './ui/mark';
import { Icon, Logo } from './ui/icons';
import { type RevealApi, RevealPage } from './ui/reveal';
import { imageFromTransfer } from './ui/util';
import { Walkthrough, introSeen } from './ui/walkthrough';
import { applyTheme, effectiveTheme, saveTheme, type Theme } from './theme';
import { takeSharedImage } from './share';

type Tab = 'hide' | 'reveal' | 'mark' | 'how';
const TABS: Tab[] = ['hide', 'reveal', 'mark', 'how'];
const VERSION = '2.0.0';

const tabFromHash = (): Tab => {
  const h = location.hash.replace(/^#\/?/, '');
  return (TABS as string[]).includes(h) ? (h as Tab) : 'hide';
};

export function App() {
  const [lang, setLangState] = useState<Lang>(initialLang);
  const [theme, setTheme] = useState<Theme>(effectiveTheme);
  const [tab, setTab] = useState<Tab>(tabFromHash);
  const [intro, setIntro] = useState(false);
  const [stub, setStub] = useState(false);
  const [shared, setShared] = useState<{ file: Blob; name: string } | null>(null);
  const [sharedErr, setSharedErr] = useState(false);
  const hideApi = useRef<HideApi | null>(null);
  const revealApi = useRef<RevealApi | null>(null);
  const markApi = useRef<MarkApi | null>(null);
  const mainRef = useRef<HTMLElement>(null);

  const setLang = useCallback((l: Lang) => {
    setLangState(l);
    saveLang(l);
  }, []);
  const i18n = useMemo(() => makeI18n(lang, setLang), [lang, setLang]);
  const { t } = i18n;

  useEffect(() => {
    document.documentElement.lang = lang;
    document.title = `${t('app.name')} — ${t('app.tagline')}`;
  }, [lang]);

  useEffect(() => {
    const e = engine();
    void e.ready.then(() => setStub(!!e.stub));
    if (!introSeen()) setIntro(true);
    const onHash = () => setTab(tabFromHash());
    addEventListener('hashchange', onHash);
    void takeSharedImage().then((r) => {
      if (r === 'none') return;
      if (r === 'failed') setSharedErr(true);
      else {
        setShared(r);
        go('reveal');
      }
    });
    return () => removeEventListener('hashchange', onHash);
  }, []);

  // Paste an image anywhere: it goes to whichever page is open.
  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      const f = imageFromTransfer(e.clipboardData);
      if (!f) return; // plain text paste into a field: leave it alone
      e.preventDefault();
      const name = f.name && f.name !== 'image.png' ? f.name : 'pasted-image.png';
      if (tab === 'reveal') revealApi.current?.load(f, name);
      else if (tab === 'mark') markApi.current?.load(f, name);
      else {
        if (tab !== 'hide') go('hide');
        hideApi.current?.load(f, name);
      }
    };
    document.addEventListener('paste', onPaste);
    return () => document.removeEventListener('paste', onPaste);
  }, [tab]);

  const go = (next: Tab) => {
    if (location.hash !== `#/${next}`) history.pushState(null, '', `#/${next}`);
    setTab(next);
  };

  const toggleTheme = () => {
    const next: Theme = theme === 'dark' ? 'light' : 'dark';
    setTheme(next);
    saveTheme(next);
    applyTheme(next);
  };

  const titles: Record<Tab, string> = {
    hide: t('hide.title'),
    reveal: t('reveal.title'),
    mark: t('mark.title'),
    how: t('how.title'),
  };

  return (
    <I18nContext.Provider value={i18n}>
      <a
        class="skip"
        href="#main"
        onClick={(e) => {
          e.preventDefault();
          mainRef.current?.focus();
        }}
      >
        {t('nav.skip')}
      </a>
      {stub && (
        <p class="stub-bar mono" role="note">
          <Icon name="alert" size={16} />
          {t('app.stub')}
        </p>
      )}
      <div class="sheet">
        <header class="masthead">
          <a
            class="brand"
            href="#/hide"
            onClick={(e) => {
              e.preventDefault();
              go('hide');
            }}
            aria-label={`${t('app.name')} — ${t('nav.hide')}`}
          >
            <Logo size={44} />
            <span class="brand-text">
              <span class="brand-name">{t('app.name')}</span>
              <span class="brand-tag">{t('app.tagline')}</span>
            </span>
          </a>
          <nav class="tabs" aria-label={t('nav.label')}>
            {TABS.map((k) => (
              <a
                key={k}
                href={`#/${k}`}
                class="tab"
                aria-current={tab === k ? 'page' : undefined}
                onClick={(e) => {
                  e.preventDefault();
                  go(k);
                }}
              >
                {t(`nav.${k}`)}
              </a>
            ))}
          </nav>
          <div class="tools">
            <div class="lang" role="group" aria-label={t('lang.label')}>
              {(Object.keys(LANGS) as Lang[]).map((l) => (
                <button
                  key={l}
                  type="button"
                  class="lang-btn"
                  lang={l}
                  aria-pressed={lang === l}
                  aria-label={LANGS[l].label}
                  title={LANGS[l].label}
                  onClick={() => setLang(l)}
                >
                  {LANGS[l].native}
                </button>
              ))}
            </div>
            <button
              type="button"
              class="icon-btn"
              onClick={toggleTheme}
              aria-label={theme === 'dark' ? t('theme.toLight') : t('theme.toDark')}
              title={theme === 'dark' ? t('theme.toLight') : t('theme.toDark')}
              data-testid="theme-toggle"
            >
              <Icon name={theme === 'dark' ? 'sun' : 'moon'} />
            </button>
          </div>
        </header>

        <main id="main" ref={mainRef} tabIndex={-1}>
          <div class="page-head">
            <h1 class="page-title">{titles[tab]}</h1>
            {tab === 'hide' && <p class="lede">{t('app.lede')}</p>}
            {tab === 'mark' && <p class="lede">{t('mark.lede')}</p>}
            {sharedErr && (
              <p class="error-line" role="alert">
                <Icon name="alert" size={18} />
                {t('shared.failed')}
              </p>
            )}
          </div>
          <div hidden={tab !== 'hide'}>
            <HidePage register={(a) => (hideApi.current = a)} />
          </div>
          <div hidden={tab !== 'reveal'}>
            <RevealPage
              register={(a) => (revealApi.current = a)}
              shared={shared}
              onUseAsCover={(f, n) => {
                go('hide');
                hideApi.current?.load(f, n);
              }}
            />
          </div>
          <div hidden={tab !== 'mark'}>
            <MarkPage register={(a) => (markApi.current = a)} />
          </div>
          <div hidden={tab !== 'how'}>
            <HowPage />
          </div>
        </main>

        <footer class="colophon">
          <p class="privacy">
            <Icon name="lock" size={16} />
            {t('app.privacy')}
          </p>
          <p class="mono small muted">
            {t('footer.version', { version: VERSION })} · {t('footer.license')} ·{' '}
            {t('footer.fonts')} ·{' '}
            <button type="button" class="link-btn" onClick={() => setIntro(true)}>
              {t('walk.replay')}
            </button>
          </p>
        </footer>
      </div>
      <Walkthrough open={intro} onClose={() => setIntro(false)} />
    </I18nContext.Provider>
  );
}
