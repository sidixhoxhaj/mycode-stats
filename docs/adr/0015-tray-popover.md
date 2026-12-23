# 0015. A popover window for the menu bar and tray

- **Status:** Accepted
- **Date:** 2026-12-16

## Context

The menu bar / tray menu was a native menu: plain text lines such as "Claude Code: 5-hour 39% · week 12%".
The design ("Menu bar dropdown", "System tray menu") shows a panel with the day's tokens, a row per
account with its tool tile and a 5-hour limit meter, then the app's actions. Native menus can't show tiles
or meters.

## Decision

- On **macOS and Windows**, clicking the icon toggles a small borderless window (label `tray`, 316 px wide)
  placed under the menu bar icon (above it on Windows, below it if the taskbar is at the top). It renders
  `src/views/TrayPopover.tsx` from the same page, sizes itself to its content (`tray_resize`), and hides when
  it loses focus or on Escape. Buttons call `tray_action` (open, settings, quit).
- The main window still computes the summary (`traySummary` in stats.ts) and sends it with
  `set_tray_summary`; the app keeps the latest copy for the popover to read when it opens and pushes updates.
- macOS: the window uses the system popover material with 12 px corners. Its transparent webview needs
  Tauri's `macos-private-api` feature (`app.macOSPrivateApi`).
- App commands get permissions (`AppManifest` in `build.rs`): the popover's capability allows only
  `get_tray_summary`, `tray_action` and `tray_resize`, the main window the rest.
- **Linux** keeps the native menu: AppIndicator trays don't report clicks, only open a menu.

## Alternatives

- **Richer native menu** (icons in menu items): still no meters, and looks different on each OS.
- **Tauri positioner plugin:** a new dependency for a few lines of placement code.

## Consequences

- One more webview, created at startup and kept hidden (a few MB of memory).
- `macOSPrivateApi` rules out the Mac App Store; the app is shipped as a DMG, so that's fine.
- A click on the icon right after the popover lost focus would reopen it; a 300 ms guard prevents that.

## Update (2026-12-21)

- The menu bar shows only the icon: no token count next to it. The popover is 360 px wide.
- The popover shows, per account, the email (the profile on the right), then one row per limit
  (5-hour and weekly): a row of squares (10% each) in the tool's colour, the percentage and when it resets. An account
  without readings shows "No data". The squares use their own colours (`--meter-claude`,
  `--meter-codex`), at least 3:1 against the track.
- No token totals and no pace warning in the popover; the Insights page covers pace.
- The bottom has Open and Quit (Exit on Windows); there is no Settings button. A right-click on the
  icon opens a short native menu (Open, Quit) on macOS and Windows, since Windows users quit tray
  apps from there.
- Keyboard and screen readers: focus moves into the popover when it opens, Escape closes it,
  ⌘R / Ctrl+R refreshes and ⌘Q / Ctrl+Q quits. Each account is a heading, each row of squares a meter with its
  reset time; the list scrolls when there are many accounts.

