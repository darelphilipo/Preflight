# Preflight — Autonomous Task Queue

> **Operating Rule:** Pick ONE small, completable chunk per run. Always check `In Progress` first. Every feature task must add/update Playwright tests for both **mobile (`390x844`)** and **desktop (`1280x800`)**, emit anonymous analytics events via `src/lib/analytics.ts`, and update `CONTEXT.md` + `README.md`.

## Inbox
- Add horizontal swipe gesture between articles inside a Topic Chapter.
- Add OPML export of enabled topics.

## In Progress

_(none — next up is a horizontal swipe between stories inside a Topic Chapter)_

## Queue

## Done
_(Older completed tasks archived in `docs/TASKS_ARCHIVE.md`; keep new Done entries to 1 short sentence.)_

- [x] **Empty cover, again** — the home cover reads the copy saved on the device first, so a stalled photo request no longer leaves it blank.
- [x] **Empty cover** — after a download the home cover tries up to 12 saved photos instead of one, and shrinks when none fits.
- [x] **Photos and feed report** — only real picture posts reach Photos, and a feed with just old posts is called quiet instead of dead.
- [x] **Fewer words** — slogans, dotted lines and the "no ads" line are gone, and the swipe help shows only until the first story is sorted.
- [x] **Reader polish** — photos open whole, paragraphs and photos get proper spacing on every source, and the text panel and share message behave.
- [x] **Launch fixes** — sharp Public Domain Review photos, a calm home cover, an estimate that matches the download, and cleaner Polygon and DW stories.
- [x] **Launch polish** — plain files open past the Service Worker, the Length row fits, the ready message never goes stale, and Triage photos fill the card.
- [x] **Saved fixes** Highlights keep their story name, links save once with their story, both get a filter, and the privacy text is accurate.
- [x] **Faster photos** — up to 24 at once in both download phases, 6 on weak signal; a reading time tapped while the card loads is never put back.
- [x] **Missing thumbnails** — a photo that fails during the download is retried in the background, and its thumbnail appears in Read without a reload.
- [x] **Background photo progress** — the ready message, a ring on the Read tab, Try now, and honest wording for weak signal, no space and missing photos.
- [x] **Background photos** — Read opens after six photos a story; the rest save while reading, open story first, and resume after a lost connection. Early 6h+ taps are kept.
- [x] **Cover on small and sideways phones** — the home headline and story now fit at 320px wide and with the phone held sideways.
- [x] **Magazine home page and desktop layout** — story photos fill the top of the home page; desktops get header tabs, two columns and a wider list; phone Read/Saved unchanged.
- [x] **Reading position** — returns to the exact paragraph or photo, reopens the story the phone closed, and adds a Continue reading card.
- [x] **Fresh Try one story** — a different teaser each visit, opened ones skipped, about five better teasers per topic, and "a few seconds left" wording.
- [x] **Quicker downloads** — "Fewer photos" switch (6 per story), up to 12 photos at once on a quick connection, and a time estimate based on photo size.
- [x] **Lighter downloads, clearer progress** — every story keeps all its photos, small past the 10th; the button fills with a percentage, plus photo count and time left.
- [x] **Feed photos and QA noise** — build reads `media:thumbnail` (Mental Floss, Noema, BBC) and `pagePhoto` pages, retries a failed feed once; weekly warnings use several days.
- [x] **Weekly feed stats** — each build logs per-feed counts to `feed-stats.json`; the weekly QA report flags lasting problems. SMBC comics and Guardian long reads kept.
- [x] **Feed skips** — NPR page retry with text-site fallback, photo stories under 150 words, narrower promo rules, offline-junk titles blocked, NPR Shots removed, skips logged.
- [x] **Picture lists & Guardian photos** — photo lists keep up to 100 pictures with no orphaned captions, and Guardian stories use the feed's widest photo.
- [x] **Share a story** — a reader Share button sends a link that opens the story on Preflight, with its own headline and photo in chat previews.
- [x] **Deutsche Welle photos** — the size its image addresses leave blank is filled in, so those stories keep their photos.
- [x] **Substack and IndieWire photos** — image addresses that contain commas are no longer cut in half, so those stories keep their photos.
- [x] **My Feeds photos and repairs** — feeds with common XML mistakes still open, and each story keeps one shrunk main photo offline.
- [x] **Feed proxy Worker** — new paste-ready `cloudflare/rss-proxy-worker.js` answers only the Preflight site and returns only RSS/Atom feeds.
- [x] **My Feeds as a topic** — feeds take turns, My Feeds can be picked, skipped or downloaded alone, and the estimate counts it.
- [x] **Issue — download button in the first view** — one-line hero copy and a tighter card keep **Try one story** and **Download to read offline** above the tab bar at 360x640.
- [x] **Issue — broader button wording** — **Download to read offline**, **Reading time** and *Enjoyed the read?* replace the flight-only labels in the app, guides and tests.
- [x] **Issue — guide links and share image** — quiet guide links at the bottom of the home page and a share card that no longer speaks only to fliers.
- [x] **Issue — broader SEO** — wider home metadata (including the title the app sets at runtime) and 3 new guides for distraction-free, Omnivore/Instapaper and no-Wi-Fi readers.
- [x] **Issue — download lifecycle fixes** — bookmarks made mid-download survive, one resumable download with working Cancel, honest airplane banner, and Read/Saved follow the device.

