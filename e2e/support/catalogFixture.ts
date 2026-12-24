import { deflateSync } from "node:zlib";
import { expect, type Page } from "@playwright/test";

/**
 * Deterministic catalog fixture shared by the packing specs.
 *
 * `public/data/` is generated at deploy time and is gitignored, so every spec
 * that exercises the boarding card mocks the same tiny catalog itself. Keeping
 * one fixture here means a change to the payload shape (or the "4 stories"
 * summary wording) is fixed once instead of per spec.
 *
 * Two topics × two stories (4 × 3,000 words) sits well inside a 1-hour buffered
 * pack (23,100 words), so every shared-fixture spec sees all four stories.
 */

export const GENERATED_AT = "2026-11-29T00:00:00.000Z";

/** 43-byte 1x1 GIF — any non-empty body proves the image really reached cache. */
export const IMAGE_BYTES = Buffer.from(
  "R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7",
  "base64"
);

export type TestArticle = {
  id: string;
  topicId: string;
  sourceId?: string;
  sourceName: string;
  title: string;
  publishedAt: string;
  url: string;
  excerpt: string;
  html: string;
  imageUrls: string[];
  /** Issue — the packer-verified lead photo a sample preview also renders. */
  heroImage?: string | null;
  wordCount: number;
  readMinutes: number;
  estimatedBytes: number;
  /** Coarse feed regions (`IN`, `US`, …); absent means global. */
  regions?: string[];
};

export type TestTopic = {
  id: string;
  name: string;
  articleCount: number;
  estimatedBytes: number;
  /** Optional in older fixtures; the estimate falls back to 1,500 words. */
  wordCount?: number;
  file: string;
};

export type TestSample = {
  id: string;
  topicId: string;
  sourceName?: string;
  title: string;
  excerpt?: string;
  readMinutes?: number;
  /** Issue — the teaser's own coarse feed regions; absent means global. */
  regions?: string[];
  /** Issue — the teaser's optional thumbnail, resolved by the card on mount. */
  heroImage?: string | null;
};

export type TestIndex = {
  version: number;
  generatedAt: string;
  totalArticles: number;
  totalImagesBytes: number;
  /** Issue — teaser cards the boarding card paints without a topic fetch. */
  samples?: TestSample[];
  topics: TestTopic[];
};

export type TestTopicPayload = {
  generatedAt: string;
  topic: { id: string; name: string };
  articles: TestArticle[];
};

export function makeArticle(index: number, topicId: string): TestArticle {
  // A 30-minute offset per topic keeps every `publishedAt` unique, so the
  // magazine's cover story is deterministic rather than tie-broken by id.
  const topicOffsetMs = topicId === "tech" ? 0 : 30 * 60 * 1000;

  return {
    id: `${topicId}-${index}`,
    topicId,
    sourceId: topicId === "tech" ? "ars-technica" : "quanta",
    sourceName: topicId === "tech" ? "Ars Technica" : "Quanta",
    title: `${topicId} story ${index}`,
    publishedAt: new Date(
      Date.parse(GENERATED_AT) - index * 3_600_000 - topicOffsetMs
    ).toISOString(),
    url: `https://example.com/${topicId}/${index}`,
    // Distinct, searchable words: "battery" and "ocean" only ever appear in
    // excerpts, so the offline-search spec can prove excerpt matching.
    excerpt:
      index === 1
        ? `Field notes on battery chemistry from the ${topicId} desk.`
        : `A long read about deep ocean mapping and the ${topicId} teams behind it.`,
    html: [
      `<p>${"word ".repeat(600)}</p>`,
      // A real external link, so the reader's offline interception is provable.
      `<p><a href="https://example.com/report/${topicId}/${index}">Read the full report</a></p>`,
      `<p>${"word ".repeat(600)}</p>`,
    ].join(""),
    imageUrls: [`./data/images/${topicId}-${index}.webp`],
    wordCount: 3000,
    readMinutes: 14,
    estimatedBytes: 12_000,
  };
}

export const CATALOG_INDEX: TestIndex = {
  version: 2,
  generatedAt: GENERATED_AT,
  totalArticles: 4,
  totalImagesBytes: 4 * IMAGE_BYTES.byteLength,
  // Two teasers per chapter, matching what `build-feeds.mjs` writes: the
  // boarding card paints these with zero `/data/topics/*.json` requests.
  samples: [
    {
      id: "tech-1",
      topicId: "tech",
      sourceName: "Ars Technica",
      title: "tech story 1",
      excerpt: "Field notes on battery chemistry from the tech desk.",
      readMinutes: 14,
    },
    {
      id: "tech-2",
      topicId: "tech",
      sourceName: "Ars Technica",
      title: "tech story 2",
      excerpt: "A long read about deep ocean mapping and the tech teams behind it.",
      readMinutes: 14,
    },
    {
      id: "science-1",
      topicId: "science",
      sourceName: "Quanta",
      title: "science story 1",
      excerpt: "Field notes on battery chemistry from the science desk.",
      readMinutes: 14,
    },
    {
      id: "science-2",
      topicId: "science",
      sourceName: "Quanta",
      title: "science story 2",
      excerpt: "A long read about deep ocean mapping and the science teams behind it.",
      readMinutes: 14,
    },
  ],
  topics: [
    {
      id: "tech",
      name: "Tech & Engineering",
      articleCount: 2,
      estimatedBytes: 24_000,
      file: "./data/topics/tech.json",
    },
    {
      id: "science",
      name: "Science & Space",
      articleCount: 2,
      estimatedBytes: 24_000,
      file: "./data/topics/science.json",
    },
  ],
};

export const CATALOG_TOPICS: Record<string, TestTopicPayload> = {
  tech: {
    generatedAt: GENERATED_AT,
    topic: { id: "tech", name: "Tech & Engineering" },
    articles: [makeArticle(1, "tech"), makeArticle(2, "tech")],
  },
  science: {
    generatedAt: GENERATED_AT,
    topic: { id: "science", name: "Science & Space" },
    articles: [makeArticle(1, "science"), makeArticle(2, "science")],
  },
};

/** Serve the catalog: index + both topic payloads + tiny images. */
export async function mockCatalog(page: Page): Promise<{ imageRequests: () => number }> {
  let imageRequests = 0;

  page.on("request", (request) => {
    if (new URL(request.url()).pathname.includes("/data/images/")) imageRequests += 1;
  });

  await page.route("**/data/index.json", (route) => route.fulfill({ json: CATALOG_INDEX }));
  await page.route("**/data/topics/*.json", (route) => {
    const id = route.request().url().endsWith("/science.json") ? "science" : "tech";
    return route.fulfill({ json: CATALOG_TOPICS[id] });
  });
  await page.route("**/data/images/**", (route) =>
    route.fulfill({ status: 200, contentType: "image/webp", body: IMAGE_BYTES })
  );

  return { imageRequests: () => imageRequests };
}

/**
 * Issue — one sample story that really carries pictures.
 *
 * The shared fixture's bodies are text-only, so it could never prove that a
 * sample preview renders its hero and inline photo. `tech-1` now carries a
 * `heroImage` plus one in-body `<figure>`, both served as real 640×360 PNGs so
 * the browser decodes them and the spec can grade `naturalWidth`.
 */
export async function mockPreviewImageCatalog(
  page: Page
): Promise<{ imageRequests: () => number }> {
  const { imageRequests } = await mockCatalog(page);

  const topics: Record<string, TestTopicPayload> = {
    ...CATALOG_TOPICS,
    tech: {
      ...CATALOG_TOPICS.tech,
      articles: CATALOG_TOPICS.tech.articles.map((article) =>
        article.id !== "tech-1"
          ? article
          : {
              ...article,
              heroImage: "./data/images/preview-hero.webp",
              html: [
                `<p>${"word ".repeat(400)}</p>`,
                "<figure>",
                '<img src="./data/images/preview-inline.webp" alt="A sample diagram" />',
                "<figcaption>Figure 1 — the same picture the full story keeps.</figcaption>",
                "</figure>",
                `<p>${"word ".repeat(400)}</p>`,
              ].join(""),
            }
      ),
    },
  };

  await page.route("**/data/topics/*.json", (route) => {
    const id = route.request().url().endsWith("/science.json") ? "science" : "tech";
    return route.fulfill({ json: topics[id] });
  });
  // Registered last, so these two really decode at a landscape size.
  for (const name of ["preview-hero", "preview-inline"]) {
    await page.route(`**/data/images/${name}.webp`, (route) =>
      route.fulfill({ status: 200, contentType: "image/png", body: pngBytes(640, 360) })
    );
  }

  return { imageRequests };
}

