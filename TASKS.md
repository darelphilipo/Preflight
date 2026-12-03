# Preflight — Autonomous Task Queue

> **Operating Rule:** Pick ONE small, completable chunk per run. Always check `In Progress` first. Every feature task must add/update Playwright tests for both **mobile (`390x844`)** and **desktop (`1280x800`)**, emit anonymous analytics events via `src/lib/analytics.ts`, and update `CONTEXT.md` + `README.md`.

## Inbox
- Add horizontal swipe gesture between articles inside a Topic Chapter.
- Add OPML export of enabled topics.

## In Progress

_(none — next up is **T20b** Flight-Path Track, then **T16a+c**, then **T16b+T19b-c**)_

## Queue

- [ ] **T20b — Flight-Path Packing Track (`ONLINE ··· ✈ ··· OFFLINE`) (`src/components/PreflightSetup.tsx`, `src/index.css`)**
  - **Goal:** Give the in-card progress track a calm flight metaphor without crowding the 390x720 fold.
  - **Scope:** While packing, render a compact dotted path between `ONLINE` and `OFFLINE` (≥ 12px labels, WCAG AA) where a small inline SVG airplane glides from `0%` to `100%` as topics download and images verify; honour `prefers-reduced-motion: reduce`; keep `pack-status` as the single announced narration. Keep only one progress indicator (the dock still takes over only when the action stub scrolls away, per T20a).
  - **Acceptance:** Targeted Playwright spec on `mobile` (390x720 / 390x844) and `desktop` (1280x800) verifies the track renders with the plane positioned by progress, no overflow across Light/Sepia/Cabin Dim, reduced-motion leaves the plane static, and the dock/single-progress rule still holds; `npm run build`, `npm run typecheck:e2e`, target specs pass; `CONTEXT.md` + `README.md` updated.

- [ ] **T16a+c — Unified Cabin Reader Bar: `Aa` Typography Popover & Live `~Xm left` / `%` Pill (`src/components/ArticleReader.tsx`, `src/db/preflightDb.ts`)**
  - **Goal:** Redesign the reader bottom bar once cleanly—combining Kindle/Readwise typography controls with live calibrated reading-time remaining, with zero crowding on `375px` phones.
  - **Scope:**
    1. **`Aa` Typography Popover:** Replace the inline `- 20 +` controls with a clean `Aa` button (`min-h-11`, `aria-expanded`) opening a compact popover directly above the bar (Escape, outside tap, and Browser Back via `useOverlayHistory` dismiss it cleanly) with 3 persisted controls (additive `preferences` keys, no Dexie bump): **Font size** (`-` / value / `+`), **Typeface** (`Serif` / `Sans`), and **Line spacing** (`Compact` / `Calm` / `Airy`). Apply immediately to `reader-body`; emit anonymous `typography_changed` (`{ typeface, spacing }` slugs only).
    2. **Live `~Xm left` / `%` Pill:** In the freed reader-bar space, show a quiet WCAG AA-legible pill (`~Xm left` computed from `Math.max(1, Math.ceil((1 - scrollProgress) * readMinutes))`, showing `Done` at `>= 90%`). Tapping the pill (`min-h-11`, `aria-label`) toggles between `~Xm left` and `XX% read` (persisted in `preferences.readerProgressMode`).
  - **Acceptance:** Targeted Playwright spec on `mobile` (`375x667` / `390x844`) and `desktop` (`1280x800`) verifies all 3 typography controls update computed styles and survive reload, Escape + `page.goBack()` dismiss the `Aa` popover without leaving the article, the progress pill updates on scroll and toggles `%` vs `min left` across reload, and all controls meet 44px touch targets with zero overflow; `npm run build`, `npm run typecheck:e2e`, and targeted specs pass; `CONTEXT.md` + `README.md` updated.

- [ ] **T16b+T19b-c — In-Article Tap-to-Zoom Image Viewer & Timeless Photo Gallery Tiles (`src/components/ArticleReader.tsx`, `src/components/PhotoGallery.tsx`, `src/lib/useOverlayHistory.ts`)**
  - **Goal:** Make science diagrams and webcomics (`xkcd`, SMBC) effortless to inspect on phones, and finish the timeless Photo Gallery tile labels in the same photo-focused pass.
  - **Scope:**
    1. **Tap-to-Zoom on Article Images (`ArticleReader.tsx`):** Tapping any `<img>` inside `reader-body` opens a full-screen OLED dark image viewer (`role="dialog"`, `aria-modal="true"`, Escape + Browser Back via `useOverlayHistory`, `44x44px` close `X` button) displaying the full image with its `alt`/caption text below and a 1-tap `1x / 2x` zoom toggle. Emit anonymous `article_image_zoomed` (`{ topicId }` only).
    2. **Timeless Photo Gallery Tiles (`PhotoGallery.tsx`):** Show the source (`WIKIMEDIA COMMONS` / `LEMMY`) on masonry tiles instead of the POTD date (`29 NOV 2026`), keeping the full date & credit inside the lightbox viewer.
  - **Acceptance:** Targeted Playwright specs on `mobile` (`390x844`) and `desktop` (`1280x800`) verify tapping an article image opens the zoom viewer with alt/caption, `1x/2x` zoom works, Escape + `page.goBack()` close it without leaving the article, and Photo Gallery tiles show source labels without stale date headers; `npm run build`, `npm run typecheck:e2e`, and targeted specs pass; `CONTEXT.md` + `README.md` updated.

### T21: Generous Flight-Duration Variety Buffer (~1.75x)
- **Goal:** Pack ~1.75x the selected flight duration in reading time (e.g. 1h -> ~105m, 3h -> ~315m, 6h -> ~630m) so travellers can skip stories that don't fit their mood without running out of material.
- **Guardrails:**
  - Keep the UI flight-length labels (`1h`, `3h`, `6h`, etc.) unchanged, and keep packing fast by capping per-pack cached images reasonably if needed (text articles are tiny and should pack freely up to the buffer target).
  - Update any boarding-card estimate copy and existing E2E assertions that expect exact 1:1 packed reading-time bounds, plus add/update a targeted E2E check verifying the buffered pack exceeds the base flight duration.

## Done
_(Older completed tasks archived in `docs/TASKS_ARCHIVE.md`; keep new Done entries to 1 short sentence.)_

- [x] **Issue (Visual Interludes)** — long editions use each packed picture at most once and stop inserting pauses when the photo pool runs out; `e2e/photo-interlude.spec.ts` gates both viewports.

- [x] **T20a — Boarding-pass silhouette:** one `BOARDING PASS` header strip, a pure-CSS dashed tear-off with canvas notches, no filler status line, and one progress bar at a time.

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
