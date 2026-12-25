import type { CatalogArticle } from "./flightPacker";

/**
 * Shared story links: `<base>s/<id>/`.
 *
 * `scripts/story-pages.mjs` writes one page (the app shell with the story's own
 * preview tags) and one `story.json` per story after every build. The app boots
 * on that address, reads the one small file and opens the story in the preview
 * reader, so a friend needs no download, account or install.
 */

const STORY_ID = /^[a-z0-9][a-z0-9-]{0,63}$/i;

/** The build remembers stories that left the catalog for longer than this. */
const LINK_MAX_AGE_MS = 14 * 24 * 60 * 60 * 1000;

export const SHARED_STORY_TIMEOUT_MS = 10_000;

export type SharedStoryResult =
  | { status: "story"; article: CatalogArticle; topicName: string }
  /** The story left the catalog. Title and link are known for a few weeks. */
  | { status: "gone"; title?: string; sourceName?: string; url?: string };

export function isStoryId(value: unknown): value is string {
  return typeof value === "string" && STORY_ID.test(value);
}

/** The story id in a `<base>s/<id>/` address, or `null` for any other page. */
export function sharedStoryIdFromPath(pathname: string, base: string): string | null {
  const root = base.endsWith("/") ? base : `${base}/`;
  if (!pathname.startsWith(`${root}s/`)) return null;

  const id = pathname.slice(root.length + 2).replace(/\/(?:index\.html)?$/, "");
  return isStoryId(id) ? id : null;
}

/** An http(s) address, or `undefined` for anything a link must never carry. */
export function webUrl(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  try {
    const url = new URL(value);
    return url.protocol === "https:" || url.protocol === "http:" ? url.href : undefined;
  } catch {
    return undefined;
  }
}

/** A story can be opened from a Preflight link only while the build knows it. */
export function hasStoryPage(story: {
  id: string;
  fromMyFeeds: boolean;
  packedAt: number;
}, now: number = Date.now()): boolean {
  return !story.fromMyFeeds && isStoryId(story.id) && now - story.packedAt < LINK_MAX_AGE_MS;
}

/** Read a `story.json` body. Anything unexpected counts as a story that left. */
export function parseSharedStory(raw: unknown, id: string): SharedStoryResult {
  const data = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const article = data.article as CatalogArticle | undefined;

  if (
    article &&
    article.id === id &&
    typeof article.title === "string" &&
    typeof article.html === "string"
  ) {
    return {
      status: "story",
      article,
      topicName: typeof data.topicName === "string" ? data.topicName : "",
    };
  }

  return {
    status: "gone",
    ...(typeof data.title === "string" ? { title: data.title } : {}),
    ...(typeof data.sourceName === "string" ? { sourceName: data.sourceName } : {}),
    ...(webUrl(data.url) ? { url: webUrl(data.url) } : {}),
  };
}

/**
 * Fetch one shared story. Rejects only when the network failed.
 *
 * A missing file answers with a 404 or, on a host with an app fallback, with the
 * app's own HTML; both mean the story is no longer known.
 */
export async function fetchSharedStory(
  url: string,
  id: string,
  signal: AbortSignal
): Promise<SharedStoryResult> {
  const response = await fetch(url, { signal, headers: { accept: "application/json" } });
  if (response.status === 404) return { status: "gone" };
  if (!response.ok) throw new Error(`Shared story responded with ${response.status}`);

  const text = await response.text();
  try {
    return parseSharedStory(JSON.parse(text), id);
  } catch {
    return { status: "gone" };
  }
}

/** Put the plain app address back once the shared story is no longer open. */
export function leaveSharedPath(): void {
  const base = import.meta.env.BASE_URL || "/";
  if (sharedStoryIdFromPath(window.location.pathname, base) === null) return;
  window.history.replaceState(window.history.state, "", `${base}${window.location.hash}`);
}
