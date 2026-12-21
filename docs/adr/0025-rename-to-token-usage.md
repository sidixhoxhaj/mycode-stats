# 0025. Rename the app to Token Usage

- **Status:** Accepted
- **Date:** 2026-12-21

## Context

"MyCode Stats" didn't say what the app is for (the usage and limits of AI coding tools, not code),
and "My-" names read as generic. The maintainer chose **Token Usage**. The name must not contain
"Claude" or "Codex": both are other companies' trademarks, and a name built on them suggests the app
is theirs.

The old name is more than text. It is the app identifier (which decides where settings, history and
the sync sign-in are stored), the installer and bundle name, the `mycode_` tables in each user's own
Supabase project, the status line file Claude Code writes, the crate and CLI names, and the GitHub
repo behind the update check. A plain search-and-replace would leave existing users with an empty
app, two installed copies on Windows, or broken sync.

## Decision

Rename everything, and move existing installs over without losing anything:

- **Names:** shown as "Token Usage"; technical name `tokenusage` (app id `com.sidixhoxhaj.tokenusage`,
  crates `tokenusage` and `tokenusage-core`, CLI `tokenusage-cli`, repo `sidixhoxhaj/tokenusage`,
  tables `tokenusage_*`, status line file `tokenusage-limits.json`).
- **App data:** on start, if the new config, data or cache folder has none of the app's files yet, the
  app copies the folder of the old identifier (next to it), through a temporary folder so a failed copy
  is retried next time. Copy, not move: going back to the old version still works. The exception is the
  sync sign-in (`session.json`), removed from the old folder once copied, so signing out leaves no copy
  (a downgraded app asks to sign in again). The webview's own storage isn't copied, so UI preferences
  kept by the webview (last screen, filters) start fresh.
- **Open at login:** if data was copied and the app was opened at login, it registers itself again
  under the new identity. On Windows the installer moves the `Run` entry (below).
- **Windows installer:** an NSIS hook (`src-tauri/windows/hooks.nsh`) moves the "open at login" entry
  to the new app and runs the old app's uninstaller silently, which keeps its data.
- **Claude status line:** at start, a status line that writes `mycode-stats-limits.json` is changed to
  write `tokenusage-limits.json` (`limits::migrate_hook`); until then the old file is still read.
- **Database:** migration 0005 renames the `mycode_*` tables to `tokenusage_*` and leaves views under
  the old names (`security_invoker`, so row-level security still applies; with the tables' column
  defaults, since views don't inherit them). Machines on an older version keep syncing through the
  views. The new app finds which names a project has with one request per sync, so it also works with
  projects nobody has updated. The rename runs when the user next sets up sync with an access token;
  on a project that's already renamed only 0005 runs, since 0001–0004 can't run against the views.

## Alternatives

- **Change only the shown name:** no migration at all, but the old name would stay in file names,
  folders, the CLI and the database for good.
- **Rename the tables without views:** simpler, but every machine still on an older version stops
  syncing the moment one machine updates the schema.
- **Move the old folders instead of copying:** saves a little disk space, but makes a downgrade lose
  everything.

## Consequences

- The maintainer must rename the GitHub repo to `tokenusage` **before** the first release under the new
  name: the new app checks for updates there. Older versions follow GitHub's redirect after the rename.
- Not yet tested on real machines: the Windows update from 1.0.x (hook, silent uninstall, login entry),
  and macOS "open at login" after the update replaces the bundle in place. Test both before release.
- Linux packages get a new name; users of the old `.deb`/`.rpm` remove the old package by hand.
- The `mycode_*` views must keep working until no machine runs an old version. A later migration that
  adds a required column without a default would break old versions writing through them; drop the
  views first in a release that says so.
- macOS keeps the old app bundle's path after an in-place update (`/Applications/MyCode Stats.app`)
  until the user installs the new DMG; the name shown is still Token Usage.
