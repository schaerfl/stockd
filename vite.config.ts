import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { VitePWA } from 'vite-plugin-pwa';
import path from 'path';

// Surfaced in the UI footer so a running instance can be identified without
// digging through the image tag.
const APP_VERSION = process.env.npm_package_version ?? '0.0.0';

export default defineConfig({
  define: { __APP_VERSION__: JSON.stringify(APP_VERSION) },
  plugins: [
    react(),
    tailwindcss(),
    VitePWA({
      registerType: 'autoUpdate',
      manifest: {
        name: 'Stockd',
        short_name: 'Stockd',
        display: 'standalone',
        orientation: 'portrait',
        start_url: '/',
        // "Share" in a phone's browser offers the installed app; the shared
        // link opens the recipe page.
        share_target: { action: '/recipe', method: 'GET', params: { title: 'title', text: 'text', url: 'url' } },
        theme_color: '#4a7c59',
        background_color: '#f4f2ee',
        icons: [
          { src: '/icons/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any maskable' as any },
          { src: '/icons/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any maskable' as any },
        ],
      },
      // The registration is done by hand in main.tsx so a new deploy can take
      // over immediately instead of waiting for every tab to be closed.
      injectRegister: null,
      workbox: {
        navigateFallback: '/index.html',
        // Without this the SW would answer /api and /ws navigations with the
        // cached index.html shell.
        navigateFallbackDenylist: [/^\/api\//, /^\/ws/],
        // Precache entries from previous builds are otherwise kept forever and
        // a rollout leaves stale assets sitting in the cache storage.
        cleanupOutdatedCaches: true,
        // Precache the variable font (woff2) too — the app must render in
        // Bricolage Grotesque offline, not just in the fallback stack.
        globPatterns: ['**/*.{js,css,html,woff2,png,svg,ico,webmanifest}'],
        // The tesseract assets (~18MB) must not be precached — they are
        // fetched lazily on the first receipt scan and kept by the
        // CacheFirst runtime rule below instead.
        globIgnores: ['**/tesseract/**'],
        // Activate the new worker as soon as it installs and take control of
        // already-open pages, rather than idling in "waiting" until every tab
        // for the origin is gone. main.tsx reloads once control changes.
        skipWaiting: true,
        clientsClaim: true,
        runtimeCaching: [
          {
            urlPattern: /^\/api\/.*/,
            handler: 'NetworkFirst',
            options: { cacheName: 'api-cache', expiration: { maxEntries: 100, maxAgeSeconds: 300 } },
          },
          {
            // Tesseract worker/core/language data (~18MB) — immutable files,
            // downloaded lazily on the first receipt scan and then served
            // from cache forever.
            urlPattern: /^\/tesseract\/.*/,
            handler: 'CacheFirst',
            options: { cacheName: 'tesseract-cache' },
          },
          {
            // The barcode reader (~1 MB), loaded with the first scan. Its name
            // carries a hash, so one copy is enough.
            urlPattern: ({ url }) => url.pathname.startsWith('/assets/') && url.pathname.endsWith('.wasm'),
            handler: 'CacheFirst',
            options: { cacheName: 'wasm-cache', expiration: { maxEntries: 1 } },
          },
        ],
      },
    }),
  ],
  resolve: {
    alias: { '@': path.resolve(import.meta.dirname, 'src/frontend') },
  },
  root: 'src/frontend',
  build: {
    outDir: '../../dist',
    emptyOutDir: true,
  },
  server: {
    port: 5173,
    proxy: {
      '/api': { target: 'https://localhost:443', secure: false, changeOrigin: true, ws: true },
      '/ws': { target: 'wss://localhost:443', secure: false, ws: true },
    },
  },
});
