# Preflight — Living Context (Keep Under 120 Lines)

> **Rule:** Update in **one single edit** at the end of a run (max 3 concise bullets). Never write multi-paragraph ADRs or duplicate `TASKS.md` summaries. Full historical ADRs live in `docs/CONTEXT_ARCHIVE.md`.

## Current State (2026-12-03)
- **Optional Collector Shipped (`T13b-b`):** `scripts/analytics-worker.example.js` (+ `.d.ts`) is a deployable Cloudflare Worker for `VITE_ANALYTICS_URL`; it never reads `CF-Connecting-IP`/`User-Agent`, rejects unknown event names + URL/email-shaped prop strings, and keeps aggregate counts only. `README.md` → "Point it at your own collector". App behaviour unchanged (public build still sends nothing).
- **Collector Regression Gate:** `e2e/analytics-worker.spec.ts` drives the Worker's `fetch` in Node (accept/reject, 50-event + 64 KB caps, CORS preflight, no header reads) and fails if `src/` emits a `trackEvent` name the blueprint's `KNOWN_EVENTS` lacks — keep that set in sync when adding events.
- **Live App:** 100% browser-only offline magazine PWA on GitHub Pages (`vite-plugin-pwa`, Dexie.js, Cache Storage, 45 MB hard cap).
- **Shipped Core:** Streamlined Boarding Card (no Flight Mood, technical options folded under `More options & storage`, sticky pack dock, per-chapter pre-pack estimate, 6-wide parallel image packing with 11s timeout), Edition cover/chapters/length filter/offline search/End of Edition colophon, vertical masonry Photo Gallery + lightbox, distraction-free Cabin Reader (themes, highlights, scroll resume, active reading-pace measurement `T13a-b-a`), Wind Down & Sleep Mode (0-MB synthesized WAV audio, full-viewport OLED lock), Saved Library + Markdown export, consistent Browser Back (`useOverlayHistory`), and programmatic a11y gate (`T14c`).
- **Feature Flags (`src/lib/features.ts`):** `ENABLE_PUZZLES = false` (Puzzles UI tree-shaken out; engines & `puzzles` table retained).
- **Next Up:** **T13b-b** (zero-server Cloudflare Worker collector blueprint + README setup). **T17 shipped:** the boarding card is one 390x844 screen — literal `Offline reading for your flight.` hero (stat tiles gone), six primary topics with a pinned-selection `+ N more` / `Fewer topics` chip, first-visit default = first 6 catalog topics, and `IosInstallTip` deferred on `#preflight` until an edition is packed; adds `topic_list_toggled` (`{ expanded, total }`) and `e2e/landing-fold.spec.ts` (fold geometry + toggle/pinning). **T13b-a shipped:** new `src/lib/readingInsights.ts` (`summariseReading()` pure, `getReadingInsights()` reads the queue once) feeds the Saved tab's Reading Moments card — measured pace, favourite chapter, stories finished, minutes read, offline minutes — and emits `reading_insights_viewed` with counts only. **T13a-c shipped:** `pack_completed`/`pack_failed`/`article_opened`/`article_bookmarked`/`highlight_created` carry counts + stable feed `sourceId` only; `font_size_changed` (`{ fontSize }`), `filter_used` (`{ filter }`) and `offline_link_queued` (`{ host }`) replace the old names; the Saved tab names what is counted and what never is. `sourceId` persists on `articleContent` for editions packed after this run (old editions fall back to `"unknown"`).

## Key File Map
- **Shell & Routing:** `src/App.tsx`, `src/index.css` (Light/Sepia/OLED tokens + `.winddown-screen`), `src/lib/historyRouting.ts`, `src/lib/useOverlayHistory.ts`, `src/lib/useOnlineStatus.ts`.
- **Packing & Storage:** `src/db/preflightDb.ts` (Dexie `preflight-db` v4: `editions`, `articles`, `articleContent`, `highlights`, `queuedLinks`, `analyticsQueue`, `preferences`, `puzzles`), `src/lib/flightPacker.ts`, `src/lib/localData.ts`, `src/lib/gallery.ts`.
- **Reading & Pace:** `src/components/PreflightSetup.tsx`, `src/components/EditionHome.tsx`, `src/components/ArticleReader.tsx`, `src/components/PhotoGallery.tsx`, `src/components/WindDownMode.tsx`, `src/components/SavedLibrary.tsx`, `src/lib/readingSpeed.ts`, `src/lib/readingPace.ts`, `src/lib/ambientAudio.ts`, `src/lib/analytics.ts`.
- **Feed Pipeline:** `feeds.json`, `scripts/build-feeds.mjs`, `scripts/feed-cleanup.mjs`, `scripts/gallery.mjs`, `scripts/curiosity.mjs`, `scripts/adapters/{index,lib,rss,jsonfeed,static}.mjs`.
- **E2E Harness:** `playwright.config.ts` (`mobile` 390x844 + `desktop` 1280x800), `e2e/support/catalogFixture.ts` (`packAndOpenMagazine`, `expandMoreOptions`), `e2e/support/harness.ts`.

## Non-Negotiable Constraints & Gotchas
- **Zero-PII Analytics (`src/lib/analytics.ts`):** Counts, slugs, hosts, and buckets only—never titles, quotes, notes, search text, URLs, or user/session IDs.
- **UI Floors:** 44x44px mobile touch targets (`min-h-11`), >= 12px micro-labels, WCAG AA (>= 4.5:1) across Light/Sepia/OLED.
- **Workflow Protection:** Never edit `.github/workflows/`.
- **Recent Notes:**
  - `T13a-b-a` measures active reading time in `ArticleReader` and stores `personalWpm` median; masthead pricing now follows it too.
  - `T13a-b-b` prices every `EditionStory` once in `getEditionView()` (`personalWpm` via `readMinutesOf()`), re-prices live through `repriceEditionView()`/`onPaceMeasured`, and treats junk stored paces as uncalibrated.
