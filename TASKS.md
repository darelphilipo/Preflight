# Preflight — Autonomous Task Queue

> **Operating Rule:** Pick ONE small, completable chunk per run. Always check `In Progress` first. Every feature task must add/update Playwright tests for both **mobile (`390x844`)** and **desktop (`1280x800`)**, emit anonymous analytics events via `src/lib/analytics.ts`, and update `CONTEXT.md` + `README.md`.

## Inbox
- Add horizontal swipe gesture between articles inside a Topic Chapter.
- Add OPML export of enabled topics.

## In Progress

_(none — **T18c-b** shipped this run; next up is **T19**, the `Photos (N)` chapter pill)_

## Queue

- [ ] **T19 — Magazine Pacing: `Photos (N)` Chapter Pill & Interleaved Visual Interludes (`src/components/EditionHome.tsx`, `src/components/PhotoGallery.tsx`)**
  - **Goal:** Make packed photography, memes, and comics immediately discoverable on long 6h+ editions instead of burying them at the bottom after 40+ story cards.
  - **Scope:**
    1. **`Photos (N)` Chapter Pill (`EditionHome.tsx`):** When the edition has >= 1 verified gallery photo, add a `Photos` pill (with photo count badge, `min-h-11`) inside the top Chapters rail right after `All stories`. Selecting `Photos` renders the full vertical Pinterest-style masonry `PhotoGallery` right at the top of `#edition` (no scrolling required). Hide the pill on Image-lite / 0-photo editions.
    2. **Interleaved Visual Interludes (`EditionHome.tsx`):** On `All stories` (when no search query, specific topic chapter, or length filter is active) and when gallery photos exist, weave a calm **2-photo Visual Interlude** after every **6 story cards** (natural aspect ratios, compact 2-line title + source, tapping opens the existing full-screen lightbox at that photo's exact index, plus a quiet `All N photos →` link that switches to the `Photos` chapter). Cycle cleanly through available gallery photos without duplicating the same pair back-to-back.
    3. **Back-of-Magazine Polish:** Keep the full masonry gallery reachable via `Photos` (and keep `Wind Down` cleanly at the bottom of the Edition without forcing users to scroll past all stories to find photos).
  - **Acceptance:** Update/add targeted Playwright E2E tests on `mobile` (`390x844`) and `desktop` (`1280x800`) verifying: (a) `Photos` pill appears in the chapter rail and shows the vertical masonry wall at the top when tapped (and hides on 0-photo/Image-lite packs), (b) Visual Interludes appear every ~6 cards on `All stories` and disappear when filtering by topic/length/search, and (c) tapping an interlude photo opens the full-screen lightbox at the matching photo index; `npm run build` + targeted specs pass; `CONTEXT.md` + `README.md` updated.

- [ ] **T19b — News Freshness Caps (`maxAgeDays`) & Clean Date Labels (`feeds.json`, `scripts/build-feeds.mjs`, `src/components/EditionHome.tsx`, `src/components/PhotoGallery.tsx`)**
  - **Goal:** Keep breaking news, business, and sports genuinely fresh while letting evergreen essays and photography feel timeless.
  - **Scope:**
    1. **Per-topic `maxAgeDays` in `feeds.json` & `scripts/build-feeds.mjs`:** Add an optional `maxAgeDays` field per topic in `feeds.json` and filter out stale items during feed ingestion (dropping items older than `maxAgeDays` relative to build time):
       - `world`, `sports`, `business`: **`maxAgeDays: 2`**
       - `tech`, `visuals`: **`maxAgeDays: 7`**
       - Evergreen (`longreads`, `science`, `culture`, `breaks`, `indie`, `curiosity`): **`maxAgeDays: 60`** (or unset).
       - If an item has a missing/invalid date, handle safely without crashing (never let a 2-week-old dated news item slip into `world`/`sports`/`business`).
    2. **Freshness timestamp on story cards (`EditionHome.tsx`):** Show a subtle, honest date/age beside the source label on story cards (e.g. `BBC WORLD · 4h ago` or `2 DEC`, formatted from `publishedAt` cleanly offline).
    3. **Timeless Photo Gallery tiles (`PhotoGallery.tsx`):** Show the source (`WIKIMEDIA COMMONS` / `LEMMY`) on masonry tiles instead of the POTD date (`29 NOV 2026`), keeping the full date & credit inside the lightbox viewer.
  - **Acceptance:** Add/update targeted Playwright/Node tests verifying `maxAgeDays` drops >2-day-old `world`/`sports`/`business` items while keeping evergreen longreads, story cards render clean relative/short dates, and Photo Gallery tiles show source without stale date headers on `390x844` and `1280x800`; `npm run build` + targeted specs pass; `CONTEXT.md` + `README.md` updated.

## Done
_(Older completed tasks archived in `docs/TASKS_ARCHIVE.md`; keep new Done entries to 1 short sentence.)_

- [x] **Issue #23** — iPhone SE shell polish: single-line tab labels, full `OFFLINE EDITION` subtitle, inline `Flight ready` check, and a dock that yields to the card CTA.

- [x] **T18c-b — Storage moves into the ⚙ sheet:** meter + two-tap Clear/Reset live in one Storage section, and a `subscribeStorageCleared()` bus refreshes the card and Saved tab behind it.

- [x] **T18 — ⚙ Settings & About umbrella:** Appearance, Privacy, Storage, Diagnostics, About and the optional coffee link now live in one header sheet.

- [x] **T18c-a — End of Edition coffee line:** one quiet footer link (shared `useSupportLink` hook) queues to Read After Landing offline and hides when `VITE_SUPPORT_URL` is unset.

- [x] **T18b — Full ⚙ sheet:** header cycler, Privacy and Diagnostics all live in the sheet; `#preflight`/`#saved` stay focused.

- [x] **T18b-c — Diagnostics moves into the ⚙ sheet:** `Simulate offline` left the boarding card's disclosure; one `toggleSimulatedOffline` E2E helper fronts every spec.

- [x] **T18b-b — Privacy moves into the ⚙ sheet:** the analytics switch + counted/never-recorded explainer left `#saved`; also fixes reload-while-open re-opening the sheet.

- [x] **T18b-a — Header 1-tap theme cycler:** the header's three theme lights became one 44px `Light → Sepia → Cabin Dim` cycler beside the ⚙, with the full selector still in the sheet.

- [x] **T17b — Fit the boarding card on a real mobile browser (`390x720`):** short chapter chips (3 rows), no duplicate length pill, and **Pack for flight** 63px above the tab bar.

- [x] **T18a — Settings & About sheet (part 1/3 of T18):** a 44px `⚙` in the header opens a dialog with the 3-way reading theme and an About section, closing cleanly on Escape, backdrop, ✕ or Back.

- [x] **T13b-b — Zero-server collector blueprint:** an optional free Worker that drops IP/UA, rejects unknown events/PII-shaped props, and keeps aggregate counts only.

- [x] **T17 — Single-screen pre-flight landing:** literal hero, six topics + `+ N more`, and **Pack for flight** above the tab bar on a 390x844 phone; the iOS tip now waits for a pack.

- [x] **T13b-a — Reading Insights card:** the Saved tab now shows the measured pace, favourite chapter, stories finished, minutes read and offline minutes, all on-device.

- [x] **T13a-c — Zero-PII analytics enrichment & an honest opt-out explainer:** Pack/open/bookmark/highlight/filter/text-size/link receipts now carry primitive counts and feed ids only, and the Saved tab names exactly what is and is never counted.

- [x] **T13a-b-b — Price the edition at the measured pace (part 2/2 of T13a-b):** Masthead, cards, chapters and the Length filter now share one honest `readMinutes`, re-priced live on calibration.
- [x] **T13a-b-a — Measure real reading time in the cabin reader (part 1/2 of T13a-b):** The reader now measures instead of assuming.
- [x] **T15c-c — Strip Raw Markdown Links from Excerpts (part 4/4 of T15c):** No card shows `[#TextureTuesday](https://…)` or `**bold**` any more.
- [x] **T15c-b — Pre-Pack Estimate Accuracy (per-chapter bytes per story):** The boarding card's `≈ N stories · X MB` now prices each chapter at its own `estimatedBytes ÷ articleCount` instead of applying one selectio.
- [x] **T15c-d — Wind Down Full-Viewport Coverage (part 3/4 of T15c):** The OLED night surface now really reaches every edge — no more cream strip down the right side on desktop in Light theme.
- [x] **T15c-a — Parallel image verification (part 1/4 of T15c):** A 20-photo edition no longer waits for one airport-Wi-Fi request after another.
