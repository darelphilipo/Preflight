# Preflight — Autonomous Task Queue

> **Operating Rule:** Pick ONE small, completable chunk per run. Always check `In Progress` first. Every feature task must add/update Playwright tests for both **mobile (`390x844`)** and **desktop (`1280x800`)**, emit anonymous analytics events via `src/lib/analytics.ts`, and update `CONTEXT.md` + `README.md`.

## Inbox
- Add optional offline mini-puzzles or trivia card breaks between longreads for flights.
- Add horizontal swipe gesture between articles inside a Topic Chapter.
- Add OPML export of enabled topics.

## In Progress

_(none — next up is T6b)_

## Queue

- [ ] **T5b — Mobile Reading UX Polish & Tighter Image Compression**
  - **Goal:** Fix Android back-button exits, make article cards full-tap with visual thumbnails, add manual cache clearing, and shrink offline image payload.
  - **Scope:** (1) Push `#article/<id>` via `history.pushState` when opening `ArticleReader` and handle `popstate` so browser/Android Back returns to `EditionHome` at the preserved scroll position instead of exiting the site. (2) Add a **Clear Cached Edition** button in `PreflightSetup` (wipes cached articles/editions + `preflight-images-v1`/`preflight-catalog-v1` while keeping Bookmarks & Highlights, showing freed MB) and a secondary **Reset All Local Data** option in `SavedLibrary`. (3) Make entire article cards clickable in `EditionHome` (keyboard accessible, `stopPropagation` on Bookmark buttons) and render a clean right-aligned `76x76` rounded `object-cover` thumbnail from `heroImage` (omit cleanly if no image). (4) Tighten `scripts/build-feeds.mjs` to `maxWidthPx: 640` and `webp({ quality: 62, effort: 6, smartSubsample: true })`.
  - **Acceptance:** Mobile (`390x844`) & desktop (`1280x800`) Playwright tests verify browser Back navigation, full-card tap, thumbnail rendering, and cache clearing; `npm run build` and `npm run test:e2e` pass; `CONTEXT.md` + `README.md` updated.

- [ ] **T6b — Highlights & Notes, Markdown Export & iOS Guardrail**
  - **Goal:** Finish T6: keep the passage that mattered, get it off the device, and stop iOS evicting the edition.
  - **Scope:** Passage-selection highlight capture (with optional note) in `ArticleReader.tsx` → `highlights` table; render highlights in `SavedLibrary.tsx` with delete; one-tap **Export to Markdown** / **Copy** of every bookmark + highlight + queued link; dismissible iOS Safari **Share → Add to Home Screen** persistence tip (persisted dismissal preference).
  - **Acceptance:** Mobile & desktop Playwright tests verify highlight creation, Markdown export content and the iOS tip dismissal; `README.md` updated.

- [ ] **T7 — Full Airplane-Mode End-to-End Regression Pack (`e2e/airplane-mode.spec.ts`)**
  - **Goal:** Guarantee real browser airplane-mode survival across both viewports.
  - **Scope:** Add `e2e/airplane-mode.spec.ts` that packs mocked `index.json` + topic JSONs + test WebP image, verifies Dexie + Cache Storage, switches `context.setOffline(true)`, reloads the page, searches offline, opens the Cover Story, verifies rendered image and scroll resume, taps an external link to confirm toast queuing, and asserts zero console/page errors on both `mobile` (`390x844`) and `desktop` (`1280x800`).
  - **Acceptance:** Full `npm run test:e2e` suite passes green on both viewports.

- [ ] **T8 — Flight-Vibe Presets on Boarding Card (`src/components/PreflightSetup.tsx`)**
  - **Goal:** Let travelers pack in 2 taps using curated mood presets instead of picking topics one by one.
  - **Scope:** Add three 1-tap mood pills above the topic list (**Deep Focus**: Longreads + Science; **Light & Visual**: Light Breaks + Design + Photo Gallery; **World Briefing**: World News + Tech) that toggle the matching topics while still allowing manual tweaks. Track `vibe_selected` via `src/lib/analytics.ts`.
  - **Acceptance:** Mobile (`390x844`) & desktop (`1280x800`) Playwright tests verify preset selection updates topics and packs cleanly; `npm run build` and `npm run test:e2e` pass.

