import fs from "node:fs/promises";
import path from "node:path";
import { expect, test } from "@playwright/test";
import {
  CUSTOM_FEEDS_STORAGE_KEY,
  MAX_CUSTOM_FEEDS,
  OPML_FOLDER_SEPARATOR,
  addCustomFeed,
  clearCustomFeeds,
  exportOpml,
  normalizeFeedUrl,
  normalizeRssProxyUrl,
  parseOpml,
  readCustomFeeds,
  removeCustomFeed,
  resolveRssProxyUrl,
  setCustomFeedEnabled,
  subscribeCustomFeeds,
  updateCustomFeed,
  useCustomFeeds,
  type CustomFeedStorage,
} from "../src/lib/customFeeds";

/**
 * v2.3a — custom feed registry, RSS proxy policy and OPML 2.0 codec (pure Node,
 * zero browser fixture).
 *
 * Zero UI changes ship with this slice: these cases pin the HTTPS-only proxy
 * policy (inert when unset), the 25-feed capped `preflight:customFeeds` CRUD
 * store with URL dedupe and silent fallback, and the pure OPML parser/exporter
 * including folder nesting, entities and malformed-XML safety.
 */

class MemoryStorage implements CustomFeedStorage {
  private readonly data = new Map<string, string>();

  getItem(key: string): string | null {
    return this.data.has(key) ? this.data.get(key)! : null;
  }

  setItem(key: string, value: string): void {
    this.data.set(key, String(value));
  }

  removeItem(key: string): void {
    this.data.delete(key);
  }
}

const ORIGINAL_LOCAL_STORAGE = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
const ORIGINAL_PROXY_SEAM = Object.getOwnPropertyDescriptor(
  globalThis,
  "__PREFLIGHT_RSS_PROXY_URL__",
);

function installStorage(storage: unknown): void {
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    writable: true,
    value: storage,
  });
}

function removeStorage(): void {
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    writable: true,
    value: undefined,
  });
}

function setProxySeam(value: unknown): void {
  Object.defineProperty(globalThis, "__PREFLIGHT_RSS_PROXY_URL__", {
    configurable: true,
    writable: true,
    value,
  });
}

test.beforeEach(() => {
  installStorage(new MemoryStorage());
  setProxySeam(undefined);
});

test.afterEach(() => {
  if (ORIGINAL_LOCAL_STORAGE) {
    Object.defineProperty(globalThis, "localStorage", ORIGINAL_LOCAL_STORAGE);
  } else {
    removeStorage();
  }

  if (ORIGINAL_PROXY_SEAM) {
    Object.defineProperty(globalThis, "__PREFLIGHT_RSS_PROXY_URL__", ORIGINAL_PROXY_SEAM);
  } else {
    delete (globalThis as Record<string, unknown>).__PREFLIGHT_RSS_PROXY_URL__;
  }
});

test.describe("RSS proxy env policy", () => {
  test("accepts only HTTPS proxy URLs", () => {
    expect(normalizeRssProxyUrl("https://proxy.example.com/rss?url=")).toBe(
      "https://proxy.example.com/rss?url=",
    );
    expect(normalizeRssProxyUrl("  https://proxy.example.com/rss  ")).toBe(
      "https://proxy.example.com/rss",
    );

    for (const raw of [
      "http://proxy.example.com/rss",
      "javascript:alert(1)",
      "data:text/plain,proxy",
      "ftp://proxy.example.com/rss",
      "proxy.example.com/rss",
      "",
      "   ",
      null,
      undefined,
      42,
    ]) {
      expect(normalizeRssProxyUrl(raw), `${String(raw)} must be rejected`).toBeNull();
    }
  });

  test("resolveRssProxyUrl is inert when unset and reads the runtime seam", () => {
    expect(resolveRssProxyUrl()).toBeNull();

    setProxySeam("https://proxy.example.com/rss");
    expect(resolveRssProxyUrl()).toBe("https://proxy.example.com/rss");

    setProxySeam("http://proxy.example.com/rss");
    expect(resolveRssProxyUrl()).toBeNull();

    setProxySeam("");
    expect(resolveRssProxyUrl()).toBeNull();
  });

  test("vite-env.d.ts mirrors the support URL env and window seam", async () => {
    const source = await fs.readFile(
      path.join(process.cwd(), "src", "vite-env.d.ts"),
      "utf8",
    );

    expect(source).toMatch(/readonly VITE_RSS_PROXY_URL\?: string;/);
    expect(source).toMatch(/__PREFLIGHT_RSS_PROXY_URL__\?: string;/);
    expect(source).toMatch(/readonly VITE_SUPPORT_URL\?: string;/);
    expect(source).toMatch(/__PREFLIGHT_SUPPORT_URL__\?: string;/);
  });
});

