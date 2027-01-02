import fs from "node:fs/promises";
import path from "node:path";
import { expect, test } from "@playwright/test";
import {
  GALLERY_API_URL,
  GALLERY_MAX_ENTRIES,
  galleryDayKeys,
  galleryEntryTitle,
  galleryRequestUrl,
  normalizeGalleryEntries,
  parseGalleryEntry,
  tagGalleryPayload,
} from "../scripts/gallery.mjs";
import { IMAGE_ONLY_FEED_IDS, isImageOnlyFeed } from "../scripts/comic-feeds.mjs";
import {
  MAX_GALLERY_ENTRIES,
  MAX_SPREAD_ENTRIES,
  formatGalleryDate,
  galleryCaption,
  galleryCredit,
  galleryEntriesFrom,
  isVisualGalleryStory,
  mergeGalleryEntries,
  visualGalleryEntries,
  type GalleryStory,
} from "../src/lib/gallery";
import {
  GALLERY_ENTRIES,
  downloadForFlight,
  downloadFreshCopy,
  expandMoreOptions,
  mockGalleryCatalog,
  packAndOpenMagazine,
  remockGallery,
  waitForBoardingCard,
} from "./support/catalogFixture";
import {
  expectNoErrors,
  gotoApp,
  primaryNav,
  readCachePaths,
  readTable,
  waitForAnalyticsEvent,
  watchForErrors,
} from "./support/harness";

/**
 * T9a — Wikimedia Commons photo-of-the-day gallery pipeline.
 *
 * Two things are proven here without a deploy and without any real network:
 *
 *  1. the pure normaliser (`scripts/gallery.mjs`) and the client contract
 *     (`src/lib/gallery.ts`) agree on titles, credits, caps and which source
 *     photo to download;
 *  2. a packed flight really carries the gallery offline — `gallery.json` in
 *     the catalog cache, every photo in the image cache, the entries on the
 *     edition row — and a later flight prunes photos it no longer owns.
 */

// `page.route` cannot intercept service-worker requests, so packing specs run
// with the worker blocked; Cache Storage still works from the page context.
test.use({ serviceWorkers: "block" });

type TestEdition = {
  id: string;
  imageUrls?: string[];
  gallery?: { id: string; src: string; title: string }[];
};

/** Cached gallery photo filenames, independent of the deploy base path. */
async function cachedGalleryPhotos(page: Parameters<typeof readCachePaths>[0]) {
  const { images } = await readCachePaths(page);
  return images
    .map((entry) => entry.split("/data/images/")[1] ?? "")
    .filter((entry) => entry.startsWith("gallery-"))
    .sort();
}

const UPLOAD = "https://upload.wikimedia.org/wikipedia/commons";

/**
 * One day of the featured feed, shaped exactly like the real API.
 *
 * Note what is missing: the payload has **no** `date` field (the live feed
 * answers `tfa` / `mostread` / `image` / `onthisday` only), so the builder tags
 * it with the day it requested via `tagGalleryPayload()`.
 */
function featuredPayload(overrides: Record<string, unknown> = {}) {
  return {
    image: {
      title: "File:Sunset_over_the_Baltic_Sea.jpg",
      thumbnail: {
        source: `${UPLOAD}/thumb/a/ab/baltic.jpg/320px-baltic.jpg`,
        width: 320,
        height: 213,
      },
      image: { source: `${UPLOAD}/a/ab/baltic.jpg`, width: 2400, height: 1600 },
      file_page: "https://commons.wikimedia.org/wiki/File:Sunset_over_the_Baltic_Sea.jpg",
      artist: {
        text: '<a href="//commons.wikimedia.org/wiki/User:Jane">Jane <b>Doe</b></a>',
        html: "<p>unused</p>",
      },
      credit: { text: "CC BY-SA 4.0" },
      description: {
        text: "The <i>Baltic</i> at dusk &amp;amp; a lone boat on the horizon.",
        lang: "en",
      },
    },
    ...overrides,
  };
}

/** A payload tagged with the archive day the builder asked for. */
function dayPayload(day: string, overrides: Record<string, unknown> = {}) {
  return tagGalleryPayload(featuredPayload(overrides), day) as ReturnType<
    typeof featuredPayload
  >;
}

