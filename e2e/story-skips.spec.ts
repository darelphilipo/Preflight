import { readFileSync } from "node:fs";
import path from "node:path";
import { expect, test } from "@playwright/test";
import {
  MAX_FAILED_PAGES_PER_HOST,
  createPageFetcher,
  isTemporaryFailure,
  nprTextBody,
  nprTextUrl,
  retryOnce,
} from "../scripts/article-page.mjs";
import { findOfflineValueSignals, findPromoSignals } from "../scripts/promo-patterns.mjs";
import { headlineSkipReason, storySkipReason, wordFloor } from "../scripts/skip-rules.mjs";

/** Which stories the build skips, and why (pure Node, no network). */

const NPR = "https://www.npr.org/2026/12/25/g-s1-161111/trump-us-china-computing-chips";
const NPR_TEXT = "https://text.npr.org/g-s1-161111";
const timeout = () => new Error("The operation was aborted due to timeout");

function fetcherFor(answers: Record<string, Array<string | Error>>) {
  const calls: string[] = [];
  const fetchPage = createPageFetcher(
    async (url) => {
      calls.push(url);
      const answer = answers[url]?.shift() ?? new Error("HTTP 404");
      if (answer instanceof Error) throw answer;
      return answer;
    },
    { wait: async () => undefined }
  );
  return { calls, fetchPage };
}

test.describe("story pages that fail to load", () => {
  test("a page that times out once is read on the second try", async () => {
    const { calls, fetchPage } = fetcherFor({ [NPR]: [timeout(), "<p>Full story</p>"] });
    expect(await fetchPage(NPR)).toEqual({ html: "<p>Full story</p>", isBody: false });
    expect(calls).toEqual([NPR, NPR]);
  });

  test("an NPR page that fails twice comes from its text-only site", async () => {
    const text = `<header>Text-Only Version</header><p class="slug-line">NPR</p>
      <div class="paragraphs-container"><hr><p>The full report.</p></div><footer>Terms</footer>`;
    const { calls, fetchPage } = fetcherFor({ [NPR]: [timeout(), timeout()], [NPR_TEXT]: [text] });
    expect(await fetchPage(NPR)).toEqual({ html: "<p>The full report.</p>", isBody: true });
    expect(calls).toEqual([NPR, NPR, NPR_TEXT]);
    expect(nprTextBody("<p>Not a story</p>")).toBe("");
  });

  test("an NPR text page loses its plugs, and a transcript that repeats the article", () => {
    const page = (article: string) => `<div class="paragraphs-container">
      <p><a href="/newsletter/news">Stay up to date with our newsletter.</a></p>${article}
      <hr> Related Story: <a href="/nx-s1-5948016">NPR</a> <hr>
      <h3>Transcript</h3><p>HOST: Spoken words.</p></div>`;
    const written = nprTextBody(page(`<p>${"Diesel fell again. ".repeat(60)}</p>`));
    expect(written).toContain("Diesel fell again.");
    expect(written).not.toMatch(/newsletter|Related Story|>NPR<|Transcript|Spoken words/);
    // A radio-only story has nothing but its transcript, so that stays.
    expect(nprTextBody(page(""))).toContain("Spoken words.");
  });

  test("a refusal is not retried, and other sites have no text copy", async () => {
    const url = "https://www.atlasobscura.com/places/stone-bridge";
    const { calls, fetchPage } = fetcherFor({ [url]: [new Error("HTTP 403")] });
    await expect(fetchPage(url)).rejects.toThrow("HTTP 403");
    expect(calls).toEqual([url]);

    expect(isTemporaryFailure(new Error("HTTP 404"))).toBe(false);
    for (const message of ["HTTP 429", "HTTP 503", "fetch failed"]) {
      expect(isTemporaryFailure(new Error(message)), message).toBe(true);
    }
    expect(nprTextUrl("https://www.npr.org/sections/shots-health-news/2026/01/12/nx-s1-5668378/flu")).toBe(
      "https://text.npr.org/nx-s1-5668378"
    );
    expect(nprTextUrl(url)).toBeNull();
    expect(nprTextUrl("https://notnpr.org/2026/12/25/g-s1-161111/x")).toBeNull();
  });

  test("a site that keeps failing stops costing the build a second try", async () => {
    const pages = Array.from({ length: MAX_FAILED_PAGES_PER_HOST + 1 }, (_, i) => `https://slow.example/${i}`);
    const { calls, fetchPage } = fetcherFor(
      Object.fromEntries(pages.map((url) => [url, [timeout(), timeout()]]))
    );
    for (const url of pages) await expect(fetchPage(url)).rejects.toThrow("timeout");
    expect(calls).toHaveLength(MAX_FAILED_PAGES_PER_HOST * 2 + 1);
  });
});

test("a feed that fails to load gets one more try, a refused one does not", async () => {
  const wait = async () => undefined;
  const answers = (...list: Array<string | Error>) => {
    let calls = 0;
    const load = async () => {
      calls += 1;
      const answer = list.shift();
      if (typeof answer !== "string") throw answer;
      return answer;
    };
    return { load, calls: () => calls };
  };
  const blip = answers(new Error("fetch failed"), "<rss/>");
  expect(await retryOnce(blip.load, { wait })).toBe("<rss/>");
  const down = answers(new Error("fetch failed"), new Error("HTTP 503"), "<rss/>");
  await expect(retryOnce(down.load, { wait })).rejects.toThrow("HTTP 503");
  const gone = answers(new Error("HTTP 404"), "<rss/>");
  await expect(retryOnce(gone.load, { wait })).rejects.toThrow("HTTP 404");
  expect([blip.calls(), down.calls(), gone.calls()]).toEqual([2, 2, 1]);
});