test.describe("custom feed registry CRUD", () => {
  test("round-trips feeds under preflight:customFeeds with normalized URLs", () => {
    const storage = new MemoryStorage();
    installStorage(storage);

    expect(CUSTOM_FEEDS_STORAGE_KEY).toBe("preflight:customFeeds");
    expect(CUSTOM_FEEDS_STORAGE_KEY.startsWith("preflight:")).toBe(true);
    expect(readCustomFeeds()).toEqual([]);

    const added = addCustomFeed({
      title: "  My   Feed ",
      url: "  HTTPS://Example.COM/Feed#section  ",
      folder: "  Tech   News ",
      addedAt: 1_700_000_000_000,
    });

    expect(added).not.toBeNull();
    expect(added!.id).toMatch(/\S+/);
    expect(added!.title).toBe("My Feed");
    expect(added!.url).toBe("https://example.com/Feed");
    expect(added!.folder).toBe("Tech News");
    expect(added!.addedAt).toBe(1_700_000_000_000);
    expect(added!.enabled).toBe(true);

    expect(readCustomFeeds()).toEqual([added]);

    const second = addCustomFeed({
      title: "",
      url: "http://news.example.org/rss",
      addedAt: 100,
      enabled: false,
    });
    expect(second).not.toBeNull();
    expect(second!.title).toBe("news.example.org");
    expect(second!.folder).toBeUndefined();
    expect(second!.enabled).toBe(false);

    expect(JSON.parse(storage.getItem(CUSTOM_FEEDS_STORAGE_KEY)!)).toHaveLength(2);
  });

  test("rejects non-http(s) URLs, duplicates and enforces the 25-feed cap", () => {
    const storage = new MemoryStorage();
    installStorage(storage);

    for (const url of [
      "javascript:alert(1)",
      "data:text/xml,<opml />",
      "ftp://example.com/feed",
      "not a url",
      "",
    ]) {
      expect(addCustomFeed({ title: "Bad", url }), `${url} must be rejected`).toBeNull();
    }
    expect(storage.getItem(CUSTOM_FEEDS_STORAGE_KEY)).toBeNull();

    const first = addCustomFeed({ title: "One", url: "https://example.com/feed" });
    expect(first).not.toBeNull();

    // Same canonical URL (fragment stripped, host lowercased) is a duplicate.
    expect(
      addCustomFeed({ title: "Dup", url: "https://EXAMPLE.com/feed#top" }),
    ).toBeNull();

    for (let index = 2; index <= MAX_CUSTOM_FEEDS; index += 1) {
      expect(
        addCustomFeed({ title: `Feed ${index}`, url: `https://example.com/feed-${index}` }),
      ).not.toBeNull();
    }

    expect(readCustomFeeds()).toHaveLength(MAX_CUSTOM_FEEDS);
    expect(MAX_CUSTOM_FEEDS).toBe(25);
    expect(
      addCustomFeed({ title: "Over cap", url: "https://example.com/feed-over" }),
    ).toBeNull();
    expect(readCustomFeeds()).toHaveLength(MAX_CUSTOM_FEEDS);
  });

  test("updates, toggles and removes feeds with validation", () => {
    addCustomFeed({ title: "Alpha", url: "https://alpha.example/feed", addedAt: 10 });
    const beta = addCustomFeed({
      title: "Beta",
      url: "https://beta.example/feed",
      folder: "Science",
      addedAt: 20,
    })!;

    expect(normalizeFeedUrl("https://beta.example/feed")).toBe("https://beta.example/feed");

    const updated = updateCustomFeed(beta.id, {
      title: "  Beta   New ",
      url: "https://beta.example/new-feed",
      folder: null,
      enabled: false,
    });
    expect(updated).toMatchObject({
      id: beta.id,
      title: "Beta New",
      url: "https://beta.example/new-feed",
      addedAt: 20,
      enabled: false,
    });
    expect(updated!.folder).toBeUndefined();

    expect(updateCustomFeed(beta.id, { url: "javascript:alert(1)" })).toBeNull();
    expect(updateCustomFeed(beta.id, { url: "https://alpha.example/feed" })).toBeNull();
    expect(updateCustomFeed(beta.id, { title: "   " })).toBeNull();
    expect(updateCustomFeed("missing", { title: "Nope" })).toBeNull();

    expect(setCustomFeedEnabled(beta.id, true)).toBe(true);
    expect(setCustomFeedEnabled(beta.id, true)).toBe(false);
    expect(readCustomFeeds().find((feed) => feed.id === beta.id)!.enabled).toBe(true);

    expect(removeCustomFeed("missing")).toBe(false);
    expect(removeCustomFeed(beta.id)).toBe(true);
    expect(readCustomFeeds().map((feed) => feed.title)).toEqual(["Alpha"]);

    expect(clearCustomFeeds()).toBe(true);
    expect(readCustomFeeds()).toEqual([]);
    expect(clearCustomFeeds()).toBe(false);
  });

  test("subscriptions announce real writes only and cleanup unsubscribes", () => {
    const calls: number[] = [];
    const unsubscribe = subscribeCustomFeeds(() => calls.push(1));
    expect(typeof useCustomFeeds).toBe("function");

    const added = addCustomFeed({ title: "Alpha", url: "https://alpha.example/feed" })!;
    expect(calls.length).toBeGreaterThanOrEqual(1);

    const afterAdd = calls.length;
    expect(addCustomFeed({ title: "Dup", url: "https://alpha.example/feed" })).toBeNull();
    expect(addCustomFeed({ title: "Bad", url: "javascript:alert(1)" })).toBeNull();
    expect(calls.length).toBe(afterAdd);

    expect(setCustomFeedEnabled(added.id, false)).toBe(true);
    const afterToggle = calls.length;
    expect(setCustomFeedEnabled(added.id, false)).toBe(false);
    expect(calls.length).toBe(afterToggle);

    unsubscribe();
    const beforeRemove = calls.length;
    expect(removeCustomFeed(added.id)).toBe(true);
    expect(calls.length).toBe(beforeRemove);
  });

  test("corrupt or blocked storage degrades silently", () => {
    const storage = new MemoryStorage();
    installStorage(storage);

    for (const raw of [
      "not json",
      "{}",
      "null",
      JSON.stringify([
        { id: "", title: "No id", url: "https://a.example/feed" },
        { id: "x", title: "Bad URL", url: "javascript:alert(1)" },
        { id: "ok", title: "Good", url: "https://good.example/feed", addedAt: 5, enabled: true },
        { id: "dup", title: "Dup URL", url: "https://good.example/feed" },
      ]),
    ]) {
      storage.setItem(CUSTOM_FEEDS_STORAGE_KEY, raw);
      const feeds = readCustomFeeds();
      expect(Array.isArray(feeds)).toBe(true);
      if (raw.includes("Good")) {
        expect(feeds).toHaveLength(1);
        expect(feeds[0]).toMatchObject({
          id: "ok",
          title: "Good",
          url: "https://good.example/feed",
          addedAt: 5,
          enabled: true,
        });
      }
    }

    // Corrupt array is capped on read too.
    const many = Array.from({ length: 40 }, (_, index) => ({
      id: `id-${index}`,
      title: `Feed ${index}`,
      url: `https://cap.example/feed-${index}`,
      addedAt: index,
      enabled: true,
    }));
    storage.setItem(CUSTOM_FEEDS_STORAGE_KEY, JSON.stringify(many));
    expect(readCustomFeeds()).toHaveLength(MAX_CUSTOM_FEEDS);

    // Blocked reads/writes become safe no-ops.
    installStorage({
      getItem() {
        throw new Error("blocked");
      },
      setItem() {
        throw new Error("blocked");
      },
    });
    expect(readCustomFeeds()).toEqual([]);
    expect(addCustomFeed({ title: "Alpha", url: "https://alpha.example/feed" })).toBeNull();

    removeStorage();
    expect(readCustomFeeds()).toEqual([]);
    expect(addCustomFeed({ title: "Alpha", url: "https://alpha.example/feed" })).toBeNull();
  });
});

