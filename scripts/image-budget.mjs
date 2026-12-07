/**
 * Pure image-budget helpers shared by `scripts/build-feeds.mjs` and the E2E
 * suite.
 *
 * Issue fix — the catalog used to pack 640px / quality-62 WebP (T5b-d). That
 * saved bytes but stretched visibly soft photos across the reader. The pipeline
 * then moved to 960px / quality 78; the final sweet spot is 840px / quality 74,
 * which keeps phone and laptop spreads crisp while spending ~25–30 % fewer
 * bytes than the 960px encode — faster airport downloads inside the same 45 MB
 * flight ceiling. Keeping the numbers in one side-effect-free module means the
 * builder cannot drift from what `e2e/image-budget.spec.ts` asserts, and the
 * spec can encode the same synthetic photo with both pipelines without ever
 * running the deploy.
 */

/** Hard ceiling for every catalog image, in CSS pixels. */
export const IMAGE_MAX_WIDTH_PX = 840;

/** Options handed to `sharp(...).webp(...)` for every catalog image. */
export const IMAGE_WEBP_OPTIONS = Object.freeze({
  quality: 74,
  effort: 6,
  smartSubsample: true,
});

/** The retired 640px / quality-62 pipeline, kept so the spec can measure the clarity gain. */
export const LEGACY_IMAGE_PIPELINE = Object.freeze({
  resize: Object.freeze({ width: 640, withoutEnlargement: true }),
  webp: Object.freeze({ quality: 62, effort: 6, smartSubsample: true }),
});

/**
 * Resolve the exact sharp arguments for a requested width.
 *
 * Anything that is not a positive finite number falls back to the default, and
 * a larger feed-config request is clamped to `IMAGE_MAX_WIDTH_PX` so no single
 * source can spend the flight budget on oversized images.
 */
export function describeImagePipeline(maxWidthPx = IMAGE_MAX_WIDTH_PX) {
  const requested = Number(maxWidthPx);
  const width =
    Number.isFinite(requested) && requested > 0
      ? Math.min(Math.round(requested), IMAGE_MAX_WIDTH_PX)
      : IMAGE_MAX_WIDTH_PX;

  return {
    resize: { width, withoutEnlargement: true },
    webp: { ...IMAGE_WEBP_OPTIONS },
  };
}
