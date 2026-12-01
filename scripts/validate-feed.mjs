#!/usr/bin/env node
import fs from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import {
  ADAPTER_TYPES,
  acceptHeaderForType,
  parseAdaptedFeed,
  resolveAdapterType,
} from "./adapters/index.mjs";
import { FeedParseError, rawWordCount, safeExternalUrl } from "./adapters/lib.mjs";
import { isJsonFeed } from "./adapters/jsonfeed.mjs";
import { isStaticStoryList, isRemoteTarget } from "./adapters/static.mjs";

/**
 * T11b — `npm run validate:feed <url-or-file>`.
 *
 * A partner (or the repo owner) can prove a feed is valid *before* it is added
 * to `feeds.json`: this CLI picks the adapter, parses the payload with the same
 * code the deploy uses, prints one line per story and exits non-zero with the
 * adapter's stable `FeedParseError` code when the document is malformed.
 *
 * It deliberately touches no `public/data/`, downloads no images and writes
 * no files, so running it can never disturb a build.
 *
 * Usage:
 *   npm run validate:feed scripts/fixtures/sample-jsonfeed.json
 *   npm run validate:feed https://example.com/feed.xml
 *   npm run validate:feed content/editor-picks.json --type static
 *   npm run validate:feed feed.xml --max-items 3
 */

/** How long a remote check may take before it is abandoned. */
export const VALIDATE_TIMEOUT_MS = 12000;

/**
 * Guess the adapter from the payload itself, so a partner can validate a URL
 * without knowing our `type` names. XML means RSS; a JSON Feed or a static
 * story list is recognised structurally; anything else is a loud failure that
 * points at `--type`.
 *
 * @param {string} body
 * @returns {"rss" | "jsonfeed" | "static"}
 */
export function detectAdapterType(body) {
  const text = String(body ?? "").trim();
  if (!text) {
    throw new FeedParseError("invalid-json", "Empty response body — nothing to validate.");
  }
  if (/^<(?:!doctype\s+html|html)\b/i.test(text)) {
    throw new FeedParseError(
      "invalid-rss",
      "This is an HTML page, not a feed — a captive portal or an error page answered instead."
    );
  }
  if (text.startsWith("<")) return "rss";

  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new FeedParseError(
      "invalid-json",
      "Response is neither XML nor JSON — a captive portal or an HTML error page probably answered. Pass --type to force an adapter."
    );
  }
  if (isJsonFeed(parsed)) return "jsonfeed";
  if (isStaticStoryList(parsed)) return "static";
  throw new FeedParseError(
    "invalid-static",
    `Not a JSON Feed 1.1 document or a static story list. Supported types: ${ADAPTER_TYPES.join(", ")}.`
  );
}

/**
 * @param {string[]} argv
 * @returns {{ target: string, type: string | undefined, maxItems: number }}
 */
export function parseArgs(argv) {
  const args = [...argv];
  let type;
  let maxItems = 5;
  const positional = [];

  while (args.length > 0) {
    const arg = args.shift();
    if (arg === "--type" || arg === "-t") {
      type = args.shift();
    } else if (arg?.startsWith("--type=")) {
      type = arg.slice("--type=".length);
    } else if (arg === "--max-items" || arg === "-n") {
      maxItems = Number(args.shift());
    } else if (arg?.startsWith("--max-items=")) {
      maxItems = Number(arg.slice("--max-items=".length));
    } else if (arg === "--help" || arg === "-h") {
      positional.length = 0;
      args.length = 0;
      type = undefined;
      maxItems = 5;
      break;
    } else if (arg && !arg.startsWith("-")) {
      positional.push(arg);
    }
  }

  if (!Number.isFinite(maxItems) || maxItems < 1) maxItems = 5;
  return { target: positional[0] ?? "", type, maxItems };
}

/**
 * `title — date · words` for one story, as one printable block.
 * A missing date is said out loud, because a `NaN`/blank date is the most common
 * reason a partner's stories sort to the bottom of a chapter.
 *
 * @param {{ title: string, publishedAt: string, html: string, byline: string }} item
 * @param {number} index 1-based
 */
