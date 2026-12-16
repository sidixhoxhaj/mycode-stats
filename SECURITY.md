# Security and privacy

mycode-stats reads logs that contain your prompts, code and file paths. The design rule is simple:
**content stays on the machine; only counts can leave it, and only to your own Supabase project.**

## What leaves the machine

Only when sync is turned on, and only to the Supabase project set in Settings:

| Sent | Never sent |
|---|---|
| Token counts per hour, request count | Prompts, replies, thinking |
| Model name | Tool inputs and outputs, commands run |
| Project folder **name** (e.g. `boosq`) | Full paths (`project_path` stays local; a folder rule typed as a path outside home is sent as typed) |
| Session id, start and end time | File contents, diffs |
| Tool-call counts by tool name | Your Claude/Codex tokens or `auth.json` |
| Account email, profile name, machine name, OS | Keys, the login session, other settings |
| Plan limits: percentage used and reset time | The status line input the limits come from |
| Profiles: names, default, rules (folder rules inside your home folder as `~/…`) | The home folder part of any path |
| Added folders inside your home folder, as a path from `~`, with their label | Added folders outside your home folder |

Plan limits sync so every device shows them (ADR 0014). If you turn on Claude plan-limit tracking, the
app edits the status line in the Claude folder's `settings.json` (with your permission, undone when you turn
it off) so Claude Code saves its status line input to `mycode-stats-limits.json` in that folder. That file
stays on the machine, and the app reads only `rate_limits` from it (ADR 0012).

If you set up sync with a Supabase access token (ADR 0016), the app also calls the Supabase
Management API (`api.supabase.com`) during that setup: it lists your organizations and projects,
checks each running project for the `mycode_` tables with a read-only query, may create a project, runs the schema SQL, reads the project's keys, turns off sign-ups on a
project it created, and creates your sync account. Nothing about your usage is sent in those calls.

The only other network request is a download of the public LiteLLM price list
(`raw.githubusercontent.com`). There is no telemetry.

## Protection

- **Row-level security** on every `mycode_*` table: a signed-in user can only read and write rows where
  `user_id = auth.uid()`. `anon` has no access. The publishable key in the app grants nothing by itself.
- **Accounts:** the access-token setup creates your sync account and turns off public sign-ups on a
  project it created. With manual setup, create the user yourself and turn off sign-ups.
- **Access token (setup only):** the personal access token can do anything in your Supabase account.
  It is passed to each setup call and never written to disk, the keychain or logs; the UI clears it
  when setup ends. The project's secret key is fetched once to create the account, kept in memory
  only, and dropped. The new project's database password is random and not kept. Delete the token in
  Supabase after setup.
- **Login session** (access + refresh token) is stored in the OS keychain (macOS Keychain, Windows
  Credential Manager, Linux Secret Service). If that's unavailable, a file only your user can read
  (0600). Signing out removes it and the sync cache.
- **Local files** (settings, login log, price and sync caches) are written with owner-only permissions
  on macOS/Linux.
- **Reading logs:** the app only reads. It never writes to `~/.claude` or `~/.codex`. From their login
  files it takes only the email (for Codex, decoded from the ID token in `auth.json`); tokens are never
  stored or sent.
- **Delete:** Settings → *Delete this machine's synced data* removes that machine's rows. Deleting the
  Supabase user removes all its rows (`on delete cascade`).
- **Webview:** strict CSP; the UI cannot make network requests. All HTTP goes through the Rust core.

## Threat model

| Threat | Mitigation |
|---|---|
| Someone gets the publishable key | RLS: no rows without a valid user session. |
| Someone signs up to your project | Turn off sign-ups (done for projects the app creates); rows are per user anyway. |
| The access token leaks during setup | Held in memory for the length of setup only, never stored; delete it in Supabase afterwards. |
| Shared Supabase project (e.g. your site's) | Tables prefixed `mycode_`; the site's policies are separate. Use a separate user if the site gives "authenticated" users rights. |
| Another local user reads your data | Owner-only file permissions; keychain for the session. |
| Malicious or corrupt log lines | Parser skips bad lines; no code paths run log content. |
| Stolen laptop | Same as any app: rely on disk encryption and OS login. Sign out to revoke the refresh token. |

## Reporting a problem

This is a private project. Open an issue in the repo, or tell the owner directly.

## Dependencies (supply chain)

Most attacks through libraries publish a poisoned new version that runs code when it's installed or
built. So:

- **Locked versions.** `package-lock.json` and `Cargo.lock` are committed. CI installs with `npm ci`, and
  tests and release builds run with `--locked`, so a build fails instead of picking up a version nobody
  tested.
- **No install scripts.** `.npmrc` sets `ignore-scripts=true`. The two packages that have scripts
  (`esbuild`, `fsevents`) ship prebuilt binaries and work without them.
- **Pinned GitHub Actions.** Every action is pinned to a commit, not a tag that can be moved. The
  release workflow can write to releases, so this matters most there.
- **Token out of reach where possible.** Checkouts don't keep the GitHub token in `.git`. The release
  build step still has a token that can write releases while build scripts run (tauri-action builds
  and uploads in one step); splitting build and publish into separate jobs would remove that.
- **Audits.** CI runs `cargo audit` (RustSec) and `npm audit` on every push and weekly. Ignored
  advisories are listed with a reason in `.cargo/audit.toml`, and CI fails if the ignored crates start
  being built.
- **Slow updates.** Dependabot proposes updates weekly, only for releases at least 7 days old.
- **Few dependencies.** New ones need a reason in an ADR (AGENTS.md). Only 6 npm packages ship in
  the app; the rest are build tools.

## For contributors (and AI agents)

Any change that adds a field to the synced rows, a new network destination, or a new file on disk needs
a review against this document (`privacy-reviewer` agent in Claude Code) and an ADR if it changes the
lists above.
