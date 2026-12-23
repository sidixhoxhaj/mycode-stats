# Security and privacy

tokenusage reads logs that contain your prompts, code and file paths. **Content stays on the machine;
only counts can leave it, and only to your own Supabase project.**

## What leaves the machine

Only when sync is turned on, and only to the Supabase project set in Settings:

| Sent | Never sent |
|---|---|
| Token counts per hour, request count | Prompts, replies, thinking |
| Model name | Tool inputs and outputs, commands run |
| | Session titles: shown on a device that has the session's log, never saved or sent (ADR 0026) |
| Project folder **name** (e.g. `boosq`) | Full paths (`project_path` stays local; a folder rule typed as a path outside home is sent as typed) |
| Session id, start and end time | File contents, diffs |
| Tool-call counts by tool name | Your Claude/Codex tokens or `auth.json` |
| Per session: names and counts of skills, typed slash commands, subagent types, MCP servers, hook events (runs, failures), effort levels and speed (fast mode); where each of them comes from as a short label (`boosq/.claude/skills`, `~/.claude/skills`, `Plugin · name`, `Built-in`, `AI Connector`); the main git branch name, which can hint at client or ticket names (ADR 0023) | Command arguments, hook commands and output, skill and agent prompts |
| Account email, profile name, machine name, OS | Keys, the login session, other settings |
| Plan limits: percentage used, start and reset time | The status line input the limits come from |
| Profiles: names, default, rules (folder rules inside your home folder as `~/…`) | The home folder part of any path |
| Added folders inside your home folder, as a path from `~`, with their label | Added folders outside your home folder |

Plan limits sync so every device shows them (ADR 0014). If you turn on Claude plan-limit tracking, the
app edits the status line in the Claude folder's `settings.json` (with your permission, undone when you turn
it off) so Claude Code saves its status line input to `tokenusage-limits.json` in that folder. That file
stays on the machine, and the app reads only `rate_limits` from it (ADR 0012).

If you set up sync with a Supabase access token (ADR 0016), the app also calls the Supabase
Management API (`api.supabase.com`) during that setup: it lists your organizations and projects,
checks each running project for the `tokenusage_` tables with a read-only query, may create a project, runs the schema SQL, reads the project's keys, turns off sign-ups on a
project it created, and creates your sync account. Nothing about your usage is sent in those calls.

Update checks (ADR 0017), when "Check automatically" is on or you click Check for Updates, download
`latest.json` from this repo's GitHub releases; clicking Update & Restart also downloads the update
file from there. GitHub sees your IP address, as with any download; nothing else about you or your
usage is sent. An update is installed only if it's signed with the Token Usage key built into the
app, for the version it claims to be.

The only other network request is a download of the public LiteLLM price list
(`raw.githubusercontent.com`). There is no telemetry.

## Protection

- **Row-level security** on every `tokenusage_*` table: a signed-in user can only read and write rows where
  `user_id = auth.uid()`. `anon` has no access. The publishable key in the app grants nothing by itself.
  Projects set up before the rename keep `mycode_*` views for older versions of the app; they run with the
  caller's rights (`security_invoker`), so the same row-level security applies (ADR 0025).
- **Accounts:** the access-token setup creates your sync account and turns off public sign-ups on a
  project it created. With manual setup, create the user yourself and turn off sign-ups.
- **Access token (setup only):** the personal access token can do anything in your Supabase account.
  It is passed to each setup call and never written to disk or to logs; the UI clears it
  when setup ends. The project's secret key is fetched once to create the account, kept in memory
  only, and dropped. The new project's database password is random and not kept. Delete the token in
  Supabase after setup.
