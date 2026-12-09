import './styles.css';
import { initNavigationUi } from './nav-ui.js';
import { initRecorderUi } from './recorder-ui.js';

const navView = document.getElementById('navView');
const recorderView = document.getElementById('recorderView');
const navMapPane = document.getElementById('navMapPane');
const navDestPane = document.getElementById('navDestPane');
const navSetupPane = document.getElementById('navSetupPane');
const appTabs = Array.from(document.querySelectorAll<HTMLButtonElement>('[data-app-tab]'));
const themeToggleBtn = document.getElementById('themeToggleBtn');

const THEME_STORAGE_KEY = 'indoornav-theme';

function applyTheme(theme: 'light' | 'dark'): void {
  document.documentElement.dataset.theme = theme;
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta !== null) {
    meta.setAttribute('content', theme === 'dark' ? '#000000' : '#ffffff');
  }
  window.dispatchEvent(new Event('themechange'));
}

function initTheme(): void {
  const saved = localStorage.getItem(THEME_STORAGE_KEY);
  if (saved === 'light' || saved === 'dark') {
    applyTheme(saved);
  } else {
    const prefersDark = window.matchMedia('(prefers-color-scheme: dark)').matches;
    applyTheme(prefersDark ? 'dark' : 'light');
  }

  themeToggleBtn?.addEventListener('click', () => {
    const current = document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light';
    const next = current === 'dark' ? 'light' : 'dark';
    localStorage.setItem(THEME_STORAGE_KEY, next);
    applyTheme(next);
  });
}

initTheme();

type AppTab = 'map' | 'dest' | 'setup' | 'recorder';

let navInitialized = false;
let recorderInitialized = false;
let activeNavTab: 'map' | 'dest' | 'setup' = 'map';

function setAppTabUi(tab: AppTab): void {
  for (const btn of appTabs) {
    const isActive = btn.dataset.appTab === tab;
    btn.classList.toggle('is-active', isActive);
    btn.setAttribute('aria-selected', String(isActive));
  }
  const isRecorder = tab === 'recorder';
  if (navView !== null) navView.hidden = isRecorder;
  if (recorderView !== null) recorderView.hidden = !isRecorder;
  if (!isRecorder) {
    activeNavTab = tab;
    if (navMapPane !== null) navMapPane.hidden = tab !== 'map';
    if (navDestPane !== null) navDestPane.hidden = tab !== 'dest';
    if (navSetupPane !== null) navSetupPane.hidden = tab !== 'setup';
  }
}

function syncRoute(): void {
  const isRecorder = window.location.hash === '#recorder';
  setAppTabUi(isRecorder ? 'recorder' : activeNavTab);

  if (isRecorder && !recorderInitialized) {
    recorderInitialized = true;
    initRecorderUi();
  } else if (!isRecorder && !navInitialized) {
    navInitialized = true;
    initNavigationUi();
  } else if (!isRecorder && activeNavTab === 'map') {
    window.dispatchEvent(new Event('resize'));
  }
}

for (const btn of appTabs) {
  btn.addEventListener('click', () => {
    const tab = btn.dataset.appTab as AppTab | undefined;
    if (tab === undefined) return;
    if (tab === 'recorder') {
      if (window.location.hash !== '#recorder') {
        window.location.hash = '#recorder';
      } else {
        syncRoute();
      }
      return;
    }
    activeNavTab = tab;
    if (window.location.hash === '#recorder') {
      window.location.hash = '#nav';
    } else {
      setAppTabUi(tab);
      if (tab === 'map') {
        window.dispatchEvent(new Event('resize'));
      }
    }
  });
}

window.addEventListener('nav:tab', (ev) => {
  const detail = (ev as CustomEvent<string>).detail;
  if (detail === 'map' || detail === 'dest' || detail === 'setup') {
    activeNavTab = detail;
    if (window.location.hash === '#recorder') {
      window.location.hash = '#nav';
    } else {
      setAppTabUi(detail);
      if (detail === 'map') {
        window.dispatchEvent(new Event('resize'));
      }
    }
  }
});

window.addEventListener('hashchange', syncRoute);
syncRoute();

// Register Service Worker with update prompt
if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    void navigator.serviceWorker
      .register('./sw.js', { updateViaCache: 'none' })
      .then((reg) => {
        void reg.update();
        reg.addEventListener('updatefound', () => {
          const installing = reg.installing;
          if (installing === null) return;
          installing.addEventListener('statechange', () => {
            if (installing.state === 'installed' && navigator.serviceWorker.controller !== null) {
              const banner = document.getElementById('swUpdateBanner');
              const reloadBtn = document.getElementById('swReloadBtn');
              if (banner !== null) banner.hidden = false;
              reloadBtn?.addEventListener('click', () => {
                window.location.reload();
              });
            }
          });
        });
      })
      .catch(() => {
        // SW registration optional in dev mode
      });
  });
}
