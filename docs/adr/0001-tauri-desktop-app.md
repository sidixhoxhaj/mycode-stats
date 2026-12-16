# 0001. Tauri for a light cross-platform desktop app

- **Status:** Accepted
- **Date:** 2026-12-14

## Context

The app must run on macOS, Windows and Linux, stay running in the background (for login tracking) and be light. The author knows React/TypeScript.

## Decision

Build with Tauri 2: a Rust backend and a React UI in the system webview.

## Alternatives

- **Electron**: Same web stack, but 100 MB+ installers and much higher memory for an app that runs all day.
- **Native per platform (SwiftUI/WinUI/GTK)**: Three UIs to maintain.
- **CLI + local web page**: Lightest, but no tray, no autostart, no keychain integration, and awkward for non-terminal use.

## Consequences

Installers are a few MB (the Linux AppImage is larger because it bundles WebKit). Rendering differs slightly per OS webview (WebKit on macOS/Linux, WebView2 on Windows); CSS must stay standard. Builds for each OS run in GitHub Actions.