- [x] **Issue — pre-merge triage & handoff fixes** — unread Later stories survive a repack, auto-open and Escape respect the open screen, and Next story passes over hidden stories.

- [x] **Issue — dev E2E test fixes** — harness heading matches the new hero, and parallel-packing ignores `#read` image traffic so pack counters measure only the packer; all 56 targeted dual-viewport tests pass.

- [x] **Issue — polish: Triage toast/card gaps, My Feeds copy, mobile rail clipping & preview chrome** — toast slot + compact text-only cards, plain My Feeds copy, rail fades/chevron alignment, collapsed preview subtitle and mobile theme track; gated on both viewports.

- [x] **Issue — front-page value proof** — broader hero copy with a publication proof line, a compact index-only Try one story teaser, and a centered trust micro-line under the unchanged Download for flight CTA; gated on both viewports.

- [x] **v2.1d — Triage deck polish & Later visibility** — fixed card frame, pinned actions, throw/swipe physics with stamps and toast, real next-card peek and Later badges/counts in Edition + Saved; gated on both viewports.

- [x] **v2.3d — Custom feeds in offline editions** — enabled My Feeds pack in parallel under a My Feeds chapter with offline reading, isolated failures and quiet cancel; gated on both viewports.
- [x] **v2.3c — My Feeds modal** — add/toggle/delete custom feeds via the optional proxy plus OPML import/export, entry points in More options and Settings, stacked Back history and disabled-state copy; gated on both viewports.

- [x] **v2.3b — RSS/Atom fetcher** — sanitized proxy parsing, timeout/abort/size caps and an SSRF-guarded Worker blueprint ship UI-free; unit + dual-viewport specs gate it.

- [x] **v2.3a — custom feed registry, RSS proxy & OPML codec** — HTTPS-only proxy policy, capped local registry and pure OPML 2.0 parser/exporter ship with zero UI changes; gated by unit `custom-feeds.spec.ts`.

- [x] **Issue #142 — Reader source badge & Source sheet** — tapping a story's publisher lists same-source stories with jump and quick Mute/Unmute; preview hides both and Back steps sheet → reader → Read, gated on both viewports.

- [x] **Issue #141 — Content filters UI** — Settings adds blocked-word chips and muted-source controls; Edition/Triage filtering, hidden notice, all-hidden recovery and count-only `content_filter_changed` are gated on both viewports.

- [x] **v2.2a — Content filter store** — `contentFilters.ts` stores blocked words & muted sources under `preflight:contentFilters`; unit `content-filters.spec.ts` gates it.

- [x] **v2.1c — Library filter pills** — Saved's All Saved/Later/Bookmarks/Read/Skipped pills, one-tap Restore and two-tap Clear skipped work offline; gated by dual-viewport `e2e/saved-library.spec.ts`.

