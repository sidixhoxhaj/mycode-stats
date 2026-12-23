# Architecture

## Overview

```
 ~/.claude*/projects/**/*.jsonl ─┐
 ~/.codex*/sessions/**/*.jsonl ──┤
                                 ▼
                  ┌──────────── crates/core (Rust) ────────────┐
                  │ sources  → find config folders + login email│
                  │ parse    → per-file Events, Calls, Spans    │
                  │ Scanner  → dedupe, attribute, hourly Records│
                  │ profiles → account at time t, profile rules │
                  │ pricing  → cost per Record                  │
                  │ supabase → push changed rows, pull others   │
                  └────────────────────┬───────────────────────┘
                                       │ Dataset (JSON over Tauri IPC)
                  ┌────────────────────▼───────────────────────┐
                  │ src-tauri: commands, settings, session,     │
                  │ login tracker thread, tray, autostart       │
                  └────────────────────┬───────────────────────┘
                                       ▼
                  ┌────────────────────────────────────────────┐
                  │ src (React): filters + stats.ts + SVG charts│
                  └────────────────────────────────────────────┘
                                       ▲
                     Supabase (optional): tokenusage_usage_hourly,
                     tokenusage_sessions, tokenusage_machines,
                     tokenusage_limits, tokenusage_settings (RLS)
```

The app is offline-first. Everything works without Supabase; sync only adds other machines' rows.

## Components

### `crates/core`: no UI, testable on its own

| Module | Job |
|---|---|
| `sources.rs` | Finds Claude Code / Codex config folders (auto + manual), reads the logged-in email (`~/.claude.json` → `oauthAccount.emailAddress`; Codex `auth.json` → JWT `email`). |
| `parse.rs` | Reads one JSONL file into `Event`s (token usage), `Call`s (tool calls), session `Span`s and, for the insights, ordered `Step`s from the last 31 days (sizes, hashes and names only; in memory). Formats in [LOG-FORMATS.md](LOG-FORMATS.md). |
| `insights.rs` | Fixed rules over the steps that find habits that waste tokens, with the share of usage each took. Claims per request are capped at its cost. See [INSIGHTS.md](INSIGHTS.md) and [ADR 0022](adr/0022-insights-from-fixed-rules.md). |
| `lib.rs` (`Scanner`) | Caches parsed files by (size, mtime). Per source: pass 1 builds session spans and assigns each session one account and profile; pass 2 dedupes events and sums them into hourly `Record`s. |
| `profiles.rs` | Profile rules and the login timeline (`LoginEvent`). See [ADR 0008](adr/0008-profiles-and-login-tracking.md). |
| `pricing.rs` | Prices per token from the LiteLLM list (cached 24 h), built-in fallback, family fallback for unknown models. |
| `supabase.rs` | Password sign-in, token refresh, upsert of changed rows, incremental pull by `updated_at`, delete of one machine's data. |
| `provision.rs` | Sets up a Supabase project with the user's access token through the Management API (`api.supabase.com`): list or create a project, run the schema, read keys, turn off sign-ups, create the sync account. The token is never stored. See [ADR 0016](adr/0016-supabase-setup-with-access-token.md). |
| `bin/cli.rs` | Terminal summary or `--json` dataset. Used for demos and debugging. |

### `src-tauri`: app shell

- **Commands:** `app_info` (the app version), `load_data(sync)`, `get_settings`, `save_settings`,
  `sign_in`, `sign_out`, `delete_machine_data`, and the `supabase_*` setup commands (overview,
  create project, wait until ready, add tables, finish). Heavy work runs in `spawn_blocking`.
- **State:** one `Scanner` (file cache), the price list (refreshed every 6 h), the login log.
- **Login tracker:** a thread checks every 30 s which email each config folder is logged in to and
  appends changes to `logins.json` (app data dir).
- **Refresh timer:** the same thread sends `refresh` to the UI when the interval from Settings has
  passed, and the UI calls `load_data`. The timer isn't in the UI because hidden windows get paused;
  `backgroundThrottling: disabled` keeps the hidden page able to answer (macOS 14+).
