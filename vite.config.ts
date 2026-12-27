import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { VitePWA } from "vite-plugin-pwa";

/**
 * GitHub Pages serves the app from https://<user>.github.io/<repo>/.
 * CI passes the repository name via VITE_BASE; local dev falls back to /preflight/.
 */
const base = process.env.VITE_BASE || "/preflight/";

const IMAGE_CACHE = "preflight-images-v1";
const CATALOG_CACHE = "preflight-catalog-v1";

export default defineConfig({
  base,
  plugins: [
    react(),
    tailwindcss(),
    VitePWA({
      registerType: "autoUpdate",
      injectRegister: "auto",
      includeAssets: ["apple-touch-icon.png"],
      manifest: {
        name: "Preflight — Offline Magazine",
        short_name: "Preflight",
        description:
          "A mobile-first, browser-only offline magazine. Pack full articles and images before takeoff, then read with the radios off.",
        lang: "en",
        id: base,
        start_url: base,
        scope: base,
        display: "standalone",
        orientation: "portrait",
        background_color: "#f6f3ec",
        theme_color: "#101418",
        categories: ["news", "magazines", "books"],
        icons: [
          { src: "icons/icon-192.png", sizes: "192x192", type: "image/png" },
          { src: "icons/icon-512.png", sizes: "512x512", type: "image/png" },
          {
            src: "icons/icon-maskable-512.png",
            sizes: "512x512",
            type: "image/png",
            purpose: "maskable",
          },
          { src: "favicon.svg", sizes: "any", type: "image/svg+xml" },
        ],
      },
      workbox: {
        // Precache the app shell only. Article images and the generated catalog are
        // runtime-cached so the first load never pulls the whole edition down.
        // Manifest icons and favicon are injected by the plugin from `manifest`.
        // `m4a` covers the two ~65 KB Wind Down loops in `public/audio/`, so the
        // sleep sounds are on the device (and play in airplane mode) from install.
        globPatterns: ["**/*.{js,css,html,woff2,m4a}"],
        globIgnores: ["data/**"],
        cleanupOutdatedCaches: true,
        clientsClaim: true,
        skipWaiting: true,
        // T7: a reload while offline must still boot the precached shell. Without
        // this, `/Preflight/` (a directory URL) does not match the precached
        // `index.html` entry and Chromium shows its own offline error page even
        // though every asset is already on the device. Catalog/image URLs are
        // excluded so they keep flowing to their own runtime caches.
        navigateFallback: "index.html",
        // The SEO landing pages are self-contained static documents. Let a
        // direct visit reach that HTML instead of the precached app shell.
        navigateFallbackDenylist: [
          /\/data\//,
          /\/(offline-reading-flights|pocket-alternative|offline-commute-reading|distraction-free-reading|omnivore-instapaper-alternative|offline-reading-without-wifi)\b/,
          // Plain files a visitor may open directly.
          /\/(?:sitemap\.xml|robots\.txt|llms\.txt)(?:\?|$)/,
        ],
        runtimeCaching: [
          {
            urlPattern: /\/data\/images\/[^/]+\.(?:webp|png|jpe?g|avif)$/i,
            handler: "CacheFirst",
            options: {
              cacheName: IMAGE_CACHE,
              cacheableResponse: { statuses: [0, 200] },
              expiration: {
                maxEntries: 1500,
                maxAgeSeconds: 60 * 60 * 24 * 90,
              },
            },
          },
          {
            // Catalog payloads are split per topic (ADR-002), so both the index
            // and every `topics/<id>.json` share the same offline cache the
            // flight packer writes to (`CATALOG_CACHE_NAME`).
            urlPattern: /\/data\/(?:index\.json|topics\/[^/]+\.json)$/i,
            handler: "NetworkFirst",
            options: {
              cacheName: CATALOG_CACHE,
              networkTimeoutSeconds: 6,
              cacheableResponse: { statuses: [0, 200] },
              expiration: { maxEntries: 32, maxAgeSeconds: 60 * 60 * 24 * 14 },
            },
          },
        ],
      },
      devOptions: { enabled: false },
    }),
  ],
  build: {
    target: "es2022",
    sourcemap: false,
  },
});