/* -------------------------------------------------------------------------- */
/*  Issue — thumbnails on the three peek cards.                               */
/* -------------------------------------------------------------------------- */

/** The sample ids the thumbnail fixture illustrates (`tech-2` stays text-only). */
export const SAMPLE_THUMB_IDS: readonly string[] = ["tech-1", "science-1"];

export type SampleThumbnailOptions = {
  /** Sample ids whose thumbnail URL 404s, so the collapse-to-text path is real. */
  brokenIds?: string[];
};

/**
 * The shared catalog with real thumbnail photos on two of its four teasers.
 *
 * The index itself carries each `heroImage`, exactly like `build-feeds.mjs`
 * writes it, so the peek cards paint their pictures with zero
 * `/data/topics/*.json` requests. `tech-2` deliberately stays text-only, which
 * proves a teaser without a hero keeps the full-width text shape.
 */
export async function mockSampleThumbnailCatalog(
  page: Page,
  options: SampleThumbnailOptions = {}
): Promise<{ imageRequests: () => number }> {
  const { imageRequests } = await mockCatalog(page);
  const broken = new Set(options.brokenIds ?? []);

  const index: TestIndex = {
    ...CATALOG_INDEX,
    samples: (CATALOG_INDEX.samples ?? []).map((sample) =>
      SAMPLE_THUMB_IDS.includes(sample.id)
        ? { ...sample, heroImage: `./data/images/thumb-${sample.id}.webp` }
        : sample
    ),
  };

  await page.route("**/data/index.json", (route) => route.fulfill({ json: index }));

  // Registered after the shared image route, so these win for the teasers.
  for (const id of SAMPLE_THUMB_IDS) {
    await page.route(`**/data/images/thumb-${id}.webp`, (route) =>
      broken.has(id)
        ? route.fulfill({ status: 404, body: "not found" })
        : route.fulfill({
            status: 200,
            contentType: "image/png",
            body: pngBytes(144, 144),
          })
    );
  }

  return { imageRequests };
}

/* -------------------------------------------------------------------------- */
/*  Issue — region-aware peek cards.                                          */
/* -------------------------------------------------------------------------- */

/**
 * The shared two-chapter catalog with the peek teasers split into region lanes.
 *
 * `tech-1` and `science-1` are global, `tech-2` is India-only (The Hindu) and
 * `science-2` is Australia-only (ABC News Australia). A Global/US/UK visitor
 * must see only the two global teasers; an India visitor sees The Hindu beside
 * them. The topic payloads mirror the index, so a filtered-in card still opens.
 */
export const REGION_SAMPLE_INDEX: TestIndex = {
  ...CATALOG_INDEX,
  samples: [
    { ...CATALOG_INDEX.samples![0] },
    {
      ...CATALOG_INDEX.samples![1],
      sourceName: "The Hindu",
      title: "India tech story",
      regions: ["IN"],
    },
    { ...CATALOG_INDEX.samples![2] },
    {
      ...CATALOG_INDEX.samples![3],
      sourceName: "ABC News Australia",
      title: "Australia science story",
      regions: ["AU"],
    },
  ],
};

export const REGION_SAMPLE_TOPICS: Record<string, TestTopicPayload> = {
  tech: {
    ...CATALOG_TOPICS.tech,
    articles: [
      CATALOG_TOPICS.tech.articles[0],
      {
        ...CATALOG_TOPICS.tech.articles[1],
        sourceName: "The Hindu",
        title: "India tech story",
        regions: ["IN"],
      },
    ],
  },
  science: {
    ...CATALOG_TOPICS.science,
    articles: [
      CATALOG_TOPICS.science.articles[0],
      {
        ...CATALOG_TOPICS.science.articles[1],
        sourceName: "ABC News Australia",
        title: "Australia science story",
        regions: ["AU"],
      },
    ],
  },
};

/** Serve the region-split peek catalog (index + both topics + tiny images). */
export async function mockRegionSampleCatalog(page: Page): Promise<void> {
  await page.route("**/data/index.json", (route) =>
    route.fulfill({ json: REGION_SAMPLE_INDEX })
  );
  await page.route("**/data/topics/*.json", (route) => {
    const id = route.request().url().endsWith("/science.json") ? "science" : "tech";
    return route.fulfill({ json: REGION_SAMPLE_TOPICS[id] });
  });
  await page.route("**/data/images/**", (route) =>
    route.fulfill({ status: 200, contentType: "image/webp", body: IMAGE_BYTES })
  );
}

/**
 * Issue #19 — a catalog where the same wire story is published by two chapters.
 *
 * IndexedDB keys `articles` by id, so an un-deduped plan would promise one more
 * story on the boarding card than the Edition can actually show. This fixture
 * reproduces that exactly: `tech-1` appears in both `tech` and `science`.
 */
export const DUPLICATE_CATALOG_TOPICS: Record<string, TestTopicPayload> = {
  ...CATALOG_TOPICS,
  science: {
    ...CATALOG_TOPICS.science,
    articles: [CATALOG_TOPICS.tech.articles[0], CATALOG_TOPICS.science.articles[0]],
  },
};

export async function mockDuplicateCatalog(page: Page): Promise<void> {
  await page.route("**/data/index.json", (route) => route.fulfill({ json: CATALOG_INDEX }));
  await page.route("**/data/topics/*.json", (route) => {
    const id = route.request().url().endsWith("/science.json") ? "science" : "tech";
    return route.fulfill({ json: DUPLICATE_CATALOG_TOPICS[id] });
  });
  await page.route("**/data/images/**", (route) =>
    route.fulfill({ status: 200, contentType: "image/webp", body: IMAGE_BYTES })
  );
}

/**
 * Issue — the boarding-pass header no longer prints a catalog total, so the
 * readiness gate is the header's own `data-catalog-state` marker (the loading
 * and failure lines still render `catalog-summary`).
 */
export async function waitForCatalogReady(page: Page): Promise<void> {
  await expect(page.getByTestId("boarding-pass-header")).toHaveAttribute(
    "data-catalog-state",
    "ready"
  );
}

/** Wait for the card to have read the catalog and lit every topic pill. */
export async function waitForBoardingCard(page: Page): Promise<void> {
  await waitForCatalogReady(page);
  await expect(page.getByTestId("topic-pill-tech")).toHaveAttribute("aria-pressed", "true");
}

/**
 * Pack the mocked 1-hour edition and step into Mode 2.
 *
 * The fixture packs three stories (tech-1, science-1, tech-2) in that order, so
 * `tech story 1` is always the cover and the list always has two cards.
 */
/**
 * T15a-b — open the boarding card's **More options** disclosure.
 *
 * Image-lite and the packing explainer live behind one collapsed region below
 * the primary action, so any spec that touches them has to ask for it first.
 * Idempotent: calling it when the region is already open is a no-op. (T18b-c
 * moved the offline simulator into the ⚙ sheet — use `toggleSimulatedOffline()`;
 * T18c-b moved the storage meter and both destructive actions there too.)
 */
export async function expandMoreOptions(page: Page): Promise<void> {
  const toggle = page.getByTestId("more-options-toggle");
  await expect(toggle).toBeVisible();
  if ((await toggle.getAttribute("aria-expanded")) !== "true") {
    await toggle.click();
  }
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  await expect(page.getByTestId("more-options-region")).toBeVisible();
}

/**
 * T18b-c — open the ⚙ sheet (Diagnostics owns the offline simulator now).
 *
 * Kept as one helper so a future move of the sheet's trigger touches one place.
 */
export async function openSettingsSheet(page: Page): Promise<void> {
  await page.getByTestId("open-settings").click();
  await expect(page.getByTestId("settings-modal")).toBeVisible();
}

