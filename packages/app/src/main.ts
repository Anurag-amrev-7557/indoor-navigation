import './styles.css';
import { initNavigationUi } from './nav-ui.js';
import { initRecorderUi } from './recorder-ui.js';

const navView = document.getElementById('navView');
const recorderView = document.getElementById('recorderView');
const tabNav = document.getElementById('tabNav');
const tabRecorder = document.getElementById('tabRecorder');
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

let navInitialized = false;
let recorderInitialized = false;

function syncRoute(): void {
  const isRecorder = window.location.hash === '#recorder';
  if (navView !== null) navView.hidden = isRecorder;
  if (recorderView !== null) recorderView.hidden = !isRecorder;
  tabNav?.classList.toggle('is-active', !isRecorder);
  tabRecorder?.classList.toggle('is-active', isRecorder);

  if (isRecorder && !recorderInitialized) {
    recorderInitialized = true;
    initRecorderUi();
  } else if (!isRecorder && !navInitialized) {
    navInitialized = true;
    initNavigationUi();
  } else if (!isRecorder) {
    window.dispatchEvent(new Event('resize'));
  }
}

window.addEventListener('hashchange', syncRoute);
syncRoute();

// Register Service Worker with update prompt
if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    void navigator.serviceWorker
      .register('./sw.js')
      .then((reg) => {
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
