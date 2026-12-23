# 0026. Session titles are shown, never saved or synced

- **Status:** Accepted
- **Date:** 2026-12-23

## Context

The Sessions page lists every session. Rows of the same project look alike, so the list needs a name per
session. Claude Code and Codex both title their sessions, but a title says what the conversation was
about, and SECURITY.md keeps content on the machine.

## Decision

Read the title from the tool's own files (`custom-title` and `ai-title` lines, Codex's
`session_index.jsonl`) and keep it in memory for the UI. It is left out of the saved history and of every
row sent to Supabase, like `project_path`. Sessions from other devices, and ones whose log is gone, show
as "Untitled". A title is never made up from the first prompt.

## Alternatives

- **Sync titles:** nicer on other devices, but sends content off the machine.
- **Save them in the history:** names would survive deleted logs, but it would keep content the tool has
  already deleted.

## Consequences

Names only show on a device that has the session's log (the one that ran it, or one holding a copy). The CLI's
`--json` leaves them out unless `--cases` is given. Tests check that neither the
history nor an upload row contains a title.