/** Close the ⚙ sheet through its own X (Escape/Back are covered separately). */
export async function closeSettingsSheet(page: Page): Promise<void> {
  await page.getByTestId("settings-close").click();
  await expect(page.getByTestId("settings-modal")).toHaveCount(0);
}

/**
 * T18b-c — flip the simulator from the ⚙ sheet, then return to the page.
 *
 * The switch moved out of the boarding card's disclosure into Settings →
 * Diagnostics, and the sheet is a modal overlay, so every spec that used to
 * expand the card now opens the sheet, taps the same switch, and closes it
 * again before interacting with the page behind.
 */
export async function toggleSimulatedOffline(page: Page): Promise<void> {
  await openSettingsSheet(page);
  await page.getByTestId("simulate-offline").click();
  await closeSettingsSheet(page);
}

/** Click Download to read offline and wait for the automatic #read handoff. */
export async function downloadForFlight(page: Page): Promise<void> {
  await page.getByRole("button", { name: "Download to read offline" }).click();
  await expect(page.getByTestId("cover-story")).toBeVisible({ timeout: 20_000 });
  await expect(page.getByTestId("ready-toast")).toContainText("Ready offline");
}

/** Click the replace CTA and wait for the automatic #read handoff. */
export async function downloadFreshCopy(page: Page): Promise<void> {
  await page.getByRole("button", { name: "Download a fresh copy" }).click();
  await expect(page.getByTestId("cover-story")).toBeVisible({ timeout: 20_000 });
  await expect(page.getByTestId("ready-toast")).toContainText("Ready offline");
}

/** Return to Preflight and wait for the retained ready handoff card. */
export async function openReadyPreflight(page: Page): Promise<void> {
  await page
    .getByRole("navigation", { name: "Primary" })
    .getByRole("button", { name: "Preflight" })
    .click();
  await expect(page.getByTestId("flight-ready")).toContainText("Ready offline", {
    timeout: 20_000,
  });
}

/**
 * Pack the mocked 1-hour edition and land straight on the read handoff.
 *
 * A completed user-initiated download opens `#read` automatically; the toast
 * confirms what landed above the magazine.
 */
export async function packAndOpenMagazine(page: Page): Promise<void> {
  await downloadForFlight(page);
}

/* -------------------------------------------------------------------------- */
/*  A six-topic catalog, so the boarding card can be packed at several sizes.  */
/*  (T8 used it for the flight-vibe presets; T15a retired those, so the       */
/*  fixture now proves the card offers topics — and only topics.)             */
/* -------------------------------------------------------------------------- */

/** The catalog slugs the six-topic fixture draws from. */
export const VIBE_TOPICS = [
  { id: "longreads", name: "Longreads" },
  { id: "science", name: "Science" },
  { id: "light", name: "Light & Fun" },
  { id: "entertainment", name: "Entertainment" },
  { id: "world", name: "News" },
  { id: "tech", name: "Tech" },
] as const;

export const VIBE_CATALOG_INDEX: TestIndex = {
  version: 2,
  generatedAt: GENERATED_AT,
  totalArticles: VIBE_TOPICS.length * 2,
  totalImagesBytes: VIBE_TOPICS.length * 2 * IMAGE_BYTES.byteLength,
  topics: VIBE_TOPICS.map((topic) => ({
    id: topic.id,
    name: topic.name,
    articleCount: 2,
    estimatedBytes: 24_000,
    file: `./data/topics/${topic.id}.json`,
  })),
};

export const VIBE_CATALOG_TOPICS: Record<string, TestTopicPayload> = Object.fromEntries(
  VIBE_TOPICS.map((topic) => [
    topic.id,
    {
      generatedAt: GENERATED_AT,
      topic: { id: topic.id, name: topic.name },
      articles: [makeArticle(1, topic.id), makeArticle(2, topic.id)],
    },
  ])
);

/** Serve the six-topic catalog (index + every topic payload + tiny images). */
export async function mockVibeCatalog(page: Page): Promise<{ imageRequests: () => number }> {
  let imageRequests = 0;

  page.on("request", (request) => {
    if (new URL(request.url()).pathname.includes("/data/images/")) imageRequests += 1;
  });

  await page.route("**/data/index.json", (route) =>
    route.fulfill({ json: VIBE_CATALOG_INDEX })
  );
  await page.route("**/data/topics/*.json", (route) => {
    const file = new URL(route.request().url()).pathname.split("/").pop() ?? "";
    const id = file.replace(/\.json$/, "");
    return route.fulfill({ json: VIBE_CATALOG_TOPICS[id] ?? VIBE_CATALOG_TOPICS.tech });
  });
  await page.route("**/data/images/**", (route) =>
    route.fulfill({ status: 200, contentType: "image/webp", body: IMAGE_BYTES })
  );

  return { imageRequests: () => imageRequests };
}

/** Wait for the six-topic boarding card, with every topic chip ready. */
export async function waitForSixTopicBoardingCard(page: Page): Promise<void> {
  await waitForCatalogReady(page);
  for (const topic of VIBE_TOPICS) {
    await expect(page.getByTestId(`topic-pill-${topic.id}`)).toBeVisible();
  }
}

/* -------------------------------------------------------------------------- */
/*  Issue — mixed thumbnails, so the card footer alignment is provable.       */
/* -------------------------------------------------------------------------- */

/**
 * The same three-story edition as `mockCatalog`, except `science-1` advertises
 * no images at all.
 *
 * `packEdition()` only records a `heroImage` it verified into Cache Storage, so
 * that card renders without a thumbnail while `tech-2` keeps one. One edition
 * carrying both card shapes is exactly the alignment case from the issue: the
 * Mark-read pill must hug the same right edge whether or not a 76×76 photo is
 * sitting beside the headline.
 */
export const MIXED_THUMB_CATALOG_TOPICS: Record<string, TestTopicPayload> = {
  tech: CATALOG_TOPICS.tech,
  science: {
    ...CATALOG_TOPICS.science,
    articles: CATALOG_TOPICS.science.articles.map((article) =>
      article.id === "science-1" ? { ...article, imageUrls: [] } : article
    ),
  },
};

/** Serve the mixed-thumbnail catalog (index + topics + tiny images). */
export async function mockMixedThumbnailCatalog(page: Page): Promise<void> {
  await page.route("**/data/index.json", (route) => route.fulfill({ json: CATALOG_INDEX }));
  await page.route("**/data/topics/*.json", (route) => {
    const id = route.request().url().endsWith("/science.json") ? "science" : "tech";
    return route.fulfill({ json: MIXED_THUMB_CATALOG_TOPICS[id] });
  });
  await page.route("**/data/images/**", (route) =>
    route.fulfill({ status: 200, contentType: "image/webp", body: IMAGE_BYTES })
  );
}

/* -------------------------------------------------------------------------- */
/*  Issue — the Cover Story must prefer a verified photo over being newest.    */
/* -------------------------------------------------------------------------- */

/**
 * The shared four-story catalog, except the **newest** story (`tech-1`)
 * advertises no image at all.
 *
 * `packEdition()` only records a `heroImage` it verified into Cache Storage, so
 * this edition reproduces the exact shape the cover used to get wrong: the
 * newest headline is text-only while `science-1` (three hours older) really has
 * a photo. The front page must lead with the photo.
 */
export const COVER_PHOTO_CATALOG_TOPICS: Record<string, TestTopicPayload> = {
  ...CATALOG_TOPICS,
  tech: {
    ...CATALOG_TOPICS.tech,
    articles: CATALOG_TOPICS.tech.articles.map((article) =>
      article.id === "tech-1" ? { ...article, imageUrls: [] } : article
    ),
  },
};

/** Serve the photo-less-newest catalog (index + topics + tiny images). */
export async function mockCoverPhotoCatalog(page: Page): Promise<void> {
  await page.route("**/data/index.json", (route) => route.fulfill({ json: CATALOG_INDEX }));
  await page.route("**/data/topics/*.json", (route) => {
    const id = route.request().url().endsWith("/science.json") ? "science" : "tech";
    return route.fulfill({ json: COVER_PHOTO_CATALOG_TOPICS[id] });
  });
  await page.route("**/data/images/**", (route) =>
    route.fulfill({ status: 200, contentType: "image/webp", body: IMAGE_BYTES })
  );
}



