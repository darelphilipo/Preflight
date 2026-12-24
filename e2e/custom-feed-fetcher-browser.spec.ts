import path from "node:path";
import { build } from "esbuild";
import { expect, test, type Page } from "@playwright/test";

/**
 * v2.3b — custom-feed fetcher in a real browser (both viewports).
 *
 * `e2e/custom-feed-fetcher.spec.ts` proves the pure rules in Node with JSDOM.
 * This spec bundles the same module for Chromium and exercises native
 * `DOMParser`, `DOMPurify`, `fetch`, timers and `AbortController` behind a
 * Playwright-routed proxy — on both `mobile` (390x844) and `desktop` (1280x800).
 * The app itself is unchanged: no UI uses the fetcher yet.
 */

test.use({ serviceWorkers: "block" });

const HARNESS_PATH = "./__custom-feed-fetcher-harness__";
const PROXY_URL = "https://proxy.example/rss";
const RSS_URL = "https://blog.example/feed.xml";
const ATOM_URL = "https://atom.example/atom.xml";

interface FetchedArticle {
  id: string;
  topicId: string;
  sourceId?: string;
  sourceName?: string;
  title: string;
  byline?: string;
  publishedAt: string;
  url: string;
  excerpt: string;
  html: string;
  heroImage: string | null;
  imageUrls: string[];
  wordCount: number;
  readMinutes: number;
  estimatedBytes: number;
}

interface FeedResult {
  ok: boolean;
  articles: FetchedArticle[];
  error?: { code: string; message: string };
}

interface MergedFeedResult {
  topic: { id: string; name: string };
  articles: FetchedArticle[];
  results: FeedResult[];
}

interface FetcherGlobal {
  fetchCustomFeed: (feed: unknown, options?: Record<string, unknown>) => Promise<FetchedArticle[]>;
  fetchCustomFeeds: (
    feeds: unknown[],
    options?: Record<string, unknown>
  ) => Promise<MergedFeedResult>;
}

declare global {
  interface Window {
    __preflightCustomFeedFetcher: FetcherGlobal;
    __feedXss?: unknown;
  }
}

const RSS_XML = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:content="http://purl.org/rss/1.0/modules/content/" xmlns:dc="http://purl.org/dc/elements/1.1/">
  <channel>
    <title>Browser Blog</title>
    <link>https://blog.example/</link>
    <item>
      <title>RSS Browser Story</title>
      <link>https://blog.example/browser-story</link>
      <guid>browser-story-1</guid>
      <pubDate>Mon, 23 Dec 2026 10:00:00 GMT</pubDate>
      <dc:creator>Ada Browser</dc:creator>
      <description><![CDATA[<p>Summary <strong>here</strong>.</p>]]></description>
      <content:encoded><![CDATA[
        <p>Hello <em>world</em>.</p>
        <script>window.__feedXss = "script";</script>
        <img src="https://tracker.example/pixel.png" onerror="window.__feedXss = 'img'">
        <a href="javascript:window.__feedXss = 'link'" onclick="window.__feedXss = 'click'">Unsafe</a>
        <p style="background:url(https://tracker.example/style.png)">Styled stays.</p>
      ]]></content:encoded>
    </item>
  </channel>
</rss>`;

const ATOM_XML = `<?xml version="1.0" encoding="UTF-8"?>
<feed xmlns="http://www.w3.org/2005/Atom">
  <title>Browser Atom</title>
  <entry>
    <title>Atom Browser Story</title>
    <id>urn:browser:atom:2</id>
    <link rel="alternate" href="https://atom.example/browser-story" />
    <published>2026-12-24T09:30:00Z</published>
    <author><name>Grace Browser</name></author>
    <summary>Atom summary.</summary>
    <content type="html">&lt;p&gt;Atom &lt;strong&gt;body&lt;/strong&gt;.&lt;/p&gt;</content>
  </entry>
