import { expect, test } from "@playwright/test";
import { JSDOM } from "jsdom";
import { parseRssFeed } from "../scripts/adapters/rss.mjs";
import {
  LATER_PHOTO,
  EXTRA_PHOTO_BYTES,
  SMALL_PHOTO,
  PHOTO_LIMIT,
  isPictureList,
  keepFirstPhotos,
  localizeStoryPhotos,
} from "../scripts/picture-lists.mjs";

/** Every story keeps its photos, the later ones smaller (pure Node). */

const body = (html: string) => new JSDOM(`<body>${html}</body>`).window.document.body;

/** The shape Bored Panda ships: heading, photo, credit, sometimes article text. */
const list = (count: number) =>
  `<p>Intro.</p>${Array.from(
    { length: count },
    (_, i) =>
      `<h2>#${i + 1} Caption ${i + 1}</h2><img src="/p${i + 1}.jpg"><p>© Photo: <a href="https://x.test">someone</a></p>${i % 3 === 2 ? `<p>Article text ${i + 1}.</p>` : ""}`
  ).join("")}`;

async function pack(
  root: Element,
  extra: { title?: string; fail?: number[]; used?: number; bytes?: number } = {}
) {
  const calls: Array<{ n: number; width?: number; quality?: number }> = [];
  const extraBudget = { usedBytes: extra.used ?? 0 };
  const result = await localizeStoryPhotos(root, {
    title: extra.title ?? "Seventy things",
    sourceName: "Bored Panda",
    articleUrl: "https://example.com/list/",
    extraBudget,
    sourceOf: (img) => img.getAttribute("src"),
    save: async (url, options) => {
      const n = Number(/p(\d+)\.jpg/.exec(url)?.[1]);
      calls.push({ n, ...options });
      return extra.fail?.includes(n)
        ? null
        : { publicPath: `./data/images/${n}.webp`, bytes: extra.bytes ?? 10 };
    },
  });
  return { ...result, calls, extraBudget };
}

const headings = (root: Element) => [...root.querySelectorAll("h2")].map((h) => h.textContent);

test("a list keeps every photo up to the limit, the later ones smaller", async () => {
  const root = body(list(PHOTO_LIMIT));
  const { imageUrls, calls, imageBytes, extraBudget } = await pack(root);

  expect(imageUrls).toHaveLength(PHOTO_LIMIT);
  expect(root.querySelectorAll("img")).toHaveLength(PHOTO_LIMIT);
  expect(headings(root)).toHaveLength(PHOTO_LIMIT);
  expect(calls[0]).toEqual({ n: 1 });
  expect(calls.slice(1, 10).every((call) => call.quality === LATER_PHOTO.quality)).toBe(true);
  expect(calls.slice(10).every((call) => call.quality === SMALL_PHOTO.quality)).toBe(true);
  expect([calls[9].width, calls[10].width]).toEqual([720, 560]);
  expect([imageBytes, extraBudget.usedBytes]).toEqual([1000, 940]);
  expect(root.textContent).not.toContain("See the rest");
});

test("an entry whose photo failed goes with it, but the article text stays", async () => {
  const root = body(list(12));
  await pack(root, { fail: [3, 5] });

  expect(headings(root)).not.toContain("#3 Caption 3");
  expect(headings(root)).not.toContain("#5 Caption 5");
  expect(headings(root)).toHaveLength(10);
  expect(root.textContent?.match(/©/g)).toHaveLength(10);
  expect(root.textContent).toContain("Article text 3.");
});

test("a list past the limits ends with a link to the rest", async () => {
  const long = body(list(PHOTO_LIMIT + 5));
  expect((await pack(long)).imageUrls).toHaveLength(PHOTO_LIMIT);
  expect(headings(long)).toHaveLength(PHOTO_LIMIT);
  expect(long.lastElementChild?.outerHTML).toBe(
    '<p><a href="https://example.com/list/">See the rest at Bored Panda</a></p>'
  );

  // The shared allowance for lists is spent: this one keeps the usual six.
  const late = body(list(30));
  expect((await pack(late, { used: EXTRA_PHOTO_BYTES })).imageUrls).toHaveLength(6);
  expect(headings(late)).toHaveLength(6);
  expect(late.textContent).toContain("See the rest at Bored Panda");
});

test("when the first photo fails, the next one takes the full-quality spot", async () => {
  const { calls } = await pack(body(list(9)), { fail: [1] });
  expect(calls.slice(0, 3)).toEqual([{ n: 1 }, { n: 2 }, { n: 3, ...LATER_PHOTO }]);
});

test("if no photo could be saved, the text is left whole", async () => {
  const root = body(list(9));
  await pack(root, { fail: [1, 2, 3, 4, 5, 6, 7, 8, 9] });
  expect(headings(root)).toHaveLength(9);
});

test("text-only entries in a mixed list are kept", async () => {
  const root = body(`${list(9)}<h2>#10 A story in words</h2><p>Told in text only.</p>`);
  await pack(root);
  expect(headings(root)).toContain("#10 A story in words");
});

