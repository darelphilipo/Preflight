/**
 * v2.3b — Optional CORS proxy blueprint for Preflight's custom feeds.
 *
 * Deploy this Worker for free (Cloudflare Workers is plenty) and point
 * `VITE_RSS_PROXY_URL` at its URL. The public build leaves that variable unset,
 * so no request ever reaches this code unless a self-hoster deliberately runs
 * their own copy.
 *
 * Safety rules this blueprint enforces:
 *  1. Only plain `http:` / `https:` feed URLs, no credentials in the URL.
 *  2. SSRF guard: loopback, private IPv4/IPv6 ranges, link-local/metadata
 *     addresses and local-only hostnames are rejected before any upstream
 *     request (including every redirect hop).
 *  3. No wildcard forwarding of arbitrary methods/headers: GET only, no cookies
 *     or auth forwarded, redirects followed manually up to 3 hops.
 *  4. A hard response-size cap plus a fetch timeout, so one huge/slow feed
 *     cannot exhaust the Worker or bind the client.
 *  5. CORS `*` for browser reads; responses are `no-store`.
 */

export const MAX_RESPONSE_BYTES = 1024 * 1024;
export const MAX_FEED_URL_LENGTH = 2048;
export const MAX_REDIRECTS = 3;
export const FETCH_TIMEOUT_MS = 15_000;

export const CORS_HEADERS = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET, OPTIONS",
  "access-control-allow-headers": "content-type",
  "access-control-max-age": "86400",
};

function parseIpv4(host) {
  if (typeof host !== "string" || !/^\d{1,3}(?:\.\d{1,3}){3}$/.test(host)) return null;
  const parts = host.split(".").map((part) => Number(part));
  if (parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) return null;
  return parts;
}

function isPrivateIpv4Bytes(bytes) {
  if (!bytes || bytes.length !== 4) return false;
  const [a, b, c] = bytes;

  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT 100.64/10
  if (a === 169 && b === 254) return true; // link-local / cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 0 && (c === 0 || c === 2)) return true;
  if (a === 192 && b === 88 && c === 99) return true;
  if (a === 192 && b === 168) return true;
  if (a === 198 && (b === 18 || b === 19)) return true;
  if (a === 198 && b === 51 && c === 100) return true;
  if (a === 203 && b === 0 && c === 113) return true;
  if (a >= 224) return true; // multicast + reserved + broadcast

  return false;
}

/** True for any IPv4 literal in a private, loopback, link-local or reserved range. */
export function isPrivateIpv4(host) {
  return isPrivateIpv4Bytes(parseIpv4(host));
}

function parseIpv6Hextets(host) {
  if (typeof host !== "string") return null;
  let value = host.trim().toLowerCase();
  if (value.startsWith("[") && value.endsWith("]")) value = value.slice(1, -1);
  if (!value.includes(":")) return null;
  if (value.includes("%")) return null; // scope/zone ids are link-local by definition

  if (value.includes(".")) {
    const lastColon = value.lastIndexOf(":");
    if (lastColon === -1) return null;
    const ipv4 = parseIpv4(value.slice(lastColon + 1));
    if (!ipv4) return null;
    const high = ((ipv4[0] << 8) | ipv4[1]).toString(16);
    const low = ((ipv4[2] << 8) | ipv4[3]).toString(16);
    value = `${value.slice(0, lastColon + 1)}${high}:${low}`;
  }

  const halves = value.split("::");
  if (halves.length > 2) return null;

  const left = halves[0] ? halves[0].split(":") : [];
  const right = halves.length === 2 && halves[1] ? halves[1].split(":") : [];
  const isHex = (part) => /^[0-9a-f]{1,4}$/.test(part);
  if (!left.every(isHex) || !right.every(isHex)) return null;

  let groups;
  if (halves.length === 2) {
    const missing = 8 - (left.length + right.length);
    if (missing < 1) return null;
    groups = [...left, ...Array.from({ length: missing }, () => "0"), ...right];
  } else {
    if (left.length !== 8) return null;
    groups = left;
  }

  return groups.map((group) => Number.parseInt(group, 16));
}