test("strips camera-file numbering from Commons titles", () => {
  // Commons file names carry the photographer's archive numbering. A traveller
  // should read the picture's name, not `-- 2025 -- 9137` or `(d.j.b.) 08`.
  expect(galleryEntryTitle("File:Harbour_at_dawn_--_2025_--_9137.jpg")).toBe(
    "Harbour at dawn"
  );
  expect(galleryEntryTitle("File:Sparrow_(d.j.b.)_08.jpg")).toBe("Sparrow");
  expect(galleryEntryTitle("File:Sunset_over_the_Baltic_Sea.jpg")).toBe(
    "Sunset over the Baltic Sea"
  );

  // A legitimate parenthetical and a short number are left alone.
  expect(galleryEntryTitle("File:River_(North)_2.jpg")).toBe("River (North) 2");
  expect(galleryEntryTitle("File:Train -- 2025 -- 9137 -- a study.jpg")).toBe(
    "Train -- 2025 -- 9137 -- a study"
  );
});

test("normalises a Wikimedia featured day into a calm photo card", async () => {
  // The raw Commons title becomes a readable one, and wiki markup never leaks
  // into the caption or the credit line.
  const entry = parseGalleryEntry(featuredPayload(), { date: "2026-11-30" });

  expect(entry).not.toBeNull();
  expect(entry?.id).toBe("commons-sunset-over-the-baltic-sea");
  expect(entry?.title).toBe("Sunset over the Baltic Sea");
  expect(entry?.date).toBe("2026-11-30");
  expect(entry?.caption).toBe("The Baltic at dusk & a lone boat on the horizon.");
  expect(entry?.artist).toBe("Jane Doe");
  expect(entry?.credit).toBe("CC BY-SA 4.0");
  expect(entry?.filePage).toContain("commons.wikimedia.org/wiki/File:");

  // A 320px thumbnail is too soft, so the builder downloads the original
  // instead of upscaling a thumbnail into a 640px spread.
  expect(entry?.src).toBe(`${UPLOAD}/a/ab/baltic.jpg`);
  expect(entry?.width).toBe(2400);

  // The live feed carries no date of its own, so an untagged payload is
  // refused and the builder's day tag is what makes the photo datable.
  expect(parseGalleryEntry(featuredPayload())).toBeNull();
  expect(tagGalleryPayload(featuredPayload(), "2026-11-30")).toMatchObject({
    date: "2026-11-30",
  });
  expect(tagGalleryPayload(featuredPayload(), "not-a-date")).not.toHaveProperty("date");
  expect(parseGalleryEntry(dayPayload("2026-11-30"))?.date).toBe("2026-11-30");

  // A usable thumbnail wins over a multi-megabyte original: the builder
  // re-encodes to 640px either way.
  const withUsableThumb = parseGalleryEntry(
    dayPayload("2026-11-29", {
      image: {
        ...featuredPayload().image,
        thumbnail: {
          source: `${UPLOAD}/thumb/a/ab/baltic.jpg/640px-baltic.jpg`,
          width: 640,
          height: 427,
        },
      },
    })
  );
  expect(withUsableThumb?.src).toBe(`${UPLOAD}/thumb/a/ab/baltic.jpg/640px-baltic.jpg`);

  // Anything that cannot become an honest photo card is skipped, never shipped
  // as a broken frame into airplane mode.
  expect(parseGalleryEntry(null)).toBeNull();
  expect(parseGalleryEntry({ date: "2026-11-30" })).toBeNull();
  expect(
    parseGalleryEntry({
      date: "2026-11-30",
      image: { title: "File:Broken.jpg", image: { source: "javascript:alert(1)" } },
    })
  ).toBeNull();

  // Newest first, de-duplicated, capped — and the archive days descend from the
  // build date so a six-photo gallery spans the last six days.
  const gallery = normalizeGalleryEntries([
    dayPayload("2026-11-28", {
      image: { ...featuredPayload().image, title: "File:Aurora_over_Tromso.jpg" },
    }),
    dayPayload("2026-11-30"),
    dayPayload("2026-11-29", {
      image: { ...featuredPayload().image, title: "File:Desert_road_at_dawn.jpg" },
    }),
  ]);
  expect(gallery.map((item) => item.date)).toEqual([
    "2026-11-30",
    "2026-11-29",
    "2026-11-28",
  ]);

  // The same picture featured on two days is listed once (newest wins).
  expect(
    normalizeGalleryEntries([dayPayload("2026-11-30"), dayPayload("2026-11-29")])
  ).toHaveLength(1);

  expect(galleryDayKeys("2026-11-30", 3)).toEqual([
    "2026-11-30",
    "2026-11-29",
    "2026-11-28",
  ]);
  expect(galleryDayKeys("not-a-date")).toEqual([]);

  // The featured feed is requested by date **path**, not a `?date=` query:
  // `/wikipedia/commons/featured?date=…` is retired and answers 404, which is
  // what silently emptied `gallery.json`.
  expect(GALLERY_API_URL).toBe("https://api.wikimedia.org/feed/v1/wikipedia/en/featured");
  expect(galleryRequestUrl("2026-11-30")).toBe(`${GALLERY_API_URL}/2026/11/30`);
  expect(galleryRequestUrl("2026-01-05")).toBe(`${GALLERY_API_URL}/2026/01/05`);
  expect(galleryRequestUrl(new Date("2026-11-30T18:00:00.000Z"))).toBe(
    `${GALLERY_API_URL}/2026/11/30`
  );
  expect(galleryRequestUrl("2026-11-30")).not.toContain("?date=");
  expect(galleryRequestUrl("not-a-date")).toBe(GALLERY_API_URL);

  // The browser contract must never drift from what the builder writes.
  expect(MAX_GALLERY_ENTRIES).toBe(GALLERY_MAX_ENTRIES);
  expect(galleryEntriesFrom({ entries: [...GALLERY_ENTRIES, ...GALLERY_ENTRIES] })).toHaveLength(2);
  expect(
    galleryEntriesFrom({
      entries: Array.from({ length: MAX_GALLERY_ENTRIES + 3 }, (_, index) => ({
        ...GALLERY_ENTRIES[0],
        id: `photo-${index}`,
      })),
    })
  ).toHaveLength(MAX_GALLERY_ENTRIES);
  expect(galleryEntriesFrom({ entries: [{ id: "no-src", title: "Nope" }] })).toEqual([]);
  expect(galleryEntriesFrom("not a gallery")).toEqual([]);

  expect(formatGalleryDate("2026-11-30")).toBe("30 Nov 2026");
  expect(formatGalleryDate("")).toBe("");
  expect(galleryCaption({ ...GALLERY_ENTRIES[0], caption: "" })).toContain(
    "Wikimedia Commons"
  );
  expect(galleryCredit(GALLERY_ENTRIES[0])).toBe(
    "Jane Doe · CC BY-SA 4.0 · Wikimedia Commons"
  );
  expect(galleryCredit({ ...GALLERY_ENTRIES[0], artist: "", credit: "" })).toBe(
    "Wikimedia Commons"
  );

  // T9d — packed memes/comics join the spread as first-class pictures.
  const stories: GalleryStory[] = [
    {
      article: { id: "visuals-1" },
      content: {
        topicId: "visuals",
        sourceName: "Lemmy Memes",
        title: "Cats on a keyboard",
        excerpt: "A cat on a laptop.",
        url: "https://lemmy.world/post/cats",
        publishedAt: "2026-11-30T10:00:00.000Z",
        heroImage: "./data/images/visuals-1.webp",
      },
    },
    {
      article: { id: "breaks-1" },
      content: {
        topicId: "breaks",
        sourceName: "xkcd",
        title: "A comic about deadlines",
        excerpt: "Deadlines are suggestions.",
        url: "https://xkcd.com/3000/",
        publishedAt: "2026-11-28T10:00:00.000Z",
        heroImage: "./data/images/breaks-1.webp",
      },
    },
    // Ordinary longread with a photo: never part of the visual spread.
    {
      article: { id: "tech-1" },
      content: {
        topicId: "tech",
        sourceName: "Ars Technica",
        title: "A chip story",
        publishedAt: "2026-11-27T10:00:00.000Z",
        heroImage: "./data/images/tech-1.webp",
      },
    },
    // Light & Fun carries articles too; their lead photos stay out of Photos.
    {
      article: { id: "light-1" },
      content: {
        topicId: "light",
        sourceName: "Bored Panda",
        title: "54 roommates",
        heroImage: "./data/images/light-1.webp",
      },
    },
    // Visual story whose photo failed verification: no broken frame.
    {
      article: { id: "visuals-2" },
      content: {
        topicId: "visuals",
        sourceName: "Lemmy Photography",
        title: "No photo here",
        publishedAt: "2026-11-26T10:00:00.000Z",
        heroImage: null,
      },
    },
  ];

  const visuals = visualGalleryEntries(stories);
  expect(visuals.map((entry) => entry.id)).toEqual(["visual-visuals-1", "visual-breaks-1"]);
  expect(visuals[0]).toMatchObject({
    date: "2026-11-30",
    title: "Cats on a keyboard",
    source: "Lemmy Memes",
    filePage: "https://lemmy.world/post/cats",
  });
  expect(galleryCredit(visuals[0])).toBe("Lemmy Memes");
  expect(galleryCaption(visuals[0])).toBe("A cat on a laptop.");
  expect(galleryCredit(visuals[1])).toBe("xkcd");
  // The source fallback names the real publisher, not Wikimedia Commons.
  expect(galleryCaption({ ...visuals[0], caption: "", date: "" })).toContain("Lemmy Memes");

  // Issue fix — the newer comic feeds are pure-image chapters too, so their
  // strips must reach the spread (not only the card grid).
  expect(IMAGE_ONLY_FEED_IDS).toEqual(
    expect.arrayContaining([
      "xkcd",
      "smbc",
      "existential-comics",
      "war-and-peas",
      "poorly-drawn-lines",
      "nasa-iotd",
    ])
  );
  expect(isImageOnlyFeed("poorly-drawn-lines")).toBe(true);
  expect(isImageOnlyFeed("nasa-iotd")).toBe(true);
  expect(isImageOnlyFeed("aeon")).toBe(false);
  expect(
    isVisualGalleryStory({
      article: { id: "war-and-peas-1" },
      content: {
        topicId: "breaks",
        sourceName: "War and Peas",
        title: "A comic about chores",
        heroImage: "./data/images/war-and-peas-1.webp",
      },
    })
  ).toBe(true);

  // Every picture feed of Light & Fun is in, and none of its article feeds.
  const inPhotos = (sourceName: string) =>
    isVisualGalleryStory({ article: { id: "x" }, content: { topicId: "light", sourceName } });
  const config = JSON.parse(await fs.readFile(path.join(process.cwd(), "feeds.json"), "utf-8")) as {
    topics: { id: string; feeds: { id: string; name: string }[] }[];
  };
  for (const feed of config.topics.find((topic) => topic.id === "light")!.feeds) {
    const pictures = isImageOnlyFeed(feed.id) || feed.id.startsWith("lemmy-");
    expect(inPhotos(feed.name), feed.name).toBe(pictures);
  }

  // Wikimedia photos stay first; the visuals follow, de-duplicated by src.
  const merged = mergeGalleryEntries(GALLERY_ENTRIES, stories);
  expect(merged.map((entry) => entry.id)).toEqual([
    ...GALLERY_ENTRIES.map((entry) => entry.id),
    "visual-visuals-1",
    "visual-breaks-1",
  ]);
  expect(mergeGalleryEntries(undefined, [])).toEqual([]);
  expect(
    mergeGalleryEntries(GALLERY_ENTRIES, [
      {
        article: { id: "duplicate" },
        content: {
          topicId: "visuals",
          sourceName: "Lemmy Memes",
          title: "Duplicate",
          heroImage: GALLERY_ENTRIES[0].src,
        },
      },
    ])
  ).toHaveLength(GALLERY_ENTRIES.length);

  // A hand-edited or unusually chatty edition cannot make the rail endless.
  const manyStories: GalleryStory[] = Array.from(
    { length: MAX_SPREAD_ENTRIES + 4 },
    (_, index) => ({
      article: { id: `visual-${index}` },
      content: {
        topicId: "visuals",
        sourceName: "Lemmy Memes",
        title: `Meme ${index}`,
        heroImage: `./data/images/meme-${index}.webp`,
      },
    })
  );
  expect(mergeGalleryEntries([], manyStories)).toHaveLength(MAX_SPREAD_ENTRIES);
});

