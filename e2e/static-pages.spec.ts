import fs from "node:fs/promises";
import path from "node:path";
import { expect, test } from "@playwright/test";

/**
 * Static SEO landing pages (pure Node).
 *
 * The guides under `public/<slug>/` are zero-JS, self-contained documents copied
 * verbatim into `dist/` by Vite. They earn search traffic for high-intent
 * queries, so a later edit must not quietly drop their title, description,
 * canonical URL, structured data, home links or sitemap entries — and the
 * Service Worker must never hijack a direct visit.
 *
 * This spec reads files from disk, so it has no browser fixture and lives in the
 * `unit` project.
 */

const REPO_ROOT = path.resolve(process.cwd());
const PUBLIC_DIR = path.join(REPO_ROOT, "public");

type Landing = {
  slug: string;
  url: string;
  title: string;
  primaryCta: string;
};

const LANDINGS: Landing[] = [
  {
    slug: "offline-reading-flights",
    url: "https://pre-flight.in/offline-reading-flights/",
    title:
      "Offline Reading App for Flights — Read News & Longreads in Airplane Mode | Preflight",
    primaryCta: "Pack your flight edition",
  },
  {
    slug: "pocket-alternative",
    url: "https://pre-flight.in/pocket-alternative/",
    title: "Free Offline Pocket Alternative (No Account, No Ads) | Preflight",
    primaryCta: "Try Preflight free",
  },
  {
    slug: "offline-commute-reading",
    url: "https://pre-flight.in/offline-commute-reading/",
    title: "Read News Offline on Your Subway or Train Commute | Preflight",
    primaryCta: "Pack your commute edition",
  },
  {
    slug: "distraction-free-reading",
    url: "https://pre-flight.in/distraction-free-reading/",
    title: "Distraction-Free Reading App: No Ads, No Feed | Preflight",
    primaryCta: "Start reading",
  },
  {
    slug: "omnivore-instapaper-alternative",
    url: "https://pre-flight.in/omnivore-instapaper-alternative/",
    title: "Free Omnivore & Instapaper Alternative, No Account | Preflight",
    primaryCta: "Try Preflight free",
  },
  {
    slug: "offline-reading-without-wifi",
    url: "https://pre-flight.in/offline-reading-without-wifi/",
    title: "Read Articles Offline Without Wi-Fi (Free) | Preflight",
    primaryCta: "Download something to read",
  },
];

const decode = (value: string) =>
  value
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .trim();

const htmlPath = (slug: string) => path.join(PUBLIC_DIR, slug, "index.html");

async function readLanding(slug: string): Promise<string> {
  return fs.readFile(htmlPath(slug), "utf8");
}

function metaContent(html: string, pattern: RegExp): string | null {
  const match = html.match(pattern);
  return match ? decode(match[1]) : null;
}

/** Collect every `@type` in a JSON-LD document, including inside `@graph`. */
function collectTypes(node: unknown, found: string[] = []): string[] {
  if (Array.isArray(node)) {
    for (const entry of node) collectTypes(entry, found);
    return found;
  }
  if (node && typeof node === "object") {
    for (const [key, value] of Object.entries(node as Record<string, unknown>)) {
      if (key === "@type") {
        if (typeof value === "string") found.push(value);
        if (Array.isArray(value)) found.push(...value.filter((v): v is string => typeof v === "string"));
      } else {
        collectTypes(value, found);
      }
    }
  }
  return found;
}

