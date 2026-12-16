// Which OS skin to use. The webview's user agent names the OS on every desktop platform Tauri
// supports (WKWebView, WebView2, WebKitGTK), so no plugin is needed.
// In the browser preview, add ?platform=windows (or macos, linux) to see another skin.

export type Platform = "macos" | "windows" | "linux";

const PLATFORMS: readonly Platform[] = ["macos", "windows", "linux"];

function detect(): Platform {
  const asked = new URLSearchParams(window.location.search).get("platform");
  if (asked && (PLATFORMS as readonly string[]).includes(asked)) return asked as Platform;
  const ua = navigator.userAgent;
  if (/Windows/.test(ua)) return "windows";
  if (/Linux|X11|CrOS/.test(ua) && !/Android/.test(ua)) return "linux";
  return "macos";
}

export const platform: Platform = detect();

/** Puts the platform on <html data-platform> so tokens.css picks the skin. Call once at startup. */
export function applyPlatform() {
  document.documentElement.dataset.platform = platform;
}
