# Preflight — Autonomous Agent Operating Rules

You are building **Preflight**, a mobile-first, 100% browser-only offline magazine reader hosted free on GitHub Pages.

## Non-Negotiable Product & Architecture Constraints
1. **Zero Backend & Zero Subscriptions:** Everything runs statically on GitHub Pages (`/preflight/`). Never introduce paid APIs, server databases, user accounts, or runtime AI calls.
2. **CORS-Free Static Ingestion:** RSS feeds are fetched, extracted (`@mozilla/readability`), sanitized (`DOMPurify`), and image-optimized (`sharp` WebP <= 800px) in GitHub Actions via `scripts/build-feeds.mjs`, outputting `public/data/catalog.json` and `public/data/images/*`. The browser only fetches same-origin static assets from GitHub Pages.
3. **Mobile-First & Airplane-Mode Safe:**
   - Primary viewport target is `390x844` (mobile portrait), scaling cleanly to desktop.
   - App shell must precache via `vite-plugin-pwa` (Workbox Cache-First).
   - Structured data (editions, articles, reading progress, bookmarks, highlights) lives in **IndexedDB via Dexie.js**.
   - Compressed article images live in **Cache Storage** (`preflight-images-v1`) so the Service Worker serves them seamlessly in airplane mode.
   - Enforce a **45 MB hard cap** per flight pack and call `navigator.storage.persist()` on first sync to protect against iOS Safari eviction.
4. **Editorial Magazine Feel:**
   - Never render a bare utilitarian RSS link list.
   - Promote a high-res landscape story to an **Edition Cover Hero**, group remaining pieces into **Topic Chapters**, show deterministic reading-time badges (`wordCount / 220`), and support Light, Sepia, and true OLED Cabin-Dim Dark themes.
5. **Security & Offline Grace:**
   - All article HTML must already be sanitized with `DOMPurify` during build; never inject unsanitized HTML.
   - Intercept external `<a href>` clicks inside articles while offline and display a non-destructive toast ("Offline — link copied or queued for landing") instead of navigating to a browser offline error page.

## Workflow Protocol (Every Run)
1. Read `CONTEXT.md` and `TASKS.md`.
2. Pick **one** highest-priority unblocked task from `TASKS.md` (`Queue`), move it to `In Progress`, and implement it completely.
3. Verify before marking `Done`:
   - Run `npm run build` (must exit 0 with zero TypeScript or Vite errors).
   - If UI or offline caching changed, run Playwright checks (once `T7` is present).
4. Move completed task to `Done` in `TASKS.md` with a concise 1-line summary and update `CONTEXT.md` if schemas or file paths changed.
5. Never commit `node_modules/`, secrets, or broken builds to `main`.
