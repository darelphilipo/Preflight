/**
 * Pure image-budget helpers shared by `scripts/build-feeds.mjs` and the E2E
 * suite.
 *
 * T5b-d tightens the catalog WebP pipeline from 800px / quality 75 to 640px /
 * quality 62 (effort 6, smart subsampling) so more verified stories fit inside
 * the 45 MB flight ceiling. Keeping the numbers in one side-effect-free module
 * means the builder cannot drift from what `e2e/image-budget.spec.ts` asserts,
 * and the spec can encode the same synthetic photo with both pipelines without
 * ever running the deploy.
 */

/** Hard ceiling for every catalog image, in CSS pixels. */
export const IMAGE_MAX_WIDTH_PX = 640;

/** Options handed to `sharp(...).webp(...)` for every catalog image. */
export const IMAGE_WEBP_OPTIONS = Object.freeze({
  quality: 62,
  effort: 6,
  smartSubsample: true,
});

/** The previous pipeline, kept only so the regression spec can measure the shrink. */
export const LEGACY_IMAGE_PIPELINE = Object.freeze({
  resize: Object.freeze({ width: 800, withoutEnlargement: true }),
  webp: Object.freeze({ quality: 75 }),
});

/**
 * Resolve the exact sharp arguments for a requested width.
 *
 * Anything that is not a positive finite number falls back to the tightened
 * default, and a larger feed-config request is clamped to `IMAGE_MAX_WIDTH_PX`
 * so no single source can spend the flight budget on oversized images.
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
