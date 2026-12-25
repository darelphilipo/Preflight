/**
 * Preflight feed proxy, for Cloudflare Workers.
 *
 * Browsers may not read most RSS feeds directly, so My Feeds asks this Worker to
 * fetch them, and the main photo of each story. To use it, paste this whole file
 * into a Worker in the Cloudflare dashboard and deploy. The copy on GitHub is the
 * one to edit; paste it again after a change. Setup steps: cloudflare/README.md.
 *
 * It is deliberately not a general proxy:
 *  - only the sites in ALLOWED_ORIGINS may call it from a browser
 *  - it only hands back RSS/Atom feeds and ordinary photos, never other files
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
const MAX_FEED_BYTES = 3 * 1024 * 1024;
/** The phone shrinks each photo itself, to about 60 KB. */
const MAX_PHOTO_BYTES = 8 * 1024 * 1024;
const MAX_URL_LENGTH = 2048;
const MAX_REDIRECTS = 5;
/** For the whole request, redirects and download included. The app waits 15 s. */
const TIME_LIMIT_MS = 12_000;
/** One download asks for at most 25 feeds and 150 photos. */
const MAX_REQUESTS_PER_MINUTE = 400;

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
async function fetchPublic(firstUrl, accept, ownHost, signal) {
  let url = firstUrl;

  for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
    const response = await fetch(url.toString(), {
      redirect: "manual",
      signal,
      headers: {
        Accept: accept,
        // The name the magazine's own feed builder already uses.
        "User-Agent": "PreflightRSSBot/2.0 (+https://github.com/darelphilipo/Preflight)",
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

async function readLimited(response, maxBytes) {
  if (Number(response.headers.get("content-length")) > maxBytes) {
    await response.body?.cancel();
    throw new ProxyError(413, "That is too big.");
  }
  if (!response.body) return new Uint8Array();

  const reader = response.body.getReader();
  const chunks = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel();
      throw new ProxyError(413, "That is too big.");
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

/** A feed's root tag near the top decides, unless a web page starts first. */
function isFeed(text) {
  const top = text.slice(0, 20_000).replace(/<!--[\s\S]*?-->/g, "").slice(0, 4_000);
  const firstTag = /<(?:rss|feed|rdf|rdf:rdf|html|head|body)(?=[\s>])/i.exec(top)?.[0];
  return Boolean(firstTag) && !/html|head|body/i.test(firstTag) && !/^\s*[{[]/.test(top);
}

/** Judge a photo by its first bytes, not its name. SVG can hold scripts: no. */
function photoType(bytes) {
  const text = String.fromCharCode(...bytes.subarray(0, 12));
  if (text.startsWith("\xff\xd8\xff")) return "image/jpeg";
  if (text.startsWith("\x89PNG\r\n")) return "image/png";
  if (text.startsWith("GIF8")) return "image/gif";
  if (text.startsWith("RIFF") && text.endsWith("WEBP")) return "image/webp";
  if (/^.{4}ftypavi[fs]/s.test(text)) return "image/avif";
  return null;
}

/** Fetch one public address and return its bytes, all within the time limit. */
async function load(rawUrl, accept, maxBytes, ownHost) {
  const url = parsePublicUrl(rawUrl, ownHost);
  const signal = AbortSignal.timeout(TIME_LIMIT_MS);

  try {
    const response = await fetchPublic(url, accept, ownHost, signal);
    if (!response.ok) {
      await response.body?.cancel();
      // "Gone" will not change; anything else may work on a second try.
      const status = [404, 410].includes(response.status) ? 404 : 502;
      throw new ProxyError(status, `The site answered with an error (${response.status}).`);
    }
    const bytes = await readLimited(response, maxBytes);
    return { bytes, contentType: response.headers.get("content-type") ?? "" };
  } catch (error) {
    if (error instanceof ProxyError) throw error;
    if (signal.aborted) throw new ProxyError(504, "The site took too long to answer.");
    throw new ProxyError(502, "The site could not be reached.");
  }
}

async function loadFeed(rawUrl, ownHost) {
  const accept =
    "application/rss+xml, application/atom+xml, application/xml;q=0.9, text/xml;q=0.9, */*;q=0.5";
  const { bytes, contentType } = await load(rawUrl, accept, MAX_FEED_BYTES, ownHost);
  const text = decodeFeed(bytes, contentType);
  if (!isFeed(text)) throw new ProxyError(422, "That page is not an RSS or Atom feed.");
  return { body: text, type: "application/xml; charset=utf-8" };
}

async function loadPhoto(rawUrl, ownHost) {
  const accept = "image/webp,image/jpeg,image/png,image/*;q=0.8,*/*;q=0.5";
  const { bytes } = await load(rawUrl, accept, MAX_PHOTO_BYTES, ownHost);
  const type = photoType(bytes);
  if (!type) throw new ProxyError(422, "That is not a photo.");
  return { body: bytes, type };
}

/* ------------------------------- Answering ------------------------------- */

function reply(body, status, type, origin) {
  const headers = {
    "cache-control": "no-store",
    "content-type": type,
    "x-content-type-options": "nosniff",
    vary: "Origin",
  };
  if (origin) headers["access-control-allow-origin"] = origin;
  return new Response(body, { status, headers });
}

export default {
  async fetch(request, env) {
    const requestUrl = new URL(request.url);
    const feed = requestUrl.searchParams.get("url");
    const photo = requestUrl.searchParams.get("image");
    const origin = request.headers.get("origin");

    // Opening the Worker's own address in a browser shows that it is up.
    if (request.method === "GET" && feed === null && photo === null && !origin) {
      return reply("Preflight feed proxy is running.", 200, "text/plain; charset=utf-8");
    }

    const fail = (status, error, allowed) =>
      reply(JSON.stringify({ error }), status, "application/json; charset=utf-8", allowed);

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
      const { body, type } =
        photo === null
          ? await loadFeed(feed, requestUrl.hostname)
          : await loadPhoto(photo, requestUrl.hostname);
      return reply(body, 200, type, origin);
    } catch (error) {
      if (error instanceof ProxyError) return fail(error.status, error.message, origin);
      return fail(500, "Something went wrong.", origin);
    }
  },
};
