/**
 * Fetch a story's own page, with a second try.
 *
 * NPR's pages time out now and then, which left a one-line summary that was
 * then dropped as too short. A timeout, a lost connection or a busy server gets
 * one more try. NPR also has a text-only site, used when both tries fail.
 */

import { JSDOM } from "jsdom";

export const PAGE_RETRY_DELAY_MS = 1500;
/** Stop retrying a site after this many pages failed twice, to keep builds quick. */
export const MAX_FAILED_PAGES_PER_HOST = 3;
const WRITTEN_STORY_MIN_WORDS = 120;

/** Worth another try? A 403 or 404 will only say the same thing again. */
export function isTemporaryFailure(error) {
  const status = /^HTTP (\d{3})$/.exec(error?.message ?? "")?.[1];
  return !status || status === "429" || status.startsWith("5");
}

/** One more try after a temporary failure, for a feed that did not load. */
export async function retryOnce(load, { wait, delayMs = PAGE_RETRY_DELAY_MS }) {
  try {
    return await load();
  } catch (error) {
    if (!isTemporaryFailure(error)) throw error;
    await wait(delayMs);
    return load();
  }
}

/** The text-only copy of an NPR story, or `null` for any other address. */
export function nprTextUrl(url) {
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (!/^(?:www\.)?npr\.org$/.test(parsed.hostname)) return null;
  const id = parsed.pathname.split("/").find((part) => /^(?:nx-s1-|g-s1-)?\d{5,}$/.test(part));
  return id ? `https://text.npr.org/${id}` : null;
}

/**
 * The story inside a text-only NPR page, without its header, newsletter plugs
 * and "Related Story" links. The radio transcript stays only when it is the
 * whole story; below a written article it repeats it.
 */
export function nprTextBody(pageHtml) {
  const document = new JSDOM(pageHtml).window.document;
  const body = document.querySelector(".paragraphs-container");
  if (!body) return "";

  const transcript = [...body.querySelectorAll("h3")].find(
    (heading) => heading.textContent.trim() === "Transcript"
  );
  if (transcript) {
    const before = document.createRange();
    before.setStart(body, 0);
    before.setEndBefore(transcript);
    if (before.toString().trim().split(/\s+/).length >= WRITTEN_STORY_MIN_WORDS) {
      while (transcript.nextSibling) transcript.nextSibling.remove();
    }
    transcript.remove();
  }

  // "Related Story: <a>NPR</a>" is loose text between two rules.
  for (const node of [...body.childNodes]) {
    if (node.nodeType !== 3 || !/^\s*Related Story:\s*$/.test(node.textContent)) continue;
    if (node.nextSibling?.nodeName === "A") node.nextSibling.remove();
    node.remove();
  }
  for (const paragraph of body.querySelectorAll("p")) {
    const text = paragraph.textContent.trim();
    const link = paragraph.querySelector('a[href*="/newsletter"]');
    if (link && link.textContent.trim() === text) paragraph.remove();
  }
  body.querySelectorAll("hr").forEach((line) => line.remove());
  return body.textContent.trim() ? body.innerHTML.trim() : "";
}

/**
 * `load(url)` answers a page's HTML or throws. The result is a full page to
 * extract from, or `isBody: true` when it is already just the story.
 */
export function createPageFetcher(load, { wait, delayMs = PAGE_RETRY_DELAY_MS } = {}) {
  const pause = wait ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  const failedPages = new Map();

  return async function fetchPage(url) {
    const host = new URL(url).hostname;
    let failure;
    try {
      return { html: await load(url), isBody: false };
    } catch (error) {
      if (!isTemporaryFailure(error)) throw error;
      failure = error;
    }

    if ((failedPages.get(host) ?? 0) < MAX_FAILED_PAGES_PER_HOST) {
      await pause(delayMs);
      try {
        return { html: await load(url), isBody: false };
      } catch (error) {
        failure = error;
        failedPages.set(host, (failedPages.get(host) ?? 0) + 1);
      }
    }

    const textUrl = nprTextUrl(url);
    if (textUrl) {
      const html = nprTextBody(await load(textUrl));
      if (html) return { html, isBody: true };
    }
    throw failure;
  };
}