test.describe("OPML 2.0 parser & exporter", () => {
  test("parses nested folders, attributes, entities and skips invalid URLs", () => {
    const xml = `<?xml version="1.0" encoding="UTF-8"?>
      <opml version="2.0">
        <head><title>My feeds</title></head>
        <body>
          <outline text="Top &amp; Root">
            <outline type="rss" text="Alpha &amp; Co" xmlUrl="https://alpha.example/feed?a=1&amp;b=2" />
          </outline>
          <outline text="Tech">
            <outline title='Sub &quot;Deeper&quot;'>
              <outline type="rss" text="Nested Feed" xmlUrl="http://nested.example/rss#top"></outline>
            </outline>
            <outline type="rss" text="Bad" xmlUrl="javascript:alert(1)" />
          </outline>
          <outline type="rss" text="&#x41;tom" xmlUrl="https://atom.example/feed" />
          <outline type="rss" xmlUrl="https://untitled.example/feed" />
        </body>
      </opml>`;

    expect(parseOpml(xml)).toEqual([
      {
        title: "Alpha & Co",
        url: "https://alpha.example/feed?a=1&b=2",
        folder: "Top & Root",
      },
      {
        title: "Nested Feed",
        url: "http://nested.example/rss",
        folder: `Tech${OPML_FOLDER_SEPARATOR}Sub "Deeper"`,
      },
      { title: "Atom", url: "https://atom.example/feed" },
      { title: "untitled.example", url: "https://untitled.example/feed" },
    ]);
  });

  test("malformed or truncated XML never throws", () => {
    expect(parseOpml("")).toEqual([]);
    expect(parseOpml("   ")).toEqual([]);
    expect(parseOpml("not xml at all")).toEqual([]);
    expect(parseOpml("<opml><body><outline text=\"Broken\"")).toEqual([]);
    expect(parseOpml("<<<<>>>>")).toEqual([]);
    expect(parseOpml("<outline xmlUrl=\"https://unclosed.example/feed\">")).toEqual([
      { title: "unclosed.example", url: "https://unclosed.example/feed" },
    ]);
    expect(parseOpml("<outline xmlUrl=\"https://broken.example/feed")).toEqual([]);
    expect(parseOpml(null as unknown as string)).toEqual([]);
    expect(parseOpml(undefined as unknown as string)).toEqual([]);

    // A valid outline before a truncated tail is still safe and usable.
    const partial = parseOpml(
      '<opml><body><outline type="rss" text="Okay" xmlUrl="https://okay.example/feed" /><outline text="Broken',
    );
    expect(partial).toEqual([{ title: "Okay", url: "https://okay.example/feed" }]);
  });

  test("exports OPML 2.0 with escaping and folder grouping, then round-trips", () => {
    const feeds = [
      {
        title: 'Alpha & "Beta" <1>',
        url: "https://alpha.example/feed?a=1&b=2",
      },
      {
        title: "Nested",
        url: "https://nested.example/rss",
        folder: `Tech${OPML_FOLDER_SEPARATOR}Deeper`,
      },
      {
        title: "Sibling",
        url: "https://sibling.example/rss",
        folder: "Tech",
      },
      { title: "Invalid", url: "javascript:alert(1)" },
    ];

    const output = exportOpml(feeds);

    expect(output).toContain('<?xml version="1.0" encoding="UTF-8"?>');
    expect(output).toContain('<opml version="2.0">');
    expect(output).toContain("<head>");
    expect(output).toContain("</opml>");
    expect(output).toContain("Alpha &amp; &quot;Beta&quot; &lt;1&gt;");
    expect(output).toContain('xmlUrl="https://alpha.example/feed?a=1&amp;b=2"');
    expect(output).not.toContain("javascript:");

    const reparsed = parseOpml(output);
    expect(reparsed).toEqual([
      { title: 'Alpha & "Beta" <1>', url: "https://alpha.example/feed?a=1&b=2" },
      { title: "Sibling", url: "https://sibling.example/rss", folder: "Tech" },
      {
        title: "Nested",
        url: "https://nested.example/rss",
        folder: `Tech${OPML_FOLDER_SEPARATOR}Deeper`,
      },
    ]);

    // Empty export stays valid OPML.
    const empty = exportOpml([]);
    expect(empty).toContain('<opml version="2.0">');
    expect(parseOpml(empty)).toEqual([]);
  });
});
