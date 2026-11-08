import './app.css';
import { mount } from 'svelte';
import App from './App.svelte';
import { FRESH_PARAM } from './lib/reload.ts';
import { quietLinks } from './lib/quiet-links.ts';
// Before the app mounts, so Chrome's install offer, which can come right after load, is caught.
import './lib/install.svelte.ts';

// Loaded fresh after an update (lib/reload.ts): the marker has done its job.
if (new URLSearchParams(location.search).has(FRESH_PARAM)) history.replaceState(history.state, '', location.pathname + location.hash);

// Before the app mounts, so no in-app link is ever in the page with an address the browser would print (lib/quiet-links.ts).
quietLinks();

mount(App, { target: document.getElementById('app')! });

// Not for the desktop widget's window: it loads straight from the server, and an offline copy could only hold it back.
if ('serviceWorker' in navigator && import.meta.env.PROD && !location.hash.startsWith('#/widget')) {
  navigator.serviceWorker.register('/sw.js').catch(() => {
    // Needs a secure context (localhost or HTTPS); plain LAN http just skips offline support.
  });
}