- [ ] **T9 — Wikipedia Rabbit Hole & Visual Photo Gallery (`scripts/build-feeds.mjs`, `src/components/PhotoGallery.tsx`)**
  - **Goal:** Add evergreen curiosity reads and a calm visual break without hitting Reddit 403 blocks.
  - **Scope:** Extend `scripts/build-feeds.mjs` to fetch Wikipedia's free daily Featured Article + "On This Day" (`curiosity.json`) and Wikimedia Commons Picture of the Day (`gallery.json`) via the public Wikimedia REST API (WebP compressed <= 800px). Render a distraction-free swipeable/tappable Photo Gallery spread inside the Edition view that works 100% offline from Cache Storage.
  - **Acceptance:** Mocked gallery + curiosity fixtures pass mobile & desktop Playwright tests (including offline reload); `README.md` updated.

- [ ] **T10 — Back-of-Magazine Offline Puzzles (`src/components/PuzzleSection.tsx`)**
  - **Goal:** Give flyers calm 5-minute mental breaks between articles, just like a print in-flight magazine.
  - **Scope:** Add a zero-sound, zero-timer, Light/Sepia/OLED-compatible **Puzzles** section at the end of the edition featuring two deterministic, date-seeded client-side games (< 50 KB total): **Mini Sudoku (6x6 / 9x9)** and a **5-Letter Daily Word Puzzle**, with in-progress board state saved in Dexie so switching back to articles never loses progress. Track `puzzle_started` / `puzzle_completed`.
  - **Acceptance:** Mobile & desktop Playwright tests verify puzzle rendering, input, reload persistence, and zero horizontal overflow; `README.md` updated.

- [ ] **T11 — Source-Adapter Ingestion Pipeline & Partner JSON Feed 1.1 Spec (`scripts/adapters/`, `PARTNER_FEED_SPEC.md`)**
  - **Goal:** Decouple feed ingestion from RSS so any publisher (including non-RSS Indian newsrooms) can plug into Preflight using a fixed, versioned JSON schema.
  - **Scope:** Refactor `scripts/build-feeds.mjs` to route each source in `feeds.json` by an optional `type` field (default `"rss"`) into modular adapters under `scripts/adapters/` (`rss.mjs`, `jsonfeed.mjs` supporting JSON Feed 1.1 + optional `_preflight` extension, and `static.mjs`), all normalizing into one `RawItem` shape before running the shared `DOMPurify` + `sharp` WebP + budget pipeline. Add `PARTNER_FEED_SPEC.md` documenting the exact partner JSON contract and `scripts/validate-feed.mjs` (`npm run validate:feed <url-or-file>`) so partners can validate feeds before onboarding.
  - **Acceptance:** `npm run validate:feed` passes on a sample fixture in `scripts/fixtures/sample-jsonfeed.json`, `npm run build` and `npm run test:e2e` pass on mobile (`390x844`) & desktop (`1280x800`), and `CONTEXT.md` + `README.md` are updated.

