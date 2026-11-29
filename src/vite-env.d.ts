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