- **Desktop only:** macOS, Windows and Linux. There is no phone build ([ADR 0018](adr/0018-drop-the-iphone-app.md)).
- **Tray + autostart:** closing the window hides it; the app keeps tracking from the tray. Optional
  start at login with `--hidden`. On macOS and Windows the icon opens a popover window (`tray`,
  `views/TrayPopover.tsx`); Linux gets a native menu ([ADR 0015](adr/0015-tray-popover.md)).
- **Shared settings:** with sync on, profiles and `~/` folders sync through `tokenusage_settings` (newest
  change wins) and plan limits through `tokenusage_limits` ([ADR 0014](adr/0014-sync-limits-and-shared-settings.md)).
- **Saved history:** after each scan, this machine's records and sessions are merged with
  `history.json`, so usage stays after Claude Code deletes old logs. Logs win wherever they still
  have anything for a project-hour ([ADR 0020](adr/0020-local-history.md)); sync pushes the result.
- **Files:** `settings.json` (config dir), `logins.json` and `history.json` (data dir), `prices.json` and
  `sync-cache.json` (cache dir), and the Supabase session in `session.json` (config dir). All written
  with `write_private` (0600 on Unix). No keychain ([ADR 0019](adr/0019-session-in-a-private-file.md)).

### `src`: UI

- `api.ts`: Tauri `invoke` wrapper; falls back to `public/demo.json` in a plain browser.
- `stats.ts`: all filtering and aggregation (totals, daily series, week×hour grid, calendar, group-by,
  top sessions, tool calls). Components only render.
- `insights.ts`: Insights texts, groups, and the weekly pace and unusual-day maths for `views/Insights.tsx`.
- `components/Charts.tsx`: stacked daily bars, heatmaps, calendar, ranked lists with share squares. Plain SVG/CSS with
  a shared hover tooltip. Colors are CSS variables with separate light and dark values.

## Data model

All times are UTC unix seconds.

**Record**: one row per (machine, tool, account, profile, project, model, session, subagent, hour):
token counts (`input` = fresh input, `output`, `cache_read`, `cache_write_5m`, `cache_write_1h`,
`reasoning` (informational, already in output)), `requests`, and `cost` (filled in at load time).

**Session**: machine, tool, account, profile, project, `project_path` (local only, never synced),
start, end, tool-call counts by name, main `git_branch`, and `features`: counts of skills, typed
commands, subagents, MCP servers, hooks, effort and speed (ADR 0023).

**Dataset**: what the UI gets: records, sessions, sources found, machines, sync status, profile names,
pricing source, estimated/unpriced models, `tracking_since`, and `insights`.

**Insight**: one row per (kind, tool, project) on this machine: `share` (0–100 % of this machine's usage
in the last 30 days), `count`, `amount`, `model`, and `cases` (files, commands or agents, for the popup).
Computed on each load from the logs; never saved or synced.

Hourly aggregation keeps the data small (thousands of rows per year, not millions) while still allowing
hour-of-day charts in any time zone with whole-hour offsets. See [ADR 0004](adr/0004-hourly-aggregation.md).

## Load and sync flow

1. Track logins (record any account switch).
2. Discover sources; scan files (only changed files are re-parsed).
3. Load the price list if stale. Compute the insights from the cached parsed files (`Scanner::steps`).
4. If sync is on: refresh the session if it expires within 60 s; on desktop, push rows whose hash changed
   since the last push and upsert this machine; pull other machines' rows with `updated_at` newer than the last pull;
   save the cache.
5. Merge local + cached remote rows (remote rows for this machine are ignored), apply prices, return.

On a sync error the app still shows local data plus the last cached remote data, and the error appears
in the header.

## Build and release

- One Cargo workspace (`crates/core`, `src-tauri`), release profile tuned for size.
- `.github/workflows/ci.yml`: core tests + UI build on every push.
- `.github/workflows/release.yml`: build jobs (read-only, no secrets) make the macOS arm64 + x64,
  Windows and Linux installers; a publish job signs the update files, checks the signatures
  (`scripts/release-manifest.mjs`), writes `latest.json` and creates the release
  ([ADR 0017](adr/0017-signed-updates.md)). macOS builds are ad-hoc signed, not notarized.
- Updates: `check_update` / `install_update` in `src-tauri` use `tauri-plugin-updater`; Linux
  `.deb`/`.rpm` installs get a notice from `tokenusage_core::update`.