test("the feed builder fetches, re-encodes and writes the gallery payload", async () => {
  const builder = await fs.readFile(path.join(process.cwd(), "scripts", "build-feeds.mjs"), "utf-8");

  expect(builder).toContain('from "./gallery.mjs"');
  expect(builder).toContain("await buildGallery(");
  expect(builder).toContain('"./data/gallery.json"');
  // The live feed has no date of its own, so the builder tags each payload with
  // the archive day it requested — otherwise every photo is skipped.
  expect(builder).toContain("tagGalleryPayload(payload, day)");
  // The retired `/wikipedia/commons/featured?date=…` endpoint 404s; the URL is
  // built by the pure helper and must stay path-shaped.
  expect(builder).toContain("galleryRequestUrl(day)");
  expect(builder).not.toContain("commons/featured");
  // Every photo goes through the same tightened WebP pipeline as story images.
  expect(builder).toContain("downloadAndCompressImage(entry.src");
  // Issue fix — pure-image/comic feeds keep their own RSS picture instead of
  // being scraped (and emptied) by Readability. One list, both gates.
  expect(builder).toContain('from "./comic-feeds.mjs"');
  expect(builder).toContain("isImageOnlyFeed(feed.id)");
  expect(builder).not.toContain('["xkcd", "smbc", "existential-comics"]');
  // Issue fix — the small, finite gallery is built before the open-ended feed
  // images, so ~320 expanded stories can never starve it out of the budget.
  const galleryAt = builder.indexOf("const galleryEntries = await buildGallery(");
  expect(galleryAt).toBeGreaterThan(-1);
  expect(galleryAt).toBeLessThan(builder.indexOf("for (const topic of config.topics)"));
  expect(galleryAt).toBeLessThan(builder.indexOf("await buildCuriosity("));
  // The index only advertises a gallery the build actually wrote.
  expect(builder).toContain("count: galleryEntries.length");
});

