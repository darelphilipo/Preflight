import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import App from "./App";
import "./index.css";
import { startInstallPromptWatch } from "./lib/installPrompt";

const container = document.getElementById("root");

if (!container) {
  throw new Error("Preflight could not find the #root mount point.");
}

// Issue — capture `beforeinstallprompt` before React mounts: the browser may
// fire it during the first paint, and a deferred prompt can only be replayed
// after the traveller taps our own install button.
startInstallPromptWatch();

createRoot(container).render(
  <StrictMode>
    <App />
  </StrictMode>
);