/* -------------------------------------------------------------------------- */
/*  T8b-a — a mixed-length catalog, so the story-length filter is provable.   */
/* -------------------------------------------------------------------------- */

/**
 * Two topics × three stories where only the word budget stays identical, so a
 * 1-hour pack still takes **all six** stories (6 × 1,800 = 10,800 words, under
 * the 13,200-word budget and far under its 23,100-word buffered target). Reading
 * minutes deliberately straddle both buckets: tech is all Deep (12 / 14 / 11) and
 * science is all Quick (4 / 3 / 5).
 */
function lengthArticle(index: number, topicId: string, readMinutes: number): TestArticle {
  return {
    ...makeArticle(index, topicId),
    readMinutes,
    wordCount: 1_800,
    estimatedBytes: 8_000,
  };
}

export const LENGTH_CATALOG_INDEX: TestIndex = {
  version: 2,
  generatedAt: GENERATED_AT,
  totalArticles: 6,
  totalImagesBytes: 6 * IMAGE_BYTES.byteLength,
  topics: [
    {
      id: "tech",
      name: "Tech & Engineering",
      articleCount: 3,
      estimatedBytes: 24_000,
      file: "./data/topics/tech.json",
    },
    {
      id: "science",
      name: "Science & Space",
      articleCount: 3,
      estimatedBytes: 24_000,
      file: "./data/topics/science.json",
    },
  ],
};

export const LENGTH_CATALOG_TOPICS: Record<string, TestTopicPayload> = {
  tech: {
    generatedAt: GENERATED_AT,
    topic: { id: "tech", name: "Tech & Engineering" },
    articles: [
      lengthArticle(1, "tech", 12),
      lengthArticle(2, "tech", 14),
      lengthArticle(3, "tech", 11),
    ],
  },
  science: {
    generatedAt: GENERATED_AT,
    topic: { id: "science", name: "Science & Space" },
    articles: [
      lengthArticle(1, "science", 4),
      lengthArticle(2, "science", 3),
      lengthArticle(3, "science", 5),
    ],
  },
};

/** Serve the mixed-length catalog (six stories, three Quick + three Deep). */
export async function mockLengthCatalog(page: Page): Promise<void> {
  await page.route("**/data/index.json", (route) =>
    route.fulfill({ json: LENGTH_CATALOG_INDEX })
  );
  await page.route("**/data/topics/*.json", (route) => {
    const id = route.request().url().endsWith("/science.json") ? "science" : "tech";
    return route.fulfill({ json: LENGTH_CATALOG_TOPICS[id] });
  });
  await page.route("**/data/images/**", (route) =>
    route.fulfill({ status: 200, contentType: "image/webp", body: IMAGE_BYTES })
  );
}

export async function waitForLengthBoardingCard(page: Page): Promise<void> {
  await waitForCatalogReady(page);
  await expect(page.getByTestId("topic-pill-tech")).toHaveAttribute("aria-pressed", "true");
}

/* -------------------------------------------------------------------------- */
/*  T9a — a mocked Wikimedia Commons gallery, so offline provisioning is      */
/*  provable without ever touching the network in CI.                          */
/* -------------------------------------------------------------------------- */

export type TestGalleryEntry = {
  id: string;
  date: string;
  title: string;
  caption: string;
  artist: string;
  credit: string;
  filePage: string;
  src: string;
  width: number;
  height: number;
  bytes: number;
  /** T9d/T9e — set for a packed meme/comic so the credit never says Wikimedia. */
  source?: string;
};

/** Two photos, deliberately different aspect ratios (layout + prune cases). */
export const GALLERY_ENTRIES: TestGalleryEntry[] = [
  {
    id: "commons-sunset-over-the-baltic-sea",
    date: "2026-11-30",
    title: "Sunset over the Baltic Sea",
    caption: "The Baltic at dusk, with a lone boat on the horizon.",
    artist: "Jane Doe",
    credit: "CC BY-SA 4.0",
    filePage: "https://commons.wikimedia.org/wiki/File:Sunset_over_the_Baltic_Sea.jpg",
    src: "./data/images/gallery-baltic.webp",
    width: 640,
    height: 427,
    bytes: IMAGE_BYTES.byteLength,
  },
  {
    id: "commons-night-train-through-the-alps",
    date: "2026-11-29",
    title: "Night train through the Alps",
    caption: "A sleeper crossing the Alps under a clear sky.",
    artist: "Sam Rivera",
    credit: "Public domain",
    filePage: "https://commons.wikimedia.org/wiki/File:Night_train_Alps.jpg",
    src: "./data/images/gallery-alps.webp",
    width: 640,
    height: 480,
    bytes: IMAGE_BYTES.byteLength,
  },
];

export type TestGalleryPayload = {
  version: number;
  generatedAt: string;
  source: string;
  entries: TestGalleryEntry[];
};

export function galleryPayload(entries: TestGalleryEntry[] = GALLERY_ENTRIES): TestGalleryPayload {
  return {
    version: 1,
    generatedAt: GENERATED_AT,
    source: "Wikimedia Commons",
    entries,
  };
}

/** The catalog index advertises the gallery so the packer will fetch it. */
export function catalogIndexWithGallery(
  entries: TestGalleryEntry[] = GALLERY_ENTRIES
): TestIndex & { gallery: { file: string; count: number } } {
  return {
    ...CATALOG_INDEX,
    gallery: { file: "./data/gallery.json", count: entries.length },
  };
}

/**
 * Serve the shared four-story catalog **and** a gallery payload.
 *
 * The index route is registered after `mockCatalog()` on purpose: Playwright
 * checks the most recently added handler first, so this index (the one that
 * advertises a gallery) is the one the app reads.
 */
export async function mockGalleryCatalog(
  page: Page,
  entries: TestGalleryEntry[] = GALLERY_ENTRIES
): Promise<void> {
  await mockCatalog(page);
  await page.route("**/data/index.json", (route) =>
    route.fulfill({ json: catalogIndexWithGallery(entries) })
  );
  await page.route("**/data/gallery.json", (route) => route.fulfill({ json: galleryPayload(entries) }));
}

/** Replace the mocked gallery mid-flight (used to prove Cache Storage pruning). */
export async function remockGallery(
  page: Page,
  entries: TestGalleryEntry[]
): Promise<void> {
  await page.unroute("**/data/gallery.json");
  await page.unroute("**/data/index.json");
  await page.route("**/data/index.json", (route) =>
    route.fulfill({ json: catalogIndexWithGallery(entries) })
  );
  await page.route("**/data/gallery.json", (route) => route.fulfill({ json: galleryPayload(entries) }));
}

/* -------------------------------------------------------------------------- */
/*  T9e — a nine-picture spread with real, mixed image dimensions.             */
/* -------------------------------------------------------------------------- */

/**
 * Write a real, valid truecolour PNG of the requested size.
 *
 * The shared `IMAGE_BYTES` is a 1×1 GIF, which is perfect for "did the bytes
 * reach the cache?" but useless for an aspect-ratio layout: every image would
 * decode as a square. This generates a solid-colour PNG so a panorama, a
 * portrait and a square really have different natural dimensions in the
 * browser — which is what the masonry spec measures.
 */
export function pngBytes(width: number, height: number): Buffer {
  const table = Array.from({ length: 256 }, (_, index) => {
    let value = index;
    for (let bit = 0; bit < 8; bit += 1) {
      value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
    }
    return value >>> 0;
  });

  const crc32 = (buffer: Buffer): number => {
    let crc = 0xffffffff;
    for (const byte of buffer) crc = table[(crc ^ byte) & 0xff] ^ (crc >>> 8);
    return (crc ^ 0xffffffff) >>> 0;
  };

  const chunk = (type: string, data: Buffer): Buffer => {
    const typeBytes = Buffer.from(type, "ascii");
    const length = Buffer.alloc(4);
    length.writeUInt32BE(data.length, 0);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(Buffer.concat([typeBytes, data])), 0);
    return Buffer.concat([length, typeBytes, data, crc]);
  };

  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8; // bit depth
  header[9] = 2; // truecolour RGB

  // Every row: filter byte 0, then one solid RGB pixel per column.
  const row = Buffer.alloc(1 + width * 3);
  for (let x = 0; x < width; x += 1) {
    row[1 + x * 3] = 196;
    row[2 + x * 3] = 184;
    row[3 + x * 3] = 168;
  }
  const raw = Buffer.concat(Array.from({ length: height }, () => row));

  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(raw)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

