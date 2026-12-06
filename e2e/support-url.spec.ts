import fs from "node:fs/promises";
import path from "node:path";
import { expect, test } from "@playwright/test";
import { SUPPORT_LINK_REL, normalizeSupportUrl } from "../src/lib/supportUrl";

/**
 * The optional support URL is config, not a live request.
 *
 * These pure-Node cases pin the safety policy that hides every support control:
 * only a real `https://` value may become a link a traveller taps in a queue.
 * The dual-viewport browser specs (`settings-about`, `edition-colophon`) prove
 * the rendered `<a>` carries the same `rel` — and disappears when it is unset.
 */

test("a configured https support URL is accepted (and normalised)", () => {
  expect(normalizeSupportUrl("https://example.com/preflight-support")).toBe(
    "https://example.com/preflight-support"
  );
  expect(normalizeSupportUrl("  https://example.com/coffee  ")).toBe("https://example.com/coffee");
});

test("anything that is not https is hidden", () => {
  for (const raw of [
    "http://example.com/coffee",
    "javascript:alert(1)",
    "data:text/html,hello",
    "ftp://example.com/coffee",
    "example.com/coffee",
    "",
    "   ",
    null,
    undefined,
    42,
  ]) {
    expect(normalizeSupportUrl(raw), `${String(raw)} must be rejected`).toBeNull();
  }
});

test("external links always ship the conservative rel", () => {
  expect(SUPPORT_LINK_REL).toBe("noopener noreferrer");
});

test("the shared component renders a native anchor with that rel and target", async () => {
  const source = await fs.readFile(
    path.join(process.cwd(), "src", "components", "SupportCoffeeLink.tsx"),
    "utf8"
  );

  expect(source).toMatch(/<a\b/);
  expect(source).toMatch(/target="_blank"/);
  expect(source).toMatch(/rel=\{SUPPORT_LINK_REL\}/);
  expect(source).toMatch(/<Coffee\b/);
  // No hosted button iframe/script/image: the public build stays static.
  expect(source).not.toMatch(/buymeacoffee\.com|<iframe|<script/i);
});