/** True for loopback/unspecified/ULA/link-local/multicast/IPv4-mapped private IPv6. */
export function isPrivateIpv6(host) {
  if (typeof host === "string" && host.includes("%")) return true;
  const groups = parseIpv6Hextets(host);
  if (!groups) return false;

  if (groups.every((group) => group === 0)) return true; // ::
  if (groups.slice(0, 7).every((group) => group === 0) && groups[7] === 1) return true; // ::1

  const mappedPrefix = groups.slice(0, 5).every((group) => group === 0) && groups[5] === 0xffff;
  if (mappedPrefix) {
    return isPrivateIpv4Bytes([
      groups[6] >> 8,
      groups[6] & 0xff,
      groups[7] >> 8,
      groups[7] & 0xff,
    ]);
  }
  if (groups.slice(0, 6).every((group) => group === 0)) return true; // deprecated IPv4-compatible

  if ((groups[0] & 0xfe00) === 0xfc00) return true; // unique local fc00::/7
  if ((groups[0] & 0xffc0) === 0xfe80) return true; // link-local fe80::/10
  if ((groups[0] & 0xffc0) === 0xfec0) return true; // site-local fec0::/10
  if ((groups[0] & 0xff00) === 0xff00) return true; // multicast ff00::/8

  const nat64 = groups[0] === 0x64 && groups[1] === 0xff9b && groups.slice(2, 6).every((g) => g === 0);
  if (nat64) {
    return isPrivateIpv4Bytes([
      groups[6] >> 8,
      groups[6] & 0xff,
      groups[7] >> 8,
      groups[7] & 0xff,
    ]);
  }

  return false;
}

const LOCAL_HOSTNAME_SUFFIXES = [
  ".localhost",
  ".local",
  ".localdomain",
  ".internal",
  ".lan",
  ".home.arpa",
];

const BLOCKED_HOSTNAMES = new Set([
  "localhost",
  "metadata",
  "metadata.google.internal",
  "metadata.goog",
  "instance-data",
]);

/** True for private/loopback IP literals and local-only hostnames. */
export function isPrivateHostname(hostname) {
  if (typeof hostname !== "string") return true;
  const host = hostname.trim().toLowerCase().replace(/\.$/, "");
  if (!host) return true;

  if (host.startsWith("[") || host.includes(":")) return isPrivateIpv6(host);

  const ipv4 = parseIpv4(host);
  if (ipv4) return isPrivateIpv4Bytes(ipv4);

  if (BLOCKED_HOSTNAMES.has(host)) return true;
  if (LOCAL_HOSTNAME_SUFFIXES.some((suffix) => host.endsWith(suffix))) return true;
  // A bare single-label hostname can resolve to an internal service name.
  if (!host.includes(".")) return true;

  return false;
}

/**
 * Parse the feed URL and enforce protocol/credentials/length/SSRF rules.
 * Returns a sanitized `URL`, or `null` when the URL must be rejected.
 */
export function validateFeedUrl(rawUrl) {
  if (typeof rawUrl !== "string") return null;
  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed.length > MAX_FEED_URL_LENGTH) return null;

  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
  if (parsed.username || parsed.password) return null;
  if (isPrivateHostname(parsed.hostname)) return null;

  parsed.hash = "";
  return parsed;
}

function parseHttpUrl(rawUrl) {
  if (typeof rawUrl !== "string") return null;
  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed.length > MAX_FEED_URL_LENGTH) return null;

  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
  if (parsed.username || parsed.password) return null;
  return parsed;
}

function responseWith(body, status, headers = {}) {
  return new Response(body, {
    status,
    headers: {
      "cache-control": "no-store",
      ...CORS_HEADERS,
      ...headers,
    },
  });
}

