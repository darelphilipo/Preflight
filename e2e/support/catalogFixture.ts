import { expect, type Page } from "@playwright/test";

/**
 * Deterministic catalog fixture shared by the packing specs.
 *
 * `public/data/` is generated at deploy time and is gitignored, so every spec
 * that exercises the boarding card mocks the same tiny catalog itself. Keeping
 * one fixture here means a change to the payload shape (or the "4 stories"
 * summary wording) is fixed once instead of per spec.
 *
 * Two topics × two stories keeps a 1-hour pack (≈11k words) partially filled at
 * three stories, which is enough to prove word-budget selection.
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
  sourceName: string;
  title: string;
  publishedAt: string;
  url: string;
  excerpt: string;
  html: string;
  imageUrls: string[];
  wordCount: number;
  readMinutes: number;
  estimatedBytes: number;
};

export type TestTopic = {
  id: string;
  name: string;
  articleCount: number;
  estimatedBytes: number;
  file: string;
};

export type TestIndex = {
  version: number;
  generatedAt: string;
  totalArticles: number;
  totalImagesBytes: number;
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

/** Wait for the card to have read the catalog and lit every topic pill. */
export async function waitForBoardingCard(page: Page): Promise<void> {
  await expect(page.getByTestId("catalog-summary")).toContainText("4 stories");
  await expect(page.getByTestId("topic-pill-tech")).toHaveAttribute("aria-pressed", "true");
}

/**
 * Pack the mocked 1-hour edition and step into Mode 2.
 *
 * The fixture packs three stories (tech-1, science-1, tech-2) in that order, so
 * `tech story 1` is always the cover and the list always has two cards.
 */
export async function packAndOpenMagazine(page: Page): Promise<void> {
  await page.getByRole("button", { name: "Pack for flight" }).click();
  await expect(page.getByTestId("flight-ready")).toContainText("Flight ready", {
    timeout: 20_000,
  });

  await page.getByTestId("open-edition").click();
  await expect(page.getByTestId("cover-story")).toBeVisible();
}

/* -------------------------------------------------------------------------- */
/*  T8 — a six-topic catalog, so every flight-vibe preset can be exercised.    */
/* -------------------------------------------------------------------------- */

/** The catalog slugs the three boarding-card presets draw from. */
export const VIBE_TOPICS = [
  { id: "longreads", name: "Deep Longreads" },
  { id: "science", name: "Science & Planet" },
  { id: "breaks", name: "Travel & Light Breaks" },
  { id: "culture", name: "Culture, Art & History" },
  { id: "world", name: "World News" },
  { id: "tech", name: "Tech & AI" },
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

/** Wait for the six-topic boarding card and all three mood presets. */
export async function waitForVibeBoardingCard(page: Page): Promise<void> {
  await expect(page.getByTestId("catalog-summary")).toContainText("12 stories");
  await expect(page.getByTestId("vibe-deep-focus")).toBeVisible();
  await expect(page.getByTestId("vibe-light-visual")).toBeVisible();
  await expect(page.getByTestId("vibe-world-briefing")).toBeVisible();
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
/*  T8b-a — a mixed-length catalog, so the story-length filter is provable.   */
/* -------------------------------------------------------------------------- */

/**
 * Two topics × three stories where only the word budget stays identical, so a
 * 1-hour pack still takes **all six** stories (6 × 1,800 = 10,800 words < the
 * 11,000-word flight budget). Reading minutes deliberately straddle both
 * buckets: tech is all Deep (12 / 14 / 11) and science is all Quick (4 / 3 / 5).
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
  await expect(page.getByTestId("catalog-summary")).toContainText("6 stories");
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
/*  T9c — a curiosity-only catalog, so the Wikipedia chapter is provable.      */
/* -------------------------------------------------------------------------- */

/**
 * One topic, three stories — the same payload shape the feed builder writes for
 * `public/data/topics/curiosity.json`, so packing it exercises the real code
 * path (boarding card → packer → cover → reader) with no special casing.
 */
export const CURIOSITY_TOPIC = { id: "curiosity", name: "Curiosity Reads" } as const;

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
      file: "./data/topics/curiosity.json",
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

/** Wait for the single-topic boarding card with the Wikipedia chapter lit. */
export async function waitForCuriosityBoardingCard(page: Page): Promise<void> {
  await expect(page.getByTestId("catalog-summary")).toContainText("3 stories");
  await expect(page.getByTestId("topic-pill-curiosity")).toHaveAttribute(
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
  await expect(page.getByTestId("catalog-summary")).toContainText("4 stories");
  await expect(page.getByTestId("topic-pill-visuals")).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByTestId("topic-pill-breaks")).toHaveAttribute("aria-pressed", "true");
}
