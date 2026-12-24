/// <reference types="vite/client" />
/// <reference types="vite-plugin-pwa/client" />

interface ImportMetaEnv {
  /**
   * Optional cookieless collector URL. When unset (the default for the public
   * GitHub Pages build) every analytics event stays on the traveller's device.
   */
  readonly VITE_ANALYTICS_URL?: string;
  /**
   * Optional "buy me a coffee" style support link. Unset in the public build, so
   * the About section simply omits the control instead of showing a dead link.
   */
  readonly VITE_SUPPORT_URL?: string;
  /**
   * Optional HTTPS-only RSS proxy endpoint for custom feeds. Unset in the
   * public build, so custom-feed fetching stays inert until a self-hoster
   * deliberately points it at their own proxy.
   */
  readonly VITE_RSS_PROXY_URL?: string;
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

  /**
   * E2E-only seam for the optional support link (`SettingsModal`). Lets one
   * test page point at a fixture URL without rebuilding with
   * `VITE_SUPPORT_URL`, which is baked in at build time.
   */
  __PREFLIGHT_SUPPORT_URL__?: string;

  /**
   * E2E-only seam for the optional custom-feed RSS proxy URL. Mirrors
   * `VITE_RSS_PROXY_URL` without requiring a rebuild.
   */
  __PREFLIGHT_RSS_PROXY_URL__?: string;
}