- [x] **v2.1b — Swipe-to-triage deck** — offline sorting hides skipped stories from feed/cover, stacks reader Back, and shows all-skipped recovery; dual-viewport `e2e/triage-deck.spec.ts`.

- [x] **Issue — v2.1a triage state store** — `src/lib/triage.ts` persists later/skipped under `preflight:triage` with a bounded undo stack and silent fallback; pure-Node `e2e/triage.spec.ts` gates it.

- [x] **Issue #135** — NASA ships from its canonical feed with page-image fallback and typed-image retry; Strange Horizons moves to `/feed/`; Loading Artist is retired.

- [x] **Issue — 3 static SEO landing pages** — adds `/offline-commute-reading/` with cross-linked footers, sitemap/llms/Workbox denylist and dual-viewport + unit gates.

- [x] **Issue — Weekly Feed QA cleanup** — `stripUnlocalizedImages` drops every `data-*` attr on kept images, `audit-feeds` keys `BAD_IMG_RE` on real `src=` (importable via a guarded `main()`), and `feeds.json` drops `cup-of-jo`, `ie-bollywood`, `the-ringer` and `ie-good-news`.

- [x] **Issue — pack progress in view** — `replace-reassurance` hides while packing and `Cancel` sits inline beside `Downloading…`, keeping the progress bar above the bottom nav; gated on both viewports.

- [x] **Issue — Share Preflight** — `settings-share`/`edition-share` share natively or copy `https://pre-flight.in`, always render, and emit `app_shared`; gated on both viewports.

- [x] **Issue — mid-pack cancel** — Cancel (card + dock) aborts the pack quietly, removes only new photos, keeps the prior edition, and never logs `pack_failed`; gated on both viewports.

- [x] **Issue — static SEO landing pages** — two zero-JS guides, sitemap/llms linked, Service-Worker fallback denied; gated by unit + dual-viewport specs.

- [x] **Issue — NASA thumbnail, excerpt spacing & preview footer** — image-only posts drop when their photo fails (25s fetch, `?w=1600` first, untyped RSS enclosures), `stripTags()` keeps drop caps/punctuation, and the sample reader covers the full viewport with `m-0`; gated by unit + dual-viewport specs.

- [x] **Issue — preview failures, offline peek & region repack prompt** — preview errors show inline, offline never fetches, stale chapters retry once, a region change flips the packed CTA, and the fitted-rail fade no longer lies; gated on both viewports.

- [x] **Issue — region-aware peek** — `index.json` samples carry feed regions (one per region + one global), and `#preflight` filters them with the packer's matcher, repainting on a Settings region change with no reload; gated on both viewports.
- [x] **Issue — peek-card thumbnails** — teasers carry `heroImage` in `index.json` and paint a 72px crop that collapses on failure and never fetches in Text only or while folded; gated on both viewports.

- [x] **Issue — sample preview polish** — samples now show their real hero/inline photos (tap-time only, failed frames removed), the footer says `Back to boarding pass`, and a tab return never flashes the catalog loader.

- [x] **Issue #112** — teasers ship in `index.json` (zero topic fetch on mount), the sample pill is 12px, and one progress bar is guaranteed past the sample cards.

- [x] **Issue — peek inside before packing** — `#preflight` shows three real stories in the reader with a download footer, catalog reads retry (tap/online), fresh packs lead with unread stories and rotate the cover, all gated on both viewports.

- [x] **Issue — Settings → About contact link** — the credit line ends in a `Contact me` `mailto:hello@pre-flight.in` anchor styled like `u/darelphilip`, gated on both viewports.

- [x] **Issue — offline-useless posts** — link-dump roundups, short polls/callouts and video trailers are filtered deterministically, Colossal-style membership asks are scrubbed, and `the-hindu`/`longreads`/`kagi-smallweb` feed hygiene is gated by unit + dual-viewport specs.

- [x] **Issue — aggregate `session_exited`** — hiding the app queues one allow-listed `{ screen }` bucket (opt-out aware) and flushes; gated by unit + dual-viewport specs.

