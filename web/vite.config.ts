import { defineConfig } from 'vite';
import { svelte } from '@sveltejs/vite-plugin-svelte';
import tailwindcss from '@tailwindcss/vite';

export default defineConfig({
  plugins: [tailwindcss(), svelte()],
  server: {
    host: true,
    port: 5173,
    proxy: { '/api': { target: 'http://localhost:4711', changeOrigin: false } },
  },
  build: { target: 'es2022', chunkSizeWarningLimit: 400 },
});
