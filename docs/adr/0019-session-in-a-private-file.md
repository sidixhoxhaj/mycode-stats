# 0019. Keep the sync session in a private file, not the keychain

- **Status:** Accepted
- **Date:** 2026-12-16
- **Supersedes:** [0009](0009-keychain-session.md)

## Context

The Supabase session (access and refresh token) was kept in the OS keychain through the `keyring`
crate. On macOS a keychain item is tied to the app's code signature. The app is ad-hoc signed, so
every build and every update (ADR 0017) looks like a new app, and macOS asked for the password
again each time. The owner chose no keychain prompts over the extra protection.

## Decision

Store the session in `session.json` in the app's config folder, written with `write_private`
(0600 on macOS and Linux; on Windows the user folder's permissions). Drop `keyring` on every system.

## Alternatives

- **Keep the keychain**: best protection, but a prompt after every update without a Developer ID.
- **Apple Developer ID**: a stable signature, so the keychain asks once. Costs $99 a year; it can
  come back with a new ADR if the app gets one.

## Consequences

- No keychain prompts; one dependency less, and with it the Linux Secret Service and zbus crates
  (the audit has no exceptions left).
- Any program running as the user can read the session, and it's in backups of the config folder
  (Time Machine includes it). It gives read and write access to the user's synced data and sync
  account, never content; in a shared project also what "authenticated" users may do. Signing out
  on any machine revokes every refresh token of that user; a copied access token works for up to
  an hour.
- The file is created 0600 (no window where it is readable by others), and a failed save is
  reported instead of looking like a successful sign-in.
- An older install's session in the keychain isn't read: sign in to sync once after updating. The
  old item still holds a refresh token that doesn't expire, so sign out once to revoke it, then
  delete the "mycode-stats" item in Keychain Access, Credential Manager or Seahorse.
