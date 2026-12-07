import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import App from "./App";
import "./index.css";
import { normaliseRouteHash } from "./lib/historyRouting";
import { startInstallPromptWatch } from "./lib/installPrompt";

const container = document.getElementById("root");

if (!container) {
  throw new Error("Preflight could not find the #root mount point.");
}

// Issue — capture `beforeinstallprompt` before React mounts: the browser may
// fire it during the first paint, and a deferred prompt can only be replayed
// after the traveller taps our own install button.
startInstallPromptWatch();

// Rewrite a legacy `#edition*` bookmark to the canonical `#read*` route before
// React mounts, so every screen hook sees the canonical URL from the first read.
normaliseRouteHash();

createRoot(container).render(
  <StrictMode>
    <App />
  </StrictMode>
);
