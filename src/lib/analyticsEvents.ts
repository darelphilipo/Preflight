/**
 * The complete vocabulary of anonymous receipts Preflight may queue.
 *
 * Every name here is a fixed product event — never user content. Keeping the
 * list explicit means `trackEvent()` can refuse a typo or a smuggled string
 * before it ever reaches IndexedDB, and it stays byte-for-byte in step with the
 * optional collector (`scripts/analytics-worker.example.js`, `KNOWN_EVENTS`).
 * `e2e/analytics-worker.spec.ts` fails if the two lists drift.
 *
 * Privacy note: `session_exited` carries only `{ screen }`, one of the buckets
 * in `src/lib/screenBucket.ts` — no route, story id, query or identifier.
 */
export const ALLOWED_ANALYTICS_EVENTS = [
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
] as const;

export type AnalyticsEventName = (typeof ALLOWED_ANALYTICS_EVENTS)[number];

const ALLOWED_ANALYTICS_EVENT_SET: ReadonlySet<string> = new Set(ALLOWED_ANALYTICS_EVENTS);

/** Whether `name` is one of the fixed, anonymous receipts above. */
export function isAllowedAnalyticsEvent(name: unknown): name is AnalyticsEventName {
  return typeof name === "string" && ALLOWED_ANALYTICS_EVENT_SET.has(name);
}
