import { JSDOM } from "jsdom";
import { expect, test } from "@playwright/test";
import {
  DEFAULT_FEED_TIMEOUT_MS,
  MAX_FEED_RESPONSE_BYTES,
  MY_FEEDS_TOPIC,
  MY_FEEDS_TOPIC_ID,
  MY_FEEDS_TOPIC_NAME,
  buildRssProxyRequestUrl,
  fetchCustomFeed,
  fetchCustomFeeds,
  parseFeedXml,
} from "../src/lib/customFeedFetcher";
import { DEFAULT_WPM } from "../src/lib/readingSpeed";
import worker from "../cloudflare/rss-proxy-worker.js";

/**
 * v2.3b — client-side RSS/Atom proxy fetcher, sanitizer and feed proxy Worker
 * (pure Node, zero browser fixture).
 *
 * Native `DOMParser` and `DOMPurify` are exercised with a JSDOM window, the
 * proxy is mocked through `fetchImpl`, and the Worker's `fetch` handler
 * is driven directly in Node. Nothing touches the real network.
 */

const PROXY = "https://proxy.example/rss";

const GLOBAL_KEYS = ["window", "document", "DOMParser", "XMLSerializer"] as const;
const ORIGINAL_GLOBALS = new Map<string, PropertyDescriptor | undefined>();
const ORIGINAL_FETCH = globalThis.fetch;
const ORIGINAL_PROXY_SEAM = Object.getOwnPropertyDescriptor(
  globalThis,
  "__PREFLIGHT_RSS_PROXY_URL__"
);

function setGlobal(key: string, value: unknown): void {
  Object.defineProperty(globalThis, key, {
    configurable: true,
    writable: true,
    value,
  });
}

function setProxySeam(value: unknown): void {
  setGlobal("__PREFLIGHT_RSS_PROXY_URL__", value);
}

let dom: JSDOM;

test.beforeEach(() => {
  dom = new JSDOM("<!doctype html><html><body></body></html>", {
    url: "https://reader.example/",
  });

  for (const key of GLOBAL_KEYS) {
    if (!ORIGINAL_GLOBALS.has(key)) {
      ORIGINAL_GLOBALS.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    }
  }

  setGlobal("window", dom.window);
  setGlobal("document", dom.window.document);
  setGlobal("DOMParser", dom.window.DOMParser);
  setGlobal("XMLSerializer", dom.window.XMLSerializer);
  setProxySeam(undefined);
});

test.afterEach(() => {
  for (const key of GLOBAL_KEYS) {
    const original = ORIGINAL_GLOBALS.get(key);
    if (original) {
      Object.defineProperty(globalThis, key, original);
    } else {
      delete (globalThis as Record<string, unknown>)[key];
    }
  }

  if (ORIGINAL_FETCH) {
    globalThis.fetch = ORIGINAL_FETCH;
  } else {
    delete (globalThis as Record<string, unknown>).fetch;
  }

  if (ORIGINAL_PROXY_SEAM) {
    Object.defineProperty(globalThis, "__PREFLIGHT_RSS_PROXY_URL__", ORIGINAL_PROXY_SEAM);
  } else {
    delete (globalThis as Record<string, unknown>).__PREFLIGHT_RSS_PROXY_URL__;
  }
});

