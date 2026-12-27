/**
 * T13b-b — a zero-cost, zero-PII receiver for Preflight's optional batches.
 *
 * Deploy this ~90-line file as a Cloudflare Worker (free plan is plenty) and
 * set `VITE_ANALYTICS_URL` to its URL. Nothing in the app changes: the public
 * GitHub Pages build leaves the variable unset, so the collector stays off
 * unless you deliberately point Preflight at your own copy.
 *
 * Privacy rules this file enforces, so a careless client cannot undo them:
 *  1. `CF-Connecting-IP` and `User-Agent` are never read, stored or forwarded.
 *     The Worker API would hand them over for free; this code ignores them.
 *  2. Only known event names are accepted, so a stray payload cannot smuggle
 *     arbitrary strings into the counters.
 *  3. Props must be small primitives; strings that look like URLs or emails are
 *     dropped, because those are exactly the things Preflight promises never to
 *     collect.
 *  4. Counters are aggregate only (per event name), never a per-visitor log.
 *
 * Persistence note: the counters below live in the isolate's memory, which is
 * enough to prove the pipeline and to read a rough number while you develop.
 * For real totals, write `aggregates` into Workers KV (`env.PREFLIGHT_KV`) or a
 * Durable Object instead of the Map — see README, "Point it at your own
 * collector". That is still free at Preflight's traffic levels.
 */

/** Keep in step with `src/lib/analytics.ts` callers; the E2E spec enforces it. */
export const KNOWN_EVENTS = new Set([
  "analytics_optout_changed",
  "app_opened",
  "app_shared",
  "article_abandoned",
  "article_bookmarked",
  "article_completed",
  "article_image_navigated",
  "article_image_zoomed",
  "article_opened",
  "cache_cleared",
  "chapter_selected",
  "contact_link_tapped",
  "content_filter_changed",
  "continue_reading_opened",
  "cover_slideshow_toggled",
  "custom_feed_add_failed",
  "custom_feed_added",
  "custom_feed_removed",
  "custom_feed_toggled",
  "custom_feeds_packed",
  "edition_completed",
  "extra_photos_saved",
  "filter_used",
  "flight_length_changed",
  "font_size_changed",
  "gallery_expanded",
  "guide_opened",
  "hide_read_toggled",
  "highlight_created",
  "highlight_removed",
  "highlights_exported",
  "image_mode_changed",
  "install_prompt_clicked",
  "ios_tip_dismissed",
  "load_retried",
  "magazine_opened",
  "offline_link_queued",
  "offline_search",
  "offline_simulated",
  "opml_exported",
  "opml_imported",
  "pack_completed",
  "pack_estimate_shown",
  "pack_failed",
  "pack_started",
  "photo_gallery_opened",
  "photo_interlude_opened",
  "photo_viewed",
  "photos_chapter_opened",
  "preview_sample_opened",
  "puzzle_completed",
  "puzzle_started",
  "pwa_installed",
  "queued_link_removed",
  "queued_links_cleared",
  "reader_closed",
  "reader_image_zoom_changed",
  "reader_progress_mode_changed",
  "reading_insights_viewed",
  "region_changed",
  "saved_bookmark_removed",
  "saved_filter_changed",
  "saved_link_opened",
  "saved_opened",
  "saved_skipped_restored",
  "session_exited",
  "settings_opened",
  "shared_story_opened",
  "source_sheet_opened",
  "source_story_opened",
  "story_dates_shown",
  "story_marked_read",
  "story_shared",
  "support_link_tapped",
  "tab_selected",
  "theme_changed",
  "topic_list_toggled",
  "topics_selected",
  "triage_opened",
  "triage_skipped_cleared",
  "triage_story_triaged",
  "triage_undo",
  "typography_changed",
  "winddown_soundscape_changed",
  "winddown_started",
  "winddown_timer_set",
]);

