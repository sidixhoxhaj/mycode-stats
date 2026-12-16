# 0012. Plan limits from Codex logs and the Claude Code status line

- **Status:** Accepted
- **Date:** 2026-12-15

## Context

The user wants to see their plan limits: the 5-hour session limit and the weekly limit, both the current
windows and past ones. Codex writes them into its session logs (`rate_limits` on `token_count` events).
Claude Code does not log them anywhere. It only passes them (`rate_limits.five_hour|seven_day`, with
`used_percentage` and `resets_at`) to the status line command, for Pro and Max subscribers.

## Decision

- **Codex:** parse `rate_limits.primary|secondary` from the logs. The window length decides the kind
  (5 hours = session, 7 days = week). Full history comes from the logs.
- **Claude Code:** opt-in switch in Settings. It sets the status line in `<config>/settings.json` to also
  save its input to `<config>/mycode-stats-limits.json` (`cat > file`, or `tee file | (<existing command>)`
  so an existing status line keeps working). Turning it off restores the previous command and deletes the
  file. The app reads only `rate_limits` from that file.
- The app keeps every window it has seen (peak percentage, reset time) in `limits.json` in its data folder,
  because Claude Code only shows the current windows. Kept for 400 days.
- Limits stay on the machine: they are not synced.
- `serde_json` gets `preserve_order`, so editing the user's `settings.json` keeps its key order.

## Alternatives

- **Call Anthropic's usage endpoint with the Claude Code login token:** undocumented, and means reading
  another app's credentials from the keychain. Rejected.
- **A recorder command inside the app binary:** filters the input before saving, but breaks when the app
  moves or is uninstalled. The shell command has no such link.
- **Estimate limits from token counts:** the limits aren't published as token numbers and change by plan.

## Consequences

- Claude Code history only starts when the switch is turned on, and only gets readings while Claude Code is
  used. A peak between the last reading and the reset is missed; percentages only go up within a window,
  so the error is small.
- The snapshot file holds the whole status line input (it includes the working folder and session id).
  It stays in the Claude folder on this machine, and is overwritten on every update.
- A project's own `statusLine` setting overrides the user one, so limits aren't saved in such projects.
- On another machine, limits show only once that machine sees them too.
