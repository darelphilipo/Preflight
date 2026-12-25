import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { expect, test } from "@playwright/test";
import { JSDOM } from "jsdom";
import sharp from "sharp";
import {
  MAX_PAST_STORIES,
  buildStoryPages,
  readKnownStories,
  renderStoryPage,
  selectPastStories,
  writePastStories,
} from "../scripts/story-pages.mjs";
import { ALLOWED_ANALYTICS_EVENTS } from "../src/lib/analyticsEvents";
import { shareStory, storyShareData, type ShareableStory } from "../src/lib/share";
import { hasStoryPage, parseSharedStory, sharedStoryIdFromPath } from "../src/lib/sharedStory";

/** Shared story links: the pages each build writes and what a share sends (pure Node). */

const SHELL = await fs.readFile(path.resolve("index.html"), "utf-8");
const DAY = 24 * 60 * 60 * 1000;

const meta = (doc: Document, key: string) =>
  [...doc.querySelectorAll(`meta[property="${key}"], meta[name="${key}"]`)].map((node) =>
    node.getAttribute("content")
  );

const story = (extra: Partial<ShareableStory> = {}): ShareableStory => ({
  id: "abc123",
  title: "A quiet comet",
  sourceName: "NASA",
  url: "https://example.com/comet",
  fromMyFeeds: false,
  packedAt: Date.now(),
  ...extra,
});

test.describe("story preview pages", () => {
  test("replace the home page's preview tags and stay out of search", () => {
    const title = `Cats & "dogs" <script>alert(1)</script> $& $1`;
    const page = renderStoryPage(SHELL, {
      id: "abc123",
      title,
      sourceName: "BBC",
      excerpt: "First line.",
      url: "https://example.com/a?b=1&c=2",
      card: true,
    });
    const doc = new JSDOM(page).window.document;

    expect(doc.title).toBe(title);
    for (const key of ["og:title", "twitter:title"]) expect(meta(doc, key)).toEqual([title]);
    for (const key of ["description", "og:description", "twitter:description"]) {
      expect(meta(doc, key)).toEqual(["From BBC. First line."]);
    }
    expect(meta(doc, "og:url")).toEqual(["https://pre-flight.in/s/abc123/"]);
    expect(meta(doc, "og:image")).toEqual(["https://pre-flight.in/s/abc123/card.jpg"]);
    expect(meta(doc, "og:image:width")).toEqual(["840"]);
    expect(meta(doc, "robots")).toEqual(["noindex"]);
    expect(doc.querySelector('link[rel="canonical"], script[type="application/ld+json"]')).toBeNull();
    expect(page).not.toContain("<script>alert(1)");
    // Still the app: its mount point, theme script and entry module survive.
    expect(doc.querySelector("#root")).not.toBeNull();
    expect(doc.querySelector('script[type="module"]')).not.toBeNull();
    expect(page).toContain("preflight:theme");
    expect(page).toContain('href="https://example.com/a?b=1&amp;c=2"');
  });

  test("never link to an address that is not http(s)", () => {
    const page = renderStoryPage(SHELL, { id: "x", title: "T", url: "javascript:alert(1)" });
    expect(page).not.toContain("javascript:");
    expect(page).toContain("https://pre-flight.in/og-image.png");
  });

  test("a build writes current and past stories, with a JPEG preview photo", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "story-pages-"));
    const dataDir = path.join(root, "data");
    const distDir = path.join(root, "dist");
    await fs.mkdir(path.join(dataDir, "topics"), { recursive: true });
    await fs.mkdir(path.join(dataDir, "images"));
    await fs.mkdir(distDir);
    await fs.writeFile(path.join(distDir, "index.html"), SHELL);
    await sharp({ create: { width: 840, height: 900, channels: 3, background: "#336699" } })
      .webp()
      .toFile(path.join(dataDir, "images", "p.webp"));

    const writeTopic = (ids: string[]) =>
      fs.writeFile(
        path.join(dataDir, "topics", "tech.json"),
        JSON.stringify({
          topic: { id: "tech", name: "Tech" },
          articles: ids.map((id) => ({
            id,
            title: `Story ${id}`,
            sourceName: "Src",
            url: `https://example.com/${id}`,
            html: "<p>Body</p>",
            heroImage: id === "two" ? "./data/images/p.webp" : null,
          })),
        })
      );

    try {
      await writeTopic(["one", "two"]);
      const known = await readKnownStories(dataDir);
      await writeTopic(["two", "../evil"]);
      expect(await writePastStories(dataDir, known)).toBe(1);

      expect(await buildStoryPages({ distDir, dataDir })).toEqual({ current: 1, cards: 1, past: 1 });
      const read = async (id: string) =>
        JSON.parse(await fs.readFile(path.join(distDir, "s", id, "story.json"), "utf-8"));
      expect(parseSharedStory(await read("two"), "two")).toMatchObject({
        status: "story",
        topicName: "Tech",
        article: { id: "two", html: "<p>Body</p>" },
      });
      expect(parseSharedStory(await read("one"), "one")).toEqual({
        status: "gone",
        title: "Story one",
        sourceName: "Src",
        url: "https://example.com/one",
      });
      expect(await sharp(path.join(distDir, "s", "two", "card.jpg")).metadata()).toMatchObject({
        format: "jpeg",
        width: 840,
        height: 440,
      });
      expect((await fs.readdir(path.join(distDir, "s"))).sort()).toEqual(["one", "two"]);
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  });

  test("past stories expire, stay capped and give way to a returning story", () => {
    const now = 100 * DAY;
    const known = (id: string, days: number) => ({
      id,
      title: id,
      sourceName: "",
      url: "",
      lastSeen: now - days * DAY,
    });
    expect(
      selectPastStories(
        [known("old", 31), known("b", 5), known("a", 1), known("b", 9), known("back", 1)],
        new Set(["back"]),
        now
      ).map((entry) => [entry.id, (now - entry.lastSeen) / DAY])
    ).toEqual([["a", 1], ["b", 5]]);

    const many = Array.from({ length: MAX_PAST_STORIES + 5 }, (_, i) => known(`s${i}`, 1));
    expect(selectPastStories(many, new Set(), now)).toHaveLength(MAX_PAST_STORIES);
  });
});

