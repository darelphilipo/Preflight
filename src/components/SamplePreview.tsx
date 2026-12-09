import { ArrowRight, ChevronDown } from "lucide-react";
import type { CatalogArticle } from "../lib/flightPacker";
import { previewReadMinutes } from "../lib/preview";

/**
 * Issue — "Peek inside before packing".
 *
 * Cold visitors cannot see what Preflight reads like before they commit to a
 * download. This quiet block sits under the primary CTA and shows three real
 * stories from the topics already selected — source, reading time, serif
 * headline, one line of standfirst and a `Preview →` affordance. Nothing is
 * downloaded ahead of the tap: the stories come from the topic JSON alone, so no
 * photo is pulled until the traveller actually packs.
 *
 * Once an edition is on the device the block folds into one quiet row, so a
 * returning traveller's handoff stays the loudest thing on the card.
 */

export type SamplePreviewProps = {
  stories: CatalogArticle[];
  loading: boolean;
  /** An edition already exists on this device — the block waits folded. */
  collapsed: boolean;
  expanded: boolean;
  onToggle: () => void;
  onOpen: (article: CatalogArticle) => void;
};

export default function SamplePreview({
  stories,
  loading,
  collapsed,
  expanded,
  onToggle,
  onOpen,
}: SamplePreviewProps) {
  // Offline with nothing cached: say nothing rather than promise a peek.
  if (!loading && stories.length === 0) return null;

  const showCards = !collapsed || expanded;

  return (
    <section
      aria-labelledby="sample-preview-heading"
      data-testid="sample-preview"
      data-collapsed={collapsed && !expanded ? "true" : "false"}
      data-state={loading && stories.length === 0 ? "loading" : "ready"}
      className="rounded-card border border-line bg-surface p-3"
    >
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <h2
            id="sample-preview-heading"
            className="font-serif text-[1.02rem] leading-tight font-semibold tracking-tight"
          >
            Peek inside before packing
          </h2>
          <p className="mt-0.5 text-[0.8rem] leading-snug text-muted">
            Three real stories from your topics — no download yet.
          </p>
        </div>

        {collapsed && (
          <button
            type="button"
            data-testid="preview-toggle"
            aria-expanded={expanded}
            aria-controls="sample-preview-cards"
            onClick={onToggle}
            className="inline-flex min-h-11 shrink-0 items-center gap-1 rounded-full border border-line px-3 text-[0.8rem] font-medium text-muted transition-colors hover:bg-surface-2 hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
          >
            {expanded ? "Hide" : "Show"}
            <ChevronDown
              aria-hidden
              className={`size-4 transition-transform ${expanded ? "rotate-180" : ""}`}
            />
          </button>
        )}
      </div>

      {showCards && (
        <div id="sample-preview-cards" className="mt-2 space-y-1.5">
          {stories.length === 0 ? (
            <p
              data-testid="preview-loading"
              className="px-1 py-2 text-[0.82rem] leading-relaxed text-muted"
            >
              Choosing a few stories…
            </p>
          ) : (
            stories.map((article) => (
              <button
                key={article.id}
                type="button"
                data-testid={`preview-card-${article.id}`}
                aria-label={`Preview ${article.title}`}
                onClick={() => onOpen(article)}
                className="group flex min-h-11 w-full items-start gap-3 rounded-xl border border-line bg-canvas px-3 py-2.5 text-left transition-colors hover:border-accent/50 hover:bg-surface-2 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
              >
                <span className="min-w-0 flex-1">
                  <span className="block text-[0.72rem] font-semibold uppercase tracking-[0.12em] text-muted">
                    {article.sourceName}
                    {" · "}
                    {previewReadMinutes(article)} min read
                  </span>
                  <span className="mt-1 block font-serif text-[0.98rem] leading-[1.25] font-semibold text-balance">
                    {article.title}
                  </span>
                  {article.excerpt && (
                    <span className="mt-1 block truncate text-[0.82rem] leading-snug text-muted">
                      {article.excerpt}
                    </span>
                  )}
                </span>
                <span className="mt-0.5 inline-flex shrink-0 items-center gap-1 text-[0.75rem] font-semibold text-accent">
                  Preview
                  <ArrowRight className="size-3.5" aria-hidden />
                </span>
              </button>
            ))
          )}
        </div>
      )}
    </section>
  );
}
