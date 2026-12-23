# AGENTS.md

Instructions for AI coding agents (Claude Code, Codex, Cursor, …) working in this repo.
Humans: see [README.md](README.md).

## What this is

`tokenusage` is a desktop app (Tauri 2: Rust + React) that reads the local session logs of
**Claude Code** and **Codex**, and shows usage and API-equivalent token cost. It can split usage into
profiles (work/personal) and optionally sync counts between machines through Supabase.

Read before larger changes:

- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md): components, data flow, data model
- [docs/LOG-FORMATS.md](docs/LOG-FORMATS.md): the Claude Code and Codex log formats and their traps
- [SECURITY.md](SECURITY.md): privacy rules and threat model
- [docs/adr/](docs/adr/): why things are the way they are. Don't reverse a decision without a new ADR.

## Layout

```
crates/core/          Rust library, no UI. Parsing, aggregation, pricing, profiles, Supabase client, CLI.
  src/parse.rs          Log parsers (one per tool), incl. session features (ADR 0023)
  src/lib.rs            Scanner: files → hourly Records + Sessions
  src/history.rs        Saved history: keeps usage after the tools delete old logs
  src/insights.rs       Insights: fixed rules over parsed steps (docs/INSIGHTS.md, ADR 0022)
  src/sources.rs        Finds config folders, reads the logged-in email
  src/profiles.rs       Profile rules, login timeline
  src/limits.rs         Plan limits (5-hour, weekly), Claude Code status line hook
  src/pricing.rs        LiteLLM prices + built-in fallback
  src/supabase.rs       Auth + push/pull over PostgREST
  src/bin/cli.rs        Terminal summary / JSON dump
  tests/parse.rs        Fixture tests
src-tauri/src/lib.rs  App shell: commands, settings, sync session, login tracker, tray, updates
src/                  React UI (no chart library)
  stats.ts              All filtering/aggregation for the UI
  insights.ts           Insights texts, groups, weekly pace and unusual-day maths
  ui/                   Shared UI kit (ADR 0013): tokens.css (brand, semantic, per-platform skins),
                        platform.ts, atoms/ (Button, Switch…), molecules/ (Card, Stat, Dialog…), ui.css
  components/           Organisms: Sidebar, Screen (page header + scroll), Filters, Charts.tsx (SVG)
  views/                Screens: Overview, Usage (Activity), Sessions (all, from Activity), Projects, Insights, Settings, Onboarding
supabase/migrations/  Database schema (tables prefixed tokenusage_)
scripts/              Demo log generator, icon builder, release manifest (signature check)
```

## Commands

```sh
cargo test -p tokenusage-core          # unit + fixture tests (fast, no UI deps)
npm run build                      # type-check + build the UI
npm run tauri dev                  # run the app
npm run tauri build                # installer for this OS
cargo run -p tokenusage-core --bin tokenusage-cli            # summary of this machine
cargo run -p tokenusage-core --bin tokenusage-cli -- --json  # full dataset as JSON
```

UI preview without Tauri: generate demo data (see README → Development), then `npm run dev`.

Before finishing any change, run `cargo test -p tokenusage-core` and `npm run build`. If you touched
`src-tauri`, also run `cargo check -p tokenusage`.

## Rules

1. **Never send content off the machine.** Only counts may be synced: tokens, model, project folder
   *name*, session id, times, tool-call counts, account email, profile. Never prompts, replies, tool
   inputs, file contents or full paths. See SECURITY.md.
2. **Parsing is lossy by design and must survive bad input.** Logs are written by tools we don't control and
   change between versions. Skip lines you can't read; never panic on bad input. Add a fixture test for
   every format change.
3. **Don't double count.** Claude Code repeats usage per content block and copies history on resume:
   dedupe by `message.id:requestId`. Codex token counts are running totals: use deltas. See LOG-FORMATS.md.
4. **Cost is computed, never stored.** Records carry tokens; `apply_pricing` adds cost when loading.
5. **Timestamps are UTC unix seconds** everywhere in Rust and in the database. Convert to local time
   only in the UI.
6. **Schema changes** go in a new file in `supabase/migrations/`, keep RLS on every table, and must be
   mirrored in `crates/core/src/supabase.rs` (row builders, conflict columns, pull mapping) and
   `src/types.ts`.
7. **Model types are shared.** A field added to `Record`/`Session`/`Dataset` in `crates/core/src/model.rs`
   must also be added to `src/types.ts`. Use `#[serde(default)]` for new fields so old sync caches load.
8. **Keep it light.** No new runtime dependencies (Rust or npm) without a reason in the PR/ADR. No chart
   library; the UI is plain SVG + CSS.
9. **Cross-platform.** Code paths must work on macOS, Windows and Linux. There is no phone app
   (ADR 0018). Handle `\` and `/` in paths;
   use `dirs` for home/config dirs; no shelling out.
10. **Charts:** color follows the tool (Claude Code dark blue, Codex light blue, from the brand ramp),
    sequential ramps are one hue, and every chart has a hover tooltip. Text never uses series colors.

## Style

- UI: use semantic tokens from `src/ui/tokens.css`, never raw colors. Platform differences are
  token changes; branch on `platform` only in shell pieces (sidebar selection, tray menus).

- Rust: stable, edition 2021, `cargo fmt`. Errors in the app layer are `String` for Tauri; the core
  avoids `unwrap()` on external data.
- TypeScript: strict mode, function components, no state libraries. Keep aggregation in `stats.ts`, not
  in components.
- Plain, short user-facing text. Say what the user can do, not how the code works.

## Making a decision

If a change alters architecture, storage, privacy or a dependency, add an ADR: copy
`docs/adr/0000-template.md` to the next number and link it from `docs/adr/README.md`.

## Branches and pull requests

- One branch per version, named `release/X.Y.Z` (not after a feature, and not `vX.Y.Z`, which is the
  tag). Every feature and fix of that version goes on it.
- One pull request per version, titled `Token Usage X.Y.Z`. Its description is the release notes:
  what changed for the user, grouped under **New**, **Improved** and **Fixed**, in plain words. Put
  checks and anything technical under a last **For developers** heading. The Release workflow copies
  the description onto the GitHub release.
- Pick the version by what's in it: a new feature raises the middle number (1.1.0), fixes only the
  last (1.1.1).

## Releasing a version

Ask the maintainer before bumping, merging or tagging. Then, in this order:

1. Bump `version` on the `release/X.Y.Z` branch in `package.json`, `src-tauri/tauri.conf.json`,
   `src-tauri/Cargo.toml` and `crates/core/Cargo.toml` (lockfiles follow), run the checks, push.
2. If the PR is a draft, mark it ready for review.
3. Squash-merge the PR into `main`, so `main` has one commit per PR.
4. Tag the squashed commit on `main` (`vX.Y.Z`, matching the version) and push the tag. That starts
   the Release workflow.

Never tag or release from a feature branch: every version tag points to a commit on `main`.