test.describe("static SEO landing pages", () => {
  for (const landing of LANDINGS) {
    test(`public/${landing.slug}/index.html carries title, description, canonical and schema`, async () => {
      const html = await readLanding(landing.slug);

      // Non-empty title + description, worded for the target search intent.
      const title = html.match(/<title>([\s\S]*?)<\/title>/i)?.[1];
      expect(title, "a <title> element is required").toBeTruthy();
      expect(decode(title!)).toBe(landing.title);

      const description = metaContent(html, /<meta\s+name="description"\s+content="([\s\S]*?)"/i);
      expect(description, "a meta description is required").toBeTruthy();
      expect(description!.length).toBeGreaterThan(80);

      // Canonical and social URLs point at the live domain, never the GitHub Pages one.
      expect(html).toContain(`<link rel="canonical" href="${landing.url}" />`);
      expect(html).not.toContain("darelphilipo.github.io");
      for (const property of ["og:title", "og:description", "og:url"]) {
        const content = metaContent(
          html,
          new RegExp(`<meta\\s+property="${property}"\\s+content="([\\s\\S]*?)"`, "i")
        );
        expect(content, `${property} is required`).toBeTruthy();
      }
      expect(html).toContain(`<meta property="og:url" content="${landing.url}" />`);
      expect(html).toContain('<meta property="og:image" content="https://pre-flight.in/og-image.png" />');
      expect(html).toContain('<meta name="twitter:card" content="summary_large_image" />');
      expect(html).toContain('<link rel="icon" type="image/svg+xml" href="/favicon.svg" />');

      // Structured data: a SoftwareApplication plus a real FAQPage.
      const jsonLdBlocks = Array.from(
        html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/gi)
      );
      expect(jsonLdBlocks.length, "JSON-LD is required").toBeGreaterThan(0);

      const types: string[] = [];
      let faqQuestions = 0;
      for (const block of jsonLdBlocks) {
        const parsed = JSON.parse(block[1]) as unknown;
        collectTypes(parsed, types);
        const walk = (node: unknown): void => {
          if (Array.isArray(node)) return node.forEach(walk);
          if (!node || typeof node !== "object") return;
          const record = node as Record<string, unknown>;
          if (record["@type"] === "FAQPage") {
            const entities = record.mainEntity;
            faqQuestions += Array.isArray(entities) ? entities.length : 0;
          }
          Object.values(record).forEach(walk);
        };
        walk(parsed);
      }
      expect(types).toContain("SoftwareApplication");
      expect(types).toContain("FAQPage");
      expect(faqQuestions).toBeGreaterThanOrEqual(3);

      // Zero JavaScript in the document itself (JSON-LD data is allowed).
      expect(html).not.toMatch(/<script(?![^>]*type="application\/ld\+json")[^>]*>/i);
      expect(html).not.toMatch(/<script[^>]+src=/i);

      // The way into the app, and footer links to every other guide.
      expect(html).toContain(`<a class="cta" href="/">${landing.primaryCta}`);
      const footer = html.match(/<footer[\s\S]*<\/footer>/)?.[0] ?? "";
      for (const other of LANDINGS.filter((entry) => entry.slug !== landing.slug)) {
        expect(footer, `missing cross-link to ${other.slug}`).toContain(`href="/${other.slug}/"`);
      }
      expect(html).toContain('<li><a href="/">');
      expect(html).toContain("aria-labelledby");
    });
  }

  test("the app sets the same title that index.html ships", async () => {
    // Crawlers run the app, so a stale runtime title would replace the good one.
    const html = await fs.readFile(path.join(REPO_ROOT, "index.html"), "utf8");
    const app = await fs.readFile(path.join(REPO_ROOT, "src/App.tsx"), "utf8");
    const title = decode(html.match(/<title>([\s\S]*?)<\/title>/i)?.[1] ?? "");

    expect(title).toBe("Preflight — Free Offline, Ad-Free Reading App (No Login)");
    expect(app).toContain(`preflight: "${title}"`);
  });

  test("the sitemap lists every landing URL at weekly priority 0.8", async () => {
    const sitemap = await fs.readFile(path.join(PUBLIC_DIR, "sitemap.xml"), "utf8");

    for (const landing of LANDINGS) {
      expect(sitemap).toContain(`<loc>${landing.url}</loc>`);
    }
    expect(sitemap).toContain("<priority>1.0</priority>");
    expect(sitemap.match(/<priority>0\.8<\/priority>/g)?.length).toBe(LANDINGS.length);
    expect(sitemap.match(/<changefreq>weekly<\/changefreq>/g)?.length).toBe(LANDINGS.length);
    expect(sitemap).not.toContain("darelphilipo.github.io");
  });

  test("llms.txt points language models at every guide", async () => {
    const llms = await fs.readFile(path.join(PUBLIC_DIR, "llms.txt"), "utf8");

    for (const landing of LANDINGS) {
      expect(llms).toContain(landing.url);
    }
  });

  test("the Service Worker never serves the app shell over a landing page", async () => {
    const config = await fs.readFile(path.join(REPO_ROOT, "vite.config.ts"), "utf8");

    // The denylist must live inside the Workbox block that owns the fallback.
    const workboxStart = config.indexOf("workbox: {");
    expect(workboxStart).toBeGreaterThan(-1);
    const workbox = config.slice(workboxStart);
    const denylist = workbox.match(/navigateFallbackDenylist:\s*\[([\s\S]*?)\]/)?.[1] ?? "";
    expect(denylist).toContain("/\\/data\\//");

    // Pull the slug alternation out of the real regex literal in vite.config.ts
    // and prove every landing URL matches it while the app root does not.
    const slugGroup = denylist.match(/\/\\\/\(([^)]+)\)\\b\//)?.[1];
    expect(slugGroup, "the landing-page denylist regex is missing").toBeTruthy();
    const denied = new RegExp(`/(${slugGroup})\\b`);
    expect(denied.test("/preflight/")).toBe(false);
    for (const landing of LANDINGS) {
      expect(
        denied.test(new URL(landing.url).pathname),
        `${landing.slug} must match the Workbox denylist`
      ).toBe(true);
    }
  });

  test("the Service Worker lets plain files through", async () => {
    const config = await fs.readFile(path.join(REPO_ROOT, "vite.config.ts"), "utf8");
    const line = config.match(/^\s*\/(\S*sitemap\S*)\/,$/m)?.[1];
    expect(line, "the plain-file rule is missing").toBeTruthy();
    const denied = new RegExp(line!);
    for (const file of ["sitemap.xml", "robots.txt", "llms.txt", "sitemap.xml?x=1"]) {
      expect(denied.test(`/${file}`), file).toBe(true);
    }
    expect(denied.test("/")).toBe(false);
    expect(denied.test("/s/abc/")).toBe(false);
  });

  test("every landing document exists on disk", async () => {
    for (const landing of LANDINGS) {
      const stats = await fs.stat(htmlPath(landing.slug));
      expect(stats.isFile(), `${landing.slug}/index.html is missing`).toBe(true);
    }
  });
});
