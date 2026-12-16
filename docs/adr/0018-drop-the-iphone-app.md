# 0018. Drop the iPhone app

- **Status:** Accepted
- **Date:** 2026-12-16
- **Supersedes:** [0011](0011-iphone-viewer-with-tauri.md)

## Context

ADR 0011 added a view-only iPhone build: the same app, without logs, that only pulled synced rows.
It was never released (no Xcode project was committed), but it shaped the code: a `VIEW_ONLY` flag,
`#[cfg(desktop)]` gates around the tray, autostart and updates, a `mobile` mode in every view, a
separate desktop capability file, iOS icons and config. The owner decided the app is desktop only.

## Decision

Remove the iPhone build and everything that existed for it: `VIEW_ONLY` and its branches,
the `#[cfg(desktop)]` gates (every build is a desktop build now), the phone layout and `mobile`
props in the UI, `tauri.ios.conf.json`, `icons/ios` and their generator, and the dev-server host
setting for phones. `capabilities/desktop.json` is merged into `default.json`.

## Alternatives

- **Keep it dormant**: costs a branch in most views and commands for a build nobody ships.
- **A web page that reads Supabase**: possible later, without touching the desktop app.

## Consequences

- Simpler code: one platform family, one capability file, no view-only paths.
- Synced usage can't be viewed on a phone. The rows stay in the user's own Supabase project.
- Bringing a phone app back needs a new ADR.
