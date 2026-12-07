import { expect, test } from "@playwright/test";
import type { TabId } from "../src/lib/historyRouting";
import {
  SCREEN_BUCKETS,
  SESSION_EXIT_EVENT,
  emitSessionExit,
  normalizeScreenBucket,
  screenBucketFromRoute,
  type SessionExitTracker,
} from "../src/lib/screenBucket";

/**
 * Aggregate drop-off (pure Node).
 *
 * `session_exited` is allowed to carry exactly one prop, `screen`, drawn from
 * the seven fixed buckets below. These cases pin the allow-list, the route
 * mapping and the opt-out contract without a browser, while the dual-viewport
 * `analytics-privacy` spec proves the real `visibilitychange` wiring.
 */

type Recorded = { name: string; props: Record<string, unknown> };

function fakeTracker(options: { optOut?: boolean; fail?: boolean } = {}) {
  const calls: Recorded[] = [];
  let flushes = 0;

  const tracker: SessionExitTracker = {
    isOptOut: async () => Boolean(options.optOut),
    track: async (name, props) => {
      if (options.fail) throw new Error("tracking is unavailable");
      calls.push({ name, props });
      return true;
    },
    flush: async () => {
      flushes += 1;
    },
  };

  return { tracker, calls, flushes: () => flushes };
}

test("only the seven fixed screen buckets are accepted", () => {
  expect([...SCREEN_BUCKETS]).toEqual([
    "preflight",
    "read",
    "article",
    "saved",
    "winddown",
    "settings",
    "photos",
  ]);
  expect(SESSION_EXIT_EVENT).toBe("session_exited");

  for (const bucket of SCREEN_BUCKETS) {
    expect(normalizeScreenBucket(bucket)).toBe(bucket);
  }

  // Anything that could identify a reader or a story is refused outright.
  for (const raw of [
    "https://example.com/story/42",
    "tech story 1",
    "ABC",
    "sea rch",
    "",
    null,
    undefined,
    42,
    { screen: "read" },
    ["read"],
  ]) {
    expect(normalizeScreenBucket(raw), `${String(raw)} must be refused`).toBeNull();
  }
});

test("every route maps to exactly one bucket", () => {
  const cases: Array<[string, TabId, string]> = [
    ["#preflight", "preflight", "preflight"],
    ["#read", "edition", "read"],
    ["#saved", "saved", "saved"],
    ["#article/tech-1", "edition", "article"],
    ["#article/tech-1", "saved", "article"],
    ["#read/search", "edition", "read"],
    ["#read/photos", "edition", "photos"],
    // A legacy alias still resolves to the same screen.
    ["#edition/photos", "edition", "photos"],
    ["#read~preflightSettings", "edition", "settings"],
    ["#read~preflightWindDown", "edition", "winddown"],
    ["#read~preflightInterlude", "edition", "photos"],
    ["#read/photos~preflightGallery", "edition", "photos"],
    // Layers *inside* the article are still the article screen.
    ["#article/tech-1~preflightTypography", "edition", "article"],
    ["#article/tech-1~preflightImageViewer", "edition", "article"],
    // The top-most screen overlay wins.
    ["#read~preflightGallery~preflightSettings", "edition", "settings"],
    // No hash at all falls back to the tab that is on screen.
    ["", "saved", "saved"],
  ];

  for (const [hash, tab, expected] of cases) {
    expect(screenBucketFromRoute(hash, tab), `${hash} (${tab})`).toBe(expected);
  }
});

test("emits session_exited with the bucket and nothing else", async () => {
  for (const bucket of SCREEN_BUCKETS) {
    const { tracker, calls, flushes } = fakeTracker();
    await expect(emitSessionExit(bucket, tracker)).resolves.toBe(true);

    expect(calls).toEqual([{ name: SESSION_EXIT_EVENT, props: { screen: bucket } }]);
    expect(JSON.stringify(calls)).not.toContain("#");
    expect(flushes()).toBe(1);
  }
});

test("an unknown screen is never queued or flushed", async () => {
  const { tracker, calls, flushes } = fakeTracker();

  await expect(emitSessionExit("https://example.com/story/42", tracker)).resolves.toBe(false);
  await expect(emitSessionExit("photos~preflightGallery", tracker)).resolves.toBe(false);

  expect(calls).toEqual([]);
  expect(flushes()).toBe(0);
});

test("analytics opt-out is absolute: no row and no flush", async () => {
  const { tracker, calls, flushes } = fakeTracker({ optOut: true });

  await expect(emitSessionExit("article", tracker)).resolves.toBe(false);

  expect(calls).toEqual([]);
  expect(flushes()).toBe(0);
});

test("a tracker failure can never break the app", async () => {
  const { tracker } = fakeTracker({ fail: true });
  await expect(emitSessionExit("read", tracker)).resolves.toBe(false);
});
