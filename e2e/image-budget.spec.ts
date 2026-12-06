import fs from "node:fs/promises";
import path from "node:path";
import { expect, test } from "@playwright/test";
import { JSDOM } from "jsdom";
import sharp from "sharp";
import {
  describeImagePipeline,
  IMAGE_MAX_WIDTH_PX,
  IMAGE_WEBP_OPTIONS,
  LEGACY_IMAGE_PIPELINE,
} from "../scripts/image-budget.mjs";
import {
  MIN_IMAGE_WIDTH_PX,
  bestImageUrlFromSrcset,
  isImageWideEnough,
  promoteImageSources,
  resolveImageSource,
} from "../scripts/image-source.mjs";

/**
 * Issue fix — sharp, honest catalog photos.
 *
 * The catalog used to encode 640px / quality-62 WebP and read `img.src` before
 * any lazy/responsive alternative, so a news site's ~150px placeholder arrived
 * stretched across the reader. This spec proves, without a deploy:
 *
 *  1. the builder really uses the 960px / quality-78 pipeline and cannot be
 *     widened by feed config;
 *  2. `data-src` / the widest real `srcset` entry beats a tiny placeholder
 *     `src` (before Readability and inside `localizeImages`);
 *  3. pictures narrower than 280px are rejected by the stretch guard.
 *
 * `public/data/` is generated in CI, so nothing here touches the network or the
 * real catalog — every fixture is synthesized locally.
 */

const ROOT = path.resolve(process.cwd());

type Pipeline = {
  resize: { width: number; withoutEnlargement: boolean };
  webp: { quality: number } & Record<string, unknown>;
};

/** A noisy 1600x1000 photo stand-in: noise compresses like real photography. */
async function encodeFixture(pipeline: Pipeline) {
  const source = sharp({
    create: {
      width: 1600,
      height: 1000,
      channels: 3,
      background: { r: 128, g: 128, b: 128 },
      noise: { type: "gaussian", mean: 128, sigma: 32 },
    },
  });

  return source.resize(pipeline.resize).webp(pipeline.webp).toBuffer({ resolveWithObject: true });
}

/** Parse one `<figure>` fragment and hand back its `<img>` element. */
function imageFrom(html: string) {
  const dom = new JSDOM(`<!doctype html><html><body>${html}</body></html>`, {
    url: "https://news.example.com/story",
  });
  return dom.window.document.querySelector("img") as HTMLImageElement;
}

