import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type FormEvent,
} from "react";
import { Download, Loader2, Rss, Trash2, Upload, X } from "lucide-react";
import { trackEvent } from "../lib/analytics";
import {
  addCustomFeed,
  exportOpml,
  MAX_CUSTOM_FEEDS,
  normalizeFeedUrl,
  parseOpml,
  readCustomFeeds,
  removeCustomFeed,
  resolveRssProxyUrl,
  setCustomFeedEnabled,
  useCustomFeeds,
  type CustomFeed,
} from "../lib/customFeeds";
import { fetchCustomFeedResult } from "../lib/customFeedFetcher";
import { recordCustomFeedStats } from "../lib/customFeedStats";
import { useOverlayHistory } from "../lib/useOverlayHistory";

/**
 * v2.3c — the My Feeds sheet.
 *
 * One calm place to keep up to 25 of your own RSS/Atom feeds on this device.
 * A URL is validated through the optional HTTPS feed proxy before it is saved,
 * every saved row can be switched off or deleted, and the whole list can be
 * imported/exported as standard OPML 2.0. The public build ships without a
 * proxy, so the add/import controls are visibly disabled and make no network
 * request until `VITE_RSS_PROXY_URL` (or the E2E seam) is configured.
 *
 * History ownership lives here (key `preflightMyFeeds`); callers keep the
 * component mounted and toggle `open` so Back and in-app Close both work.
 */

type MyFeedsModalProps = {
  open: boolean;
  onOpen: () => void;
  onClose: () => void;
};

type StatusMessage = {
  text: string;
  tone: "info" | "error";
};

function feedHost(url: string): string {
  try {
    return new URL(url).hostname || url;
  } catch {
    return url;
  }
}

function validationMessageFor(code: string | undefined, status?: number): string {
  switch (code) {
    case "invalid-url":
      return "Enter a full http:// or https:// feed URL.";
    case "timeout":
      return "That feed took too long to answer.";
    case "too-large":
      return "That feed is too big to read.";
    case "invalid-xml":
      return "That page is not an RSS or Atom feed.";
    case "http":
      // The proxy's own refusals (`cloudflare/rss-proxy-worker.js`).
      if (status === 422) return validationMessageFor("invalid-xml");
      if (status === 413) return validationMessageFor("too-large");
      if (status === 504) return validationMessageFor("timeout");
      if (status === 429) return "Too many feed checks. Try again in a minute.";
      if (status === 502) return "Couldn't read that feed. Check the address or try later.";
      return status
        ? `That feed answered with an error (${status}).`
        : "That feed answered with an error.";
    case "network":
      return "Couldn't reach that feed.";
    case "aborted":
      return "Feed check was cancelled.";
    case "unconfigured":
      return "Custom feeds are not enabled in this copy of Preflight.";
    default:
      return "Couldn't read that feed.";
  }
}

