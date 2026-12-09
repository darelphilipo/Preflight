import type { ArticleContentRow, ArticleRow } from "../db/preflightDb";
import type {
  CatalogArticle,
  CatalogIndex,
  CatalogSample,
  TopicPayload,
} from "./flightPacker";
import type { EditionStory } from "./edition";
import { DEFAULT_WPM } from "./readingSpeed";

/**
 * Issue — "Peek inside before packing".
 *
 * Cold visitors land on `#preflight` and cannot see what the reading experience
 * looks like before committing to a download. This module turns a few topic
 * payloads into three real sample stories for that preview, without packing
 * anything: no edition row, no Dexie write and — importantly — no image
 * download. The boarding card opens one of them in the existing `ArticleReader`
 * with a `Sample preview` pill and a "Download for flight" footer.
 */

/** How many sample stories the boarding card shows. */
export const PREVIEW_STORY_COUNT = 3;

/**
 * How many topic payloads one preview read may fetch.
 *
 * Three chapters are enough to draw three stories round-robin; fetching more
 * would be a full-pack-sized request for a feature that is only a peek.
 */
export const PREVIEW_TOPIC_LIMIT = 3;

function newestFirst(a: CatalogArticle, b: CatalogArticle): number {
  const aTime = Date.parse(a.publishedAt);
  const bTime = Date.parse(b.publishedAt);
  return (Number.isFinite(bTime) ? bTime : 0) - (Number.isFinite(aTime) ? aTime : 0);
}

/**
 * Draw up to `limit` real stories across the loaded chapters.
 *
 * One story per chapter per pass (the same round-robin shape `planPack()` uses),
 * so a two-topic selection never shows three stories from the same feed. Duplicate
 * ids are skipped, because the same wire story can ship in two chapters.
 */
export function pickPreviewStories(
  payloads: TopicPayload[],
  limit: number = PREVIEW_STORY_COUNT
): CatalogArticle[] {
  const queues = payloads.map((payload) =>
    (payload.articles ?? []).slice().sort(newestFirst)
  );
  const stories: CatalogArticle[] = [];
  const seen = new Set<string>();

  let progressed = true;
  while (progressed && stories.length < limit) {
    progressed = false;

    for (const queue of queues) {
      while (queue.length > 0 && stories.length < limit) {
        const next = queue.shift()!;
        if (seen.has(next.id)) continue;

        seen.add(next.id);
        stories.push(next);
        progressed = true;
        break;
      }
    }
  }

  return stories;
}

/** Same fallback the packer uses when a payload shipped no `readMinutes`. */
export function previewReadMinutes(article: CatalogArticle): number {
  return (
    article.readMinutes ??
    Math.max(1, Math.round((article.wordCount ?? 0) / DEFAULT_WPM))
  );
}

/** A teaser always states a reading time; older builds may omit it. */
export function sampleReadMinutes(sample: CatalogSample): number {
  const value = Number(sample.readMinutes);
  return Number.isFinite(value) && value > 0 ? Math.round(value) : 1;
}

/**
 * Read the teaser array off an index, tolerating an older deployed build.
 *
 * `samples` is additive: a stale `index.json` simply has none, and the boarding
 * card then offers its quiet "Preview sample stories" button instead of
 * pretending to know stories it has not read.
 */
export function catalogSamples(index: CatalogIndex | null | undefined): CatalogSample[] {
  const raw = index?.samples;
  if (!Array.isArray(raw)) return [];

  return raw.filter(
    (sample): sample is CatalogSample =>
      Boolean(sample) &&
      typeof sample.id === "string" &&
      sample.id.length > 0 &&
      typeof sample.topicId === "string" &&
      typeof sample.title === "string"
  );
}

/** One teaser from a full catalog article (the lazy/legacy path). */
export function sampleOfArticle(article: CatalogArticle): CatalogSample {
  return {
    id: article.id,
    topicId: article.topicId,
    sourceName: article.sourceName,
    title: article.title,
    excerpt: article.excerpt,
    readMinutes: previewReadMinutes(article),
  };
}

/**
 * Draw teasers round-robin across the selected chapters.
 *
 * The index ships its samples grouped by chapter and already newest-first, so
 * this keeps the same "one from each chapter" shape `pickPreviewStories()` uses:
 * Tech + Science yields tech-1, science-1, tech-2 rather than two Tech leads.
 */
export function pickTopicSamples(
  samples: readonly CatalogSample[],
  topicIds: readonly string[],
  limit: number = PREVIEW_STORY_COUNT
): CatalogSample[] {
  if (samples.length === 0 || topicIds.length === 0) return [];

  const queues = topicIds
    .map((id) => samples.filter((sample) => sample.topicId === id))
    .filter((queue) => queue.length > 0);
  const picked: CatalogSample[] = [];
  const seen = new Set<string>();

  let progressed = true;
  while (progressed && picked.length < limit) {
    progressed = false;

    for (const queue of queues) {
      while (queue.length > 0 && picked.length < limit) {
        const next = queue.shift()!;
        if (seen.has(next.id)) continue;

        seen.add(next.id);
        picked.push(next);
        progressed = true;
        break;
      }
    }
  }

  return picked;
}

/** Teaser metadata derived from already-fetched topic payloads (legacy path). */
export function samplesFromPayloads(
  payloads: TopicPayload[],
  limit: number = PREVIEW_STORY_COUNT
): CatalogSample[] {
  return pickPreviewStories(payloads, limit).map(sampleOfArticle);
}

/**
 * A sample preview carries text only.
 *
 * The topic JSON points its pictures at `./data/images/…`, which only exist on
 * this device after a real pack. Rendering those `<img>` tags in a preview would
 * either fire the very downloads the peek promises to avoid or paint broken
 * frames. The sample therefore drops whole picture blocks and keeps the prose.
 */
export function previewHtml(html: string): string {
  return html
    .replace(/<figure\b[\s\S]*?<\/figure>/gi, "")
    .replace(/<picture\b[\s\S]*?<\/picture>/gi, "")
    .replace(/<img\b[^>]*>/gi, "");
}

/** A catalog article as the reader expects it — an unsaved sample story. */
export function previewStoryOf(
  article: CatalogArticle,
  topicName: string
): EditionStory {
  const readMinutes = previewReadMinutes(article);
  const articleRow: ArticleRow = {
    id: article.id,
    // Never written to Dexie; the id only labels this unsaved sample.
    editionId: "sample-preview",
    topicId: article.topicId,
    readMinutes,
    isRead: false,
    scrollProgress: 0,
    isBookmarked: false,
    isDismissed: false,
    verifiedOffline: false,
    verifiedImageCount: 0,
    packedAt: Date.now(),
  };

  const content: ArticleContentRow = {
    id: article.id,
    editionId: "sample-preview",
    topicId: article.topicId,
    topicName,
    title: article.title,
    sourceId: article.sourceId,
    sourceName: article.sourceName ?? "",
    byline: article.byline,
    publishedAt: article.publishedAt,
    url: article.url,
    excerpt: article.excerpt,
    html: previewHtml(article.html ?? ""),
    heroImage: null,
    imageUrls: [],
    wordCount: article.wordCount ?? 0,
    readMinutes,
    searchText: "",
  };

  return { article: articleRow, content, readMinutes };
}
