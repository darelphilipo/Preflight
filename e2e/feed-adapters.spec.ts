import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { expect, test } from "@playwright/test";
import {
  ADAPTER_TYPES,
  DEFAULT_ADAPTER_TYPE,
  acceptHeaderForType,
  parseAdaptedFeed,
  resolveAdapterType,
} from "../scripts/adapters/index.mjs";
import {
  FeedParseError,
  createRawItem,
  normalizeTitle,
  safeExternalUrl,
  textToParagraphs,
  toIsoDate,
} from "../scripts/adapters/lib.mjs";
import { extractRssItems, parseRssFeed } from "../scripts/adapters/rss.mjs";
import { isJsonFeed, parseJsonFeed } from "../scripts/adapters/jsonfeed.mjs";
import {
  isStaticStoryList,
  parseStaticFeed,
  staticSourceName,
} from "../scripts/adapters/static.mjs";
import {
  describeRawItem,
  detectAdapterType,
  parseArgs,
  summarizeItems,
} from "../scripts/validate-feed.mjs";

/**
 * T11a — the source-adapter layer. T11b adds the `static` adapter and the
 * `validate:feed` CLI.
 *
 * Every case here is pure: adapters take a string (or a parsed object) and
 * return `RawItem[]`. No network, no filesystem writes, no build. That is what
 * makes a partner contract provable in the coding loop — the same reason
 * `scripts/gallery.mjs` and `scripts/curiosity.mjs` are pure.
 */

const ROOT = process.cwd();
const FIXTURE = path.join(ROOT, "scripts", "fixtures", "sample-jsonfeed.json");
const STATIC_FIXTURE = path.join(ROOT, "scripts", "fixtures", "static-stories.json");

const LONG_BODY =
  "<p>" +
  "The harbour wall was built in eighteen twelve and has been rebuilt twice, each time by the same family of masons, " +
  "whose mark is still cut into the stone above the third arch where the tide reaches it." +
  "</p>";

const RSS_FIXTURE = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:content="http://purl.org/rss/1.0/modules/content/">
  <channel>
    <title>The Coastal Courier</title>
    <item>
      <title>Alaska&#039;s last lighthouse keeper</title>
      <link>https://courier.example.org/dispatches/alaska</link>
      <description>&lt;p&gt;A lead that the feed repeats.&lt;/p&gt;</description>
      <content:encoded><![CDATA[${LONG_BODY}]]></content:encoded>
      <dc:creator>Ada Whitlock</dc:creator>
      <pubDate>Sat, 28 Nov 2026 07:15:00 GMT</pubDate>
    </item>
    <item>
      <title>   A second   story  </title>
      <link>https://courier.example.org/dispatches/second</link>
      <description>Only a description, no full body.</description>
      <pubDate>not a real date</pubDate>
    </item>
    <item>
      <title>A story with no usable link</title>
      <link>javascript:alert(1)</link>
      <description>Hostile link.</description>
    </item>
    <item>
      <link>https://courier.example.org/dispatches/untitled</link>
      <description>A story with no headline at all.</description>
    </item>
  </channel>
</rss>`;

const ATOM_FIXTURE = `<?xml version="1.0" encoding="UTF-8"?>
<feed xmlns="http://www.w3.org/2005/Atom">
  <title>The Coastal Courier</title>
  <entry>
    <title>Winter crossings</title>
    <link rel="alternate" href="https://courier.example.org/notes/winter" />
    <summary>Two sailings a day.</summary>
    <content type="html">&lt;p&gt;The winter timetable drops to two crossings.&lt;/p&gt;</content>
    <author><name>Jonah Reyes</name></author>
    <published>2026-11-26T18:40:00.000Z</published>
  </entry>
</feed>`;

const RDF_FIXTURE = `<?xml version="1.0" encoding="UTF-8"?>
<rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#" xmlns="http://purl.org/rss/1.0/">
  <channel><title>DW News</title></channel>
  <item>
    <title>Quay reopened</title>
    <link>https://dw.example.org/quay-reopened</link>
    <description>The quay reopened after the storm.</description>
  </item>
</rdf:RDF>`;

const XKCD_FIXTURE = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0"><channel><item>
  <title>Lighthouse</title>
  <link>https://xkcd.example.org/3012/</link>
  <description>&lt;img src="https://xkcd.example.org/comics/lighthouse.png" title="The keeper's log is 90% weather." /&gt;</description>
  <pubDate>Mon, 30 Nov 2026 05:00:00 GMT</pubDate>
</item></channel></rss>`;