function rssFeedWith(items: string, channelTitle = "Ada's Blog"): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
    <rss version="2.0" xmlns:content="http://purl.org/rss/1.0/modules/content/" xmlns:dc="http://purl.org/dc/elements/1.1/">
      <channel>
        <title>${channelTitle}</title>
        <link>https://blog.example/</link>
        ${items}
      </channel>
    </rss>`;
}

function mockFetch(
  handler: (url: string, init?: RequestInit) => Promise<Response> | Response
): { impl: typeof fetch; calls: Array<{ url: string; init?: RequestInit }> } {
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  const impl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    calls.push({ url, init });
    return handler(url, init);
  }) as typeof fetch;
  return { impl, calls };
}

test.describe("feed XML parsing & sanitization", () => {
  test("parses RSS 2.0 items into my-feeds catalog articles", () => {
    const bodyWords = Array.from({ length: DEFAULT_WPM * 2 }, () => "word").join(" ");
    const xml = rssFeedWith(`
      <item>
        <title>Hello &amp; Welcome</title>
        <link>https://blog.example/hello</link>
        <guid>post-1</guid>
        <pubDate>Mon, 23 Dec 2026 12:00:00 GMT</pubDate>
        <dc:creator>Ada Lovelace</dc:creator>
        <description><![CDATA[<p>Summary <strong>text</strong>.</p>]]></description>
        <content:encoded><![CDATA[<p>${bodyWords}</p><img src="https://tracker.example/pixel.png" onerror="alert(1)">]]></content:encoded>
      </item>
      <item>
        <title>Second Post</title>
        <link>https://blog.example/second</link>
        <pubDate>Tue, 24 Dec 2026 12:00:00 GMT</pubDate>
        <description>Plain second summary.</description>
      </item>
      <item>
        <title>No link is skipped</title>
        <description>Nothing to open.</description>
      </item>
    `);

    const articles = parseFeedXml(xml, {
      feedUrl: "https://blog.example/feed.xml",
      feedTitle: "My Blog",
      now: Date.parse("2026-12-25T00:00:00Z"),
    });

    expect(MY_FEEDS_TOPIC).toEqual({ id: "my-feeds", name: "My Feeds" });
    expect(MY_FEEDS_TOPIC_ID).toBe("my-feeds");
    expect(MY_FEEDS_TOPIC_NAME).toBe("My Feeds");
    expect(articles).toHaveLength(2);

    const first = articles[0];
    expect(first).toMatchObject({
      topicId: "my-feeds",
      sourceId: "my-blog",
      sourceName: "My Blog",
      title: "Hello & Welcome",
      byline: "Ada Lovelace",
      publishedAt: "2026-12-23T12:00:00.000Z",
      url: "https://blog.example/hello",
      excerpt: "Summary text.",
      heroImage: null,
      imageUrls: [],
      wordCount: DEFAULT_WPM * 2,
      readMinutes: 2,
    });
    expect(first.id).toMatch(/^[a-f0-9]{12}$/);
    expect(first.html).toContain("<p>word word");
    expect(first.html).not.toContain("<img");
    expect(first.html).not.toContain("tracker.example");
    expect(first.estimatedBytes).toBeGreaterThan(0);

    expect(articles[1]).toMatchObject({
      topicId: "my-feeds",
      title: "Second Post",
      url: "https://blog.example/second",
      excerpt: "Plain second summary.",
      heroImage: null,
      imageUrls: [],
      readMinutes: 1,
    });
    expect(articles[1].publishedAt).toBe("2026-12-24T12:00:00.000Z");
  });

  test("parses Atom entries, links, authors, dates and HTML content", () => {
    const xml = `<?xml version="1.0" encoding="UTF-8"?>
      <feed xmlns="http://www.w3.org/2005/Atom">
        <title>Atom Daily</title>
        <link rel="self" href="https://atom.example/feed.xml" />
        <entry>
          <title>Atom Story</title>
          <id>tag:atom.example,2026:story-1</id>
          <link rel="alternate" type="text/html" href="https://atom.example/story-1" />
          <published>2026-12-22T08:30:00Z</published>
          <updated>2026-12-23T08:30:00Z</updated>
          <author><name>Grace Hopper</name></author>
          <summary>Short atom summary.</summary>
          <content type="html">&lt;p&gt;Atom body &lt;strong&gt;bold&lt;/strong&gt;.&lt;/p&gt;</content>
        </entry>
        <entry>
          <title>Relative Link</title>
          <link href="/relative-story" />
          <updated>2026-12-21T08:30:00Z</updated>
          <content type="xhtml"><div xmlns="http://www.w3.org/1999/xhtml"><p>XHTML body.</p></div></content>
        </entry>
      </feed>`;

    const articles = parseFeedXml(xml, {
      feedUrl: "https://atom.example/feed.xml",
      now: Date.parse("2026-12-25T00:00:00Z"),
    });

    expect(articles).toHaveLength(2);

    expect(articles[0]).toMatchObject({
      topicId: "my-feeds",
      sourceName: "Atom Daily",
      sourceId: "atom-daily",
      title: "Atom Story",
      byline: "Grace Hopper",
      publishedAt: "2026-12-22T08:30:00.000Z",
      url: "https://atom.example/story-1",
      excerpt: "Short atom summary.",
      heroImage: null,
      imageUrls: [],
    });
    expect(articles[0].html).toContain("Atom body");
    expect(articles[0].html).toContain("<strong>bold</strong>");
    expect(articles[0].readMinutes).toBe(1);

    expect(articles[1].url).toBe("https://atom.example/relative-story");
    expect(articles[1].publishedAt).toBe("2026-12-21T08:30:00.000Z");
    expect(articles[1].html).toContain("XHTML body.");
  });

  test("sanitizes XSS payloads and strips remote images/embeds", () => {
    const xml = rssFeedWith(`
      <item>
        <title>Unsafe post</title>
        <link>https://blog.example/unsafe</link>
        <pubDate>Mon, 23 Dec 2026 12:00:00 GMT</pubDate>
        <description><![CDATA[
          <p>Safe <strong>markup</strong> stays.</p>
          <script>window.__pwned = true;</script>
          <img src="https://tracker.example/pixel.png" onerror="alert(1)" />
          <a href="javascript:alert(1)" onclick="alert(2)">bad link</a>
          <a href="https://safe.example/path">good link</a>
          <iframe src="https://evil.example/embed"></iframe>
          <svg onload="alert(3)"><circle /></svg>
          <style>body { display: none; }</style>
          <p style="background:url(https://evil.example/style)">Styled text</p>
        ]]></description>
      </item>
    `);

    const [article] = parseFeedXml(xml, { feedUrl: "https://blog.example/feed.xml" });

    expect(article).toBeTruthy();
    expect(article.html).toContain("Safe");
    expect(article.html).toContain("<strong>markup</strong>");
    expect(article.html).toContain("https://safe.example/path");
    expect(article.html).toContain("Styled text");

    for (const forbidden of [
      "<script",
      "window.__pwned",
      "<img",
      "onerror",
      "onclick",
      "javascript:",
      "<iframe",
      "<svg",
      "onload",
      "<style",
      "style=",
      "tracker.example",
      "evil.example",
    ]) {
      expect(article.html, `must strip ${forbidden}`).not.toContain(forbidden);
    }

    expect(article.heroImage).toBeNull();
    expect(article.imageUrls).toEqual([]);
    expect(article.excerpt).not.toContain("<");
  });

  test("malformed XML never throws and yields no stories", () => {
    for (const bad of [
      "",
      "   ",
      "not xml at all",
      "<rss><channel><item><title>Broken",
      "<feed><entry><title>Broken</title>",
      "<html><body><p>not a feed</p></body></html>",
      "<<<<>>>>",
      null as unknown as string,
      undefined as unknown as string,
    ]) {
      expect(() => parseFeedXml(bad), `${String(bad)} must be safe`).not.toThrow();
      expect(parseFeedXml(bad)).toEqual([]);
    }
  });
});

test.describe("proxy fetching, limits & isolation", () => {
  test("builds the exact proxy URL and honors trailing slashes", () => {
    const feedUrl = "https://example.com/feed.xml?a=1&b=2";
    expect(buildRssProxyRequestUrl("https://proxy.example/rss", feedUrl)).toBe(
      `${PROXY}/?url=${encodeURIComponent(feedUrl)}`
    );
    expect(buildRssProxyRequestUrl("https://proxy.example/rss/", feedUrl)).toBe(
      `${PROXY}/?url=${encodeURIComponent(feedUrl)}`
    );
  });

  test("makes zero network calls when no proxy is configured", async () => {
    const { impl, calls } = mockFetch(() => new Response("should not be used"));

    await expect(
      fetchCustomFeed("https://example.com/feed.xml", { fetchImpl: impl })
    ).rejects.toMatchObject({ code: "unconfigured" });
    expect(calls).toHaveLength(0);

    const combined = await fetchCustomFeeds(
      ["https://example.com/one.xml", { title: "Two", url: "https://example.com/two.xml" }],
      { fetchImpl: impl }
    );

    expect(calls).toHaveLength(0);
    expect(combined.topic).toEqual({ id: "my-feeds", name: "My Feeds" });
    expect(combined.articles).toEqual([]);
    expect(combined.results).toHaveLength(2);
    expect(combined.results.every((result) => !result.ok && result.error?.code === "unconfigured")).toBe(
      true
    );
  });

  test("fetches through the proxy and merges feeds under my-feeds, isolating failures", async () => {
    const feedOne = "https://one.example/feed.xml";
    const feedTwo = "https://two.example/atom.xml";
    const feedBad = "https://bad.example/feed.xml";
    const feedDown = "https://down.example/feed.xml";

    const rss = rssFeedWith(
      `
      <item>
        <title>One story</title>
        <link>https://one.example/story</link>
        <pubDate>Mon, 23 Dec 2026 12:00:00 GMT</pubDate>
        <description><![CDATA[<p>${"one ".repeat(30)}</p>]]></description>
      </item>
    `,
      "One Feed"
    );

    const atom = `<?xml version="1.0"?>
      <feed xmlns="http://www.w3.org/2005/Atom">
        <title>Two Atom</title>
        <entry>
          <title>Two story</title>
          <link rel="alternate" href="https://two.example/story" />
          <updated>2026-12-24T12:00:00Z</updated>
          <content type="html">&lt;p&gt;Two body.&lt;/p&gt;</content>
        </entry>
      </feed>`;

    const { impl, calls } = mockFetch((url) => {
      const target = new URL(url).searchParams.get("url");
      if (target === feedOne) {
        return new Response(rss, { status: 200, headers: { "content-type": "application/rss+xml" } });
      }
      if (target === feedTwo) {
        return new Response(atom, { status: 200, headers: { "content-type": "application/atom+xml" } });
      }
      if (target === feedBad) {
        return new Response("<rss><channel><item>broken", { status: 200 });
      }
      if (target === feedDown) {
        throw new TypeError("fetch failed");
      }
      return new Response("not found", { status: 404 });
    });

    const result = await fetchCustomFeeds(
      [
        { id: "feed-one", title: "My One", url: feedOne },
        { url: feedTwo },
        { title: "Bad", url: feedBad },
        { title: "Down", url: feedDown },
      ],
      { proxyUrl: PROXY, fetchImpl: impl, now: Date.parse("2026-12-25T00:00:00Z") }
    );

    expect(calls).toHaveLength(4);
    expect(calls[0].url).toBe(`${PROXY}/?url=${encodeURIComponent(feedOne)}`);
    expect(calls[1].url).toBe(`${PROXY}/?url=${encodeURIComponent(feedTwo)}`);

    expect(result.topic).toEqual({ id: "my-feeds", name: "My Feeds" });
    expect(result.results.map((entry) => entry.ok)).toEqual([true, true, false, false]);
    expect(result.results[2].error?.code).toBe("invalid-xml");
    expect(result.results[3].error?.code).toBe("network");

    expect(result.articles).toHaveLength(2);
    expect(result.articles.map((article) => article.title)).toEqual(["Two story", "One story"]);
    for (const article of result.articles) {
      expect(article.topicId).toBe("my-feeds");
      expect(article.heroImage).toBeNull();
      expect(article.imageUrls).toEqual([]);
      expect(article.readMinutes).toBeGreaterThanOrEqual(1);
    }
    expect(result.articles[1].sourceId).toBe("feed-one");
    expect(result.articles[1].sourceName).toBe("My One");
  });

  test("rejects non-http feed URLs without touching the network", async () => {
    const { impl, calls } = mockFetch(() => new Response("unused"));
    for (const bad of ["javascript:alert(1)", "ftp://example.com/feed", "not a url", ""]) {
      await expect(
        fetchCustomFeed(bad, { proxyUrl: PROXY, fetchImpl: impl })
      ).rejects.toMatchObject({ code: "invalid-url" });
    }
    expect(calls).toHaveLength(0);
  });

  test("times out a stalled proxy request using the per-feed limit", async () => {
    const feed = "https://slow.example/feed.xml";
    let capturedSignal: AbortSignal | undefined;

    const { impl, calls } = mockFetch(
      (_url, init) =>
        new Promise<Response>((_resolve, reject) => {
          capturedSignal = init?.signal ?? undefined;
          init?.signal?.addEventListener("abort", () => {
            const error = new Error("aborted");
            error.name = "AbortError";
            reject(error);
          });
        })
    );

    await expect(
      fetchCustomFeed(feed, { proxyUrl: PROXY, timeoutMs: 25, fetchImpl: impl })
    ).rejects.toMatchObject({ code: "timeout" });

    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe(`${PROXY}/?url=${encodeURIComponent(feed)}`);
    expect(capturedSignal?.aborted).toBe(true);
    expect(DEFAULT_FEED_TIMEOUT_MS).toBeGreaterThan(0);
  });

  test("honors a pre-aborted and a mid-flight AbortSignal", async () => {
    const feed = "https://cancel.example/feed.xml";
    const preAborted = new AbortController();
    preAborted.abort();

    const pre = mockFetch(() => new Response("unused"));
    await expect(
      fetchCustomFeed(feed, {
        proxyUrl: PROXY,
        signal: preAborted.signal,
        fetchImpl: pre.impl,
      })
    ).rejects.toMatchObject({ code: "aborted" });
    expect(pre.calls).toHaveLength(0);

    const controller = new AbortController();
    let markStarted!: () => void;
    const started = new Promise<void>((resolve) => {
      markStarted = resolve;
    });
    let capturedSignal: AbortSignal | undefined;

    const mid = mockFetch((_url, init) => {
      capturedSignal = init?.signal ?? undefined;
      markStarted();
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => {
          const error = new Error("aborted");
          error.name = "AbortError";
          reject(error);
        });
      });
    });

    const pending = fetchCustomFeed(feed, {
      proxyUrl: PROXY,
      signal: controller.signal,
      timeoutMs: 5_000,
      fetchImpl: mid.impl,
    });

    await started;
    controller.abort();
    await expect(pending).rejects.toMatchObject({ code: "aborted" });
    expect(capturedSignal?.aborted).toBe(true);
  });

  test("rejects responses over the configured size cap and surfaces HTTP failures", async () => {
    const feed = "https://big.example/feed.xml";
    const big = mockFetch(
      () => new Response("<rss>" + "x".repeat(500) + "</rss>", { status: 200 })
    );

    await expect(
      fetchCustomFeed(feed, {
        proxyUrl: PROXY,
        maxResponseBytes: 50,
        fetchImpl: big.impl,
      })
    ).rejects.toMatchObject({ code: "too-large" });
    // Full-text Substack feeds run to about 1.3 MB.
    expect(MAX_FEED_RESPONSE_BYTES).toBeGreaterThan(2_000_000);

    const failing = mockFetch(() => new Response("nope", { status: 502 }));
    await expect(
      fetchCustomFeed(feed, { proxyUrl: PROXY, fetchImpl: failing.impl })
    ).rejects.toMatchObject({ code: "http", status: 502 });
  });
});

test.describe("feed proxy Worker", () => {
  const ENDPOINT = "https://feeds.example.workers.dev/";
  const SITE = "https://pre-flight.in";
  const RSS = "<rss><channel><title>OK</title></channel></rss>";
  let visitor = 0;

  function ask(
    target: string,
    init: { method?: string; param?: string; origin?: string | null; ip?: string; env?: { EXTRA_ORIGINS?: string } } = {}
  ) {
    visitor += 1;
    const headers = new Headers({ "cf-connecting-ip": init.ip ?? `visitor-${visitor}` });
    if (init.origin !== null) headers.set("origin", init.origin ?? SITE);
    return worker.fetch(
      new Request(`${ENDPOINT}?${init.param ?? "url"}=${encodeURIComponent(target)}`, {
        method: init.method ?? "GET",
        headers,
      }),
      init.env
    );
  }

  function answerWith(make: (url: string) => Response): string[] {
    const calls: string[] = [];
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      calls.push(String(input));
      return make(String(input));
    }) as typeof fetch;
    return calls;
  }

  test("exports only its handler, because Cloudflare will not start it otherwise", async () => {
    expect(Object.keys(await import("../cloudflare/rss-proxy-worker.js"))).toEqual(["default"]);
  });

  test("answers only the Preflight site, and says it is up when opened directly", async () => {
    const calls = answerWith(() => new Response(RSS));

    const home = await worker.fetch(new Request(ENDPOINT));
    expect(home.status).toBe(200);
    expect(await home.text()).toBe("Preflight feed proxy is running.");

    const feed = "https://example.com/feed.xml";
    expect((await ask(feed, { origin: null })).status).toBe(403);
    const stranger = await ask(feed, { origin: "https://pre-flight.in.evil.example" });
    expect(stranger.status).toBe(403);
    expect(stranger.headers.get("access-control-allow-origin")).toBeNull();
    expect(calls).toEqual([]);

    const ok = await ask(feed);
    expect(ok.status).toBe(200);
    expect(ok.headers.get("access-control-allow-origin")).toBe(SITE);
    expect(ok.headers.get("vary")).toBe("Origin");
    expect(ok.headers.get("cache-control")).toBe("no-store");
    expect(await ok.text()).toBe(RSS);
    expect(calls).toEqual([feed]);

    const env = { EXTRA_ORIGINS: "https://one.example, https://test.example/" };
    expect((await ask(feed, { origin: "https://test.example", env })).status).toBe(200);

    const options = await ask(feed, { method: "OPTIONS" });
    expect(options.status).toBe(204);
    expect(options.headers.get("access-control-allow-origin")).toBe(SITE);
    expect((await ask(feed, { method: "POST" })).status).toBe(405);
  });

  test("refuses anything that is not a public web address, before any request", async () => {
    const calls = answerWith(() => new Response(RSS));
    for (const blocked of [
      "",
      "not an address",
      "http://localhost/feed",
      "http://127.0.0.1/feed",
      "http://127.1/feed",
      "http://2130706433/feed",
      "http://0x7f.1/feed",
      "http://8.8.8.8/feed",
      "http://169.254.169.254/latest/meta-data/",
      "http://192.168.1.1/feed",
      "http://[::1]/feed",
      "http://[::ffff:127.0.0.1]/feed",
      "http://metadata.google.internal/computeMetadata/v1/",
      "http://printer.local/feed",
      "http://localhost./feed",
      "http://intranet/feed",
      "https://example.com:8443/feed",
      "https://user:pass@example.com/feed",
      `${ENDPOINT}?url=https://example.com/feed`,
      "file:///etc/passwd",
      "ftp://example.com/feed",
      "javascript:alert(1)",
      `https://example.com/${"a".repeat(2_048)}`,
    ]) {
      expect([400, 403], blocked).toContain((await ask(blocked)).status);
    }
    expect(calls).toEqual([]);
  });

  test("checks every redirect and gives up on a loop", async () => {
    const redirectTo = (location: string) =>
      new Response(null, { status: 302, headers: { location } });

    let calls = answerWith((url) =>
      url.endsWith("/old") ? redirectTo("/feed.xml") : new Response(RSS)
    );
    expect((await ask("https://example.com/old")).status).toBe(200);
    expect(calls).toEqual(["https://example.com/old", "https://example.com/feed.xml"]);

    calls = answerWith(() => redirectTo("http://169.254.169.254/latest/meta-data/"));
    expect((await ask("https://example.com/feed.xml")).status).toBe(403);
    expect(calls).toHaveLength(1);

    calls = answerWith(() => redirectTo("/again"));
    expect((await ask("https://example.com/feed.xml")).status).toBe(502);
    expect(calls).toHaveLength(6);
  });

  test("passes on RSS, Atom and RDF, but no other kind of page", async () => {
    for (const feed of [
      RSS,
      `\uFEFF<?xml version="1.0"?>\n<!-- hi --><?xml-stylesheet href="a.xsl"?>${RSS}`,
      '<feed xmlns="http://www.w3.org/2005/Atom"></feed>',
      '<rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"></rdf:RDF>',
      `<!DOCTYPE rss [<!ENTITY nbsp "&#160;">]>${RSS}`,
      `<br />\n<b>Warning</b>: a plugin broke${RSS}`,
    ]) {
      answerWith(() => new Response(feed));
      expect((await ask("https://example.com/feed")).status, feed).toBe(200);
    }
    for (const other of [
      "<!DOCTYPE html><html><body><rss></rss></body></html>",
      '{"rss":"<rss>"}',
      "",
    ]) {
      answerWith(() => new Response(other));
      expect((await ask("https://example.com/page")).status, other).toBe(422);
    }
  });

  test("passes on real photos by their first bytes, and nothing else", async () => {
    const photo = "https://cdn.example.com/photo";
    const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
    answerWith(() => new Response(jpeg, { headers: { "content-type": "text/html" } }));
    const ok = await ask(photo, { param: "image" });
    expect(ok.status).toBe(200);
    expect(ok.headers.get("content-type")).toBe("image/jpeg");
    expect(ok.headers.get("x-content-type-options")).toBe("nosniff");
    expect(Buffer.from(await ok.arrayBuffer())).toEqual(jpeg);

    for (const other of ["<svg onload='alert(1)'/>", "<!doctype html><html>", RSS, ""]) {
      answerWith(() => new Response(other, { headers: { "content-type": "image/png" } }));
      expect((await ask(photo, { param: "image" })).status, other).toBe(422);
    }
    answerWith(() => new Response(jpeg, { headers: { "content-length": "9000000" } }));
    expect((await ask(photo, { param: "image" })).status).toBe(413);

    const calls = answerWith(() => new Response(jpeg));
    expect((await ask("http://169.254.169.254/a.jpg", { param: "image" })).status).toBe(403);
    expect((await ask(photo, { param: "image", origin: null })).status).toBe(403);
    expect(calls).toEqual([]);
  });

  test("keeps accents in feeds that are not UTF-8", async () => {
    const xml = '<?xml version="1.0" encoding="ISO-8859-1"?><rss><title>Caf\u00e9</title></rss>';
    answerWith(() => new Response(Buffer.from(xml, "latin1")));
    expect(await (await ask("https://example.com/feed")).text()).toContain("Caf\u00e9");
  });

  test("caps feed size, reports upstream errors and slows a flood", async () => {
    answerWith(() => new Response("x", { headers: { "content-length": "99999999" } }));
    expect((await ask("https://example.com/feed")).status).toBe(413);
    answerWith(() => new Response(`<rss>${"x".repeat(3 * 1024 * 1024)}`));
    expect((await ask("https://example.com/feed")).status).toBe(413);

    answerWith(() => new Response("gone", { status: 404 }));
    const missing = await ask("https://example.com/feed");
    expect(missing.status).toBe(404);
    expect(missing.headers.get("access-control-allow-origin")).toBe(SITE);

    answerWith(() => new Response(RSS));
    const statuses = new Set<number>();
    for (let index = 0; index < 401; index += 1) {
      statuses.add((await ask("https://example.com/feed", { ip: "flood" })).status);
    }
    expect([...statuses]).toEqual([200, 429]);
    expect((await ask("https://example.com/feed", { ip: "someone-else" })).status).toBe(200);
  });
});