export function describeRawItem(item, index) {
  const words = rawWordCount(item.html);
  const date = item.publishedAt ? item.publishedAt.slice(0, 10) : "no date";
  const byline = item.byline ? ` · ${item.byline}` : "";
  return `${index}. ${item.title}\n   ${date} · ${words} words${byline}`;
}

/** One summary line for the whole feed. */
export function summarizeItems(items, adapterType) {
  const words = items.reduce((total, item) => total + rawWordCount(item.html), 0);
  const story = items.length === 1 ? "story" : "stories";
  return `${items.length} ${story} · ${words} words · ${adapterType} adapter`;
}

/**
 * Read the target: a local file from disk, or a URL over the network.
 *
 * @param {string} target
 * @returns {Promise<{ body: string, origin: "file" | "network" }>}
 */
export async function readTarget(target) {
  if (isRemoteTarget(target)) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), VALIDATE_TIMEOUT_MS);
    try {
      const res = await fetch(target, {
        signal: controller.signal,
        headers: {
          "User-Agent": "PreflightFeedCheck/1.0 (+https://github.com/darelphilipo/Preflight)",
          Accept: "application/rss+xml, application/atom+xml, application/feed+json, application/json;q=0.9, */*;q=0.5",
        },
      });
      if (!res.ok) {
        throw new FeedParseError("http", `The server answered HTTP ${res.status} for ${target}.`);
      }
      return { body: await res.text(), origin: "network" };
    } catch (error) {
      if (error instanceof FeedParseError) throw error;
      const reason = error instanceof Error ? error.message : String(error);
      throw new FeedParseError("network", `Could not reach ${target}: ${reason}`);
    } finally {
      clearTimeout(timer);
    }
  }
  try {
    return { body: await fs.readFile(path.resolve(process.cwd(), target), "utf-8"), origin: "file" };
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new FeedParseError("not-found", `Could not read ${target}: ${reason}`);
  }
}

/**
 * Run one validation and return the exit code (0 ok, 1 malformed, 2 empty).
 *
 * @param {string[]} argv
 * @param {{ log?: (line: string) => void, error?: (line: string) => void }} [io]
 */
export async function main(argv, io = {}) {
  const log = io.log ?? ((line) => console.log(line));
  const fail = io.error ?? ((line) => console.error(line));
  const { target, type, maxItems } = parseArgs(argv);

  if (!target) {
    fail("Usage: npm run validate:feed <url-or-file> [--type rss|jsonfeed|static] [--max-items N]");
    return 1;
  }

  try {
    const { body, origin } = await readTarget(target);
    const adapterType = type ? resolveAdapterType(type) : detectAdapterType(body);
    const items = parseAdaptedFeed(adapterType, body, { maxItems });

    log("validate:feed — Preflight adapter check");
    log(`target  : ${target} (${origin})`);
    log(`adapter : ${adapterType} (${acceptHeaderForType(adapterType)})`);
    log("");
    items.forEach((item, index) => log(describeRawItem(item, index + 1)));
    log("");
    log(`summary : ${summarizeItems(items, adapterType)}`);

    if (items.length === 0) {
      log("result  : EMPTY — the document parses, but no item has a headline and a legal http(s) link.");
      return 2;
    }
    log(`result  : OK — ${safeExternalUrl(items[0].url) ? "story links resolve" : "check story links"}`);
    return 0;
  } catch (error) {
    if (error instanceof FeedParseError) {
      fail(`validate:feed failed (${error.code}): ${error.message}`);
    } else {
      fail(`validate:feed failed: ${error instanceof Error ? error.message : String(error)}`);
    }
    return 1;
  }
}

/** Only announce/execute when run as a CLI, never when a spec imports a helper. */
const isDirectRun =
  Boolean(process.argv[1]) &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isDirectRun) {
  const code = await main(process.argv.slice(2));
  process.exitCode = code;
}
