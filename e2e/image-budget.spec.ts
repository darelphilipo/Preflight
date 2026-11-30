import fs from "node:fs/promises";
import path from "node:path";
import { expect, test } from "@playwright/test";
import sharp from "sharp";
import {
  describeImagePipeline,
  IMAGE_MAX_WIDTH_PX,
  IMAGE_WEBP_OPTIONS,
  LEGACY_IMAGE_PIPELINE,
} from "../scripts/image-budget.mjs";

/**
 * T5b-d — tighter offline image budget.
 *
 * The catalog builder used to encode every image at 800px / quality 75. That
 * spent the 45 MB flight ceiling on photos the reader never renders wider than
 * a phone column. The pipeline now lives in `scripts/image-budget.mjs`, so this
 * spec proves two things without running a deploy:
 *
 *  1. the builder really uses the tightened options (640px / quality 62 /
 *     effort 6 / smart subsampling) and cannot be widened by feed config;
 *  2. the tightened options genuinely encode a smaller payload than the old
 *     ones for the same source image.
 *
 * `public/data/` is generated in CI, so nothing here touches the network or the
 * real catalog — the source image is synthesized deterministically by sharp.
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

test.describe("offline image budget", () => {
  test("the feed builder uses the tightened 640px / quality 62 pipeline", async () => {
    const pipeline = describeImagePipeline();

    expect(IMAGE_MAX_WIDTH_PX).toBe(640);
    expect(IMAGE_WEBP_OPTIONS).toEqual({ quality: 62, effort: 6, smartSubsample: true });
    expect(pipeline.resize).toEqual({ width: 640, withoutEnlargement: true });
    expect(pipeline.webp).toEqual({ quality: 62, effort: 6, smartSubsample: true });

    // A feed config may ask for smaller images, never wider ones.
    expect(describeImagePipeline(480).resize.width).toBe(480);
    expect(describeImagePipeline(1600).resize.width).toBe(640);
    expect(describeImagePipeline(Number.NaN).resize.width).toBe(640);

    const builder = await fs.readFile(path.join(ROOT, "scripts/build-feeds.mjs"), "utf8");
    expect(builder).toContain("describeImagePipeline");
    // The old inline pipeline must be gone, or the shared helper is bypassed.
    expect(builder).not.toMatch(/\.webp\(\{\s*quality:\s*75/);
    expect(builder).not.toMatch(/resize\(\{\s*width:\s*maxWidthPx/);
  });

  test("the tightened pipeline encodes a materially smaller payload", async () => {
    const legacy = await encodeFixture(LEGACY_IMAGE_PIPELINE);
    const tightened = await encodeFixture(describeImagePipeline());

    // Width is capped before encoding, not after.
    expect(legacy.info.width).toBe(800);
    expect(tightened.info.width).toBe(640);

    // A real shrink, not a rounding difference.
    expect(tightened.data.byteLength).toBeLessThan(legacy.data.byteLength);
    expect(tightened.data.byteLength).toBeLessThan(legacy.data.byteLength * 0.7);
  });
});
