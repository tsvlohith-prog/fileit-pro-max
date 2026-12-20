import { createRoot } from 'react-dom/client';

import App from './App';

import './index.css';

// Initialize theme immediately to prevent flash (guarded for restricted iframe storage)
try {
  const savedTheme = window.localStorage.getItem('theme');
  if (
    savedTheme === 'dark' ||
    (!savedTheme && window.matchMedia?.('(prefers-color-scheme: dark)').matches)
  ) {
    document.documentElement.classList.add('dark');
  } else {
    document.documentElement.classList.remove('dark');
  }
} catch {
  // Ignore storage access errors in sandboxed iframes
}

// Recover once if a stale cached chunk/dep fails to load after a rebuild
try {
  window.addEventListener('vite:preloadError', (event) => {
    event.preventDefault();
    const key = 'fileit_preload_reload_once';
    try {
      if (!window.sessionStorage.getItem(key)) {
        window.sessionStorage.setItem(key, '1');
        window.location.reload();
      }
    } catch {
      window.location.reload();
    }
  });
} catch {
  // Ignore listener errors in restricted environments
}

const rootEl = document.getElementById('root');
if (rootEl) {
  try {
    createRoot(rootEl).render(<App />);
  } catch (err) {
    console.error('Failed to mount Fileit:', err);
    rootEl.textContent = 'Fileit failed to start. Please reload the page.';
  }
}
