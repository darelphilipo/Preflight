import fs from "node:fs/promises";
import path from "node:path";
import { expect, test } from "@playwright/test";
import worker, {
  KNOWN_EVENTS,
  MAX_BATCH_EVENTS,
  MAX_BODY_BYTES,
  getAggregates,
  resetAggregates,
  sanitizeEvent,
} from "../scripts/analytics-worker.example.js";
import { ALLOWED_ANALYTICS_EVENTS } from "../src/lib/analyticsEvents";

/**
 * T13b-b — the optional collector blueprint.
 *
 * Nothing is deployed and no app behaviour changes here: the spec imports the
 * Worker module and drives its `fetch` handler in Node, so the promise that a
 * self-hosted collector cannot collect PII is provable in the coding loop.
 * Every case runs under both viewport projects (mobile 390x844, desktop
 * 1280x800) because it is part of the same dual-viewport gate.
 */

const ENDPOINT = "https://preflight-analytics.example.workers.dev/";
const ROOT = path.resolve(process.cwd());

function post(body: unknown, headers: Record<string, string> = {}) {
  return worker.fetch(
    new Request(ENDPOINT, {
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
      body: typeof body === "string" ? body : JSON.stringify(body),
    })
  );
}

function event(overrides: Record<string, unknown> = {}) {
  return {
    name: "app_opened",
    viewport: "mobile",
    isOffline: false,
    createdAt: 1_700_000_000_000,
    props: { theme: "sepia", total: 3 },
    ...overrides,
  };
}

test.beforeEach(() => resetAggregates());

test("accepts a valid batch and keeps aggregate counters only", async () => {
  const response = await post({
    events: [
      event(),
      event({ name: "pack_completed", viewport: "desktop", isOffline: true, props: { storyCount: 7 } }),
    ],
  });

  expect(response.status).toBe(202);
  expect(await response.json()).toEqual({ ok: true, accepted: 2, rejected: 0 });

  const totals = getAggregates();
  expect(totals.total).toBe(2);
  expect(totals.rejected).toBe(0);
  expect(totals.events).toEqual({ app_opened: 1, pack_completed: 1 });

  // The health endpoint is aggregate counts, never a per-visitor log.
  const health = await worker.fetch(new Request(ENDPOINT, { method: "GET" }));
  expect(health.status).toBe(200);
  expect(await health.json()).toEqual({ ok: true, total: 2, rejected: 0, events: { app_opened: 1, pack_completed: 1 } });
});

test("rejects unknown event names, foreign viewports and malformed events", async () => {
  const rejected = [
    event({ name: "definitely_not_an_event" }),
    event({ viewport: "smart-fridge" }),
    event({ isOffline: "nope" }),
    event({ createdAt: "yesterday" }),
    event({ props: ["not", "an", "object"] }),
    event({ props: { theme: { nested: "object" } } }),
    event({ props: { note: "x".repeat(200) } }),
    "not-an-object",
  ];

  const response = await post({ events: rejected });
  expect(response.status).toBe(202);
  expect(await response.json()).toEqual({ ok: true, accepted: 0, rejected: rejected.length });
  expect(getAggregates()).toEqual({ total: 0, rejected: rejected.length, events: {} });
});

test("drops URL- and email-shaped props so PII cannot ride along", async () => {
  const response = await post({
    events: [
      event({ props: { url: "https://example.com/private?token=abc123" } }),
      event({ props: { who: "reader@example.com" } }),
      event({ props: { host: "www.example.com" } }),
    ],
  });

  expect(await response.json()).toEqual({ ok: true, accepted: 0, rejected: 3 });

  // A bare source id or host slug is still fine — only link/email shapes fail.
  expect(sanitizeEvent(event({ props: { sourceId: "the-verge", host: "example.com" } }))).not.toBeNull();
});

test("rejects oversized bodies and batches, and only answers POST", async () => {
  const huge = await post("x".repeat(MAX_BODY_BYTES + 1));
  expect(huge.status).toBe(413);

  const tooMany = await worker.fetch(
    new Request(ENDPOINT, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ events: Array.from({ length: MAX_BATCH_EVENTS + 1 }, () => event()) }),
    })
  );
  expect(tooMany.status).toBe(413);

  const empty = await post({ events: [] });
  expect(empty.status).toBe(400);

  const malformed = await post("{not json");
  expect(malformed.status).toBe(400);

  const get = await worker.fetch(new Request(ENDPOINT, { method: "GET" }));
  expect(get.status).toBe(200);

  const put = await worker.fetch(new Request(ENDPOINT, { method: "PUT" }));
  expect(put.status).toBe(405);
});

test("answers the browser's CORS preflight the way the app's flush needs", async () => {
  const response = await worker.fetch(
    new Request(ENDPOINT, { method: "OPTIONS", headers: { "access-control-request-method": "POST" } })
  );
  expect(response.status).toBe(204);
  const allow = response.headers.get("access-control-allow-origin");
  expect(allow === "*" || allow === ENDPOINT).toBeTruthy();
  expect(response.headers.get("access-control-allow-methods")).toContain("POST");
  expect(response.headers.get("access-control-allow-headers")).toContain("content-type");
});

test("never touches the reader's IP or user agent", async () => {
  const source = await fs.readFile(path.join(ROOT, "scripts", "analytics-worker.example.js"), "utf8");
  // Strip comments first: the file *documents* that it ignores these headers,
  // which is the promise; the code must not actually read them.
  const code = source
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .split("\n")
    .filter((line) => !line.trim().startsWith("//"))
    .join("\n")
    .toLowerCase();

  expect(code).not.toContain("cf-connecting-ip");
  expect(code).not.toContain("user-agent");
  expect(code).not.toContain("headers.get(");
});

test("accepts the anonymous pwa_installed receipt and rejects PII-shaped props", async () => {
  const response = await post({
    events: [
      event({ name: "pwa_installed", props: { via: "browser_prompt" } }),
      event({ name: "pwa_installed", props: { via: "homescreen_launch" } }),
      event({ name: "pwa_installed", props: { via: "https://example.com/?token=abc" } }),
    ],
  });

  expect(response.status).toBe(202);
  expect(await response.json()).toEqual({ ok: true, accepted: 2, rejected: 1 });
  expect(getAggregates().events).toEqual({ pwa_installed: 2 });
});

test("knows every event name the app can emit", async () => {
  const files = ["src/lib", "src/components", "src/db"];
  const names = new Set<string>();

  for (const dir of files) {
    for (const file of await fs.readdir(path.join(ROOT, dir))) {
      if (!/\.(ts|tsx)$/.test(file)) continue;
      const source = await fs.readFile(path.join(ROOT, dir, file), "utf8");
      for (const match of source.matchAll(/trackEvent\(\s*["']([a-z0-9_]+)["']/g)) names.add(match[1]);
    }
  }

  expect(names.size).toBeGreaterThan(10);
  expect([...names].filter((name) => !KNOWN_EVENTS.has(name))).toEqual([]);
});

test("the app's allow-list and the collector's known events stay identical", () => {
  // One vocabulary for the device queue, the optional collector and the docs.
  // Drift either way is a bug: a name the app forgot is silently dropped, and a
  // name the Worker forgot would be rejected in transit.
  expect([...ALLOWED_ANALYTICS_EVENTS].sort()).toEqual([...KNOWN_EVENTS].sort());
  expect(KNOWN_EVENTS.has("session_exited")).toBe(true);
});