test.describe("offline image budget", () => {
  test("the feed builder uses the 960px / quality 78 clarity pipeline", async () => {
    const pipeline = describeImagePipeline();

    expect(IMAGE_MAX_WIDTH_PX).toBe(960);
    expect(IMAGE_WEBP_OPTIONS).toEqual({ quality: 78, effort: 6, smartSubsample: true });
    expect(pipeline.resize).toEqual({ width: 960, withoutEnlargement: true });
    expect(pipeline.webp).toEqual({ quality: 78, effort: 6, smartSubsample: true });

    // A feed config may ask for smaller images, never wider ones.
    expect(describeImagePipeline(480).resize.width).toBe(480);
    expect(describeImagePipeline(1600).resize.width).toBe(960);
    expect(describeImagePipeline(Number.NaN).resize.width).toBe(960);

    // `feeds.json` asks for the same width, so the deploy really packs 960px.
    const config = JSON.parse(await fs.readFile(path.join(ROOT, "feeds.json"), "utf8"));
    expect(config.maxImageWidthPx).toBe(960);

    const builder = await fs.readFile(path.join(ROOT, "scripts/build-feeds.mjs"), "utf8");
    expect(builder).toContain("describeImagePipeline");
    expect(builder).toContain("promoteImageSources");
    // The old inline pipeline must be gone, or the shared helper is bypassed.
    expect(builder).not.toMatch(/\.webp\(\{\s*quality:\s*75/);
    expect(builder).not.toMatch(/resize\(\{\s*width:\s*maxWidthPx/);
  });

  test("the clarity pipeline keeps more detail than the retired 640px encode", async () => {
    const retired = await encodeFixture(LEGACY_IMAGE_PIPELINE);
    const clarity = await encodeFixture(describeImagePipeline());

    // Width is capped before encoding, not after.
    expect(retired.info.width).toBe(640);
    expect(clarity.info.width).toBe(960);

    // 2.25x the pixels and a sharper encoder: more detail, not a rounding
    // difference. The payload still stays far from a whole-flight ceiling.
    expect(clarity.data.byteLength).toBeGreaterThan(retired.data.byteLength);
    expect(clarity.data.byteLength).toBeLessThan(1_500_000);
  });
});

test.describe("high-resolution image promotion", () => {
  test("a lazy `data-src` beats a tiny placeholder `src`", async () => {
    const img = imageFrom(`
      <figure>
        <img
          src="https://cdn.example.com/photos/150x200/airport.jpg"
          data-src="https://cdn.example.com/photos/1200/airport.jpg"
          alt=""
        />
      </figure>
    `);

    expect(resolveImageSource(img)).toBe("https://cdn.example.com/photos/1200/airport.jpg");
  });

  test("the widest real `srcset` entry beats a 1x1 data-URI placeholder", async () => {
    const img = imageFrom(`
      <figure>
        <img
          src="data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7"
          srcset="
            https://cdn.example.com/photos/320/runway.jpg 320w,
            https://cdn.example.com/photos/800/runway.jpg 800w,
            https://cdn.example.com/photos/2400/runway.jpg 2400w
          "
          sizes="100vw"
          alt=""
        />
      </figure>
    `);

    // 800w is the largest descriptor at or under the 1600w promotion ceiling,
    // so the 2400w original is never downloaded just to be resized again.
    expect(bestImageUrlFromSrcset(img.getAttribute("srcset") ?? "")).toBe(
      "https://cdn.example.com/photos/800/runway.jpg"
    );
    expect(resolveImageSource(img)).toBe("https://cdn.example.com/photos/800/runway.jpg");
  });

  test("`<picture><source>` wins when the `<img>` only carries a placeholder", async () => {
    const img = imageFrom(`
      <picture>
        <source data-srcset="https://cdn.example.com/photos/1000/terminal.webp 1000w" />
        <img src="https://cdn.example.com/blank.gif" alt="" />
      </picture>
    `);

    expect(resolveImageSource(img)).toBe("https://cdn.example.com/photos/1000/terminal.webp");
  });

  test("a real `src` is never downgraded to a smaller srcset entry", async () => {
    const img = imageFrom(`
      <img
        src="https://cdn.example.com/photos/1600/cabin.jpg"
        srcset="https://cdn.example.com/photos/400/cabin.jpg 400w"
        alt=""
      />
    `);

    expect(resolveImageSource(img)).toBe("https://cdn.example.com/photos/1600/cabin.jpg");
  });

  test("a large srcset overrides an unsized but real-looking `src`", async () => {
    const img = imageFrom(`
      <img
        src="https://www.thehindu.com/story/alternates/FREE_320/airport.jpg"
        srcset="
          https://www.thehindu.com/story/alternates/FREE_320/airport.jpg 320w,
          https://www.thehindu.com/story/alternates/FREE_1200/airport.jpg 1200w
        "
        alt=""
      />
    `);

    expect(resolveImageSource(img)).toBe(
      "https://www.thehindu.com/story/alternates/FREE_1200/airport.jpg"
    );
  });

  test("promotion rewrites `src` before Readability and drops lazy attributes", async () => {
    const dom = new JSDOM(
      `<!doctype html><html><body><article>
        <img src="data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7"
             data-src="https://cdn.example.com/photos/1200/gate.jpg" />
      </article></body></html>`,
      { url: "https://news.example.com/story" }
    );

    expect(promoteImageSources(dom.window.document)).toBe(1);
    const img = dom.window.document.querySelector("img") as HTMLImageElement;
    expect(img.getAttribute("src")).toBe("https://cdn.example.com/photos/1200/gate.jpg");
    expect(img.getAttribute("data-src")).toBeNull();
  });
});

test.describe("stretch guard", () => {
  test("thumbnails under 280px are rejected, real photos are kept", async () => {
    expect(MIN_IMAGE_WIDTH_PX).toBe(280);
    expect(isImageWideEnough(279)).toBe(false);
    expect(isImageWideEnough(200)).toBe(false);
    expect(isImageWideEnough(281)).toBe(true);
    expect(isImageWideEnough(960)).toBe(true);
    // Comics/visuals and the gallery opt out of the floor.
    expect(isImageWideEnough(200, 0)).toBe(true);
    expect(isImageWideEnough(0, 0)).toBe(false);

    const tiny = await sharp({
      create: { width: 180, height: 120, channels: 3, background: { r: 90, g: 90, b: 90 } },
    })
      .png()
      .toBuffer();
    const thumb = await sharp(tiny).metadata();
    expect(isImageWideEnough(thumb.width)).toBe(false);

    const builder = await fs.readFile(path.join(ROOT, "scripts/build-feeds.mjs"), "utf8");
    expect(builder).toContain("await sharp(rawBuf)");
    expect(builder).toContain("isImageWideEnough(meta.width");
  });
});
