import { FeedParseError } from "./lib.mjs";
import { parseJsonFeed } from "./jsonfeed.mjs";
import { parseRssFeed } from "./rss.mjs";
import { parseStaticFeed } from "./static.mjs";

/**
 * T11a — the source-adapter registry.
 *
 * `feeds.json` entries are routed here by an optional `type` field:
 *
 *   { "id": "the-newsroom", "name": "The Newsroom",
 *     "type": "jsonfeed", "url": "https://example.com/feed.json", "maxItems": 4 }
 *
 * Omitting `type` means `"rss"`, so every source already in `feeds.json` keeps
 * working untouched. A typo'd type is a *loud* failure (a warning for that one
 * source) rather than a silently empty chapter.
 */

/** Default for a source with no `type` field — the format Preflight shipped with. */
export const DEFAULT_ADAPTER_TYPE = "rss";

/** Every adapter that ships with the build. Grows with each new adapter module. */
export const ADAPTER_TYPES = ["rss", "jsonfeed", "static"];

/** Adapters whose payload is JSON (so the builder asks for JSON politely). */
const JSON_ADAPTER_TYPES = ["jsonfeed", "static"];

/**
 * Parse a raw response body into `RawItem`s with the adapter the source named.
 *
 * @param {string} type Adapter id from `feeds.json` (already resolved).
 * @param {string} body Raw response body (XML or JSON text).
 * @param {{ maxItems?: number }} [options]
 */
export function parseAdaptedFeed(type, body, options = {}) {
  const adapter = resolveAdapterType(type);
  if (!body || !String(body).trim()) {
    throw new FeedParseError(
      "invalid-rss",
      `Empty response body from a "${adapter}" source.`
    );
  }
  if (adapter === "jsonfeed") return parseJsonFeed(body, options);
  if (adapter === "static") return parseStaticFeed(body, options);
  return parseRssFeed(body, options);
}

/**
 * Normalise and validate a source's `type`.
 * Throws `FeedParseError("unknown-type")` so the builder's existing
 * per-source `try/catch` reports the one bad source instead of the whole deploy.
 *
 * @param {unknown} type
 * @returns {"rss" | "jsonfeed" | "static"}
 */
export function resolveAdapterType(type) {
  const raw = typeof type === "string" ? type.trim().toLowerCase() : "";
  if (!raw) return /** @type {"rss"} */ (DEFAULT_ADAPTER_TYPE);
  if (ADAPTER_TYPES.includes(raw)) return /** @type {any} */ (raw);
  throw new FeedParseError(
    "unknown-type",
    `Unknown feed type "${raw}". Supported types: ${ADAPTER_TYPES.join(", ")}.`
  );
}

/**
 * The content-type a source's response is expected to carry.
 * Used by the builder to ask for JSON politely and by `validate-feed` to fail
 * loudly when a captive portal answers with an HTML error page.
 *
 * @param {unknown} type
 */
export function acceptHeaderForType(type) {
  return JSON_ADAPTER_TYPES.includes(resolveAdapterType(type))
    ? "application/feed+json, application/json;q=0.9, */*;q=0.5"
    : "application/rss+xml, application/atom+xml, application/xml;q=0.9, */*;q=0.5";
}
