/**
 * Preflight feed proxy, for Cloudflare Workers.
 *
 * Browsers may not read most RSS feeds directly, so the My Feeds sheet asks this
 * Worker to fetch them. To use it, paste this whole file into a Worker in the
 * Cloudflare dashboard and deploy. The copy on GitHub is the one to edit; paste
 * it again after a change. Setup steps: cloudflare/README.md.
 *
 * It is deliberately not a general proxy:
 *  - only the sites in ALLOWED_ORIGINS may call it from a browser
 *  - it only hands back RSS and Atom feeds, never other pages or files
 *  - no IP addresses, private hosts, logins or unusual ports, on any redirect
 *  - each request has a time limit and a size limit, each visitor a rate limit
 *  - it sends no cookies and never logs or stores feed addresses
 *
 * Keep the default export the only export: Cloudflare refuses to start a Worker
 * whose main file exports plain values.
 */

/**
 * Sites that may use this proxy: no path and no slash at the end. More can be
 * added without editing the code, as a comma-separated EXTRA_ORIGINS variable
 * in the Worker's settings.
 */
const ALLOWED_ORIGINS = [
  "https://pre-flight.in",
  "https://www.pre-flight.in",
  "https://darelphilipo.github.io",
];

/** The app refuses anything larger, so there is no point sending it. */
const MAX_FEED_BYTES = 1024 * 1024;
const MAX_URL_LENGTH = 2048;
const MAX_REDIRECTS = 5;
/** For the whole request, redirects and download included. The app waits 15 s. */
const TIME_LIMIT_MS = 12_000;
/** One visitor with the full 25 feeds can still download four times a minute. */
const MAX_REQUESTS_PER_MINUTE = 100;

const LOCAL_SUFFIXES = [
  ".localhost",
  ".local",
  ".localdomain",
  ".internal",
  ".intranet",
  ".lan",
  ".home.arpa",
];

/** A refusal with the HTTP status the app turns into a readable message. */
class ProxyError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

/* ------------------------------ Who may ask ------------------------------ */

function isAllowedOrigin(origin, env) {
  if (!origin) return false;
  const extra = String(env?.EXTRA_ORIGINS ?? "")
    .split(",")
    .map((entry) => entry.trim().replace(/\/+$/, ""))
    .filter(Boolean);
  return ALLOWED_ORIGINS.includes(origin) || extra.includes(origin);
}

/**
 * A light brake on one visitor hammering the proxy. The counts live in this
 * copy's memory for a minute at most and are never written anywhere. Cloudflare
 * runs many copies, so the plan's daily request limit is the real ceiling.
 */
let windowStart = 0;
let requestsByVisitor = new Map();

function isRateLimited(visitor, now) {
  if (now - windowStart >= 60_000) {
    windowStart = now;
    requestsByVisitor = new Map();
  }
  const count = (requestsByVisitor.get(visitor) ?? 0) + 1;
  requestsByVisitor.set(visitor, count);
  return count > MAX_REQUESTS_PER_MINUTE;
}

/* ---------------------------- What may be read ---------------------------- */

/** Parse an address and refuse everything that is not a public website. */
function parsePublicUrl(raw, ownHost, base) {
  if (!raw || raw.length > MAX_URL_LENGTH) {
    throw new ProxyError(400, "That address is missing or too long.");
  }

  let url;
  try {
    url = new URL(raw, base);
  } catch {
    throw new ProxyError(400, "That is not a web address.");
  }

  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new ProxyError(400, "Only http and https addresses are allowed.");
  }
  if (url.username || url.password) {
    throw new ProxyError(400, "Addresses with a login are not allowed.");
  }

  const host = url.hostname.toLowerCase().replace(/\.$/, "");
  // URL parsing has already turned forms like 2130706433 or 0x7f.1 into dotted
  // numbers, and no real top-level domain ends in a digit.
  const isIpAddress = host.startsWith("[") || /\d$/.test(host);
  const isLocalName =
    !host.includes(".") || LOCAL_SUFFIXES.some((suffix) => host.endsWith(suffix));
  // An empty port means the normal one. A proxy that calls itself would loop.
  if (isIpAddress || isLocalName || url.port !== "" || host === ownHost) {
    throw new ProxyError(403, "That address is not allowed.");
  }

  url.hash = "";
  return url;
}

/** Follow redirects by hand, so that every hop goes through the same checks. */
async function fetchFeed(firstUrl, ownHost, signal) {
  let url = firstUrl;

  for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
    const response = await fetch(url.toString(), {
      redirect: "manual",
      signal,
      headers: {
        Accept:
          "application/rss+xml, application/atom+xml, application/xml;q=0.9, text/xml;q=0.9, */*;q=0.5",
        "User-Agent": "Preflight-Feed-Proxy/2.0 (+https://pre-flight.in)",
      },
    });

    if (![301, 302, 303, 307, 308].includes(response.status)) return response;

    const location = response.headers.get("location");
    await response.body?.cancel();
    if (!location) throw new ProxyError(502, "The site sent a broken redirect.");
    url = parsePublicUrl(location, ownHost, url);
  }

  throw new ProxyError(502, "The site redirected too many times.");
}

