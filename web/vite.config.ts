import { defineConfig } from 'vite';
import { svelte } from '@sveltejs/vite-plugin-svelte';
import tailwindcss from '@tailwindcss/vite';

// The dev server answers on this computer only. CLAUTO_DEV_HOST=1 (or an address) opens it to the network,
// e.g. to try the UI on a phone; the API behind it still asks that phone for the PIN.
const devHost = process.env.CLAUTO_DEV_HOST;

export default defineConfig({
  plugins: [tailwindcss(), svelte()],
  server: {
    host: devHost ? (/^(1|true)$/i.test(devHost) ? true : devHost) : 'localhost',
    port: 5173,
    // xfwd adds the real client to X-Forwarded-For, which is how the API tells this computer from a LAN device behind the proxy.
    proxy: { '/api': { target: `http://localhost:${process.env.CLAUTO_API_PORT ?? 4711}`, changeOrigin: false, xfwd: true } },
  },
  // One bundle on purpose: the service worker caches it on first load, so every page (the privacy policy included) opens offline.
  build: { target: 'es2022', chunkSizeWarningLimit: 450 },
});