export const MAX_BATCH_EVENTS = 50;
export const MAX_BODY_BYTES = 64 * 1024;
export const MAX_PROP_STRING_LENGTH = 120;
const MAX_PROP_KEYS = 12;
const MAX_PROP_KEY_LENGTH = 32;
const VIEWPORTS = new Set(["mobile", "tablet", "desktop"]);
const PII_SHAPES = /(\/\/|@|\bwww\.)/i;

/** Aggregate counters: `{ total, rejected, events: { [name]: count } }`. */
const aggregates = { total: 0, rejected: 0, events: /** @type {Record<string, number>} */ ({}) };

export function getAggregates() {
  return { total: aggregates.total, rejected: aggregates.rejected, events: { ...aggregates.events } };
}

export function resetAggregates() {
  aggregates.total = 0;
  aggregates.rejected = 0;
  aggregates.events = {};
}

/** True for a bounded primitive prop, false for anything that could identify a reader. */
function isSafeProp(value) {
  if (value === null || typeof value === "boolean") return true;
  if (typeof value === "number") return Number.isFinite(value);
  if (typeof value === "string") return value.length <= MAX_PROP_STRING_LENGTH && !PII_SHAPES.test(value);
  return false;
}

/**
 * Validate one queued event. Returns a clean, rebuilt object (never the object
 * the client sent) or `null` when the event is not acceptable.
 */
export function sanitizeEvent(raw) {
  if (!raw || typeof raw !== "object") return null;
  if (!KNOWN_EVENTS.has(raw.name)) return null;
  if (!VIEWPORTS.has(raw.viewport)) return null;
  if (typeof raw.isOffline !== "boolean") return null;
  if (!Number.isFinite(raw.createdAt)) return null;

  const props = raw.props ?? {};
  if (!props || typeof props !== "object" || Array.isArray(props)) return null;
  const keys = Object.keys(props);
  if (keys.length > MAX_PROP_KEYS) return null;

  /** @type {Record<string, string | number | boolean | null>} */
  const clean = {};
  for (const key of keys) {
    if (!/^[a-z][a-z0-9_]*$/i.test(key) || key.length > MAX_PROP_KEY_LENGTH) return null;
    if (!isSafeProp(props[key])) return null;
    clean[key] = props[key];
  }

  return { name: raw.name, viewport: raw.viewport, isOffline: raw.isOffline, createdAt: raw.createdAt, props: clean };
}

const CORS = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "POST, OPTIONS",
  "access-control-allow-headers": "content-type",
  "access-control-max-age": "86400",
};

function json(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", "cache-control": "no-store", ...CORS },
  });
}

export default {
  async fetch(request) {
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
    // A GET is the owner's health check: aggregate counts only, never a log.
    if (request.method === "GET") return json({ ok: true, ...getAggregates() });
    if (request.method !== "POST") return json({ error: "POST only" }, 405);

    // Deliberately never touch request.headers.get("CF-Connecting-IP") or
    // "User-Agent": the collector is not allowed to know who sent a batch.
    const body = await request.text();
    if (body.length > MAX_BODY_BYTES) return json({ error: "batch too large" }, 413);

    let parsed;
    try {
      parsed = JSON.parse(body);
    } catch {
      return json({ error: "invalid json" }, 400);
    }

    const events = parsed?.events;
    if (!Array.isArray(events) || events.length === 0) return json({ error: "events[] required" }, 400);
    if (events.length > MAX_BATCH_EVENTS) return json({ error: "too many events" }, 413);

    let accepted = 0;
    let rejected = 0;
    for (const raw of events) {
      const event = sanitizeEvent(raw);
      if (!event) {
        rejected += 1;
        continue;
      }
      accepted += 1;
      aggregates.total += 1;
      aggregates.events[event.name] = (aggregates.events[event.name] ?? 0) + 1;
    }
    aggregates.rejected += rejected;

    // Echo counts only — no per-event acknowledgement that could become a log.
    return json({ ok: true, accepted, rejected }, 202);
  },
};
