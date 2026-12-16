# 0009. Keep the Supabase session in the OS keychain

- **Status:** Superseded by [0019](0019-session-in-a-private-file.md)
- **Date:** 2026-12-14

## Context

The refresh token gives access to the user's synced data.

## Decision

Store the session with the `keyring` crate (macOS Keychain, Windows Credential Manager, Linux Secret Service). Fall back to a 0600 file only if the keychain is unavailable.

## Alternatives

- **Plain settings file**: Readable by anything running as the user and easy to leak in backups.

## Consequences

Adds a small dependency and needs D-Bus Secret Service on Linux.