/**
 * Six Wikimedia pictures across every shape the wall has to survive: wide
 * panoramas, a portrait, a square and a tall strip. The spread reaches nine
 * pictures because the packed memes/comics chapter adds three more (below), and
 * `MAX_GALLERY_ENTRIES` is what caps the Wikimedia side.
 */
export const MASONRY_GALLERY_ENTRIES: TestGalleryEntry[] = [
  {
    id: "masonry-panorama-coast",
    date: "2026-11-30",
    title: "A long coastline at low tide",
    caption: "Wide water, a single fishing boat.",
    artist: "Jane Doe",
    credit: "CC BY-SA 4.0",
    filePage: "https://commons.wikimedia.org/wiki/File:Coastline.jpg",
    src: "./data/images/masonry-coast.webp",
    width: 640,
    height: 300,
    bytes: 1024,
  },
  {
    id: "masonry-portrait-lighthouse",
    date: "2026-11-30",
    title: "Lighthouse in the fog",
    caption: "A keeper's tower on a cold morning.",
    artist: "Sam Rivera",
    credit: "CC BY 4.0",
    filePage: "https://commons.wikimedia.org/wiki/File:Lighthouse.jpg",
    src: "./data/images/masonry-lighthouse.webp",
    width: 300,
    height: 450,
    bytes: 1024,
  },
  {
    id: "masonry-square-window",
    date: "2026-11-29",
    title: "Square window, square light",
    caption: "Noon in a quiet hallway.",
    artist: "Jane Doe",
    credit: "CC BY-SA 4.0",
    filePage: "https://commons.wikimedia.org/wiki/File:Window.jpg",
    src: "./data/images/masonry-window.webp",
    width: 420,
    height: 420,
    bytes: 1024,
  },
  {
    id: "masonry-panorama-runway",
    date: "2026-11-29",
    title: "Clouds over the runway",
    caption: "The last light before boarding.",
    artist: "Ana Vidal",
    credit: "CC BY-SA 3.0",
    filePage: "https://commons.wikimedia.org/wiki/File:Runway.jpg",
    src: "./data/images/masonry-runway.webp",
    width: 640,
    height: 200,
    bytes: 1024,
  },
  {
    id: "masonry-portrait-train",
    date: "2026-11-28",
    title: "Night train through the Alps",
    caption: "A sleeper crossing the Alps under a clear sky.",
    artist: "Sam Rivera",
    credit: "Public domain",
    filePage: "https://commons.wikimedia.org/wiki/File:Night_train_Alps.jpg",
    src: "./data/images/masonry-train.webp",
    width: 360,
    height: 480,
    bytes: 1024,
  },
  {
    id: "masonry-strip-waterfall",
    date: "2026-11-27",
    title: "A waterfall in one long frame",
    caption: "Taller than any column can hold.",
    artist: "Ana Vidal",
    credit: "CC BY-SA 4.0",
    filePage: "https://commons.wikimedia.org/wiki/File:Waterfall.jpg",
    src: "./data/images/masonry-waterfall.webp",
    width: 300,
    height: 900,
    bytes: 1024,
  },
];

/**
 * The real pixel size served for each image the masonry fixture references.
 *
 * The gallery photos plus the packed visuals chapter add up to nine pictures;
 * `visuals-1` is a square meme, `visuals-2` a wide panorama and `breaks-1` a
 * tall comic strip.
 */
const MASONRY_IMAGE_SIZES: Record<string, { width: number; height: number }> = {
  "masonry-coast.webp": { width: 640, height: 300 },
  "masonry-lighthouse.webp": { width: 300, height: 450 },
  "masonry-window.webp": { width: 420, height: 420 },
  "masonry-runway.webp": { width: 640, height: 200 },
  "masonry-train.webp": { width: 360, height: 480 },
  "masonry-waterfall.webp": { width: 300, height: 900 },
  "visuals-1.webp": { width: 400, height: 400 },
  "visuals-2.webp": { width: 480, height: 160 },
  "breaks-1.webp": { width: 300, height: 900 },
};

/**
 * Nine pictures — six Wikimedia photos plus the visuals chapter's three packed
 * memes/comics — served with images whose real dimensions vary.
 */
export async function mockMasonryGalleryCatalog(page: Page): Promise<void> {
  await mockVisualGalleryCatalog(page, MASONRY_GALLERY_ENTRIES);

  // Registered last, so Playwright checks this handler before the shared 1×1
  // image route and every tile really decodes at its declared shape.
  await page.route("**/data/images/**", (route) => {
    const file = new URL(route.request().url()).pathname.split("/").pop() ?? "";
    const size = MASONRY_IMAGE_SIZES[file] ?? { width: 640, height: 300 };

    return route.fulfill({
      status: 200,
      contentType: "image/png",
      body: pngBytes(size.width, size.height),
    });
  });
}

/* -------------------------------------------------------------------------- */
/*  T9c — a curiosity-only catalog, so the Wikipedia chapter is provable.      */
/* -------------------------------------------------------------------------- */

/**
 * One topic, three stories — the same payload shape the feed builder writes for
 * the Wikipedia reads folded into `public/data/topics/light.json`, so packing it
 * exercises the real code path (boarding card → packer → cover → reader) with no
 * special casing.
 */
export const CURIOSITY_TOPIC = { id: "light", name: "Light & Fun" } as const;

function curiosityArticle(index: number): TestArticle {
  const base = makeArticle(index, CURIOSITY_TOPIC.id);
  return {
    ...base,
    sourceName: "Wikipedia",
    title: `curiosity read ${index}`,
    url: `https://en.wikipedia.org/wiki/Curiosity_read_${index}`,
    excerpt:
      index === 1
        ? "An evergreen Wikipedia rabbit hole about lighthouse keepers and their storms."
        : base.excerpt,
  };
}

export const CURIOSITY_CATALOG_INDEX: TestIndex = {
  version: 2,
  generatedAt: GENERATED_AT,
  totalArticles: 3,
  totalImagesBytes: 3 * IMAGE_BYTES.byteLength,
  topics: [
    {
      id: CURIOSITY_TOPIC.id,
      name: CURIOSITY_TOPIC.name,
      articleCount: 3,
      estimatedBytes: 36_000,
      file: "./data/topics/light.json",
    },
  ],
};

export const CURIOSITY_CATALOG_TOPICS: Record<string, TestTopicPayload> = {
  [CURIOSITY_TOPIC.id]: {
    generatedAt: GENERATED_AT,
    topic: { id: CURIOSITY_TOPIC.id, name: CURIOSITY_TOPIC.name },
    articles: [curiosityArticle(1), curiosityArticle(2), curiosityArticle(3)],
  },
};

/** Serve the curiosity-only catalog (index + payload + tiny images). */
export async function mockCuriosityCatalog(page: Page): Promise<void> {
  await page.route("**/data/index.json", (route) =>
    route.fulfill({ json: CURIOSITY_CATALOG_INDEX })
  );
  await page.route("**/data/topics/*.json", (route) =>
    route.fulfill({ json: CURIOSITY_CATALOG_TOPICS[CURIOSITY_TOPIC.id] })
  );
  await page.route("**/data/images/**", (route) =>
    route.fulfill({ status: 200, contentType: "image/webp", body: IMAGE_BYTES })
  );
}

/** Wait for the single-topic boarding card with the Light & Fun chapter lit. */
export async function waitForCuriosityBoardingCard(page: Page): Promise<void> {
  await waitForCatalogReady(page);
  await expect(page.getByTestId(`topic-pill-${CURIOSITY_TOPIC.id}`)).toHaveAttribute(
    "aria-pressed",
    "true"
  );
}

/* -------------------------------------------------------------------------- */
/*  T9d — a flight with memes, a comic and a Wikimedia gallery, so the        */
/*  combined back-of-the-magazine spread is provable.                         */
/* -------------------------------------------------------------------------- */

