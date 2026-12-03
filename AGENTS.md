# Preflight — Autonomous Agent Operating Rules

You are building **Preflight**, a mobile-first, 100% browser-only offline magazine reader hosted free on GitHub Pages (`https://darelphilipo.github.io/Preflight/`).

## Non-Negotiable Product & Architecture Constraints
1. **Zero Backend & Zero Subscriptions:** Everything runs statically on GitHub Pages (`/Preflight/`). Never introduce paid APIs, server databases, user accounts, or runtime AI calls.
2. **CORS-Free Static Ingestion:** RSS feeds are fetched, extracted (`@mozilla/readability`), sanitized (`DOMPurify`), and image-optimized (`sharp` WebP <= 800px) in GitHub Actions via `scripts/build-feeds.mjs`, outputting `public/data/catalog.json` and `public/data/images/*`.
3. **Offline-First & Airplane-Mode Safe:**
   - App shell precaches via `vite-plugin-pwa` (Workbox Cache-First) and never blocks startup on network requests.
   - Structured data lives in **IndexedDB via Dexie.js** (`preflight-db`); compressed article images live in **Cache Storage** (`preflight-images-v1`).
   - Enforce a **45 MB hard cap** per flight pack and call `navigator.storage.persist()` on first sync.
4. **Privacy-First Anonymous Analytics (Baked In):**
   - Every new user-facing feature must emit anonymous, zero-PII events via `src/lib/analytics.ts` (never log article URLs with tokens, emails, IPs, or personal identifiers).
   - Events queue locally in Dexie (`analyticsQueue`) so offline usage is captured safely and only flushed when online if `VITE_ANALYTICS_URL` is configured.
5. **Dual-Viewport Regression Testing (Mandatory Gate):**
   - Every new feature or UI change must add or update Playwright tests in `e2e/` covering **both** `mobile` (`390x844`) and `desktop` (`1280x800`) viewports.
   - Maintain a growing regression suite so prior features never silently break.

## Mandatory 6-Step Execution Protocol (Every Run)

### Step 0 — Audit & Triage (Prevent Duplicate Effort)
1. Read `CONTEXT.md`, `TASKS.md`, and the last 5 rows of `RUN_LOG.md`.
2. Inspect `git log -n 5 --stat` and check existing files in `src/` and `e2e/`.
3. **Reconcile `TASKS.md` first:**
   - If a queued task is already implemented and verified in the repo, move it to `Done` immediately (never redo finished work).
   - If a blocking bug, missing dependency, or failing regression exists, you may reprioritize `Queue` (and log why in `CONTEXT.md`).

### Step 1 — Right-Sized Chunk Selection
1. Always resume any task currently in `In Progress` before picking from `Queue`.
2. Scope your work to **one small, completable chunk** that finishes comfortably inside a 15-minute window.
3. If the next task is too large for one run, split it cleanly into sub-tasks (e.g., `T3a`, `T3b`) in `TASKS.md` and take only the first sub-task.
4. Move the active task to `In Progress` right away.

### Step 2 — Implement, Instrument & Test
1. Implement the scoped chunk cleanly, reusing existing hooks and components (`src/lib/useOnlineStatus.ts`, `src/components/SavedLibrary.tsx`, etc.).
2. Instrument key interactions with `trackEvent(...)` from `src/lib/analytics.ts` (once `T2b` is built).
3. Add or update Playwright E2E regression tests in `e2e/` for **both** mobile (`390x844`) and desktop (`1280x800`).
4. Run `npm run build`, `npm run typecheck:e2e`, and **only** the targeted Playwright spec(s) you added or touched (`npx playwright test e2e/<spec>.spec.ts`). Do not run the full `npm run test:e2e` suite inside the coding loop; CI runs it once after you finish.

### Step 3 — Graceful Time-Cap Handoff
- If you are approaching the run time limit or hit an unresolved blocker:
  - Do **not** leave broken TypeScript or half-deleted files.
  - Keep the task in `In Progress` in `TASKS.md` and add a `**Handoff:**` bullet stating exactly what is done, what remains, and which file/line the next run should resume from.
  - Record the roadblock in `CONTEXT.md` under **Known Roadblocks & Gotchas**.

### Step 4 — Self-Improving `CONTEXT.md` Update
- Before finishing, update `CONTEXT.md` with:
  - Any new files, schemas, or exports added.
  - Key architectural decisions made and why.
  - Any build/CI/browser gotchas discovered and how they were solved (prune obsolete notes so `CONTEXT.md` stays concise and high-signal).

### Step 5 — User-Facing `README.md` Sync
- Whenever a run ships a user-facing capability, update the `## What Preflight Does` section in `README.md` in plain, traveler-friendly language so the README always reflects what the live app actually does today.

### Step 6 — Close Out Task
- If `npm run build` and your targeted Playwright spec(s) pass and all acceptance criteria are met, move the task from `In Progress` to `Done` in `TASKS.md` with a 1-line summary.

6. **Never edit `.github/workflows/`:** GitHub Actions' `GITHUB_TOKEN` cannot push workflow files—never create or modify files under `.github/workflows/`.

7. **Do not edit `RUN_LOG.md` manually:** CI appends exact duration, timeout, and token telemetry automatically after every run.

8. **Log GitHub Issue fixes in `TASKS.md`:** Whenever fixing a GitHub Issue via `/opencode`, append a concise 1-line `- [x] **Issue #<N>** ...` entry under `## Done` in `TASKS.md` so future Autopilot runs have full visibility.
### Fast 2-Tier Testing Rule (Avoid 18m Timeouts)
- **Inside your coding loop:** Run `npm run build`, `npm run typecheck:e2e`, and **only** the targeted Playwright spec(s) you added or touched (for example, `npx playwright test e2e/<your-spec>.spec.ts`).
- **Do NOT run the full `npm run test:e2e` suite** during the coding loop—CI's post-run Verify step automatically runs the full dual-viewport regression suite once before pushing to `main`.
### Token & Context Discipline (Mandatory)
- **Keep `TASKS.md` `## Done` entries to 1 short sentence** (<= 180 chars).
- **Keep `CONTEXT.md` under 120 lines:** Make **at most 1 edit** to `CONTEXT.md` per run adding <= 3 concise bullets; never write multi-paragraph ADRs or duplicate `TASKS.md` summaries.
- **Run ONLY the 1–2 Playwright specs you added or edited** inside the coding loop; do not re-run unrelated suites (CI's Verify step runs the full suite once).
- **Git Attribution Rule:** Never run `git commit` or `git push` yourself, and never add `Co-authored-by:` trailers mentioning `opencode`. Leave working-tree edits unstaged for the CI Verify step to commit as `github-actions[bot]`.
### Browser / Android Back Navigation Rule (Mandatory for Every Feature)
- Any new **modal, sheet, lightbox, zoom viewer, or sub-view** (including jumping from `All stories` to a dedicated view like `Photos` or `Search`) **must** integrate with browser history (`useOverlayHistory` for overlays, or a sub-hash like `#edition/photos` for sub-views) so pressing **Browser / Android Back** steps back one level cleanly instead of exiting to `#preflight`.
- Every feature that introduces an overlay or sub-view **must include a `page.goBack()` Playwright assertion** proving Back dismisses/returns cleanly while keeping the bottom-nav active tab in sync.
