import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import App from "./App";
import { applyPlatform } from "./ui/platform";
import "./ui/tokens.css";
import "./ui/ui.css";
// Screen styles come after the kit, so they can adjust its pieces.
import "./styles.css";

applyPlatform();

// Make the desktop app behave like a native window, not a web page.
const inTauri = "__TAURI_INTERNALS__" in window;
const touch = "ontouchend" in document;
if (inTauri && !touch) {
  document.documentElement.classList.add("native");
  // macOS: translucent window with the title bar merged into the header (see tauri.macos.conf.json).
  if (/Macintosh/.test(navigator.userAgent)) document.documentElement.classList.add("mac");
  if (import.meta.env.PROD) {
    // No web menu (Reload, Inspect…) on right-click; text fields keep Copy/Paste.
    document.addEventListener("contextmenu", (e) => {
      const el = e.target as HTMLElement | null;
      if (!el?.closest("input, textarea, [contenteditable]")) e.preventDefault();
    });
  }
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