- [x] **Issue — `#read` routes, clickable home brand & SEO/llms.txt audit** — `#edition*` aliases rewrite to `#read*`, the Preflight masthead opens `#preflight`, and every discovery URL uses `https://pre-flight.in/`.

- [x] **Issue — resilient image downloads** — each photo gets 20s + one 400ms-backoff retry, and WebP now packs 840px/q74; gated by unit `image-retry` and dual-viewport `parallel-packing` cases.

- [x] **Issue #95** — Saved matches Read's pace, offline preview OFF clears at once, reader says DARK, Wind Down's first Play tap works, and repeated captions/credits go.

- [x] **Issue — one install glyph & de-duplicated photo credits** — Settings shows a single menu icon, and a credit repeated by the publisher (e.g. NPR) now prints once; gated on both viewports.

- [x] **Issue — plain-English jargon sweep** — masthead reads `OFFLINE READING`, the Read screen says *Your reading list* / *Topics* / *Search downloaded stories*, the reader says *Font*, and Wind Down/Settings lost "pads", "packed" and "edition" jargon; `e2e/plain-english-copy.spec.ts` gates it on both viewports.

- [x] **Issue — plain-English copy refresh** — hero promise, `Download for flight`, `Start reading`, `Download a fresh copy`, the `READ` tab and index.html metadata all speak plainly, gated on both viewports.

- [x] **Issue — blurry article images** — lazy `data-src`/widest `srcset` is promoted before Readability, WebP now packs 960px/q78, `<280px` sources are dropped, and 9 unit + dual-viewport `live-bugs` cases gate it.

- [x] **Issue #85** — Wind Down opens instantly (no splash) with one highlighted soundscape in Cabin Night blue, Back works while dimmed, and `#edition` no longer trails 160px of blank page.

- [x] **Wind Down → bundled M4A loops** — two ~65 KB loops play from the Workbox precache and retired ids open on Deep Sleep, gated by dual-viewport specs.

- [x] **Issue #81** — Wind Down ships 20s warm loops (pink/brown noise, 3-pole LPF, soft pads) and every recipe passes a spectral-warmth gate.

- [x] **Buy me a coffee — native theme-aware support link** — one shared https-only Coffee anchor under the Settings credit and at End of Edition, gated by unit + dual-viewport specs.

- [x] **Issue #77** — World + Sports at 1h now estimates within 20% of the packed count in every region, and NPR's `hide caption` / `toggle caption` chrome is stripped from packed captions.

- [x] **Issue #75** — Topic pills stay put and never draw an empty chip, first visits start on World/Longreads/Science/Health, and the estimate prices real regional story lengths.

- [x] **Regional feed localization** — feeds can declare `regions`; the packer keeps global + matching stories, Settings offers Auto/Global/8 regions, and `e2e/region*.spec.ts` gates both viewports.

- [x] **Two-tier promo protection** — deploy drops body-regex promo CTAs (LLM sees only the closing ~60 words) and weekly Feed QA reports any feed at ≥25% promo; `e2e/promo-filter.spec.ts` is the gate.

- [x] **Anonymous PWA install analytics** — `pwa_installed { via }` fires once per device on Chromium `appinstalled` or first standalone launch, and `app_opened` reports `standalone`.

- [x] **Issue #63** — Android Chrome/Edge get a one-tap **Install app** (captured `beforeinstallprompt`), Android Firefox the `⋮ → Add app to Home screen` line, and Settings → About an Install row that hides once installed.

- [x] **Boarding-pass count cleanup** — topic pills and the ticket header no longer print catalog totals, and the estimate drops `· extra reading` (adding `Text only` in lite mode).

- [x] **Issue #59** — Pure-Node specs run once in a `unit` project, CI uses 4 workers, and desktop picture swipes no longer die to a native image drag.

- [x] **Issue #57** — `sync:feeds` now fetches 5 feeds at once (gallery first at 2 lanes, images sequential per feed) with a race-safe image budget and deterministic topic order.

- [x] **Issue #55** — Stronger cover scrim, SMBC/comic cleanup with always-on thumbnails, a ~3,000-word Curiosity cap, 1.6 Calm leading and single-ellipsis excerpts.

