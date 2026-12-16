# 0014. Sync plan limits, profiles and added folders between devices

- **Status:** Accepted (supersedes the "limits stay on the machine" point of 0012)
- **Date:** 2026-12-16

## Context

With several devices, each one showed its own plan limits, profiles and added folders. The owner asked for
all three to follow them between devices: the 5-hour and weekly limits are per account, not per device;
profiles split usage the same way everywhere; a Claude Code or Codex folder added on one device (there can
be several of each, e.g. `~/.claude-work`) should be picked up on the others.

## Decision

- **Plan limits** sync through a new table `mycode_limits`, one row per device, tool, account, kind and
  reset time (percentage used, latest reading time). Each device uploads its windows like usage rows
  (only changed ones) and merges the others' with `limits::merge` (peak percentage per window).
- **Profiles and folders** sync through `mycode_settings`, one row per user and key (`profiles`, `folders`),
  JSON value plus `changed_at`. The settings file keeps when each was last changed on this device. On every
  sync the newest change wins: a newer stored value is taken, a newer local one uploaded. This runs before
  the scan, so another device's profiles and folders apply right away.
- **Folders are shared only inside the home folder, written as a path from `~` (e.g. `~/.claude-work`).** Each device resolves them
  against its own home (`/Users/me`, `C:\Users\me`, `/home/me`). Folders elsewhere stay on the device.
  Taking the shared list replaces this device's home folders and keeps the others. An empty shared list
  changes nothing, so removing the last added folder on one device doesn't wipe the others.
- The phone app takes shared settings but never uploads them.

## Alternatives

- **Merge settings field by field:** handles edits on two devices at once, but profiles and rules depend on
  each other (rules name profiles, the default must exist). Whole-value, newest-wins is predictable.
- **Sync full folder paths:** they leak user and machine names and mean nothing on another OS. Rejected.
- **Per-device settings rows:** every device would need a way to pick the "right" one. No.

## Consequences

- New data leaves the device: limit percentages and reset times, profile names, profile rule patterns
  (emails as typed; folder and project rules inside home rewritten to `~/…`, others as typed, so a path
  outside home typed into a rule does leave the device), and added folders inside home as a path from `~`
  with their label. SECURITY.md lists them.
- Shared folder paths are checked on the way in: only `~/` paths made of plain folder names (no `..`, `.`,
  empty parts or drive letters), so a stored row can't point a device outside its home folder.
- A stored change time more than a day ahead is ignored and this device's value uploaded instead; an
  invalid stored value is also replaced by this device's.
- Two devices editing profiles between syncs: the later edit wins and the other is lost.
- Settings saved before this change count as "never changed", so a device joining sync takes the stored
  profiles and folders instead of uploading its own.
- Removing a device's data also removes its limit rows; shared settings stay, as they belong to the user.