</feed>`;

let bundle = "";

test.beforeAll(async () => {
  const result = await build({
    entryPoints: [path.resolve(process.cwd(), "src/lib/customFeedFetcher.ts")],
    bundle: true,
    format: "iife",
    globalName: "__preflightCustomFeedFetcher",
    platform: "browser",
    target: "es2020",
    write: false,
    logLevel: "silent",
  });
  bundle = result.outputFiles[0]?.text ?? "";
  expect(bundle.length).toBeGreaterThan(0);
});

async function openHarness(page: Page): Promise<void> {
  await page.route("**/__custom-feed-fetcher-harness__", (route) =>
    route.fulfill({
      status: 200,
      contentType: "text/html; charset=utf-8",
      body: '<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1"><title>Feed fetcher harness</title></head><body></body></html>',
    })
  );
  await page.goto(HARNESS_PATH, { waitUntil: "domcontentloaded" });
  await page.addScriptTag({ content: bundle });

  const ready = await page.evaluate(
    () =>
      typeof window.__preflightCustomFeedFetcher?.fetchCustomFeed === "function" &&
      typeof window.__preflightCustomFeedFetcher?.fetchCustomFeeds === "function"
  );
  expect(ready).toBe(true);
}

test("fetches RSS + Atom in Chromium, sanitizes HTML and merges under my-feeds", async ({
  page,
}, testInfo) => {
  await openHarness(page);

  const expectedWidth = testInfo.project.name === "mobile" ? 390 : 1280;
  expect(await page.evaluate(() => window.innerWidth)).toBe(expectedWidth);

  const seen: string[] = [];
  await page.route(/^https:\/\/proxy\.example\//, async (route) => {
    const url = route.request().url();
    seen.push(url);
    const target = new URL(url).searchParams.get("url");
    const isRss = target === RSS_URL;
    const isAtom = target === ATOM_URL;
    if (!isRss && !isAtom) {
      await route.fulfill({
        status: 404,
        headers: { "access-control-allow-origin": "*" },
        body: "missing",
      });
      return;
    }
    await route.fulfill({
      status: 200,
      headers: {
        "access-control-allow-origin": "*",
        "content-type": isRss ? "application/rss+xml" : "application/atom+xml",
      },
      body: isRss ? RSS_XML : ATOM_XML,
    });
  });

  const outcome = await page.evaluate(
    async ({ rssUrl, atomUrl, proxyUrl }) => {
      const result = await window.__preflightCustomFeedFetcher.fetchCustomFeeds(
        [
          { id: "browser-blog", title: "Browser Blog", url: rssUrl },
          { title: "Browser Atom", url: atomUrl },
        ],
        { proxyUrl, now: Date.parse("2026-12-25T00:00:00Z") }
      );
      return { result, xss: window.__feedXss ?? null };
    },
    { rssUrl: RSS_URL, atomUrl: ATOM_URL, proxyUrl: PROXY_URL }
  );

  expect(seen).toHaveLength(2);
  expect(seen).toEqual(
    expect.arrayContaining([
      `${PROXY_URL}/?url=${encodeURIComponent(RSS_URL)}`,
      `${PROXY_URL}/?url=${encodeURIComponent(ATOM_URL)}`,
    ])
  );

  expect(outcome.result.topic).toEqual({ id: "my-feeds", name: "My Feeds" });
  expect(outcome.result.results.map((entry) => entry.ok)).toEqual([true, true]);
  expect(outcome.result.articles).toHaveLength(2);
  expect(outcome.xss).toBeNull();

  const rssArticle = outcome.result.articles.find(
    (article) => article.title === "RSS Browser Story"
  );
  expect(rssArticle).toBeTruthy();
  expect(rssArticle).toMatchObject({
    topicId: "my-feeds",
    sourceId: "browser-blog",
    sourceName: "Browser Blog",
    byline: "Ada Browser",
    publishedAt: "2026-12-23T10:00:00.000Z",
    url: "https://blog.example/browser-story",
    excerpt: "Summary here.",
    heroImage: null,
    imageUrls: [],
  });
  expect(rssArticle?.readMinutes).toBeGreaterThanOrEqual(1);
  expect(rssArticle?.html).toContain("<p>Hello <em>world</em>.</p>");
  expect(rssArticle?.html).toContain("Styled stays.");
  for (const forbidden of [
    "<script",
    "window.__feedXss",
    "<img",
    "tracker.example",
    "onerror",
    "javascript:",
    "onclick",
    "<style",
    "style=",
  ]) {
    expect(rssArticle?.html, `sanitized body must not contain ${forbidden}`).not.toContain(
      forbidden
    );
  }

  const atomArticle = outcome.result.articles.find(
    (article) => article.title === "Atom Browser Story"
  );
  expect(atomArticle).toBeTruthy();
  expect(atomArticle).toMatchObject({
    topicId: "my-feeds",
    sourceId: "browser-atom",
    sourceName: "Browser Atom",
    byline: "Grace Browser",
    publishedAt: "2026-12-24T09:30:00.000Z",
    url: "https://atom.example/browser-story",
    excerpt: "Atom summary.",
    heroImage: null,
    imageUrls: [],
  });
  expect(atomArticle?.html).toContain("<p>Atom <strong>body</strong>.</p>");
});

test("stays inert when unconfigured and honors timeout + AbortSignal in Chromium", async ({
  page,
}) => {
  await openHarness(page);

  let proxyRequests = 0;
  await page.route(/^https:\/\/proxy\.example\//, async (route) => {
    proxyRequests += 1;
    await route.fulfill({
      status: 500,
      headers: { "access-control-allow-origin": "*" },
      body: "should not be requested",
    });
  });

  const behavior = await page.evaluate(async () => {
    const api = window.__preflightCustomFeedFetcher;
    const codeOf = async (promise: Promise<unknown>): Promise<string> => {
      try {
        await promise;
        return "resolved";
      } catch (error) {
        return (error as { code?: string }).code ?? "unknown";
      }
    };

    const unconfigured = await codeOf(api.fetchCustomFeed("https://blog.example/feed.xml"));

    const originalFetch = window.fetch;
    window.fetch = (_input, init) =>
      new Promise<Response>((_resolve, reject) => {
        const signal = init?.signal;
        if (signal?.aborted) {
          reject(new DOMException("Aborted", "AbortError"));
          return;
        }
        signal?.addEventListener(
          "abort",
          () => reject(new DOMException("Aborted", "AbortError")),
          { once: true }
        );
      });

    const timeout = await codeOf(
      api.fetchCustomFeed("https://slow.example/feed.xml", {
        proxyUrl: "https://proxy.example/rss",
        timeoutMs: 25,
      })
    );

    const preAborted = new AbortController();
    preAborted.abort();
    const preAbort = await codeOf(
      api.fetchCustomFeed("https://slow.example/feed.xml", {
        proxyUrl: "https://proxy.example/rss",
        signal: preAborted.signal,
      })
    );

    const mid = new AbortController();
    const pending = api.fetchCustomFeed("https://slow.example/feed.xml", {
      proxyUrl: "https://proxy.example/rss",
      signal: mid.signal,
      timeoutMs: 5_000,
    });
    setTimeout(() => mid.abort(), 10);
    const midAbort = await codeOf(pending);

    window.fetch = originalFetch;
    return { unconfigured, timeout, preAbort, midAbort };
  });

  expect(behavior).toEqual({
    unconfigured: "unconfigured",
    timeout: "timeout",
    preAbort: "aborted",
    midAbort: "aborted",
  });
  expect(proxyRequests).toBe(0);
});
