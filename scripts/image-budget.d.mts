/**
 * Types for the pure image-budget helpers used by `scripts/build-feeds.mjs`.
 * The E2E suite imports the module directly to prove the tightened pipeline.
 */

export declare const IMAGE_MAX_WIDTH_PX: number;

export declare const IMAGE_WEBP_OPTIONS: {
  readonly quality: number;
  readonly effort: number;
  readonly smartSubsample: boolean;
};

export declare const LEGACY_IMAGE_PIPELINE: {
  readonly resize: { readonly width: number; readonly withoutEnlargement: boolean };
  readonly webp: { readonly quality: number };
};

export declare function describeImagePipeline(maxWidthPx?: number): {
  resize: { width: number; withoutEnlargement: boolean };
  webp: { quality: number; effort: number; smartSubsample: boolean };
};