test("a packed flight carries the gallery offline and prunes photos it drops", async ({
  page,
}) => {
  const errors = watchForErrors(page);

  await mockGalleryCatalog(page);
  await gotoApp(page);
  await waitForBoardingCard(page);
  await packAndOpenMagazine(page);

  // Flight 1: both photos belong to the edition and are real cached bytes.
  const editions = (await readTable<TestEdition>(page, "editions")) ?? [];
  expect(editions).toHaveLength(1);
  expect(editions[0].gallery?.map((entry) => entry.id)).toEqual(
    GALLERY_ENTRIES.map((entry) => entry.id)
  );
  expect(editions[0].imageUrls).toEqual(
    expect.arrayContaining(GALLERY_ENTRIES.map((entry) => entry.src))
  );

  await expect
    .poll(() => cachedGalleryPhotos(page))
    .toEqual(["gallery-alps.webp", "gallery-baltic.webp"]);

  const cached = await readCachePaths(page);
  expect(cached.catalog.some((entry) => entry.endsWith("/data/gallery.json"))).toBe(true);

  const packed = await waitForAnalyticsEvent(page, "pack_completed");
  expect(packed.props?.galleryPhotos).toBe(2);

  // Flight 2 ships one photo. The Alps photo is no longer owned, so Cache
  // Storage must drop it — otherwise galleries would creep toward the ceiling.
  await remockGallery(page, [GALLERY_ENTRIES[0]]);
  await primaryNav(page).getByRole("button", { name: "Preflight" }).click();
  await page.getByTestId("repack").click();
  await downloadFreshCopy(page);

  await expect.poll(() => cachedGalleryPhotos(page)).toEqual(["gallery-baltic.webp"]);

  const repacked = (await readTable<TestEdition>(page, "editions")) ?? [];
  expect(repacked).toHaveLength(1);
  expect(repacked[0].gallery?.map((entry) => entry.id)).toEqual([GALLERY_ENTRIES[0].id]);

  expectNoErrors(errors);
});

test("Image-lite flights carry no gallery at all", async ({ page }) => {
  const errors = watchForErrors(page);

  await mockGalleryCatalog(page);
  await gotoApp(page);
  await waitForBoardingCard(page);

  // T15a-b: Image-lite lives behind the technical disclosure.
  await expandMoreOptions(page);
  await page.getByRole("switch", { name: "Text only" }).click();
  await downloadForFlight(page);

  const editions = (await readTable<TestEdition>(page, "editions")) ?? [];
  expect(editions).toHaveLength(1);
  expect(editions[0].gallery ?? []).toEqual([]);
  expect(editions[0].imageUrls ?? []).toEqual([]);
  expect(await cachedGalleryPhotos(page)).toEqual([]);

  const packed = await waitForAnalyticsEvent(page, "pack_completed");
  expect(packed.props?.galleryPhotos).toBe(0);

  expectNoErrors(errors);
});