test("an ordinary story keeps every photo and all its text", async () => {
  const html = Array.from({ length: 15 }, (_, i) => `<h2>Part ${i}</h2><img src="/p${i + 1}.jpg">`);
  const root = body(html.join(""));
  const { imageUrls } = await pack(root);
  expect(imageUrls).toHaveLength(15);
  expect(root.querySelectorAll("img")).toHaveLength(15);

  // Even with the shared allowance spent, it keeps six and all of its text.
  const late = body(html.join(""));
  expect((await pack(late, { used: EXTRA_PHOTO_BYTES })).imageUrls).toHaveLength(6);
  expect(headings(late)).toHaveLength(15);
  expect(late.textContent).not.toContain("See the rest");
});

test("recognises a photo round-up by its title, never a short story", () => {
  const photos = '<img src="/a.jpg">'.repeat(26);
  expect(isPictureList(body(photos), "The 26 best sports photos of 2026")).toBe(true);
  expect(isPictureList(body(photos), "Our travel discoveries")).toBe(false);
  expect(isPictureList(body(list(7)))).toBe(false);
  expect(isPictureList(body(list(8)))).toBe(true);
});

test("a feed that lists one photo at several sizes gives its widest", () => {
  const item = (media: string) =>
    parseRssFeed(
      `<rss xmlns:media="http://search.yahoo.com/mrss/"><channel><item><title>T</title><link>https://example.com/a</link><description>Body</description>${media}</item></channel></rss>`
    )[0]?.imageUrl;

  expect(
    item(
      '<media:content width="140" url="https://i.guim.co.uk/a?width=140&amp;s=1"/><media:content width="700" url="https://i.guim.co.uk/a?width=700&amp;s=2"/><media:content width="460" url="https://i.guim.co.uk/a?width=460&amp;s=3"/><media:content medium="video" width="1920" url="https://example.com/v.mp4"/>'
    )
  ).toBe("https://i.guim.co.uk/a?width=700&s=2");
  expect(
    item('<media:content url="https://e.com/1.jpg"/><media:content url="https://e.com/2.jpg"/>')
  ).toBe("https://e.com/1.jpg");
});

test("fewer photos: a list keeps six entries and links to the rest", () => {
  const options = { sourceName: "Bored Panda", articleUrl: "https://example.com/list/" };
  const root = body(list(20));
  keepFirstPhotos(root, options);
  expect(root.querySelectorAll("img")).toHaveLength(6);
  expect(headings(root)).toEqual([1, 2, 3, 4, 5, 6].map((n) => `#${n} Caption ${n}`));
  expect(root.textContent).toContain("Article text 18.");
  // Trimming a list the build had already cut short adds no second link.
  keepFirstPhotos(root, { ...options, limit: 5 });
  expect(root.textContent?.match(/See the rest at/g)).toHaveLength(1);
});

test("fewer photos: an ordinary story loses the photo and its caption, not its text", () => {
  const root = body(
    Array.from(
      { length: 9 },
      (_, i) =>
        `<h2>Part ${i}</h2><p>Text ${i}</p><figure><img src="/p${i}.jpg"><figcaption>Cap ${i}</figcaption></figure>`
    ).join("")
  );
  keepFirstPhotos(root, { sourceName: "X", articleUrl: "https://example.com/a/" });
  expect(root.querySelectorAll("img")).toHaveLength(6);
  expect(root.querySelectorAll("figure")).toHaveLength(6);
  expect(headings(root)).toHaveLength(9);
  expect(root.textContent).toContain("Text 8");
  expect(root.textContent).not.toContain("See the rest");
});

test("the build reports how much the photos past the sixth weigh", async () => {
  expect((await pack(body(list(20)))).extraBytes).toBe(140);
  expect((await pack(body(list(6)))).extraBytes).toBe(0);
});
