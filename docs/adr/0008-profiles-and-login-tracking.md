# 0008. Profiles decided by rules, then by the account logged in at the time

- **Status:** Accepted
- **Date:** 2026-12-14

## Context

The user has work and personal accounts, sometimes in the same `~/.claude` folder. The logs don't record which account sent a message.

## Decision

Each session gets one profile, from the first match of: config-folder rule → project-folder rule → account-email rule (using the account logged in at session start) → default profile. The app records account switches (every 30 s) in a local login log, and stays in the tray so it keeps tracking.

## Alternatives

- **Only separate config folders**: Accurate, but needs a habit change and doesn't fix shared folders.
- **Only path rules**: Fails when work and personal projects share folders.

## Consequences

Past usage in a shared folder can't be attributed by login: it goes to the first account seen, and path rules can override it. Switches while the app isn't running are missed. Sessions spanning a switch are attributed to the account at their start.
