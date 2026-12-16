# 0020. Keep a local history of this machine's usage

- **Status:** Accepted
- **Date:** 2026-12-16

## Context

The app has no store of its own: it reads the logs at start and keeps parsed files in memory. Claude
Code deletes session logs older than 30 days by default, so older usage disappeared from the app.
Sync kept those rows in Supabase, but the app never pulls its own machine's rows back, and without
sync there was no copy at all.

## Decision

After each scan, merge this machine's records and sessions with `history.json` in the app's data
folder and save the result (written with `write_private`, only when it changed).

- The logs stay the source of truth. A saved record is used only when the logs have nothing left for
  its tool, project and hour. Resuming a session copies earlier lines into a new file with their
  old times, so a deleted session and its copy fall in the same project-hour and never both count.
- Only counts are saved: the same fields sync sends. Cost is cleared and computed when loading.
- Kept rows take the current machine name. Sync pushes the merged set, so other devices see it too.
- Settings → History shows how far back it goes and can clear it.

## Alternatives

- **SQLite**: a new dependency for a few MB of hourly rows. Not needed yet.
- **Pull this machine's rows from Supabase**: works only with sync on. Could be added later to fill
  in history from before this version.
- **Merge per session**: double counts when a deleted session was resumed (the copy has a new id).
- **Earliest logged hour as a cut-off**: a long resumed session moves it back and hides deleted
  sessions in between.

## Consequences

- Usage survives log clean-up from the first run of this version on; earlier deleted logs can't come
  back.
- A deleted session that shares a project-hour with a live one loses that hour. Rare, and it never
  over-counts.
- Saved rows keep the profile and account they had when saved; changing profile rules doesn't
  re-sort them. Clear the history to start over.
- "Remove this device's data from sync" also turns off sync on that device; otherwise the next
  sync would upload the saved history again.
- Renaming the device moves its history to the new name. Rows already synced under the old name
  stay in Supabase and show as another device; remove them before renaming (or remove the old
  device from another machine).
- A history file that can't be read is moved aside as `history.json.bad`, never overwritten.
- One more local file with counts (no content). It's in backups of the data folder, like the
  settings.