/**
 * One edition carrying every picture shape the spread must merge:
 *  - two Wikimedia photos (the existing gallery payload),
 *  - two single-image Lemmy posts from the `visuals` chapter,
 *  - one xkcd comic strip from `breaks`,
 *  - one ordinary text story from `breaks` with no image at all.
 *
 * That last story is load-bearing: it proves the merge only takes pictures the
 * packer verified, not every article in a visual chapter.
 */
function visualArticle(input: {
  id: string;
  topicId: string;
  sourceName: string;
  title: string;
  publishedAt: string;
  url: string;
  excerpt: string;
  image?: string;
}): TestArticle {
  const imageMarkup = input.image
    ? `<figure><img src="${input.image}" alt="" loading="lazy" /></figure>`
    : "";

  return {
    id: input.id,
    topicId: input.topicId,
    sourceName: input.sourceName,
    title: input.title,
    publishedAt: input.publishedAt,
    url: input.url,
    excerpt: input.excerpt,
    html: `${imageMarkup}<p>${input.excerpt}</p>`,
    imageUrls: input.image ? [input.image] : [],
    wordCount: 20,
    readMinutes: 1,
    estimatedBytes: 1_000,
  };
}

export const VISUAL_CATALOG_INDEX: TestIndex = {
  version: 2,
  generatedAt: GENERATED_AT,
  totalArticles: 4,
  totalImagesBytes: 4 * IMAGE_BYTES.byteLength,
  topics: [
    {
      id: "visuals",
      name: "Memes & Visuals",
      articleCount: 2,
      estimatedBytes: 2_000,
      file: "./data/topics/visuals.json",
    },
    {
      id: "breaks",
      name: "Travel & Light Breaks",
      articleCount: 2,
      estimatedBytes: 2_000,
      file: "./data/topics/breaks.json",
    },
  ],
};

export const VISUAL_CATALOG_TOPICS: Record<string, TestTopicPayload> = {
  visuals: {
    generatedAt: GENERATED_AT,
    topic: { id: "visuals", name: "Memes & Visuals" },
    articles: [
      visualArticle({
        id: "visuals-1",
        topicId: "visuals",
        sourceName: "Lemmy Memes",
        title: "Cats on a keyboard",
        publishedAt: "2026-11-30T10:00:00.000Z",
        url: "https://lemmy.world/post/cats-on-a-keyboard",
        excerpt: "A cat discovers the warmest part of the laptop.",
        image: "./data/images/visuals-1.webp",
      }),
      visualArticle({
        id: "visuals-2",
        topicId: "visuals",
        sourceName: "Lemmy Photography",
        title: "Fog on the ridge",
        publishedAt: "2026-11-29T10:00:00.000Z",
        url: "https://lemmy.world/post/fog-on-the-ridge",
        excerpt: "Morning fog rolling over a pine ridge.",
        image: "./data/images/visuals-2.webp",
      }),
    ],
  },
  breaks: {
    generatedAt: GENERATED_AT,
    topic: { id: "breaks", name: "Travel & Light Breaks" },
    articles: [
      visualArticle({
        id: "breaks-1",
        topicId: "breaks",
        sourceName: "xkcd",
        title: "A comic about deadlines",
        publishedAt: "2026-11-28T10:00:00.000Z",
        url: "https://xkcd.com/3000/",
        excerpt: "Deadlines are just suggestions with consequences.",
        image: "./data/images/breaks-1.webp",
      }),
      // No image: it must never appear in the spread.
      visualArticle({
        id: "breaks-2",
        topicId: "breaks",
        sourceName: "Atlas Obscura",
        title: "A hidden museum",
        publishedAt: "2026-11-27T10:00:00.000Z",
        url: "https://www.atlasobscura.com/places/a-hidden-museum",
        excerpt: "A tiny museum behind an unmarked door.",
      }),
    ],
  },
};

/** The same index, advertising the shared two-photo Wikimedia gallery. */
export function visualCatalogIndexWithGallery(
  entries: TestGalleryEntry[] = GALLERY_ENTRIES
): TestIndex & { gallery: { file: string; count: number } } {
  return {
    ...VISUAL_CATALOG_INDEX,
    gallery: { file: "./data/gallery.json", count: entries.length },
  };
}

/** Serve the visuals + comics catalog and the Wikimedia gallery together. */
export async function mockVisualGalleryCatalog(
  page: Page,
  entries: TestGalleryEntry[] = GALLERY_ENTRIES
): Promise<void> {
  await page.route("**/data/index.json", (route) =>
    route.fulfill({ json: visualCatalogIndexWithGallery(entries) })
  );
  await page.route("**/data/topics/*.json", (route) => {
    const file = new URL(route.request().url()).pathname.split("/").pop() ?? "";
    const id = file.replace(/\.json$/, "");
    return route.fulfill({
      json: VISUAL_CATALOG_TOPICS[id] ?? VISUAL_CATALOG_TOPICS.visuals,
    });
  });
  await page.route("**/data/images/**", (route) =>
    route.fulfill({ status: 200, contentType: "image/webp", body: IMAGE_BYTES })
  );
  await page.route("**/data/gallery.json", (route) =>
    route.fulfill({ json: galleryPayload(entries) })
  );
}

/** Wait for the two-topic boarding card (visuals + breaks). */
export async function waitForVisualBoardingCard(page: Page): Promise<void> {
  await waitForCatalogReady(page);
  await expect(page.getByTestId("topic-pill-visuals")).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByTestId("topic-pill-breaks")).toHaveAttribute("aria-pressed", "true");
}

/* -------------------------------------------------------------------------- */
/*  T17 — a nine-topic catalog, so the compact landing view is provable.      */
/* -------------------------------------------------------------------------- */

/**
 * Three chapters beyond the six primary ones (plus `health`, which is selected
 * by default but sits outside the compact six). With ten topics the boarding
 * card has to fold three behind `+ 3 more` on a phone, while any extra the
 * traveller actually selects still stays on screen.
 */
export const LANDING_EXTRA_TOPICS = [
  { id: "health", name: "Health & Mind" },
  { id: "food", name: "Food & Travel" },
  { id: "sports", name: "Sports" },
  { id: "life", name: "Stories" },
  { id: "business", name: "Business" },
] as const;

export const LANDING_TOPICS = [...VIBE_TOPICS, ...LANDING_EXTRA_TOPICS];

/**
 * Issue — first visits start on the four mainstream chapters: News,
 * Entertainment, Light & Fun and Longreads. `health` and the rest wait behind
 * the compact fold, so the boarding card keeps its calm shape.
 */
export const LANDING_DEFAULT_TOPIC_IDS = [
  "world",
  "entertainment",
  "light",
  "longreads",
] as const;

/**
 * Issue — the compact first screen leads with a magazine mix rather than the
 * news desk alone. Every default chapter is inside these six, so nothing chosen
 * is ever hidden behind the toggle on a first visit.
 */
export const LANDING_PRIMARY_TOPICS = [
  { id: "world", name: "News" },
  { id: "entertainment", name: "Entertainment" },
  { id: "light", name: "Light & Fun" },
  { id: "longreads", name: "Longreads" },
  { id: "tech", name: "Tech" },
  { id: "science", name: "Science" },
] as const;

export const LANDING_CATALOG_INDEX: TestIndex = {
  version: 2,
  generatedAt: GENERATED_AT,
  totalArticles: LANDING_TOPICS.length * 2,
  totalImagesBytes: LANDING_TOPICS.length * 2 * IMAGE_BYTES.byteLength,
  topics: LANDING_TOPICS.map((topic) => ({
    id: topic.id,
    name: topic.name,
    articleCount: 2,
    estimatedBytes: 24_000,
    file: `./data/topics/${topic.id}.json`,
  })),
};

export const LANDING_CATALOG_TOPICS: Record<string, TestTopicPayload> = Object.fromEntries(
  LANDING_TOPICS.map((topic) => [
    topic.id,
    {
      generatedAt: GENERATED_AT,
      topic: { id: topic.id, name: topic.name },
      articles: [makeArticle(1, topic.id), makeArticle(2, topic.id)],
    },
  ])
);

