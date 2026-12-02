# Preflight — Autonomous Task Queue

> **Operating Rule:** Pick ONE small, completable chunk per run. Always check `In Progress` first. Every feature task must add/update Playwright tests for both **mobile (`390x844`)** and **desktop (`1280x800`)**, emit anonymous analytics events via `src/lib/analytics.ts`, and update `CONTEXT.md` + `README.md`.

## Inbox
- Add horizontal swipe gesture between articles inside a Topic Chapter.
- Add OPML export of enabled topics.

## In Progress

_(none — **T13a-c** shipped this run; next up is **T13b**, the personal Reading Insights card + zero-server collector blueprint)_

## Queue

- [ ] **T13b — Personal Reading Insights Card & Zero-Server Collector Blueprint (`src/components/SavedLibrary.tsx`, `scripts/analytics-worker.example.js`)**
  - **Goal:** Give users meaningful on-device reading stats and give the repo owner a ready-to-deploy $0 privacy-first Cloudflare Worker receiver for aggregate telemetry.
  - **Scope:** (1) Upgrade the on-device **Reading Moments** card in `SavedLibrary.tsx` using local Dexie data to show personal reading pace (`X wpm`), favorite topic, stories finished, and total offline reading minutes. (2) Add a ~50-line `scripts/analytics-worker.example.js` Cloudflare Worker template (and concise setup steps in `README.md`) that receives batched POSTs from `VITE_ANALYTICS_URL`, explicitly discards `CF-Connecting-IP` and `User-Agent` headers, validates the zero-PII event schema, and logs aggregate counters.
  - **Acceptance:** Mobile & desktop Playwright tests verify the upgraded Reading Moments card renders cleanly with zero overflow; `npm run build` and targeted Playwright specs pass; `CONTEXT.md` + `README.md` updated.

## Done
_(Older completed tasks archived in `docs/TASKS_ARCHIVE.md`; keep new Done entries to 1 short sentence.)_

- [x] **T13a-c — Zero-PII analytics enrichment & an honest opt-out explainer:** Pack/open/bookmark/highlight/filter/text-size/link receipts now carry primitive counts and feed ids only, and the Saved tab names exactly what is and is never counted.

- [x] **T13a-b-b — Price the edition at the measured pace (part 2/2 of T13a-b):** Masthead, cards, chapters and the Length filter now share one honest `readMinutes`, re-priced live on calibration.
- [x] **T13a-b-a — Measure real reading time in the cabin reader (part 1/2 of T13a-b):** The reader now measures instead of assuming.
- [x] **T15c-c — Strip Raw Markdown Links from Excerpts (part 4/4 of T15c):** No card shows `[#TextureTuesday](https://…)` or `**bold**` any more.
- [x] **T15c-b — Pre-Pack Estimate Accuracy (per-chapter bytes per story):** The boarding card's `≈ N stories · X MB` now prices each chapter at its own `estimatedBytes ÷ articleCount` instead of applying one selectio.
- [x] **T15c-d — Wind Down Full-Viewport Coverage (part 3/4 of T15c):** The OLED night surface now really reaches every edge — no more cream strip down the right side on desktop in Light theme.
- [x] **T15c-a — Parallel image verification (part 1/4 of T15c):** A 20-photo edition no longer waits for one airport-Wi-Fi request after another.
