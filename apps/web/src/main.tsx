import { render } from 'preact';
import { App } from './app';
import { applyTheme } from './theme';
import './styles/fonts.css';
import './styles/main.css';

applyTheme();
const root = document.getElementById('app');
if (root) {
  root.textContent = '';
  render(<App />, root);
}

if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  addEventListener('load', () => {
    navigator.serviceWorker.register('./sw.js', { scope: './' }).catch(() => {
      /* offline support is optional; the app works without it */
    });
  });
}
