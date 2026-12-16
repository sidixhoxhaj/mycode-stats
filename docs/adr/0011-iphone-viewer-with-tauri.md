# 0011. iPhone app as a view-only Tauri build

- **Status:** Superseded by [0018](0018-drop-the-iphone-app.md)
- **Date:** 2026-12-15

## Context

The user wants to check usage on his iPhone. A phone has no Claude Code or Codex logs, so it can only
show what the computers sync. A web app was ruled out by the user; Android isn't needed.

## Decision

Build the same Tauri app for iOS as a **view-only** client:

- `VIEW_ONLY = cfg!(mobile)` in `src-tauri`: no log scanning, no login tracking, no upload. `supabase::sync`
  takes `Option<Upload>`; the phone passes `None` and pulls every machine's rows.
- Desktop-only parts (tray, autostart, hide-on-close, login tracker) are behind `#[cfg(desktop)]`;
  `tauri-plugin-autostart` is a desktop-only dependency and its permission lives in
  `capabilities/desktop.json`.
- The UI asks `app_info` and switches to a phone layout and a Supabase-only Settings screen.
- The login session is stored in the iOS keychain through the same `keyring` code.
- iOS builds are made on a Mac (`npm run tauri ios build`); `src-tauri/gen/apple` is generated there.

## Alternatives

- **PWA / hosted web app**: least work, but rejected by the user.
- **Native SwiftUI app + widget**: best iPhone feel, but a second codebase.
- **Android too**: not needed now; the same code would build for it.

## Consequences

One codebase for desktop and phone. iOS can't be built or type-checked on Linux CI; it needs Xcode and an
Apple Developer team. Tauri's mobile support is newer than desktop, so expect platform quirks. A home-screen
widget would need native Swift (WidgetKit) later.
