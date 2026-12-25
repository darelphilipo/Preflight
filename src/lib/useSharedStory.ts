import { useCallback, useEffect, useRef, useState } from "react";
import { trackEvent } from "./analytics";
import { resolveCatalogUrl } from "./flightPacker";
import { previewStoryOf } from "./preview";
import {
  SHARED_STORY_TIMEOUT_MS,
  fetchSharedStory,
  leaveSharedPath,
  type SharedStoryResult,
} from "./sharedStory";

export type SharedNotice =
  | { kind: "loading" }
  /** The request failed; the link itself may still be good. */
  | { kind: "error" }
  | ({ kind: "gone" } & Omit<Extract<SharedStoryResult, { status: "gone" }>, "status">);

/**
 * Resolve a friend's story link once: open the story, or explain what happened.
 *
 * Counts only whether the link still held a story, never which one.
 */
export function useSharedStory({
  id,
  onStory,
  onResolved,
}: {
  id: string | null;
  onStory: (story: ReturnType<typeof previewStoryOf>) => void;
  onResolved?: () => void;
}): { notice: SharedNotice | null; onRetry: () => void; onDismiss: () => void } {
  const [notice, setNotice] = useState<SharedNotice | null>(id ? { kind: "loading" } : null);
  const [attempt, setAttempt] = useState(0);
  const callbacks = useRef({ onStory, onResolved });
  callbacks.current = { onStory, onResolved };

  useEffect(() => {
    if (!id) return;

    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), SHARED_STORY_TIMEOUT_MS);
    let live = true;
    setNotice({ kind: "loading" });

    fetchSharedStory(resolveCatalogUrl(`./s/${id}/story.json`), id, controller.signal)
      .then((result) => {
        if (!live) return;
        if (result.status === "story") {
          setNotice(null);
          callbacks.current.onStory(previewStoryOf(result.article, result.topicName));
        } else {
          const { status: _status, ...details } = result;
          setNotice({ kind: "gone", ...details });
          leaveSharedPath();
        }
        void trackEvent("shared_story_opened", { result: result.status });
        callbacks.current.onResolved?.();
      })
      .catch(() => {
        if (live) setNotice({ kind: "error" });
      })
      .finally(() => window.clearTimeout(timer));

    return () => {
      live = false;
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [id, attempt]);

  // The address keeps `/s/<id>/` while the story is open, so a phone that
  // discards the tab reopens it. Stepping back out returns to the plain address.
  useEffect(() => {
    const onPop = () => {
      if (!window.location.hash.includes("~")) leaveSharedPath();
    };
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);

  const onRetry = useCallback(() => setAttempt((count) => count + 1), []);
  const onDismiss = useCallback(() => {
    setNotice(null);
    leaveSharedPath();
    callbacks.current.onResolved?.();
  }, []);

  return { notice, onRetry, onDismiss };
}