test.describe("T11a source adapters", () => {
  test("the RSS adapter keeps the builder's exact normalisation contract", () => {
    const items = parseRssFeed(RSS_FIXTURE, { maxItems: 10 });

    // The hostile `javascript:` link and the headline-less item never reach a
    // flight: `usableRawItems()` drops them inside the adapter.
    expect(items).toHaveLength(2);

    const [first, second] = items;
    // Entities decoded up-front (the P0 double-decode fix) and re-collapsed.
    expect(first.title).toBe("Alaska's last lighthouse keeper");
    expect(first.url).toBe("https://courier.example.org/dispatches/alaska");
    // `content:encoded` wins over `description`, and the dek is kept apart so
    // the builder can prefer a short subtitle over paragraph 1.
    expect(first.html).toContain(LONG_BODY.slice(3, 40));
    expect(first.summary).toContain("A lead that the feed repeats.");
    expect(first.html).not.toContain("A lead that the feed repeats.");
    expect(first.byline).toBe("Ada Whitlock");
    expect(first.publishedAt).toBe("2026-11-28T07:15:00.000Z");

    // Whitespace collapses; a description-only item still yields a body; a
    // garbage date becomes "" (never a `NaN` that scrambles newest-first order).
    expect(second.title).toBe("A second story");
    expect(second.html).toBe("Only a description, no full body.");
    expect(second.publishedAt).toBe("");
    expect(second.byline).toBe("");
  });

  test("the RSS adapter reads Atom alternates, RDF feeds and comic captions", () => {
    const atom = parseRssFeed(ATOM_FIXTURE);
    expect(atom).toHaveLength(1);
    // Atom keeps the story URL in `<link rel="alternate" href="…"/>`.
    expect(atom[0].url).toBe("https://courier.example.org/notes/winter");
    expect(atom[0].byline).toBe("Jonah Reyes");
    expect(atom[0].summary).toBe("Two sailings a day.");
    expect(atom[0].publishedAt).toBe("2026-11-26T18:40:00.000Z");

    // RSS 1.0 / RDF is how Deutsche Welle publishes; the old inline parser
    // looked only at `rss.channel.item` and shipped nothing for it.
    const rdf = parseRssFeed(RDF_FIXTURE);
    expect(rdf).toHaveLength(1);
    expect(rdf[0].title).toBe("Quay reopened");
    expect(rdf[0].url).toBe("https://dw.example.org/quay-reopened");

    // xkcd puts the joke in the image's `title`, so the adapter surfaces it for
    // the builder's `.xkcd-caption` paragraph.
    const comic = parseRssFeed(XKCD_FIXTURE);
    expect(comic).toHaveLength(1);
    expect(comic[0].titleAttribute).toBe("The keeper's log is 90% weather.");

    expect(extractRssItems({ rss: { channel: { item: [] } } })).toEqual([]);
    expect(extractRssItems({ feed: { entry: [{ title: "one" }] } })).toHaveLength(1);
  });

  /**
   * Issue fix — NASA's Image of the Day encloses its picture without a useful
   * type. `type` decides when it is declared, but a JPEG sent as
   * `application/octet-stream` (or with no `type` at all) is still the hero; a
   * podcast's `audio/mpeg` enclosure must never be handed to `sharp`.
   */
  test("an untyped image enclosure becomes the hero but audio never does", () => {
    const xml = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0">
  <channel>
    <title>NASA Image of the Day</title>
    <item>
      <title>A pillar of dust</title>
      <link>https://www.nasa.gov/image-of-the-day/pillar/</link>
      <description><![CDATA[<p>A pillar of dust.</p>]]></description>
      <enclosure url="https://www.nasa.gov/wp-content/uploads/2026/01/pillar.jpg" length="0" type="application/octet-stream" />
    </item>
    <item>
      <title>An untyped enclosure photo</title>
      <link>https://www.nasa.gov/image-of-the-day/second/</link>
      <description><![CDATA[<p>Second story.</p>]]></description>
      <enclosure url="https://www.nasa.gov/wp-content/uploads/2026/01/second.png" length="0" />
    </item>
    <item>
      <title>A declared image enclosure</title>
      <link>https://www.nasa.gov/image-of-the-day/third/</link>
      <description><![CDATA[<p>Third story.</p>]]></description>
      <enclosure url="https://www.nasa.gov/assets/third.webp" length="0" type="image/webp" />
    </item>
    <item>
      <title>A podcast episode</title>
      <link>https://www.nasa.gov/podcast/episode/</link>
      <description><![CDATA[<p>Listen along.</p>]]></description>
      <enclosure url="https://www.nasa.gov/audio/episode.mp3" length="0" type="audio/mpeg" />
    </item>
    <item>
      <title>A video with a still-looking name</title>
      <link>https://www.nasa.gov/video/clip/</link>
      <description><![CDATA[<p>Watch the clip.</p>]]></description>
      <enclosure url="https://www.nasa.gov/video/clip.jpg" length="0" type="video/mp4" />
    </item>
  </channel>
</rss>`;

    const items = parseRssFeed(xml);
    expect(items.map((item) => item.imageUrl)).toEqual([
      "https://www.nasa.gov/wp-content/uploads/2026/01/pillar.jpg",
      "https://www.nasa.gov/wp-content/uploads/2026/01/second.png",
      "https://www.nasa.gov/assets/third.webp",
      null,
      null,
    ]);
  });

  test("the JSON Feed 1.1 adapter normalises the shipped partner fixture", async () => {
    const document = JSON.parse(await fs.readFile(FIXTURE, "utf-8"));
    expect(isJsonFeed(document)).toBe(true);

    const items = parseJsonFeed(document);
    expect(items).toHaveLength(3);

    const [harbour, ferry, shipwright] = items;
    expect(harbour.title).toBe("The harbour lights that guided a generation home");
    expect(harbour.url).toBe("https://courier.example.org/dispatches/harbour-lights");
    // `_preflight.dek` is the card subtitle; the body is untouched.
    expect(harbour.summary).toContain("decommissioned lighthouse");
    expect(harbour.html).toContain("<p>Every evening at seven");
    expect(harbour.byline).toBe("Ada Whitlock");
    expect(harbour.publishedAt).toBe("2026-11-28T07:15:00.000Z");
    // `_preflight.heroImage` / `image` resolve against the feed's base URL.
    expect(harbour.imageUrl).toBe("https://courier.example.org/assets/harbour-lights.jpg");

    // `external_url` survives as its own field, and a text body becomes paragraphs.
    expect(ferry.url).toBe("https://courier.example.org/notes/a-quieter-ferry");
    expect(ferry.externalUrl).toBe("https://ferry.example.net/timetables/winter");
    expect(ferry.html.match(/<p>/g)).toHaveLength(3);
    expect(ferry.html).toContain("book a cabin");
    expect(ferry.byline).toBe("Jonah Reyes");

    // A relative in-body image is not promoted to a hero; the image attachment
    // is, because it is the publisher's explicit declaration.
    expect(shipwright.imageUrl).toBe("https://courier.example.org/assets/quay-hero.jpg");
    expect(shipwright.titleAttribute).toBe("A workshop at the end of the quay");
  });

  test("malformed payloads fail loudly instead of shipping an empty chapter", async () => {
    // A captive portal answers `200 text/html`; that must never read as "0 stories".
    expect(() => parseAdaptedFeed("jsonfeed", "<html>Sign in to the airport Wi-Fi</html>")).toThrow(
      FeedParseError
    );
    expect(() => parseAdaptedFeed("jsonfeed", "<html>…</html>")).toThrow(/not JSON/i);

    for (const payload of [
      {},
      { version: "https://example.com/feed", items: [] },
      { version: "https://jsonfeed.org/version/1.1" },
      null,
      [],
    ]) {
      expect(isJsonFeed(payload)).toBe(false);
      expect(() => parseJsonFeed(payload)).toThrow(FeedParseError);
    }

    // An empty body never becomes an empty-but-valid feed.
    expect(() => parseAdaptedFeed("rss", "")).toThrow(/empty response/i);

    // The error carries a stable code so a partner can act on it.
    try {
      parseJsonFeed({ version: "nope", items: [] });
      throw new Error("should have thrown");
    } catch (error) {
      expect(error).toBeInstanceOf(FeedParseError);
      expect((error as FeedParseError).code).toBe("invalid-jsonfeed");
    }

    // A valid document with zero usable items is legal and simply returns [].
    expect(parseJsonFeed({ version: "https://jsonfeed.org/version/1.1", items: [] })).toEqual([]);
    expect(
      parseJsonFeed({
        version: "https://jsonfeed.org/version/1.1",
        items: [{ id: "x", title: "No URL anywhere" }],
      })
    ).toEqual([]);

    // The fixture on disk stays parseable (T11b's CLI reuses it).
    const fixture = JSON.parse(await fs.readFile(FIXTURE, "utf-8"));
    expect(() => parseAdaptedFeed("jsonfeed", JSON.stringify(fixture))).not.toThrow();
  });

  test("the registry routes by `type`, defaults to rss, and refuses typos", () => {
    expect(DEFAULT_ADAPTER_TYPE).toBe("rss");
    expect(ADAPTER_TYPES).toEqual(["rss", "jsonfeed", "static"]);

    // Omitting `type` must keep every existing source in `feeds.json` working.
    expect(resolveAdapterType(undefined)).toBe("rss");
    expect(resolveAdapterType("")).toBe("rss");
    expect(resolveAdapterType(null)).toBe("rss");
    expect(resolveAdapterType("  JSONFEED  ")).toBe("jsonfeed");
    expect(resolveAdapterType("static")).toBe("static");
    expect(resolveAdapterType("rss")).toBe("rss");

    // A typo'd type is loud, and the message names the supported types.
    expect(() => resolveAdapterType("atom")).toThrow(FeedParseError);
    expect(() => resolveAdapterType("atom")).toThrow(/Supported types: rss, jsonfeed, static/);

    expect(acceptHeaderForType("jsonfeed")).toContain("application/feed+json");
    // A static list is JSON too, so the builder asks for it politely.
    expect(acceptHeaderForType("static")).toContain("application/json");
    expect(acceptHeaderForType(undefined)).toContain("application/rss+xml");

    // One entry point, one shape: every adapter answers with RawItems.
    const fromRss = parseAdaptedFeed("rss", RSS_FIXTURE);
    const fromJson = parseAdaptedFeed("jsonfeed", JSON.stringify(fixtureDocument()));
    const fromStatic = parseAdaptedFeed(
      "static",
      JSON.stringify({ stories: [{ title: "One", url: "https://example.org/one" }] })
    );
    const shape = [
      "title",
      "url",
      "html",
      "summary",
      "byline",
      "publishedAt",
      "imageUrl",
      "titleAttribute",
      "externalUrl",
    ];
    expect(Object.keys(fromRss[0]).sort()).toEqual([...shape].sort());
    expect(Object.keys(fromJson[0]).sort()).toEqual([...shape].sort());
    expect(Object.keys(fromStatic[0]).sort()).toEqual([...shape].sort());
  });

  test("the static adapter turns a hand-written story list into ordinary stories", async () => {
    const document = JSON.parse(await fs.readFile(STATIC_FIXTURE, "utf-8"));
    expect(isStaticStoryList(document)).toBe(true);
    expect(staticSourceName(document)).toBe("Editor's Picks");

    const items = parseStaticFeed(document);
    // The hostile `javascript:` link and the headline-less entry never reach a
    // flight — the same `usableRawItems()` rule every adapter inherits.
    expect(items).toHaveLength(2);

    const [tide, ropes] = items;
    expect(tide.title).toBe("The tide table as a family diary");
    expect(tide.url).toBe("https://archive.example.org/essays/tide-table");
    expect(tide.summary).toContain("pencil long after");
    expect(tide.html).toContain("<p>For sixty years");
    expect(tide.byline).toBe("Ada Whitlock");
    expect(tide.publishedAt).toBe("2026-11-27T08:00:00.000Z");
    // An absolute declared hero survives; a relative one could not be localised.
    expect(tide.imageUrl).toBe("https://archive.example.org/assets/tide-table.jpg");

    // A plain-text body becomes escaped paragraphs, exactly like JSON Feed.
    expect(ropes.html.match(/<p>/g)).toHaveLength(2);
    expect(ropes.html).toContain("bowline");
    expect(ropes.imageUrl).toBeNull();

    // A bare array is also a story list, and an empty list is legal and empty.
    const bare = parseStaticFeed([
      { title: "One", url: "https://example.org/one", text: "Hi." },
    ]);
    expect(bare).toHaveLength(1);
    expect(bare[0].html).toBe("<p>Hi.</p>");
    expect(parseStaticFeed([])).toEqual([]);

    // Malformed shapes fail loudly; a hand-edited file must never read as
    // "0 stories" and silently remove a chapter from the issue.
    expect(() => parseStaticFeed("{not json")).toThrow(/not JSON/i);
    for (const payload of [{}, { stories: "soon" }, 42, null]) {
      expect(isStaticStoryList(payload)).toBe(false);
      expect(() => parseStaticFeed(payload)).toThrow(/static story list/i);
    }
    try {
      parseStaticFeed({ stories: "soon" });
      throw new Error("should have thrown");
    } catch (error) {
      expect(error).toBeInstanceOf(FeedParseError);
      expect((error as FeedParseError).code).toBe("invalid-static");
    }
  });

  test("`validate:feed` proves a feed before it is added to feeds.json", async () => {
    const run = (args: string[]) =>
      spawnSync(process.execPath, ["scripts/validate-feed.mjs", ...args], {
        cwd: ROOT,
        encoding: "utf-8",
      });

    // The shipped partner fixture validates cleanly and prints one line per
    // story (headline, date, word count) plus a summary.
    const json = run(["scripts/fixtures/sample-jsonfeed.json"]);
    expect(json.status).toBe(0);
    expect(json.stdout).toContain("adapter : jsonfeed");
    expect(json.stdout).toContain("1. The harbour lights that guided a generation home");
    expect(json.stdout).toContain("2026-11-28 ·");
    expect(json.stdout).toContain("summary : 3 stories");
    expect(json.stdout).toContain("result  : OK");

    // A static list is detected without a flag, and `--max-items` is honoured.
    const staticRun = run(["scripts/fixtures/static-stories.json", "--max-items", "1"]);
    expect(staticRun.status).toBe(0);
    expect(staticRun.stdout).toContain("adapter : static");
    expect(staticRun.stdout).toContain("summary : 1 story");

    // A malformed payload exits non-zero with the adapter's stable code.
    const brokenPath = path.join(os.tmpdir(), `preflight-broken-feed-${process.pid}.json`);
    await fs.writeFile(brokenPath, JSON.stringify({ version: 1, stories: "soon" }), "utf-8");
    const broken = run([brokenPath]);
    expect(broken.status).toBe(1);
    expect(broken.stderr).toContain("invalid-static");

    // A captive portal's HTML page is refused instead of reading as 0 stories.
    const htmlPath = path.join(os.tmpdir(), `preflight-captive-portal-${process.pid}.html`);
    await fs.writeFile(htmlPath, "<!doctype html><html><body>Sign in</body></html>", "utf-8");
    const captive = run([htmlPath]);
    expect(captive.status).toBe(1);
    expect(captive.stderr).toContain("invalid-rss");

    // A missing file and a non-JSON body are honest failures too.
    expect(run(["does-not-exist.json"]).status).toBe(1);
    expect(run(["does-not-exist.json"]).stderr).toContain("not-found");

    // `--type` can force an adapter, and the pure helpers agree with the CLI.
    expect(detectAdapterType("<rss></rss>")).toBe("rss");
    expect(detectAdapterType('{"stories":[]}')).toBe("static");
    expect(
      detectAdapterType('{"version":"https://jsonfeed.org/version/1.1","items":[]}')
    ).toBe("jsonfeed");
    expect(() => detectAdapterType("not a feed at all")).toThrow(/neither XML nor JSON/i);

    expect(parseArgs(["feed.json", "--type=static", "--max-items=2"])).toEqual({
      target: "feed.json",
      type: "static",
      maxItems: 2,
    });
    expect(parseArgs(["feed.json", "--type", "rss"])).toEqual({
      target: "feed.json",
      type: "rss",
      maxItems: 5,
    });

    const described = describeRawItem(
      {
        title: "One story",
        url: "https://example.org/one",
        html: "<p>Four words are here.</p>",
        summary: "",
        byline: "Ada Whitlock",
        publishedAt: "2026-11-28T07:15:00.000Z",
        imageUrl: null,
        titleAttribute: null,
        externalUrl: null,
      },
      1
    );
    expect(described).toContain("1. One story");
    expect(described).toContain("2026-11-28");
    expect(described).toContain("4 words");
    expect(described).toContain("Ada Whitlock");
    expect(summarizeItems([], "static")).toBe("0 stories · 0 words · static adapter");
  });

  test("`build-feeds.mjs` routes every source through the adapter registry", async () => {
    const builder = await fs.readFile(path.join(ROOT, "scripts", "build-feeds.mjs"), "utf-8");

    // The old inline parser is gone: a future edit cannot quietly bypass the
    // adapters and leave one source on a second content model.
    expect(builder).not.toContain("XMLParser");
    expect(builder).not.toContain("xmlParser.parse");
    expect(builder).toContain('from "./adapters/index.mjs"');
    expect(builder).toContain("resolveAdapterType(feed.type)");
    expect(builder).toContain("parseAdaptedFeed(adapterType, body");
    expect(builder).toContain("acceptHeaderForType(adapterType)");

    // T11b: a `static` source may live in the repository, so the builder reads
    // it from disk instead of demanding a server. No other source changes.
    expect(builder).toContain('from "./adapters/static.mjs"');
    expect(builder).toContain("readSourceBody(feed, adapterType)");
    expect(builder).toContain("isRemoteTarget(feed.url)");
    expect(builder).not.toContain("xmlParser.parse");

    // The shared pipeline still runs *after* the adapter for every source.
    expect(builder).toContain("cleanArticleHtml(extractedHtml, link, dekText, title)");
    expect(builder).toContain("await localizeImages(");
  });

  test("RawItem helpers never let a hostile or empty value through", () => {
    // Only absolute http(s) survives — a `javascript:` story link is dropped.
    expect(safeExternalUrl("javascript:alert(1)")).toBe("");
    expect(safeExternalUrl("data:text/html,hi")).toBe("");
    expect(safeExternalUrl("/relative/story", "https://courier.example.org/")).toBe(
      "https://courier.example.org/relative/story"
    );
    expect(safeExternalUrl("nonsense")).toBe("");

    expect(normalizeTitle("  Alaska&#039;s   coast  ")).toBe("Alaska's coast");
    expect(normalizeTitle(null)).toBe("");
    expect(toIsoDate("Sat, 28 Nov 2026 07:15:00 GMT")).toBe("2026-11-28T07:15:00.000Z");
    expect(toIsoDate("not a date")).toBe("");
    expect(toIsoDate(undefined)).toBe("");

    // Plain text bodies keep their paragraph breaks and are escaped.
    expect(textToParagraphs("One <b>line</b>.\n\nTwo.")).toBe(
      "<p>One &lt;b&gt;line&lt;/b&gt;.</p><p>Two.</p>"
    );

    const item = createRawItem({
      title: "  A   title ",
      url: "javascript:void(0)",
      imageUrl: "javascript:void(0)",
      publishedAt: "yesterday",
    });
    expect(item.title).toBe("A title");
    expect(item.url).toBe("");
    expect(item.imageUrl).toBeNull();
    expect(item.publishedAt).toBe("");
    expect(item.html).toBe("");
  });
});

/** The fixture as an object, for the routing case (no async needed there). */
function fixtureDocument() {
  return {
    version: "https://jsonfeed.org/version/1.1",
    title: "Inline",
    items: [
      {
        id: "1",
        url: "https://courier.example.org/one",
        title: "One story",
        content_html: LONG_BODY,
        date_published: "2026-11-28T07:15:00.000Z",
      },
    ],
  };
}

test("the RSS adapter uses a story's thumbnail when the feed names no other photo", () => {
  const photoOf = (media: string) =>
    parseRssFeed(
      `<rss version="2.0" xmlns:media="http://search.yahoo.com/mrss/"><channel><item><title>T</title><link>https://e.com/s</link><description>Text</description>${media}</item></channel></rss>`
    )[0].imageUrl;

  expect(photoOf('<media:thumbnail url="https://n.imgix.net/a.jpeg?fm=pjpg&amp;s=1"/>')).toBe(
    "https://n.imgix.net/a.jpeg?fm=pjpg&s=1"
  );
  // The BBC's 240px copy is too small to keep; the same photo exists at 976px.
  expect(
    photoOf('<media:thumbnail width="240" height="135" url="https://ichef.bbci.co.uk/ace/standard/240/cps/a.jpg"/>')
  ).toBe("https://ichef.bbci.co.uk/ace/standard/976/cps/a.jpg");
  expect(
    photoOf('<media:thumbnail url="https://e.com/small.jpg"/><media:content url="https://e.com/big.jpg" medium="image"/>')
  ).toBe("https://e.com/big.jpg");
  expect(photoOf("")).toBeFalsy();
});
