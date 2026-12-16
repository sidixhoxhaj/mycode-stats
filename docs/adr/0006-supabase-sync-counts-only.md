# 0006. Optional sync through the user's own Supabase, counts only

- **Status:** Accepted
- **Date:** 2026-12-14

## Context

The user works on several Macs and PCs and wants one view, but the logs hold private content (work code, prompts). A shared cloud folder was rejected as not secure enough.

## Decision

Optional sync to a Supabase project the user owns. Only counts are sent (see [SECURITY.md](../../SECURITY.md)); full paths and content never leave the machine. Email + password auth; row-level security by `user_id`. Push only rows whose hash changed; pull incrementally by `updated_at`.

## Alternatives

- **Cloud folder (iCloud/OneDrive/Dropbox)**: Rejected by the user for security.
- **Self-hosted hub / LAN peer-to-peer**: More to run and maintain.
- **No sync**: Considered; the user chose Supabase.

## Consequences

Works across networks with no server to run. Deleted local data isn't deleted remotely except through "Delete this machine's synced data".
