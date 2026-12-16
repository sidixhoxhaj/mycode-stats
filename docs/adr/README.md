# Architecture Decision Records

Short records of decisions that shape this project. Read them before changing architecture, storage,
privacy or dependencies. To add one, copy [0000-template.md](0000-template.md) (or run `/new-adr` in
Claude Code). Never edit an accepted ADR's decision; write a new one that supersedes it.

| # | Decision | Status |
|---|---|---|
| [0001](0001-tauri-desktop-app.md) | Tauri for a light cross-platform desktop app | Accepted |
| [0002](0002-read-local-logs.md) | Read local log files instead of proxying API traffic | Accepted |
| [0003](0003-core-crate.md) | Keep parsing and sync in a UI-free core crate | Accepted |
| [0004](0004-hourly-aggregation.md) | Store usage aggregated per hour | Accepted |
| [0005](0005-cost-from-litellm.md) | Compute cost at load time from the LiteLLM price list | Accepted |
| [0006](0006-supabase-sync-counts-only.md) | Optional sync through the user's own Supabase, counts only | Accepted |
| [0007](0007-shared-supabase-project.md) | Use the existing sidixhoxhaj-site Supabase project with prefixed tables | Accepted |
| [0008](0008-profiles-and-login-tracking.md) | Profiles decided by rules, then by the account logged in at the time | Accepted |
| [0009](0009-keychain-session.md) | Keep the Supabase session in the OS keychain | Accepted |
| [0010](0010-no-chart-library.md) | Draw charts with plain SVG and CSS | Accepted |
| [0011](0011-iphone-viewer-with-tauri.md) | iPhone app as a view-only Tauri build | Accepted |
| [0012](0012-plan-limits.md) | Plan limits from Codex logs and the Claude Code status line | Accepted |
| [0013](0013-shared-ui-kit-platform-themes.md) | One shared UI kit, skinned per platform with design tokens | Accepted |
| [0014](0014-sync-limits-and-shared-settings.md) | Sync plan limits, profiles and added folders between devices | Accepted |
| [0015](0015-tray-popover.md) | A popover window for the menu bar and tray | Accepted |
| [0016](0016-supabase-setup-with-access-token.md) | Set up the Supabase project with a personal access token | Accepted |
