# 0021. Register the app itself as the macOS login item

- **Status:** Accepted
- **Date:** 2026-12-16

## Context

"Open at login" used the autostart plugin, which writes a launch agent. macOS showed it as
"mycode-stats" with a generic program icon, in its notification and in Login Items. Adding the app's
bundle id to the agent doesn't help: macOS ignores it when the program has no Team ID, and the app is
ad-hoc signed.

## Decision

On macOS 13 and later, register the app with `SMAppService.mainApp`. Windows, Linux and older macOS
keep the plugin. A launch agent from an older version is replaced at the next start.

This API can't pass `--hidden`, so at start the app asks macOS whether it was opened as a login item
and, if so, stays in the menu bar.

## Alternatives

- **Launch agent with `AssociatedBundleIdentifiers`**: tried; ignored without a Developer ID.
- **The plugin's AppleScript mode**: right name, but asks for permission to control System Events.

## Consequences

- `objc2` and `smappservice-rs` become direct dependencies. Both were already in the build.
- The npm package `@tauri-apps/plugin-autostart` is gone: the UI calls the app's own commands.
