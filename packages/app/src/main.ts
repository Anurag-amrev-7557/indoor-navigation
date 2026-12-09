import { initNavigationUi } from './nav-ui.js';
import { initRecorderUi } from './recorder-ui.js';

const navView = document.getElementById('navView');
const recorderView = document.getElementById('recorderView');

let navInitialized = false;
let recorderInitialized = false;

function syncRoute(): void {
  const isRecorder = window.location.hash === '#recorder';
  if (navView !== null) navView.hidden = isRecorder;
  if (recorderView !== null) recorderView.hidden = !isRecorder;

  if (isRecorder && !recorderInitialized) {
    recorderInitialized = true;
    initRecorderUi();
  } else if (!isRecorder && !navInitialized) {
    navInitialized = true;
    initNavigationUi();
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