/** Serve the eleven-topic catalog (index + every topic payload + tiny images). */
export async function mockLandingCatalog(page: Page): Promise<void> {
  await page.route("**/data/index.json", (route) =>
    route.fulfill({ json: LANDING_CATALOG_INDEX })
  );
  await page.route("**/data/topics/*.json", (route) => {
    const file = new URL(route.request().url()).pathname.split("/").pop() ?? "";
    const id = file.replace(/\.json$/, "");
    return route.fulfill({ json: LANDING_CATALOG_TOPICS[id] ?? LANDING_CATALOG_TOPICS.tech });
  });
  await page.route("**/data/images/**", (route) =>
    route.fulfill({ status: 200, contentType: "image/webp", body: IMAGE_BYTES })
  );
}

/** Wait for the eleven-topic landing card, with the four first-visit chapters lit. */
export async function waitForLandingBoardingCard(page: Page): Promise<void> {
  await waitForCatalogReady(page);
  for (const id of LANDING_DEFAULT_TOPIC_IDS) {
    await expect(page.getByTestId(`topic-pill-${id}`)).toHaveAttribute(
      "aria-pressed",
      "true"
    );
  }
}

/* -------------------------------------------------------------------------- */
/*  Issue — a production-shaped 11-chapter catalog, so pill stability is real. */
/* -------------------------------------------------------------------------- */

/**
 * The 11 `feeds.json` chapters. Each carries a real average length (~700 words)
 * so the pre-pack estimate can be compared with `planPack()` instead of the old
 * flat 1,500-word longread assumption.
 */
export const PILL_TOPICS = [
  { id: "world", name: "News" },
  { id: "entertainment", name: "Entertainment" },
  { id: "light", name: "Light & Fun" },
  { id: "life", name: "Stories" },
  { id: "health", name: "Health & Mind" },
  { id: "food", name: "Food & Travel" },
  { id: "longreads", name: "Longreads" },
  { id: "tech", name: "Tech" },
  { id: "science", name: "Science" },
  { id: "sports", name: "Sports" },
  { id: "business", name: "Business" },
] as const;

export const PILL_CATALOG_INDEX: TestIndex = {
  version: 2,
  generatedAt: GENERATED_AT,
  totalArticles: PILL_TOPICS.length * 20,
  totalImagesBytes: 0,
  topics: PILL_TOPICS.map((topic) => ({
    id: topic.id,
    name: topic.name,
    articleCount: 20,
    wordCount: 14_000,
    estimatedBytes: 160_000,
    file: `./data/topics/${topic.id}.json`,
  })),
};

/** Serve the index plus a minimal payload per chapter (the legacy preview tap). */
export async function mockPillCatalog(page: Page): Promise<void> {
  await page.route("**/data/index.json", (route) =>
    route.fulfill({ json: PILL_CATALOG_INDEX })
  );
  await page.route("**/data/topics/*.json", (route) => {
    const file = new URL(route.request().url()).pathname.split("/").pop() ?? "";
    const id = file.replace(/\.json$/, "");
    const name = PILL_TOPICS.find((topic) => topic.id === id)?.name ?? id;
    return route.fulfill({
      json: {
        generatedAt: GENERATED_AT,
        topic: { id, name },
        articles: [makeArticle(1, id), makeArticle(2, id)],
      },
    });
  });
}

/* -------------------------------------------------------------------------- */
/*  T19-p2 — a long, picture-carrying edition, so visual interludes are        */
/*  provable: 14 short stories (cover + 13 cards) and four packed photos.      */
/* -------------------------------------------------------------------------- */

export const INTERLUDE_GALLERY_ENTRIES: TestGalleryEntry[] = [
  {
    id: "interlude-coast",
    date: "2026-11-30",
    title: "A long coastline at low tide",
    caption: "Wide water, a single fishing boat.",
    artist: "Jane Doe",
    credit: "CC BY-SA 4.0",
    filePage: "https://commons.wikimedia.org/wiki/File:Interlude_coast.jpg",
    src: "./data/images/interlude-coast.webp",
    width: 640,
    height: 320,
    bytes: 1024,
  },
  {
    id: "interlude-lighthouse",
    date: "2026-11-30",
    title: "Lighthouse in the fog",
    caption: "A keeper's tower on a cold morning.",
    artist: "Sam Rivera",
    credit: "CC BY 4.0",
    filePage: "https://commons.wikimedia.org/wiki/File:Interlude_lighthouse.jpg",
    src: "./data/images/interlude-lighthouse.webp",
    width: 320,
    height: 440,
    bytes: 1024,
  },
  {
    id: "interlude-window",
    date: "2026-11-29",
    title: "Square window, square light",
    caption: "Noon in a quiet hallway.",
    artist: "Jane Doe",
    credit: "CC BY-SA 4.0",
    filePage: "https://commons.wikimedia.org/wiki/File:Interlude_window.jpg",
    src: "./data/images/interlude-window.webp",
    width: 420,
    height: 420,
    bytes: 1024,
  },
  {
    id: "interlude-runway",
    date: "2026-11-29",
    title: "Clouds over the runway",
    caption: "The last light before boarding.",
    artist: "Ana Vidal",
    credit: "CC BY-SA 3.0",
    filePage: "https://commons.wikimedia.org/wiki/File:Interlude_runway.jpg",
    src: "./data/images/interlude-runway.webp",
    width: 640,
    height: 220,
    bytes: 1024,
  },
];

/** Two chapters × seven 700-word stories: all 14 fit the 1-hour word budget. */
function interludeArticle(index: number, topicId: string): TestArticle {
  return {
    ...makeArticle(index, topicId),
    wordCount: 700,
    readMinutes: 2,
    estimatedBytes: 6_000,
  };
}

export const INTERLUDE_CATALOG_INDEX: TestIndex = {
  version: 2,
  generatedAt: GENERATED_AT,
  totalArticles: 14,
  totalImagesBytes: 14 * IMAGE_BYTES.byteLength,
  topics: [
    {
      id: "tech",
      name: "Tech & Engineering",
      articleCount: 7,
      estimatedBytes: 42_000,
      file: "./data/topics/tech.json",
    },
    {
      id: "science",
      name: "Science & Space",
      articleCount: 7,
      estimatedBytes: 42_000,
      file: "./data/topics/science.json",
    },
  ],
};

export const INTERLUDE_CATALOG_TOPICS: Record<string, TestTopicPayload> = {
  tech: {
    generatedAt: GENERATED_AT,
    topic: { id: "tech", name: "Tech & Engineering" },
    articles: Array.from({ length: 7 }, (_, i) => interludeArticle(i + 1, "tech")),
  },
  science: {
    generatedAt: GENERATED_AT,
    topic: { id: "science", name: "Science & Space" },
    articles: Array.from({ length: 7 }, (_, i) => interludeArticle(i + 1, "science")),
  },
};

/**
 * Serve the 14-story catalog plus the four-photo Wikimedia gallery.
 *
 * Registered after `mockCatalog()` on purpose: Playwright checks the most
 * recently added handler first, so this index (which advertises a gallery) is
 * the one the app reads.
 */
export async function mockInterludeCatalog(page: Page): Promise<void> {
  await mockCatalog(page);
  await page.route("**/data/index.json", (route) =>
    route.fulfill({
      json: {
        ...INTERLUDE_CATALOG_INDEX,
        gallery: { file: "./data/gallery.json", count: INTERLUDE_GALLERY_ENTRIES.length },
      },
    })
  );
  await page.route("**/data/topics/*.json", (route) => {
    const id = route.request().url().endsWith("/science.json") ? "science" : "tech";
    return route.fulfill({ json: INTERLUDE_CATALOG_TOPICS[id] });
  });
  await page.route("**/data/gallery.json", (route) =>
    route.fulfill({ json: galleryPayload(INTERLUDE_GALLERY_ENTRIES) })
  );
}

/** Wait for the 14-story boarding card (both chapters lit by default). */
export async function waitForInterludeBoardingCard(page: Page): Promise<void> {
  await waitForCatalogReady(page);
  await expect(page.getByTestId("topic-pill-tech")).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByTestId("topic-pill-science")).toHaveAttribute("aria-pressed", "true");
}

