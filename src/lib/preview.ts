import type { ArticleContentRow, ArticleRow } from "../db/preflightDb";
import { resolveCatalogUrl } from "./flightPacker";
import type {
  CatalogArticle,
  CatalogIndex,
  CatalogSample,
  TopicPayload,
} from "./flightPacker";
import type { EditionStory } from "./edition";
import { filterArticlesByRegion, type Region } from "./region";
import { DEFAULT_WPM } from "./readingSpeed";

/**
 * Issue — "Peek inside before packing".
 *
 * Cold visitors land on `#preflight` and cannot see what the reading experience
 * looks like before committing to a download. This module turns a few topic
 * payloads into three real sample stories for that preview, without packing
 * anything: no edition row, no Dexie write and — importantly — no image
 * download ahead of the tap. Pictures in a sample are fetched by the browser
 * only once the traveller actually opens it (see `previewHtml()`). The boarding
 * card opens one of them in the existing `ArticleReader` with a `Sample preview`
 * pill and a "Download to read offline" footer.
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
 * ids are skipped, because the same wire story can ship in two chapters. The
 * active `region` filters the pool with the exact same matcher the packer uses,
 * so a fallback peek can never offer an India-only story to a global visitor.
 */
export function pickPreviewStories(
  payloads: TopicPayload[],
  limit: number = PREVIEW_STORY_COUNT,
  region?: Region
): CatalogArticle[] {
  const queues = payloads.map((payload) =>
    filterArticlesByRegion((payload.articles ?? []).slice().sort(newestFirst), region)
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
    heroImage: article.heroImage ?? article.imageUrls?.[0] ?? undefined,
    // Carry the story's region tags so the same client-side matcher can filter a
    // lazily read fallback exactly like the teasers embedded in `index.json`.
    ...(article.regions && article.regions.length > 0 ? { regions: article.regions } : {}),
  };
}

/**
 * Move teasers that carry a photo to the front of their chapter queue.
 *
 * Issue — thumbnails on the peek cards: a chapter whose lead story is text-only
 * still gets a picture when a slightly older story has one. Text-only stories
 * are never excluded, only pushed behind the illustrated ones (stable order, so
 * each group stays newest-first).
 */
function photoFirst(samples: readonly CatalogSample[]): CatalogSample[] {
  return [
    ...samples.filter((sample) => Boolean(sample.heroImage)),
    ...samples.filter((sample) => !sample.heroImage),
  ];
}

/**
 * Draw teasers round-robin across the selected chapters.
 *
 * The index ships its samples grouped by chapter and already newest-first, so
 * this keeps the same "one from each chapter" shape `pickPreviewStories()` uses:
 * Tech + Science yields tech-1, science-1, tech-2 rather than two Tech leads.
 * A chapter's illustrated teasers are drawn before its text-only ones, so the
 * peek cards show a photo whenever the feed has one. The active `region` filters
 * every chapter's queue with the packer's own matcher, so a Global/US/UK visitor
 * never sees an India-only teaser while an India visitor does.
 */
export function pickTopicSamples(
  samples: readonly CatalogSample[],
  topicIds: readonly string[],
  limit: number = PREVIEW_STORY_COUNT,
  region?: Region
): CatalogSample[] {
  if (samples.length === 0 || topicIds.length === 0) return [];

  const queues = topicIds
    .map((id) =>
      photoFirst(
        filterArticlesByRegion(
          samples.filter((sample) => sample.topicId === id),
          region
        )
      )
    )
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
  limit: number = PREVIEW_STORY_COUNT,
  region?: Region
): CatalogSample[] {
  return pickPreviewStories(payloads, limit, region).map(sampleOfArticle);
}

/**
 * A sample preview keeps its pictures, but only ever loads them on the tap.
 *
 * Nothing is downloaded while the boarding card is on screen: `previewHtml()`
 * only runs once a traveller opens a sample, and the reader is online at that
 * moment. Each `<img src>` is resolved against the catalog base (so the GitHub
 * Pages sub-path survives) and every `srcset`/`data-src` override is dropped,
 * leaving exactly one honest URL for the browser to fetch. A picture that 404s
 * is removed by the reader's error fallback, so a broken frame never shows.
 */
export function previewHtml(html: string): string {
  return html
    .replace(/<source\b[^>]*>/gi, "")
    .replace(/<img\b[^>]*>/gi, (tag) => {
      const src = tag.match(/\bsrc\s*=\s*["']([^"']+)["']/i)?.[1]?.trim();
      if (!src) return "";

      return tag
        .replace(
          /\s(?:srcset|sizes|data-src|data-srcset|data-lazy-src)\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi,
          ""
        )
        .replace(
          /\bsrc\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/i,
          `src="${resolveCatalogUrl(src)}"`
        );
    });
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
    // The catalog points its pictures at `./data/images/…`; a preview is read
    // online, so the corrected hero URL is resolved once here and the reader's
    // existing `onError` fallback drops it if the request fails.
    heroImage: article.heroImage
      ? resolveCatalogUrl(article.heroImage)
      : article.imageUrls?.[0]
        ? resolveCatalogUrl(article.imageUrls[0])
        : null,
    imageUrls: [],
    wordCount: article.wordCount ?? 0,
    readMinutes,
    searchText: "",
  };

  return { article: articleRow, content, readMinutes };
}