test.describe("word floor", () => {
  test("a short story with several photos is kept", () => {
    const story = { text: "A pavilion of coloured light.", wordCount: 141, minWords: 150 };
    expect(storySkipReason({ ...story, photoCount: 5 })).toBeNull();
    expect(storySkipReason({ ...story, photoCount: 1 })).toBe("too short, needs 150 words");
    expect(storySkipReason({ ...story, wordCount: 40, photoCount: 5 })).toBe("too short, needs 80 words");
  });

  test("long reads and very low floors keep their own", () => {
    expect(wordFloor(450, 9)).toBe(450);
    expect(wordFloor(5, 9)).toBe(5);
  });
});

test.describe("selling versus reporting", () => {
  test("reporting on gift guides, sponsors and affiliate links is kept", () => {
    const title = "What to know about the affiliate link economy behind gift guide revenue and shop slop";
    const text =
      "We'd like to introduce you to the affiliate link economy. It works through tracking links called affiliate links. Black Friday sales rose, a bill sponsored by two senators says.";
    expect(headlineSkipReason({ title })).toBeNull();
    expect(storySkipReason({ text, wordCount: 1002, minWords: 120 })).toBeNull();
    // The deploy filter scans the whole body with the same patterns.
    expect(findPromoSignals(text)).toEqual([]);
    expect(headlineSkipReason({ title: "Black Friday sales rise as shoppers return" })).toBeNull();
  });

  test("shopping posts and disclosures are still skipped", () => {
    for (const title of [
      "The best Black Friday deals on headphones",
      "Our 2026 holiday gift guide",
      "Gift ideas for runners",
      "Prime Day: 20 deals worth your money",
    ]) {
      expect(headlineSkipReason({ title }), title).toBe("shopping post");
    }
    for (const text of [
      "This post contains affiliate links.",
      "We may earn a small commission on purchases.",
      "If you buy through our affiliate links we get paid.",
      "Great kettle (affiliate link).",
      "This article is sponsored.",
      "Sponsored by Acme. Kettles are great.",
    ]) {
      expect(storySkipReason({ text, wordCount: 900, minWords: 120 }), text).toBeTruthy();
    }
  });
});

test.describe("nothing to read offline", () => {
  test("meetups, crosswords and audio or video pages go, whatever their length", () => {
    for (const title of [
      "January London meetup",
      "August Boston meetup!",
      "CANCELLED May London meetup",
      "The Hindu Sunday crossword No. 88",
      "March by Elly Bangs (audio)",
      "Listen to the Latest ‘KFF Health News Minute’",
    ]) {
      expect(headlineSkipReason({ title }), title).toBeTruthy();
    }
    expect(headlineSkipReason({ title: "Seasonal depression", url: "https://psyche.co/videos/seasonal" })).toBe(
      "video or live page"
    );
  });

  test("real stories with similar words are kept", () => {
    for (const title of [
      "How a meetup in a pub changed British science",
      "The woman who invented the crossword",
      "Listen to the forest",
      "Why we watch sad films",
      "What the quiz show scandal taught television",
    ]) {
      expect(headlineSkipReason({ title }), title).toBeNull();
      expect(findOfflineValueSignals({ title, html: "<p>Short.</p>" }), title).toEqual([]);
    }
  });

  test("a commission line in the footer does not cost a real story its place", () => {
    const text = `${"Real reporting. ".repeat(120)} We may earn commission from links on this page.`;
    expect(storySkipReason({ text, wordCount: 250, minWords: 120 })).toBeNull();
    expect(findPromoSignals(text)).toEqual([]);
  });

  test("the build itself drops a short watch or listen page", () => {
    const story = { title: "Listen: California Sues Over Withheld Funds", html: "<p>Audio.</p>", text: "Audio." };
    expect(storySkipReason({ ...story, wordCount: 260, minWords: 150 })).toBe("audio or video page");
    expect(storySkipReason({ ...story, wordCount: 900, minWords: 150 })).toBeNull();
  });

  test("a quiz stub goes, but a quiz with its answers stays", () => {
    const ids = (title: string, words: number) =>
      findOfflineValueSignals({ title, html: "<p>Text.</p>", wordCount: words }).map((signal) => signal.id);
    expect(ids("Who will reign supreme in our Christmas quiz tournament?", 142)).toEqual(["online-quiz"]);
    expect(ids("Around the world in 50 cities: the big Christmas travel quiz", 629)).toEqual([]);
    expect(ids("Watch: A Bowel Disease Often Kills Babies.", 194)).toEqual(["watch-or-listen"]);
  });
});

test("the build logs each skipped story and no longer reads NPR Shots", () => {
  const root = process.cwd();
  const builder = readFileSync(path.join(root, "scripts/build-feeds.mjs"), "utf8");
  expect(builder).toContain("[story-skipped]");
  expect(readFileSync(path.join(root, "feeds.json"), "utf8")).not.toContain("npr-shots");
});
