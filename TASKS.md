# Preflight — Autonomous Task Queue

> **Operating Rule:** Pick ONE small, completable chunk per run. Always check `In Progress` first. Every feature task must add/update Playwright tests for both **mobile (`390x844`)** and **desktop (`1280x800`)**, emit anonymous analytics events via `src/lib/analytics.ts`, and update `CONTEXT.md` + `README.md`.

## Inbox
- Add horizontal swipe gesture between articles inside a Topic Chapter.
- Add OPML export of enabled topics.

## In Progress

_(none — **Issue #29** shipped this run; next up is **T19b-c**, timeless gallery tiles)_

## Queue

- [ ] **T19b-c — Timeless Photo Gallery tiles (part 3/3 of T19b) (`src/components/PhotoGallery.tsx`):** Show the source (`WIKIMEDIA COMMONS` / `LEMMY`) on masonry tiles instead of the POTD date, keeping the full date & credit in the lightbox.

- [ ] **T16a — In-Reader "Minutes Left" Progress Pill (`src/components/ArticleReader.tsx`)**
  - **Goal:** Let travelers see at a glance how much reading time remains in the current article (calibrated by `personalWpm`).
  - **Scope:** Show a quiet, WCAG AA-legible pill in the reader bar (`~Xm left`, computed from `Math.max(1, Math.ceil((1 - scrollProgress) * readMinutes))`, showing `Done` at `>= 90%`). Tapping the pill (`min-h-11`, `aria-label`) toggles between `~Xm left` and `XX% read` (persisted in `preferences.readerProgressMode`). Keep the bar clean on `390x844` mobile with zero overflow.
  - **Acceptance:** Targeted Playwright spec on `mobile` (`390x844`) and `desktop` (`1280x800`) verifies the pill updates as the reader scrolls, toggles `%` vs `min left` across reload, and has zero horizontal overflow; `npm run build`, `npm run typecheck:e2e`, and targeted spec green; `CONTEXT.md` + `README.md` updated.

- [ ] **T16b — Tap-to-Zoom on In-Article Images & Comics (`src/components/ArticleReader.tsx`, `src/lib/useOverlayHistory.ts`)**
  - **Goal:** Make science diagrams, charts, and webcomics (`xkcd`, SMBC) effortless to inspect on a 390px phone screen.
  - **Scope:** Tapping any `<img>` inside `reader-body` opens a full-screen OLED dark image viewer (`role="dialog"`, `aria-modal="true"`, Escape + Browser Back via `useOverlayHistory`, `44x44px` close `X` button) displaying the full image cleanly scaled with its `alt`/caption text below and a 1-tap `1x / 2x` zoom toggle. Emit anonymous `article_image_zoomed` (`{ topicId }` only).
  - **Acceptance:** Targeted Playwright spec on `mobile` (`390x844`) and `desktop` (`1280x800`) verifies tapping an article image opens the viewer with its alt/caption, `1x/2x` zoom works, and Escape + Browser Back close it without leaving the article; `npm run build`, `npm run typecheck:e2e`, and targeted spec green; `CONTEXT.md` + `README.md` updated.

- [ ] **T16c — `Aa` Typography Popover: Font Size, Serif/Sans & Line Spacing (`src/components/ArticleReader.tsx`, `src/db/preflightDb.ts`)**
  - **Goal:** Give readers Kindle/Readwise-grade typography comfort without cluttering the cabin reader bar.
  - **Scope:** Consolidate the reader bar's font-size controls into a clean `Aa` button (`min-h-11`, `aria-expanded`) that opens a compact popover directly above the bar with three persisted controls (additive `preferences` keys, no Dexie version bump): (1) Font size (`-` / value / `+`), (2) Typeface (**Serif** / **Sans**), and (3) Line spacing (**Compact** / **Calm** / **Airy**). Apply immediately to `reader-body` via CSS variables/classes; Escape or outside tap dismisses the popover. Emit anonymous `typography_changed` (`{ typeface, spacing }` slugs only).
  - **Acceptance:** Targeted Playwright spec on `mobile` (`390x844`) and `desktop` (`1280x800`) verifies all three controls update computed styles on `reader-body`, survive reload, meet 44px touch targets, and cause zero overflow; `npm run build`, `npm run typecheck:e2e`, and targeted spec green; `CONTEXT.md` + `README.md` updated.

- [ ] **T20 — Pure-CSS Boarding Pass Card, Flight-Path Packing Animation & Single Progress Bar (`src/components/PreflightSetup.tsx`, `src/index.css`)**
  - **Goal:** Give the Boarding Card an unmistakable, calm Apple-Wallet-style boarding-pass silhouette in pure CSS (zero images), remove duplicate packing progress and filler copy, and add a subtle flight-themed packing animation—while preserving the single-screen `390x720` mobile fit.
  - **Scope:**
    1. **Remove Clutter & Duplicate Progress:**
       - Remove the `"Ready when you are."` filler line completely.
       - Never show two packing progress bars simultaneously: show the in-card flight-path progress track while packing, and only show the floating `sticky-pack-dock` when the Boarding Card's primary CTA / progress area is scrolled out of view.
    2. **Pure-CSS Boarding Pass Silhouette (zero images, Light/Sepia/OLED safe):**
       - Add a slim ticket-header strip at the top of the card (`BOARDING PASS` left · compact topic/story count right, ≥ 12px, WCAG AA).
       - Add a horizontal **perforated tear-off divider** (`border-t border-dashed`) with two semicircular side notches (`::before`/`::after` circles colored with `--pf-canvas` on the left and right edges) separating the top stub (Topics + Flight Length) from the bottom action stub (`Pack for flight` / `Open Edition →`).
       - Keep it minimal and editorial—no fake airport codes, seat numbers, or tall barcodes that would push the CTA below the fold.
    3. **Flight-Path Packing Track (`ONLINE ··· ✈ ··· OFFLINE`):**
       - While packing, render a compact dotted flight path between `ONLINE` and `OFFLINE` where a small inline SVG airplane icon glides smoothly from `0%` to `100%` as topics download and images verify (respecting `prefers-reduced-motion: reduce` with no motion/instant position update), keeping the accessible `pack-status` live narration.
  - **Acceptance:** Targeted Playwright tests on `mobile` (`390x720` / `390x844`) and `desktop` (`1280x800`) verify: (a) `"Ready when you are."` is gone, (b) `Pack for flight` still fits above the bottom nav at `390x720`, (c) the perforated tear-off divider and flight-path packing track render cleanly with zero horizontal overflow across Light/Sepia/OLED, and (d) only one progress indicator is visible at a time when the card CTA is in view; `npm run build`, `npm run typecheck:e2e`, and targeted specs pass; `CONTEXT.md` + `README.md` updated.

## Done
_(Older completed tasks archived in `docs/TASKS_ARCHIVE.md`; keep new Done entries to 1 short sentence.)_

- [x] **Issue #29** — Reader/feed chrome cleanup (duplicate H1, BBC image labels), Photos hides Length/Hide read, Back restores the All stories scroll offset, and one Flight ready summary.

- [x] **Issue #27** — Overlay/Photos Back hardening, BBC byline/caption/related-list cleanup, interlude image fallback, singular Saved minutes and a reliable Settings offline toggle.

- [x] **Issue #25** — Photos chapter Back: entering via the pill or **All N photos →** now owns `#edition/photos`, so Back returns to **All stories** (viewer → wall → stories) and **All stories** consumes the entry.

- [x] **T19b-b — Story-card freshness stamps:** each card and the cover now print an honest `4h ago` / `2 DEC` beside the source (full instant in `title`, nothing when undated), counted via `story_dates_shown`.

- [x] **T19b-a — Feed freshness caps:** `world`/`sports`/`business` drop items >2 days (tech/visuals >7) before extraction, evergreen chapters stay uncapped; pure `e2e/freshness.spec.ts` gate.
- [x] **T19-p2 — Visual interludes:** every sixth `All stories` card now yields to a two-photo pause (shared viewer at the exact index, `All N photos →`, hidden under topic/length/search).

- [x] **T19-p1 — `Photos (N)` chapter pill:** the rail now opens the uncollapsed packed wall at the top of the edition in one tap (hidden on 0-photo/Image-lite flights).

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
