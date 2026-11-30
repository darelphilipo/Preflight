/// <reference types="vite/client" />
/// <reference types="vite-plugin-pwa/client" />

interface ImportMetaEnv {
  /**
   * Optional cookieless collector URL. When unset (the default for the public
   * GitHub Pages build) every analytics event stays on the traveller's device.
   */
  readonly VITE_ANALYTICS_URL?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}

interface Window {
  /**
   * E2E-only seam (set by `e2e/a11y-resilience.spec.ts` via `addInitScript`).
   * When truthy, the Edition and Saved initial loads reject so the retryable
   * storage-error state can be proven. A real traveller never sets this.
   */
  __PREFLIGHT_FORCE_STORAGE_ERROR__?: boolean;
}