export default function MyFeedsModal({ open, onOpen, onClose }: MyFeedsModalProps) {
  const dialogRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const restoreFocus = useRef<HTMLElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const feeds = useCustomFeeds();
  const proxyUrl = resolveRssProxyUrl();
  const configured = proxyUrl !== null;

  const [urlDraft, setUrlDraft] = useState("");
  const [validating, setValidating] = useState(false);
  const [status, setStatus] = useState<StatusMessage | null>(null);
  const [opmlStatus, setOpmlStatus] = useState<StatusMessage | null>(null);

  const sortedFeeds = useMemo(
    () => [...feeds].sort((a, b) => b.addedAt - a.addedAt),
    [feeds]
  );

  useOverlayHistory({
    open,
    stateKey: "preflightMyFeeds",
    onOpen,
    onClose,
  });

  // Focus enters the sheet and returns to whichever button opened it.
  useEffect(() => {
    if (!open) return;

    restoreFocus.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    closeRef.current?.focus();

    return () => restoreFocus.current?.focus?.();
  }, [open]);

  // Escape closes; Tab stays inside the sheet.
  useEffect(() => {
    if (!open) return;

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        onClose();
        return;
      }
      if (event.key !== "Tab" || !dialogRef.current) return;

      const focusable = Array.from(
        dialogRef.current.querySelectorAll<HTMLElement>(
          'button:not([disabled]), a[href], input:not([disabled]), [tabindex]:not([tabindex="-1"])'
        )
      );
      if (focusable.length === 0) return;

      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      } else if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      }
    };

    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [open, onClose]);

  // Lock the page behind the sheet without clobbering an outer sheet's lock.
  useEffect(() => {
    if (!open) return;

    const body = document.body;
    const previousOverflow = body.style.overflow;
    body.style.overflow = "hidden";
    return () => {
      body.style.overflow = previousOverflow;
    };
  }, [open]);

  const handleAdd = useCallback(
    async (event: FormEvent<HTMLFormElement>) => {
      event.preventDefault();
      if (!configured || validating) return;

      const normalized = normalizeFeedUrl(urlDraft);
      if (!normalized) {
        setStatus({
          text: "Enter a full http:// or https:// feed URL.",
          tone: "error",
        });
        void trackEvent("custom_feed_add_failed", { reason: "invalid_url" });
        return;
      }

      const existing = readCustomFeeds();
      if (existing.length >= MAX_CUSTOM_FEEDS) {
        setStatus({
          text: `You can save up to ${MAX_CUSTOM_FEEDS} feeds.`,
          tone: "error",
        });
        void trackEvent("custom_feed_add_failed", { reason: "cap" });
        return;
      }
      if (existing.some((feed) => feed.url === normalized)) {
        setStatus({ text: "That feed is already in your list.", tone: "error" });
        void trackEvent("custom_feed_add_failed", { reason: "duplicate" });
        return;
      }

      setValidating(true);
      setStatus({ text: "Checking that feed…", tone: "info" });

      try {
        const result = await fetchCustomFeedResult(
          { url: normalized },
          { timeoutMs: 8_000 }
        );

        if (!result.ok) {
          const code = result.error?.code ?? "network";
          setStatus({
            text: validationMessageFor(code, result.error?.status),
            tone: "error",
          });
          void trackEvent("custom_feed_add_failed", { reason: code });
          return;
        }

        const title =
          result.articles[0]?.sourceName?.trim() || feedHost(normalized);
        const added = addCustomFeed({ url: normalized, title });
        if (!added) {
          setStatus({
            text: "That feed could not be saved on this device.",
            tone: "error",
          });
          void trackEvent("custom_feed_add_failed", { reason: "save_failed" });
          return;
        }

        // The whole feed was just read, so the boarding card can size it now.
        recordCustomFeedStats([result]);
        setUrlDraft("");
        setStatus({
          text: `Added ${added.title}.`,
          tone: "info",
        });
        void trackEvent("custom_feed_added", { count: readCustomFeeds().length });
      } finally {
        setValidating(false);
      }
    },
    [configured, urlDraft, validating]
  );

  const handleToggle = useCallback((feed: CustomFeed) => {
    const next = !feed.enabled;
    if (!setCustomFeedEnabled(feed.id, next)) return;
    void trackEvent("custom_feed_toggled", {
      enabled: next,
      count: readCustomFeeds().length,
    });
  }, []);

  const handleDelete = useCallback((feed: CustomFeed) => {
    if (!removeCustomFeed(feed.id)) return;
    setStatus({ text: `Removed ${feed.title}.`, tone: "info" });
    void trackEvent("custom_feed_removed", {
      count: readCustomFeeds().length,
    });
  }, []);

  const handleOpmlFile = useCallback(
    async (event: ChangeEvent<HTMLInputElement>) => {
      const input = event.currentTarget;
      const file = input.files?.[0];
      if (!file || !configured) return;

      try {
        const xml = await file.text();
        const parsed = parseOpml(xml);
        if (parsed.length === 0) {
          setOpmlStatus({
            text: "No feeds found in that file.",
            tone: "error",
          });
          void trackEvent("opml_imported", { added: 0, skipped: 0, count: feeds.length });
          return;
        }

        let added = 0;
        for (const feed of parsed) {
          if (addCustomFeed(feed)) added += 1;
        }
        const skipped = parsed.length - added;
        setOpmlStatus({
          text:
            added > 0
              ? `Imported ${added} ${added === 1 ? "feed" : "feeds"}${
                  skipped > 0 ? ` — ${skipped} skipped.` : "."
                }`
              : "Those feeds are already in your list or the list is full.",
          tone: added > 0 ? "info" : "error",
        });
        void trackEvent("opml_imported", {
          added,
          skipped,
          count: readCustomFeeds().length,
        });
      } catch {
        setOpmlStatus({
          text: "Couldn't read that file.",
          tone: "error",
        });
      } finally {
        input.value = "";
      }
    },
    [configured, feeds.length]
  );

  const handleExportOpml = useCallback(() => {
    if (feeds.length === 0) return;

    const xml = exportOpml(
      feeds.map((feed) => ({
        title: feed.title,
        url: feed.url,
        ...(feed.folder ? { folder: feed.folder } : {}),
      }))
    );
    const blob = new Blob([xml], { type: "application/xml;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = "preflight-feeds.opml";
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1_000);

    setOpmlStatus({
      text: `Exported ${feeds.length} ${feeds.length === 1 ? "feed" : "feeds"}.`,
      tone: "info",
    });
    void trackEvent("opml_exported", { count: feeds.length });
  }, [feeds]);

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-[60] flex items-end justify-center sm:items-center">
      <div
        aria-hidden
        data-testid="my-feeds-backdrop"
        onClick={onClose}
        className="absolute inset-0 bg-ink/40 backdrop-blur-sm"
      />

      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="my-feeds-heading"
        data-testid="my-feeds-modal"
        className="relative max-h-[88dvh] w-full max-w-lg overflow-y-auto rounded-t-3xl border border-line bg-surface px-5 pt-4 pb-[calc(env(safe-area-inset-bottom,0px)+1.25rem)] text-ink shadow-[0_-18px_50px_-24px_rgba(0,0,0,0.55)] sm:mx-6 sm:rounded-card"
      >
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <p className="text-[0.75rem] font-semibold uppercase tracking-[0.16em] text-muted">
              Custom feeds
            </p>
            <h2
              id="my-feeds-heading"
              className="mt-1 font-serif text-[1.3rem] leading-tight font-semibold text-ink"
            >
              My Feeds
            </h2>
            <p className="mt-1 text-[0.78rem] leading-relaxed text-muted">
              Add your own RSS or Atom feeds. They stay on this device.
            </p>
          </div>
          <button
            ref={closeRef}
            type="button"
            data-testid="my-feeds-close"
            aria-label="Close My Feeds"
            onClick={onClose}
            className="inline-flex size-11 shrink-0 items-center justify-center rounded-full border border-line bg-surface text-ink transition-colors hover:bg-surface-2 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
          >
            <X className="size-4" aria-hidden />
          </button>
        </div>

        {!configured && (
          <p
            role="status"
            data-testid="my-feeds-disabled"
            className="mt-4 rounded-xl border border-dashed border-line bg-surface-2 px-3 py-3 text-[0.82rem] leading-relaxed text-muted"
          >
            Custom feeds are not enabled in this copy of Preflight.{" "}
            {feeds.length > 0
              ? "Your saved list can still be exported."
              : "Export unlocks once you save a feed."}
          </p>
        )}

        <form
          onSubmit={(event) => void handleAdd(event)}
          className="mt-4 rounded-2xl border border-line bg-surface p-4"
        >
          <label htmlFor="my-feeds-url" className="text-sm font-semibold">
            Feed URL
          </label>
          <p className="mt-0.5 text-[0.75rem] leading-relaxed text-muted">
            Paste an RSS or Atom address. It is checked before saving.
          </p>
          <div className="mt-2 flex flex-col gap-2 sm:flex-row">
            <input
              id="my-feeds-url"
              type="text"
              inputMode="url"
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              data-testid="my-feeds-url-input"
              value={urlDraft}
              onChange={(event) => setUrlDraft(event.target.value)}
              disabled={!configured || validating}
              placeholder="https://example.com/feed.xml"
              className="min-h-11 min-w-0 flex-1 rounded-xl border border-line bg-surface px-3 text-sm text-ink placeholder:text-muted focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent disabled:cursor-not-allowed disabled:opacity-55"
            />
            <button
              type="submit"
              data-testid="my-feeds-add"
              disabled={!configured || validating || urlDraft.trim().length === 0}
              className="inline-flex min-h-11 shrink-0 items-center justify-center gap-1.5 rounded-full border border-ink bg-ink px-4 text-[0.78rem] font-semibold text-canvas transition-opacity hover:opacity-85 disabled:cursor-not-allowed disabled:opacity-45 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
            >
              {validating && <Loader2 className="size-3.5 animate-spin" aria-hidden />}
              {validating ? "Checking…" : "Add feed"}
            </button>
          </div>
          {status && (
            <p
              role="status"
              aria-live="polite"
              data-testid="my-feeds-status"
              className={`mt-2 text-[0.78rem] leading-relaxed ${
                status.tone === "error" ? "text-accent" : "text-muted"
              }`}
            >
              {status.text}
            </p>
          )}
        </form>

        <section aria-labelledby="my-feeds-list-heading" className="mt-5">
          <div className="flex items-baseline justify-between gap-3">
            <h3
              id="my-feeds-list-heading"
              className="text-[0.75rem] font-semibold uppercase tracking-[0.14em] text-muted"
            >
              Your feeds
            </h3>
            <span
              data-testid="my-feeds-count"
              className="text-[0.75rem] font-medium tabular-nums text-muted"
            >
              {sortedFeeds.length} / {MAX_CUSTOM_FEEDS}
            </span>
          </div>

          {sortedFeeds.length > 0 ? (
            <ul data-testid="my-feeds-list" className="mt-2 space-y-2">
              {sortedFeeds.map((feed) => (
                <li
                  key={feed.id}
                  data-testid="my-feed-row"
                  data-feed-id={feed.id}
                  data-enabled={feed.enabled ? "true" : "false"}
                  className="flex items-center gap-3 rounded-xl border border-line bg-surface-2 px-3 py-2"
                >
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-semibold text-ink">
                      {feed.title}
                    </p>
                    <p
                      data-testid="my-feed-url"
                      className="truncate text-[0.75rem] leading-relaxed text-muted"
                    >
                      {feed.url}
                    </p>
                    {feed.folder && (
                      <p className="truncate text-[0.75rem] leading-relaxed text-muted">
                        {feed.folder}
                      </p>
                    )}
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={feed.enabled}
                    aria-label={`${feed.enabled ? "Disable" : "Enable"} ${feed.title}`}
                    data-testid="my-feed-toggle"
                    onClick={() => handleToggle(feed)}
                    className="relative grid size-11 shrink-0 place-items-center rounded-full focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
                  >
                    <span
                      aria-hidden
                      className={`relative h-6 w-11 rounded-full transition-colors ${
                        feed.enabled ? "bg-accent" : "bg-line"
                      }`}
                    >
                      <span
                        className={`absolute top-0.5 size-5 rounded-full bg-canvas transition-transform ${
                          feed.enabled ? "left-[1.375rem]" : "left-0.5"
                        }`}
                      />
                    </span>
                  </button>
                  <button
                    type="button"
                    data-testid="my-feed-delete"
                    aria-label={`Delete ${feed.title}`}
                    onClick={() => handleDelete(feed)}
                    className="inline-flex size-11 shrink-0 items-center justify-center rounded-full border border-line bg-surface text-muted transition-colors hover:bg-surface-2 hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
                  >
                    <Trash2 className="size-4" aria-hidden />
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <p
              data-testid="my-feeds-empty"
              className="mt-2 rounded-xl border border-dashed border-line bg-surface-2 px-3 py-3 text-[0.78rem] leading-relaxed text-muted"
            >
              <Rss className="mr-1.5 inline size-3.5 text-accent" aria-hidden />
              No custom feeds yet.
            </p>
          )}
        </section>

        <section
          aria-labelledby="my-feeds-opml-heading"
          className="mt-5 border-t border-line pt-4"
        >
          <h3
            id="my-feeds-opml-heading"
            className="text-[0.75rem] font-semibold uppercase tracking-[0.14em] text-muted"
          >
            OPML import &amp; export
          </h3>
          <p className="mt-1 text-[0.75rem] leading-relaxed text-muted">
            Import feeds from another reader or save your list as an .opml file.
          </p>

          <input
            ref={fileInputRef}
            id="my-feeds-opml-file"
            type="file"
            accept=".opml,.xml,application/xml,text/xml"
            data-testid="my-feeds-opml-input"
            onChange={(event) => void handleOpmlFile(event)}
            disabled={!configured}
            className="sr-only"
          />
          <div className="mt-3 flex flex-wrap gap-2">
            <button
              type="button"
              data-testid="my-feeds-opml-import"
              disabled={!configured}
              onClick={() => fileInputRef.current?.click()}
              className="inline-flex min-h-11 items-center gap-1.5 rounded-full border border-line bg-surface px-4 text-[0.78rem] font-semibold text-ink transition-colors hover:bg-surface-2 disabled:cursor-not-allowed disabled:opacity-45 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
            >
              <Upload className="size-3.5" aria-hidden />
              Import OPML
            </button>
            <button
              type="button"
              data-testid="my-feeds-opml-export"
              disabled={feeds.length === 0}
              onClick={handleExportOpml}
              className="inline-flex min-h-11 items-center gap-1.5 rounded-full border border-line bg-surface px-4 text-[0.78rem] font-semibold text-ink transition-colors hover:bg-surface-2 disabled:cursor-not-allowed disabled:opacity-45 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
            >
              <Download className="size-3.5" aria-hidden />
              Export OPML
            </button>
          </div>
          {opmlStatus && (
            <p
              role="status"
              aria-live="polite"
              data-testid="my-feeds-opml-status"
              className={`mt-2 text-[0.78rem] leading-relaxed ${
                opmlStatus.tone === "error" ? "text-accent" : "text-muted"
              }`}
            >
              {opmlStatus.text}
            </p>
          )}
        </section>
      </div>
    </div>
  );
}