/* ------------------------------ Reading it ------------------------------- */

async function readLimited(response) {
  if (Number(response.headers.get("content-length")) > MAX_FEED_BYTES) {
    await response.body?.cancel();
    throw new ProxyError(413, "That feed is too big.");
  }
  if (!response.body) return new Uint8Array();

  const reader = response.body.getReader();
  const chunks = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > MAX_FEED_BYTES) {
      await reader.cancel();
      throw new ProxyError(413, "That feed is too big.");
    }
    chunks.push(value);
  }

  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

/** Older feeds are not always UTF-8; reading them as such garbles accents. */
function decodeFeed(bytes, contentType) {
  const start = new TextDecoder().decode(bytes.subarray(0, 200));
  const charset =
    (bytes[0] === 0xff && bytes[1] === 0xfe && "utf-16le") ||
    (bytes[0] === 0xfe && bytes[1] === 0xff && "utf-16be") ||
    /charset\s*=\s*["']?([\w-]+)/i.exec(contentType)?.[1] ||
    /<\?xml[^>]*\sencoding\s*=\s*["']([\w-]+)/i.exec(start)?.[1] ||
    "utf-8";

  try {
    return new TextDecoder(charset).decode(bytes);
  } catch {
    return new TextDecoder().decode(bytes);
  }
}

/** The first real tag decides: a web page or any other file is not passed on. */
function isFeed(text) {
  const firstTag = text
    .slice(0, 20_000)
    .replace(/<\?[\s\S]*?\?>|<!--[\s\S]*?-->|<!DOCTYPE[^>]*>/gi, "")
    .trimStart();
  return /^<(?:[\w-]+:)?(?:rss|feed|rdf)[\s>]/i.test(firstTag);
}

async function loadFeed(rawUrl, ownHost) {
  const url = parsePublicUrl(rawUrl, ownHost);
  const signal = AbortSignal.timeout(TIME_LIMIT_MS);

  try {
    const response = await fetchFeed(url, ownHost, signal);
    if (!response.ok) {
      await response.body?.cancel();
      throw new ProxyError(502, `The site answered with an error (${response.status}).`);
    }

    const bytes = await readLimited(response);
    const text = decodeFeed(bytes, response.headers.get("content-type") ?? "");
    if (!isFeed(text)) throw new ProxyError(422, "That page is not an RSS or Atom feed.");
    return text;
  } catch (error) {
    if (error instanceof ProxyError) throw error;
    if (signal.aborted) throw new ProxyError(504, "The site took too long to answer.");
    throw new ProxyError(502, "The site could not be reached.");
  }
}

/* ------------------------------- Answering ------------------------------- */

function reply(body, status, type, origin) {
  const headers = {
    "cache-control": "no-store",
    "content-type": `${type}; charset=utf-8`,
    "x-content-type-options": "nosniff",
    vary: "Origin",
  };
  if (origin) headers["access-control-allow-origin"] = origin;
  return new Response(body, { status, headers });
}

export default {
  async fetch(request, env) {
    const requestUrl = new URL(request.url);
    const target = requestUrl.searchParams.get("url");
    const origin = request.headers.get("origin");

    // Opening the Worker's own address in a browser shows that it is up.
    if (request.method === "GET" && target === null && !origin) {
      return reply("Preflight feed proxy is running.", 200, "text/plain");
    }

    const fail = (status, error, allowed) =>
      reply(JSON.stringify({ error }), status, "application/json", allowed);

    if (!isAllowedOrigin(origin, env)) {
      return fail(403, "This proxy only works from the Preflight app.");
    }

    if (request.method === "OPTIONS") {
      return new Response(null, {
        status: 204,
        headers: {
          "access-control-allow-origin": origin,
          "access-control-allow-methods": "GET",
          "access-control-allow-headers": "accept, content-type",
          "access-control-max-age": "86400",
          vary: "Origin",
        },
      });
    }
    if (request.method !== "GET") return fail(405, "Only GET is allowed.", origin);

    const visitor = request.headers.get("cf-connecting-ip") ?? "unknown";
    if (isRateLimited(visitor, Date.now())) {
      return fail(429, "Too many requests. Try again in a minute.", origin);
    }

    try {
      const feed = await loadFeed(target, requestUrl.hostname);
      return reply(feed, 200, "application/xml", origin);
    } catch (error) {
      if (error instanceof ProxyError) return fail(error.status, error.message, origin);
      return fail(500, "Something went wrong.", origin);
    }
  },
};