function json(body, status) {
  return responseWith(JSON.stringify(body), status, {
    "content-type": "application/json; charset=utf-8",
  });
}

async function readLimitedText(response, maxBytes) {
  const declared = Number(response.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > maxBytes) return null;

  const body = response.body;
  if (body && typeof body.getReader === "function") {
    const reader = body.getReader();
    const chunks = [];
    let total = 0;

    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (!value) continue;
        total += value.byteLength;
        if (total > maxBytes) {
          try {
            await reader.cancel();
          } catch {
            // Best-effort cancel; the cap is already enforced.
          }
          return null;
        }
        chunks.push(value);
      }
    } finally {
      try {
        reader.releaseLock?.();
      } catch {
        // Already released by cancel.
      }
    }

    const merged = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      merged.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return new TextDecoder("utf-8").decode(merged);
  }

  const text = await response.text();
  return new TextEncoder().encode(text).byteLength > maxBytes ? null : text;
}

async function fetchUpstream(targetUrl, redirectsLeft) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);

  try {
    const response = await fetch(targetUrl.toString(), {
      method: "GET",
      redirect: "manual",
      signal: controller.signal,
      headers: {
        Accept:
          "application/rss+xml, application/atom+xml, application/xml, text/xml;q=0.9, */*;q=0.8",
        "User-Agent": "Preflight-RSS-Proxy/1.0",
      },
    });

    if ([301, 302, 303, 307, 308].includes(response.status)) {
      const location = response.headers.get("location");
      if (!location) return { error: "invalid redirect", status: 502 };
      if (redirectsLeft <= 0) return { error: "too many redirects", status: 508 };

      let next;
      try {
        next = new URL(location, targetUrl);
      } catch {
        return { error: "invalid redirect", status: 502 };
      }

      const safeNext = validateFeedUrl(next.toString());
      if (!safeNext) return { error: "blocked redirect target", status: 403 };
      return fetchUpstream(safeNext, redirectsLeft - 1);
    }

    return { response };
  } catch {
    return { error: "upstream fetch failed", status: 502 };
  } finally {
    clearTimeout(timer);
  }
}

export default {
  async fetch(request) {
    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: CORS_HEADERS });
    }
    if (request.method !== "GET") {
      return json({ error: "GET only" }, 405);
    }

    let requestUrl;
    try {
      requestUrl = new URL(request.url);
    } catch {
      return json({ error: "invalid request url" }, 400);
    }

    const rawTarget = requestUrl.searchParams.get("url");
    if (!rawTarget) return json({ error: "url query parameter required" }, 400);

    const parsed = parseHttpUrl(rawTarget);
    if (!parsed) return json({ error: "only http and https feed URLs are allowed" }, 400);
    if (isPrivateHostname(parsed.hostname)) {
      return json({ error: "private or loopback hosts are blocked" }, 403);
    }

    const safeTarget = validateFeedUrl(rawTarget);
    if (!safeTarget) return json({ error: "invalid feed URL" }, 400);

    const upstream = await fetchUpstream(safeTarget, MAX_REDIRECTS);
    if (!upstream.response) {
      return json({ error: upstream.error || "upstream fetch failed" }, upstream.status || 502);
    }

    const response = upstream.response;
    if (!response.ok) {
      return json({ error: "upstream error", status: response.status }, 502);
    }

    let text;
    try {
      text = await readLimitedText(response, MAX_RESPONSE_BYTES);
    } catch {
      return json({ error: "upstream read failed" }, 502);
    }
    if (text === null) {
      return json({ error: "upstream response too large" }, 413);
    }

    const rawContentType = (response.headers.get("content-type") || "").trim();
    const contentType =
      /^(?:application\/(?:rss|atom)\+xml|application\/xml|text\/xml|text\/plain)(?:\s*;|$)/i.test(
        rawContentType
      )
        ? rawContentType
        : "text/plain; charset=utf-8";
    return responseWith(text, 200, { "content-type": contentType });
  },
};
