import { ExternalLink, Loader2, X } from "lucide-react";
import type { SharedNotice } from "../lib/useSharedStory";

/** What a friend's link shows when it cannot open the story straight away. */
export default function SharedStoryNotice({
  notice,
  onRetry,
  onDismiss,
}: {
  notice: SharedNotice | null;
  onRetry: () => void;
  onDismiss: () => void;
}) {
  if (!notice) return null;

  if (notice.kind === "loading") {
    return (
      <div
        role="status"
        data-testid="shared-story-loading"
        className="fixed inset-0 z-50 flex flex-col items-center justify-center gap-3 bg-canvas px-6 text-center"
      >
        <Loader2 className="size-6 animate-spin text-accent" aria-hidden />
        <p className="font-serif text-[1.15rem] font-semibold">Opening the story…</p>
      </div>
    );
  }

  const gone = notice.kind === "gone";

  return (
    <aside
      role="status"
      data-testid="shared-story-notice"
      data-kind={notice.kind}
      className="mb-4 rounded-card border border-line bg-surface p-3"
    >
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="text-[0.8rem] font-medium text-muted">
            {gone
              ? "This shared story is no longer on Preflight."
              : "We couldn't open the shared story. Check your connection and try again."}
          </p>
          {gone && notice.title && (
            <p className="mt-1 font-serif text-[1.1rem] leading-snug font-semibold">
              {notice.title}
            </p>
          )}
        </div>
        <button
          type="button"
          aria-label="Dismiss"
          data-testid="shared-story-dismiss"
          onClick={onDismiss}
          className="-mt-1.5 -mr-1.5 grid size-11 shrink-0 place-items-center rounded-full text-muted transition-colors hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
        >
          <X className="size-4" aria-hidden />
        </button>
      </div>

      {gone ? (
        <>
          {notice.url && (
            <a
              href={notice.url}
              target="_blank"
              rel="noopener noreferrer"
              data-testid="shared-story-original"
              className="inline-flex min-h-11 max-w-full items-center gap-1.5 text-[0.88rem] font-semibold text-accent underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
            >
              <span className="truncate">
                Read the original{notice.sourceName ? ` at ${notice.sourceName}` : ""}
              </span>
              <ExternalLink className="size-3.5 shrink-0" aria-hidden />
            </a>
          )}
          <p className="text-[0.8rem] text-muted">Or try one of today's stories below.</p>
        </>
      ) : (
        <button
          type="button"
          data-testid="shared-story-retry"
          onClick={onRetry}
          className="mt-1 inline-flex min-h-11 items-center rounded-full border border-line px-4 text-[0.85rem] font-semibold transition-colors hover:border-accent/50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
        >
          Try again
        </button>
      )}
    </aside>
  );
}
