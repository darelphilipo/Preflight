import { JSDOM } from "jsdom";
import { expect, test } from "@playwright/test";
import { parseFeedXml } from "../src/lib/customFeedFetcher";
import { repairFeedXml, salvageFeedXml } from "../src/lib/feedRepair";

/**
 * Feeds as publishers really write them: broken XML that must still open, and
 * where each common platform puts a story's photo. The samples are modelled on
 * each platform's format; none is a copy of a live feed.
 */

const KEYS = ["window", "document", "DOMParser", "XMLSerializer"] as const;
const originals = KEYS.map((key) => Object.getOwnPropertyDescriptor(globalThis, key));

test.beforeEach(() => {
  const { window } = new JSDOM("", { url: "https://reader.example/" });
  const values = {
    window,
    document: window.document,
    DOMParser: window.DOMParser,
    XMLSerializer: window.XMLSerializer,
  };
  for (const key of KEYS) {
    Object.defineProperty(globalThis, key, { configurable: true, value: values[key] });
  }
});

test.afterEach(() => {
  KEYS.forEach((key, index) => {
    const original = originals[index];
    if (original) Object.defineProperty(globalThis, key, original);
    else delete (globalThis as Record<string, unknown>)[key];
  });
});

const FEED = "https://blog.example/feed";
const NS =
  'xmlns:content="http://purl.org/rss/1.0/modules/content/" xmlns:media="http://search.yahoo.com/mrss/" xmlns:itunes="http://www.itunes.com/dtds/podcast-1.0.dtd"';
const LINK = "<link>https://blog.example/one</link>";
const rss = (inner: string, attributes = NS) =>
  `<?xml version="1.0"?><rss version="2.0" ${attributes}><channel><title>Blog</title>${inner}</channel></rss>`;
const item = (inner: string) => `<item><title>One</title>${LINK}${inner}</item>`;
const read = (xml: string) => parseFeedXml(xml, FEED);
const photoOf = (inner: string) => read(rss(item(inner)))[0]?.feedPhoto;

test.describe("feeds that are not valid XML", () => {
  test("a bare & and HTML-only entities are repaired", () => {
    const [story] = read(
      rss(
        `<item><title>Q&A: Salt & vinegar&nbsp;caf&eacute; &bogus; &#8217;s</title><link>https://blog.example/?a=1&b=2</link><description><![CDATA[<p>Fish &amp; chips</p>]]></description></item>`
      )
    );
    expect(story.title).toBe("Q&A: Salt & vinegar caf\u00e9 &bogus; \u2019s");
    expect(story.url).toBe("https://blog.example/?a=1&b=2");
    expect(story.html).toContain("Fish &amp; chips");
  });

  test("junk around the feed, control characters and undeclared prefixes are tolerated", () => {
    const body = `<item><title>One\u0008</title>${LINK}<content:encoded><![CDATA[<p>Full text.</p>]]></content:encoded><dc:creator>Ada</dc:creator></item>`;
    const stories = read(`\n<br />Warning: old plugin\n${rss(body, "")}\n<script>track()</script>`);
    expect(stories).toHaveLength(1);
    expect(stories[0]).toMatchObject({ title: "One", byline: "Ada" });
    expect(stories[0].html).toContain("Full text.");
  });

  test("one broken story, or a feed cut off half way, costs only that part", () => {
    const good = (name: string) =>
      `<item><title>${name}</title><link>https://blog.example/${name}</link></item>`;
    const titles = (xml: string) => read(xml).map((story) => story.title).sort();

    expect(titles(rss(`${good("a")}<item><title>bad</b></i></item>${good("c")}`))).toEqual(["a", "c"]);
    expect(titles(rss(`${good("a")}${good("b")}<item><title>cut`).split("cut")[0])).toEqual(["a", "b"]);

    const [loose] = read(rss(item("<description><p>Loose<br>markup <b>here</p></description>")));
    expect(loose.html).toContain("Loose");
  });

  test("a web page is still not a feed, and repaired markup is still sanitized", () => {
    expect(read("<!doctype html><html><body><p>Hi & bye</p></body></html>")).toEqual([]);
    const [story] = read(
      rss(item("<description><p>A & B</p><script>x()</script><img src=x onerror=y()></description>"))
    );
    expect(story.html).toContain("A &amp; B");
    expect(story.html).not.toMatch(/script|onerror|<img/i);
  });

  test("a hostile feed of unclosed tags is given up on quickly", () => {
    // The scans themselves; the browser's parser copes with these on its own.
    const started = Date.now();
    for (const piece of ["<item><title>&", "<![CDATA[ & ", "<!-- & ", "<item><title>a</title>"]) {
      const hostile = `<rss><channel>${piece.repeat(70_000)}`;
      expect(salvageFeedXml(repairFeedXml(hostile, (entity) => entity), () => false)).toBeNull();
    }
    expect(Date.now() - started).toBeLessThan(5_000);
  });
});