test.describe("what a story share sends", () => {
  test("a catalog story links to Preflight", () => {
    expect(storyShareData(story())).toEqual({
      title: "A quiet comet",
      text: "A quiet comet (NASA)",
      url: "https://pre-flight.in/s/abc123/",
    });
  });

  test("a My Feeds or long-saved story links to the publisher", () => {
    const original = {
      title: "A quiet comet",
      text: "A quiet comet (NASA), via Preflight",
      url: "https://example.com/comet",
    };
    expect(storyShareData(story({ fromMyFeeds: true }))).toEqual(original);
    expect(storyShareData(story({ packedAt: Date.now() - 15 * DAY }))).toEqual(original);
    expect(hasStoryPage({ id: "abc123", fromMyFeeds: false, packedAt: Date.now() })).toBe(true);
  });

  test("counts the method and button only, and nothing when dismissed", async () => {
    const events: unknown[] = [];
    const track = (name: string, props: Record<string, unknown>) => events.push({ name, props });
    const abort = async () => {
      throw Object.assign(new Error("no"), { name: "AbortError" });
    };
    await expect(
      shareStory(story(), "story_end", { navigator: { share: abort }, track })
    ).resolves.toBe("cancelled");
    expect(events).toEqual([]);

    await shareStory(story(), "reader_bar", { navigator: { share: async () => {} }, track });
    expect(events).toEqual([
      { name: "story_shared", props: { method: "native", surface: "reader_bar" } },
    ]);
    expect(ALLOWED_ANALYTICS_EVENTS).toEqual(
      expect.arrayContaining(["story_shared", "shared_story_opened"])
    );
  });
});

test("only a real story address is read as one", () => {
  expect(sharedStoryIdFromPath("/s/abc-1/", "/")).toBe("abc-1");
  expect(sharedStoryIdFromPath("/s/abc", "/")).toBe("abc");
  expect(sharedStoryIdFromPath("/preflight/s/abc/index.html", "/preflight/")).toBe("abc");
  for (const wrong of ["/", "/s/", "/s/a/b/", "/s/%2e%2e/", "/s/a.b/", "/x/s/abc/"]) {
    expect(sharedStoryIdFromPath(wrong, "/")).toBeNull();
  }
  expect(parseSharedStory({ url: "javascript:alert(1)" }, "x")).toEqual({ status: "gone" });
  expect(parseSharedStory({ article: { id: "y", title: "T", html: "" } }, "x")).toEqual({
    status: "gone",
  });
});