- [x] **Issue #53** — The Cover Story is now the newest story with a packer-verified `heroImage` (newest story when a flight has no photos) and never repeats in the list.

- [x] **Issue #51** — Aviation Editorial palette with an OS-matched first visit, a blue flight trail, real `~overlay` URLs for Back, gutter-free dark viewers and a 4:3 interlude crop.

- [x] **Issue #49** — First visits now lead with the curated six magazine chapters, the fold names what is hidden, and packing again reads **Replace edition** with a keep-your-bookmarks reminder.

- [x] **Issue #47** — Opaque nav/reader bars, one-line boarding header, chapter eyebrow metadata, ghost Mark read, reader heroes, a dark photo lightbox and NPR preamble stripping.
- [x] **Issue #45** — Repack/clear keep bookmarked stories, highlights and photos; the reader re-sanitizes stored HTML; one 220 wpm pace; the packer skips oversized heads.

- [x] **Issue #43** — `article_completed`, `article_abandoned` and `story_marked_read` now carry the anonymous `sourceId` feed slug, so completion/abandonment can be read per feed.

- [x] **Issue #41** — Plain-English copy pass: one-word theme labels, **Text only**, **Ready offline**, **Your edition**/**Saved**, **Highlights**/**Links for later** and action-worded storage/offline settings, with unchanged test ids.

- [x] **T19b-d-b — Swipe between pictures in the reader viewer:** a sideways swipe, the arrow keys or 44px chevrons step through a story's pictures in place (no wrap, no close), counted as `article_image_navigated { direction }`.

- [x] **Live visual-regression pack** — Stripped inline SVG player icons (plus a reader size cap), Back-safe Wind Down/Photos history, instant Settings theme ring, dark OLED/PICTURE scrollbars, aligned interlude tiles and clean Commons titles.

- [x] **T19b-d-a — Remembered picture zoom:** the reader's 1x/2x choice is stored in `readerImageZoom`, so the next picture, story and reload open at the level you picked.

- [x] **Issue #37** — Unlocalized `<img>` tags are stripped, body `<h1>`s demoted to `<h2>`, tech/visuals caps raised to 21/30 days, and four dead feeds removed.

- [x] **T21b — Ship the generous flight buffer:** a 1h flight now packs ~1.75× reading, the card says extra reading, and every shared-fixture spec moved to 4 stories.

- [x] **T21a — Buffered-budget engine seam:** `FLIGHT_BUFFER`/`flightWordBudget()` + `buffer` args on `planPack`/`estimatePack`/`packEdition`, gated by `e2e/t21-flight-buffer.spec.ts`.

- [x] **Issue #35** — Flight-path plane is upright `PlaneTakeoff` (no 90° nose-dive) and packing progress copy is `sr-only` unless a pack fails.

- [x] **T16b — In-article tap-to-zoom pictures:** any `<img>` in the reader opens a dark full-screen viewer with alt/caption, 1x/2x zoom, and X/Escape/Back dismissal; counted as `article_image_zoomed { topicId }`.

- [x] **T19b-c — Timeless gallery tiles:** wall tiles now name their source (`Wikimedia Commons` / `Lemmy Memes` / `xkcd`) instead of the featured date, with the full date and credit still in the lightbox.

- [x] **T16a+c-b — Live `~Xm left` / `% read` pill:** the bar's middle control counts minutes down, says **Done** at 90%, and one tap flips to percent (persisted); five 44px controls still fit a 375px phone.

- [x] **T16a+c-a — Reader `Aa` typography popover:** one 44px `Aa` opens font size, Serif/Sans and Compact/Calm/Airy above the bar; Escape, outside tap and Back dismiss it and all three survive reload.

- [x] **Issue #33** — Boarding-pass tear-off contrast + clipped `Repack`, plus comic/image-only feed ids, the `curiosity.maxArticles` cap, and gallery-before-feeds budget order.

- [x] **T20b — Flight-path packing track:** the in-card bar is now a dotted `ONLINE ··· ✈ ··· OFFLINE` route whose plane parks on real progress, theme-safe and reduced-motion still.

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