test.describe("the photo for each story", () => {
  test("WordPress: the photo in the text, at a readable size", () => {
    const src = "https://blog.example/wp-content/uploads/a.jpg";
    expect(
      photoOf(
        `<content:encoded><![CDATA[<img src="https://pixel.wp.com/b.gif"><img width="1" height="1" src="https://t.example/p.gif"><figure><img src="${src}"></figure><p>Hi</p>]]></content:encoded>`
      )
    ).toBe(`${src}?w=1600`);
  });

  test("Guardian and BBC: the widest useful media tag, or a sharper thumbnail", () => {
    const sizes = [140, 460, 700]
      .map((width) => `<media:content width="${width}" url="https://i.guim.co.uk/a.jpg?width=${width}"/>`)
      .join("");
    expect(photoOf(sizes)).toBe("https://i.guim.co.uk/a.jpg?width=700");
    expect(
      photoOf('<media:thumbnail width="240" url="https://ichef.bbci.co.uk/ace/standard/240/cps/a.jpg"/>')
    ).toBe("https://ichef.bbci.co.uk/ace/standard/976/cps/a.jpg");
    expect(
      photoOf('<media:thumbnail width="240" url="https://ichef.bbci.co.uk/images/ic/240x135/p1.jpg"/>')
    ).toBe("https://ichef.bbci.co.uk/images/ic/960x540/p1.jpg");
  });

  test("Substack, NASA and podcasts: picture enclosures count, audio does not", () => {
    expect(photoOf('<enclosure url="https://cdn.example/a" type="image/jpeg" length="0"/>')).toBe(
      "https://cdn.example/a"
    );
    expect(photoOf('<enclosure url="https://cdn.example/a.jpg"/>')).toBe("https://cdn.example/a.jpg");
    expect(
      photoOf(
        '<enclosure url="https://cdn.example/a.mp3" type="audio/mpeg"/><itunes:image href="https://cdn.example/cover.jpg"/>'
      )
    ).toBe("https://cdn.example/cover.jpg");
  });

  test("YouTube: the thumbnail and description, not the video", () => {
    const [video] = read(
      `<feed xmlns="http://www.w3.org/2005/Atom" xmlns:media="http://search.yahoo.com/mrss/"><title>Channel</title><entry><id>yt:1</id><title>Video</title><link rel="alternate" href="https://www.youtube.com/watch?v=1"/><media:group><media:title>Other</media:title><media:content url="https://www.youtube.com/v/1" type="application/x-shockwave-flash" width="640"/><media:thumbnail url="https://i.ytimg.com/vi/1/hqdefault.jpg" width="480"/><media:description>About this video.</media:description></media:group></entry></feed>`
    );
    expect(video.title).toBe("Video");
    expect(video.feedPhoto).toBe("https://i.ytimg.com/vi/1/hqdefault.jpg");
    expect(video.html).toContain("About this video.");
  });

  test("relative and unusable addresses", () => {
    const body = (src: string) => `<description><![CDATA[<img src="${src}"><p>x</p>]]></description>`;
    expect(photoOf(body("/img/a.png"))).toBe("https://blog.example/img/a.png");
    expect(photoOf(body("data:image/png;base64,AAAA"))).toBeUndefined();
    expect(photoOf(body("https://blog.example/logo.svg"))).toBeUndefined();
    expect(photoOf("<description>No picture.</description>")).toBeUndefined();
  });
});

test("small print around a story is cleaned up", () => {
  const [story] = read(
    rss(
      `<item><title>&lt;em&gt;Big&lt;/em&gt; news &amp;amp; more</title>${LINK}<pubDate>Tue, 01 Dec 2026 10:00:00 CEST</pubDate><description><![CDATA[<p>Short intro [&#8230;]</p><p>The post <a href="/one">One</a> appeared first on <a href="/">Blog</a>.</p>]]></description><content:encoded><![CDATA[<p class="fixed" id="root">First.</p><p>Second <a href="/two">link</a>.</p><figure><img src="a.jpg"><figcaption>Caption</figcaption></figure><p>The post One appeared first on Blog.</p>]]></content:encoded></item>`
    )
  );
  expect(story.title).toBe("Big news & more");
  expect(story.excerpt).toBe("Short intro\u2026");
  expect(story.publishedAt).toBe("2026-12-01T08:00:00.000Z");
  expect(story.html).toContain('href="https://blog.example/two"');
  expect(story.html).not.toMatch(/class=|id=|Caption|appeared first/);
});
