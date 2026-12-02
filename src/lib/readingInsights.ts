import { db, getPreference, type AnalyticsEventRow } from "../db/preflightDb";
import { normalizePersonalWpm, UNCALIBRATED_WPM } from "./readingSpeed";

/**
 * T13b-a — the traveller's own reading record.
 *
 * The Saved tab's "Reading moments" card answers one question: *what has this
 * device actually read?* Every number here is derived from data that already
 * lives on the phone — the anonymous event queue, the measured pace, and the
 * packed edition's chapter names — so the card works with the radios off and
 * never asks the network anything.
 *
 * Privacy rules, same as `analytics.ts`:
 *  - only counts, minutes and a chapter name are read, never a title or a quote,
 *  - a chapter name comes from the edition the traveller packed, not from an event,
 *  - the pace shown is the one already stored by `readingPace.ts`; this module
 *    never measures or writes anything.
 *
 * `summariseReading()` is deliberately pure so the rules can be proven without a
 * browser, while `getReadingInsights()` is the thin IndexedDB read around it.
 */

/**
 * A single receipt may never claim more than a long flight of reading. This only
 * matters for a hand-edited or corrupt row; a real event is a few hundred seconds.
 */
const MAX_EVENT_READ_SECONDS = 6 * 60 * 60;

/** Events that carry real active reading time. */
const READING_EVENTS = new Set(["article_completed", "article_abandoned"]);

export interface ReadingInsights {
  /** Stories opened in the cabin reader. */
  storiesOpened: number;
  /** Stories actually read to the end. */
  storiesFinished: number;
  /** Total active reading time, in whole minutes. */
  readingMinutes: number;
  /** The part of `readingMinutes` that happened with the radios off. */
  offlineMinutes: number;
  /** The chapter read most often, named from the packed edition. */
  favouriteTopicName: string | null;
  /** Measured pace in words per minute; `0` means "not measured yet". */
  personalWpm: number;
  /** True once a finished story has calibrated the device. */
  calibrated: boolean;
}

/** An honest all-zero card for a fresh device (or blocked storage). */
export function emptyInsights(): ReadingInsights {
  return {
    storiesOpened: 0,
    storiesFinished: 0,
    readingMinutes: 0,
    offlineMinutes: 0,
    favouriteTopicName: null,
    personalWpm: UNCALIBRATED_WPM,
    calibrated: false,
  };
}

/** A topicId → chapter-name map built from the packed edition's story bodies. */
export function topicNamesOf(
  contents: { topicId: string; topicName: string }[]
): Map<string, string> {
  const names = new Map<string, string>();

  for (const content of contents) {
    if (!content.topicId || !content.topicName) continue;
    if (!names.has(content.topicId)) names.set(content.topicId, content.topicName);
  }

  return names;
}

/**
 * Active seconds credited by one receipt.
 *
 * Anything that is not a finite, positive number counts as zero: a malformed
 * row must never inflate the card, and a story left open overnight must not
 * become eight hours of reading.
 */
function activeSecondsOf(event: AnalyticsEventRow): number {
  const value = event.props?.activeSeconds;
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) return 0;

  return Math.min(Math.round(value), MAX_EVENT_READ_SECONDS);
}

/** The most-read chapter, with an alphabetical tie-break so it is deterministic. */
function pickFavourite(counts: Map<string, number>): string | null {
  let best: string | null = null;
  let bestCount = 0;

  for (const [topicId, count] of counts) {
    if (count > bestCount || (count === bestCount && best !== null && topicId < best)) {
      best = topicId;
      bestCount = count;
    }
  }

  return best;
}

/**
 * Turn the local event queue into the card's numbers.
 *
 * A finished story is the strongest signal of a favourite chapter, so
 * `article_completed` wins; a device that has only opened stories still gets an
 * answer from `article_opened` rather than an empty tile.
 */
export function summariseReading(
  events: AnalyticsEventRow[],
  options: { personalWpm?: unknown; topicNames?: Map<string, string> } = {}
): ReadingInsights {
  const topicNames = options.topicNames ?? new Map<string, string>();
  const completedTopics = new Map<string, number>();
  const openedTopics = new Map<string, number>();

  let storiesOpened = 0;
  let storiesFinished = 0;
  let readingSeconds = 0;
  let offlineSeconds = 0;

  for (const event of events) {
    const topicId = typeof event.props?.topicId === "string" ? event.props.topicId : "";

    if (event.name === "article_opened") {
      storiesOpened += 1;
      if (topicId) openedTopics.set(topicId, (openedTopics.get(topicId) ?? 0) + 1);
    }

    if (event.name === "article_completed") {
      storiesFinished += 1;
      if (topicId) completedTopics.set(topicId, (completedTopics.get(topicId) ?? 0) + 1);
    }

    if (!READING_EVENTS.has(event.name)) continue;

    const seconds = activeSecondsOf(event);
    readingSeconds += seconds;
    if (event.isOffline) offlineSeconds += seconds;
  }

  const favourite = pickFavourite(completedTopics) ?? pickFavourite(openedTopics);
  const pace = normalizePersonalWpm(options.personalWpm);

  return {
    storiesOpened,
    storiesFinished,
    readingMinutes: Math.round(readingSeconds / 60),
    offlineMinutes: Math.round(offlineSeconds / 60),
    favouriteTopicName: favourite ? (topicNames.get(favourite) ?? favourite) : null,
    personalWpm: pace,
    calibrated: pace !== UNCALIBRATED_WPM,
  };
}

/**
 * Read the insights off the device.
 *
 * `topicNames` is optional so the Saved tab can hand over the chapter map it has
 * already read, instead of pulling every story body out of IndexedDB twice.
 * Any failure degrades to the all-zero card: this is a nicety, never a dependency.
 */
export async function getReadingInsights(
  topicNames?: Map<string, string>
): Promise<ReadingInsights> {
  try {
    const [events, storedWpm] = await Promise.all([
      db.analyticsQueue.orderBy("createdAt").toArray(),
      getPreference("personalWpm"),
    ]);

    const names = topicNames ?? topicNamesOf(await db.articleContent.toArray());

    return summariseReading(events, { personalWpm: storedWpm, topicNames: names });
  } catch {
    return emptyInsights();
  }
}