/* -------------------------------------------------------------------------- */
/*  T16b — one story with a real in-body picture, so tap-to-zoom is provable. */
/* -------------------------------------------------------------------------- */

/**
 * The shared three-story edition, except `tech-1` (the cover) carries three real
 * `<figure>` elements inside its text — `alt`-labelled diagrams with captions.
 *
 * A feed's own markup is what the reader receives after sanitising, so the
 * fixture copies that shape: `<figure><img alt><figcaption>` and a long enough
 * column that the picture is genuinely in the story rather than the hero.
 * T19b-d-b needs more than one picture so swipe/arrow navigation is provable.
 */
export async function mockReaderImageCatalog(page: Page): Promise<void> {
  const topics: Record<string, TestTopicPayload> = {
    ...CATALOG_TOPICS,
    tech: {
      ...CATALOG_TOPICS.tech,
      articles: CATALOG_TOPICS.tech.articles.map((article) =>
        article.id !== "tech-1"
          ? article
          : {
              ...article,
              html: [
                `<p>${"word ".repeat(220)}</p>`,
                "<figure>",
                '<img src="./data/images/reader-diagram.webp" alt="A labelled diagram of a jet engine" />',
                "<figcaption>Figure 1 — the bypass air never touches the core.</figcaption>",
                "</figure>",
                `<p>${"word ".repeat(220)}</p>`,
                "<figure>",
                '<img src="./data/images/reader-diagram-2.webp" alt="A cutaway of a turbofan combustor" />',
                "<figcaption>Figure 2 — fuel burns only inside the liner.</figcaption>",
                "</figure>",
                `<p>${"word ".repeat(220)}</p>`,
                "<figure>",
                '<img src="./data/images/reader-diagram-3.webp" alt="A close-up of a turbine blade" />',
                "<figcaption>Figure 3 — the blade tip runs hotter than its root.</figcaption>",
                "</figure>",
                `<p>${"word ".repeat(220)}</p>`,
                '<p><a href="https://example.com/report/tech/1">Read the full report</a></p>',
              ].join(""),
            }
      ),
    },
  };

  await page.route("**/data/index.json", (route) => route.fulfill({ json: CATALOG_INDEX }));
  await page.route("**/data/topics/*.json", (route) => {
    const id = route.request().url().endsWith("/science.json") ? "science" : "tech";
    return route.fulfill({ json: topics[id] });
  });
  await page.route("**/data/images/**", (route) =>
    route.fulfill({ status: 200, contentType: "image/webp", body: IMAGE_BYTES })
  );
  // Registered last, so the diagrams really decode at a landscape size and the
  // 1x/2x width comparison in the spec is meaningful.
  for (const name of ["reader-diagram", "reader-diagram-2", "reader-diagram-3"]) {
    await page.route(`**/data/images/${name}.webp`, (route) =>
      route.fulfill({ status: 200, contentType: "image/png", body: pngBytes(640, 360) })
    );
  }
}

/* -------------------------------------------------------------------------- */
/*  Issue #31 — more interlude slots than pictures: 30 short stories but the  */
/*  same four-photo gallery, so the pauses must stop once the pairs run out.  */
/* -------------------------------------------------------------------------- */

/** 340 words each, so all 30 stories still fit the 1-hour word budget. */
function longInterludeArticle(index: number, topicId: string): TestArticle {
  return {
    ...makeArticle(index, topicId),
    wordCount: 340,
    readMinutes: 2,
    estimatedBytes: 6_000,
  };
}

export const LONG_INTERLUDE_CATALOG_INDEX: TestIndex = {
  version: 2,
  generatedAt: GENERATED_AT,
  totalArticles: 30,
  totalImagesBytes: 30 * IMAGE_BYTES.byteLength,
  topics: [
    {
      id: "tech",
      name: "Tech & Engineering",
      articleCount: 15,
      estimatedBytes: 90_000,
      file: "./data/topics/tech.json",
    },
    {
      id: "science",
      name: "Science & Space",
      articleCount: 15,
      estimatedBytes: 90_000,
      file: "./data/topics/science.json",
    },
  ],
};

export const LONG_INTERLUDE_CATALOG_TOPICS: Record<string, TestTopicPayload> = {
  tech: {
    generatedAt: GENERATED_AT,
    topic: { id: "tech", name: "Tech & Engineering" },
    articles: Array.from({ length: 15 }, (_, i) => longInterludeArticle(i + 1, "tech")),
  },
  science: {
    generatedAt: GENERATED_AT,
    topic: { id: "science", name: "Science & Space" },
    articles: Array.from({ length: 15 }, (_, i) => longInterludeArticle(i + 1, "science")),
  },
};

/**
 * Serve a 30-story catalog with the same four pictures.
 *
 * 29 cards leave four possible interlude slots (after cards 6, 12, 18, 24) but
 * the gallery only holds two unique pairs — the old wrap-around showed the
 * first pair again in slots three and four.
 */
export async function mockLongInterludeCatalog(page: Page): Promise<void> {
  await mockCatalog(page);
  await page.route("**/data/index.json", (route) =>
    route.fulfill({
      json: {
        ...LONG_INTERLUDE_CATALOG_INDEX,
        gallery: { file: "./data/gallery.json", count: INTERLUDE_GALLERY_ENTRIES.length },
      },
    })
  );
  await page.route("**/data/topics/*.json", (route) => {
    const id = route.request().url().endsWith("/science.json") ? "science" : "tech";
    return route.fulfill({ json: LONG_INTERLUDE_CATALOG_TOPICS[id] });
  });
  await page.route("**/data/gallery.json", (route) =>
    route.fulfill({ json: galleryPayload(INTERLUDE_GALLERY_ENTRIES) })
  );
}

/** Wait for the 30-story boarding card (both chapters lit by default). */
export async function waitForLongInterludeBoardingCard(page: Page): Promise<void> {
  await waitForCatalogReady(page);
  await expect(page.getByTestId("topic-pill-tech")).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByTestId("topic-pill-science")).toHaveAttribute("aria-pressed", "true");
}

/* -------------------------------------------------------------------------- */
/*  T19b-b — stories "published" at known distances from now, for date labels. */
/* -------------------------------------------------------------------------- */

const MINUTE_MS = 60_000;

/**
 * The shared four-story edition with honest publication times (T21b packs the
 * whole fixture):
 *
 *  - `tech-1` (the cover) — 30 minutes old → `30m ago`
 *  - `science-1`          — 3 hours old    → `3h ago`
 *  - `science-2`          — 5 days old     → `5d ago`
 *  - `tech-2`             — 9 days old     → a short calendar date (`24 NOV`)
 *
 * Times are measured back from the moment the page asks for the catalog, so the
 * labels are deterministic without freezing the browser clock. `undated: true`
 * blanks `tech-2`'s date to prove a card with no usable timestamp prints no
 * guess at all.
 */
export async function mockFreshnessCatalog(
  page: Page,
  options: { undated?: boolean } = {}
): Promise<void> {
  const now = Date.now();
  const publishedAgo: Record<string, string> = {
    "tech-1": new Date(now - 30 * MINUTE_MS).toISOString(),
    "science-1": new Date(now - 3 * 60 * MINUTE_MS).toISOString(),
    "science-2": new Date(now - 5 * 24 * 60 * MINUTE_MS).toISOString(),
    "tech-2": options.undated ? "" : new Date(now - 9 * 24 * 60 * MINUTE_MS).toISOString(),
  };

  const topics = Object.fromEntries(
    Object.entries(CATALOG_TOPICS).map(([id, payload]) => [
      id,
      {
        ...payload,
        articles: payload.articles.map((article) => ({
          ...article,
          publishedAt: publishedAgo[article.id] ?? article.publishedAt,
        })),
      },
    ])
  ) as Record<string, TestTopicPayload>;

  await page.route("**/data/index.json", (route) => route.fulfill({ json: CATALOG_INDEX }));
  await page.route("**/data/topics/*.json", (route) => {
    const id = route.request().url().endsWith("/science.json") ? "science" : "tech";
    return route.fulfill({ json: topics[id] });
  });
  await page.route("**/data/images/**", (route) =>
    route.fulfill({ status: 200, contentType: "image/webp", body: IMAGE_BYTES })
  );
}