- **Login session** (access + refresh token) is stored in `session.json` in the app's config folder,
  readable only by your user (0600 on macOS and Linux; your user folder's permissions on Windows).
  Not the keychain (ADR 0019), so programs running as you can read it, and it is in backups of that
  folder (keep backups encrypted). Signing out on any of your machines revokes it everywhere and
  removes the local file and the sync cache.
- **Local files** (settings, login log, session, saved history, sync cache) are written with owner-only permissions
  on macOS/Linux, from the moment they are created. The price list is public data. The saved history
  holds the same counts sync sends, never content; Settings → History → Clear deletes it.
- **Reading logs:** the app only reads. It never writes to `~/.claude` or `~/.codex`. From their login
  files it takes only the email (for Codex, decoded from the ID token in `auth.json`); tokens are never
  stored or sent. For the Insights page it also looks at tool inputs and results in memory, and keeps
  only sizes, hashes, and the names of files, commands (two plain words at most, e.g. `npm test`) and
  agents. These stay in memory: they are never saved, synced or logged (ADR 0022).
- **Session titles:** the app reads the title Claude Code or Codex gave a session (Claude Code's logs, Codex's
  `session_index.jsonl`) and keeps it in memory to show in lists. It is never saved or synced (ADR 0026). The
  developer CLI leaves titles out of `--json` unless `--cases` is given.
- **Project instructions:** the app reads `CLAUDE.md` (Claude Code) or `AGENTS.md` (Codex) in a project
  folder, and files they import with `@` inside that folder, only to count lines and characters per
  heading. It never changes them.
- **Delete:** Settings → *Delete this machine's synced data* removes that machine's rows.
  Settings → Devices → *Remove* deletes another device's rows (row-level security limits it to the
  user's own), and every machine drops that device from its cache on its next sync. Deleting the
  Supabase user removes all its rows (`on delete cascade`).
- **Webview:** strict CSP; the UI cannot make network requests. All HTTP goes through the Rust core.

## Threat model

| Threat | Mitigation |
|---|---|
| Someone gets the publishable key | RLS: no rows without a valid user session. |
| Someone signs up to your project | Turn off sign-ups (done for projects the app creates); rows are per user anyway. |
| The access token leaks during setup | Held in memory for the length of setup only, never stored; delete it in Supabase afterwards. |
| Shared Supabase project (e.g. your site's) | Tables prefixed `tokenusage_`; the site's policies are separate. Use a separate user if the site gives "authenticated" users rights. |
| Another local user reads your data | Owner-only file permissions, the session included. |
| A program running as you, or a backup, exposes the session | Possible: it's a file, not the keychain (ADR 0019). It gives read and write access to your synced data and your sync account (never prompts or code); in a shared project, also whatever "authenticated" users may do. Sign out on any machine to revoke it everywhere; a copied access token still works for up to an hour. |
| Malicious or corrupt log lines | Parser skips bad lines; no code paths run log content. |
| Stolen laptop | Same as any app: rely on disk encryption and OS login. Sign out on another machine to revoke the session. |
| A fake or old update | Updates must be signed with the Token Usage key, and the signature names the version, so an old signed file can't pose as a new one. The key is a secret of a protected GitHub environment, used only in the publish job, which runs no build code. Signing proves a file came from our release workflow, not that the build was clean; locked dependencies and audits cover that. |

## Reporting a problem

Report security problems privately under **Security → Report a vulnerability** in the GitHub repo,
not in a public issue. Other bugs go in an issue (see [CONTRIBUTING.md](CONTRIBUTING.md)).

## Dependencies (supply chain)

An attack through a library can be a poisoned new version that runs code when it's installed or built.
To guard against that:

- **Locked versions.** `package-lock.json` and `Cargo.lock` are committed. CI installs with `npm ci`, and
  tests and release builds run with `--locked`, so a build fails instead of picking up a version nobody
  tested.
- **No install scripts.** `.npmrc` sets `ignore-scripts=true`. The two packages that have scripts
  (`esbuild`, `fsevents`) ship prebuilt binaries and work without them.
- **Pinned GitHub Actions.** Every action is pinned to a commit, because a tag can be moved. That
  includes the release workflow, which can write to releases.
- **Secrets out of reach of build code.** Checkouts don't keep the GitHub token in `.git`. Release
  builds run with a read-only token and no signing key. A separate publish job, which runs no build
  code, signs the update files, checks the signatures against the app's public key and publishes.
- **Audits.** CI runs `cargo audit` (RustSec) and `npm audit` on every push and weekly. No advisories
  are ignored.
- **Few updates.** Dependabot only proposes fixes for known vulnerabilities. Other updates are done by hand.
- **Few dependencies.** New ones need a reason in an ADR (AGENTS.md). Only 6 npm packages ship in
  the app; the rest are build tools.

## For contributors (and AI agents)

Any change that adds a field to the synced rows, a new network destination, or a new file on disk needs
a review against this document (`privacy-reviewer` agent in Claude Code) and an ADR if it changes the
lists above.
