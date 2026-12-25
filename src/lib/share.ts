import { useCallback, useState } from "react";
import { trackEvent } from "./analytics";
import { hasStoryPage, webUrl } from "./sharedStory";
import type { SupportSurface } from "./support";

/**
 * Issue — "Share Preflight" beside the support link.
 *
 * Sharing is the one call to action that is always safe to offer: it needs no
 * account, no URL policy and no network, so it renders even when
 * `VITE_SUPPORT_URL` is unset. Native Web Share is used when the browser has it;
 * everything else copies the plain product URL to the clipboard and says so.
 *
 * Privacy: only a fixed `method` and `surface` label are ever counted — never
 * the shared text, the clipboard contents or a recipient.
 */

export const SHARE_URL = "https://pre-flight.in";
export const SHARE_TITLE = "Preflight";
export const SHARE_TEXT =
  "Pack a fresh offline magazine before your next flight — free, no ads, no sign-up.";
export const SHARE_COPIED_MESSAGE = "Link copied — ready to share.";
export const SHARE_FAILED_MESSAGE = "This browser could not share the link.";

export type ShareMethod = "native" | "clipboard";
export type ShareOutcome = ShareMethod | "cancelled" | "failed";

/** The narrow slice of `navigator` this module needs (and tests can fake). */
export interface ShareNavigator {
  share?: (data: { title: string; text: string; url: string }) => Promise<void>;
  clipboard?: {
    writeText?: (text: string) => Promise<void>;
  };
}

type TrackFn = (name: string, props: Record<string, unknown>) => unknown;

export interface ShareOptions {
  /** Test seam: defaults to the real `navigator`. */
  navigator?: ShareNavigator;
  /** Test seam: defaults to `trackEvent`. */
  track?: TrackFn;
}

export function shareData(): { title: string; text: string; url: string } {
  return { title: SHARE_TITLE, text: SHARE_TEXT, url: SHARE_URL };
}

/** A dismissed OS share sheet is not a failure — it is "nothing happened". */
function isAbort(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    (error as { name?: unknown }).name === "AbortError"
  );
}

function defaultNavigator(): ShareNavigator | undefined {
  return typeof navigator === "undefined"
    ? undefined
    : (navigator as unknown as ShareNavigator);
}

/**
 * Share the app, native sheet first and clipboard second.
 *
 * `cancelled` (the traveller closed the OS sheet) emits nothing and shows no
 * message. `failed` means neither route was available, so the caller can stay
 * quiet rather than claim a link was copied.
 */
export async function sharePreflight(
  surface: SupportSurface,
  options: ShareOptions = {}
): Promise<ShareOutcome> {
  const track: TrackFn = options.track ?? ((name, props) => trackEvent(name, props));
  const outcome = await deliver(shareData(), options.navigator ?? defaultNavigator());
  if (outcome === "native" || outcome === "clipboard") {
    void track("app_shared", { method: outcome, surface });
  }
  return outcome;
}

/** Native sheet first, clipboard second. The clipboard gets the bare link. */
async function deliver(
  data: { title: string; text: string; url: string },
  nav: ShareNavigator | undefined
): Promise<ShareOutcome> {
  if (typeof nav?.share === "function") {
    try {
      await nav.share(data);
      return "native";
    } catch (error) {
      if (isAbort(error)) return "cancelled";
      // Anything else falls through: the clipboard is still a useful answer.
    }
  }

  const writeText = nav?.clipboard?.writeText;
  if (typeof writeText !== "function") return "failed";

  try {
    await writeText.call(nav?.clipboard, data.url);
    return "clipboard";
  } catch {
    return "failed";
  }
}

/** Where in the reader a story was shared from. */
export type StoryShareSurface = "reader_bar" | "story_end";

export interface ShareableStory {
  id: string;
  title: string;
  sourceName: string;
  /** The publisher's own address. */
  url: string;
  fromMyFeeds: boolean;
  packedAt: number;
}

/**
 * What a story share sends: the headline, the publisher and a link.
 *
 * The link opens the story on Preflight. A My Feeds story only exists on this
 * device, and an old saved one has been forgotten by the build, so those send
 * the publisher's address instead, with a mention of Preflight.
 */
export function storyShareData(
  story: ShareableStory,
  now?: number
): { title: string; text: string; url: string } {
  const headline = story.sourceName ? `${story.title} (${story.sourceName})` : story.title;
  const original = webUrl(story.url);

  if (!hasStoryPage(story, now) && original) {
    return { title: story.title, text: `${headline}, via Preflight`, url: original };
  }
  return { title: story.title, text: headline, url: `${SHARE_URL}/s/${story.id}/` };
}

/** Share one story. Counts only the method and the button, never the story. */
export async function shareStory(
  story: ShareableStory,
  surface: StoryShareSurface,
  options: ShareOptions = {}
): Promise<ShareOutcome> {
  const track: TrackFn = options.track ?? ((name, props) => trackEvent(name, props));
  const outcome = await deliver(
    storyShareData(story),
    options.navigator ?? defaultNavigator()
  );
  if (outcome === "native" || outcome === "clipboard") {
    void track("story_shared", { method: outcome, surface });
  }
  return outcome;
}

export interface ShareLinkState {
  /** False when the browser offers neither a share sheet nor a clipboard. */
  canShare: boolean;
  message: string | null;
  onShare: () => void;
}

/** One quiet inline status per surface; the tap itself never blocks the UI. */
export function useSharePreflight(surface: SupportSurface): ShareLinkState {
  const nav = defaultNavigator();
  const canShare =
    typeof nav?.share === "function" || typeof nav?.clipboard?.writeText === "function";
  const [message, setMessage] = useState<string | null>(null);

  const onShare = useCallback(() => {
    void sharePreflight(surface).then((outcome) => {
      if (outcome === "clipboard") setMessage(SHARE_COPIED_MESSAGE);
      else if (outcome === "failed") setMessage(SHARE_FAILED_MESSAGE);
      else if (outcome === "native") setMessage(null);
    });
  }, [surface]);

  return { canShare, message, onShare };
}