## Done
- [x] **T6a — Saved Library: Bookmarks, Read-After-Landing Links, Reading Stats & Privacy Toggle:** `src/lib/saved.ts` (`getSavedLibrary` joining `articles.isBookmarked` + `articleContent`, the `queuedLinks` queue, the `highlights` count and `getLocalStats`, all degrading to an empty library on blocked storage) backs a real `SavedLibrary.tsx`: bookmarked stories that reopen in the cabin reader and can be unbookmarked, the **Read After Landing** queue (host only, one-tap remove / clear all), an on-device **Reading moments** card, and an **Anonymous analytics** opt-out switch that survives reload and stops queueing immediately. Emits `saved_opened` / `saved_bookmark_removed` / `queued_link_removed` / `queued_links_cleared` / `analytics_optout_changed`; `e2e/saved-library.spec.ts` adds 3 tests × 2 viewports — 72/72 green.
- [x] **T5 — Zero-Chrome Cabin Reader & Scroll Resume:** `src/components/ArticleReader.tsx` opens a packed story as a full-screen column of type (2px progress hairline, auto-hiding 4-control bar, A-/A+ text sizing, in-reader theme cycle, bookmark, quiet **Next story →**), saves `scrollProgress` to Dexie on a 400 ms debounce and resumes it on the next open, marks a story read at 90% and emits `article_opened` / `article_completed` / `article_bookmarked`; an offline external link is queued to `queuedLinks` with a "Saved to Read After Landing" toast (`link_queued`, host only). A validated live catalog 200 now calls `noteNetworkReachable()` so a stuck `navigator.onLine` (VPN/proxy) can never block packing, and `useTheme` became a shared store so the header and reader controls agree. `e2e/reader.spec.ts` adds 4 tests × 2 viewports — 66/66 green.
- [x] **T4 — Calm In-Flight Magazine Cover & Instant Offline Search:** Story bodies now live in Dexie (`articleContent`, schema v2) and are written in the same transaction as the edition swap; `src/lib/edition.ts` joins reading state + bodies into `getEditionView()` / `searchEdition()`; `EditionHome.tsx` is the real Mode 2 cover (time-left masthead, cover hero with typographic fallback, topic chapters, read dimming, persisted **Hide read**, instant offline search, scroll position kept across tab switches); emits `chapter_selected` / `hide_read_toggled` / `story_marked_read` / `offline_search` (length + hits only) and adds `e2e/edition-cover.spec.ts` — 58/58 green across both viewports.
- [x] **T3c — Offline Packer Edge-Case Hardening (issue fix):** `resolveUrl()` now anchors on `import.meta.env.BASE_URL` (never `document.baseURI`), `readCatalogJson()` parses + validates JSON before caching (`PackError("invalid")`, no `SyntaxError` leaks), `verifyImage()` requires an `image/*` content-type and enforces the byte budget on cache hits, `pruneImageCache()` clears every image the active edition does not own after the Dexie swap, the boarding card tells the truth about failed packs, `flushAnalytics()` is single-flight and prunes 30-day-old synced rows, and preference helpers survive blocked IndexedDB — 50/50 green across both viewports.
- [x] **T3b — Simulate Offline Toggle & Open Magazine Handoff:** Added the in-memory "simulate offline" store to `src/lib/useOnlineStatus.ts` (shared by the shell banner, the boarding card and analytics `isOffline`), a quiet switch that blocks packing with honest wording, and **Open Magazine →** on the Flight ready panel; emits `offline_simulated` / `magazine_opened` and adds `e2e/offline-simulation.spec.ts` — 32/32 green.
- [x] **T3a — Boarding Card Selection UI & Live Pack Meter:** Replaced the placeholder card in `src/components/PreflightSetup.tsx` with the 3-tap Mode 1 surface (topic pills with live counts, `1h`/`3h`/`6h+` length, Image-lite switch, live progress bar, `used / 45 MB` storage meter, verified **Flight ready** panel), persisted every choice to Dexie, emitted `topics_selected` / `flight_length_changed` / `image_mode_changed`, and added `e2e/boarding-card.spec.ts` — 26/26 green.
- [x] **T2c — Per-Topic Flight Packer & Offline Verifier:** Added `src/lib/flightPacker.ts` (index + selected-topic fetch, word-budgeted round-robin selection, 45 MB ceiling, per-image Cache Storage verification with fault isolation, Dexie edition/article rows, `navigator.storage.persist()`, `pack_started`/`pack_completed`/`pack_failed` analytics) with a minimal pack trigger in `PreflightSetup.tsx` and dual-viewport E2E — 18/18 green.
- [x] **T2b — Dexie.js Database & Anonymous Offline-Safe Analytics:** Added `src/db/preflightDb.ts` (`preflight-db` v1 with all 6 typed tables + preference helpers), `src/lib/analytics.ts` (`trackEvent`, `flushAnalytics`, `getLocalStats`, `setAnalyticsOptOut`; offline-safe, zero-PII, no-op without `VITE_ANALYTICS_URL`), wired `app_opened` + `theme_changed`, and added dual-viewport E2E for schema, offline queueing and reload durability — 14/14 green.
- [x] **T2a — Dual-Viewport Playwright Regression Harness:** Added `playwright.config.ts` (`mobile` 390x844 + `desktop` 1280x800 against the production `vite preview` build), `e2e/regression.spec.ts` (shell, zero console/page errors, 3 themes + persistence, tab navigation, no horizontal overflow), and `e2e/support/harness.ts`; `npm run test:e2e` now typechecks specs via `tsconfig.e2e.json` first — 10/10 green.
- [x] **T0 — Repository Bootstrap:** Created `feeds.json`, `scripts/build-feeds.mjs`, OpenCode v2 config, and GitHub Actions workflows.
- [x] **T1 — Scaffold Mobile-First Vite PWA Shell (`c9ca2f5`):** Created `index.html`, base-aware `vite.config.ts`, `src/index.css` Light/Sepia/OLED themes, icon set, `src/lib/useOnlineStatus.ts`, and mobile/desktop shell views.
