# 0017. Signed updates with the Tauri updater

- **Status:** Accepted
- **Date:** 2026-12-16

## Context

New versions only reached people who went back to the releases page, downloaded and reinstalled.
An updater is also the most attractive way to attack every user at once: whoever can publish an
update runs code on every machine. And recent supply-chain attacks run code during builds.

## Decision

Use `tauri-plugin-updater`, called only from Rust commands (`check_update`, `install_update`); the
window gets no updater permission of its own.

- **Signed, for one version:** every update file is signed with a minisign key, with the version in
  the signed comment (`--app-version`). The app has the public key built in, requires that version
  (`requireSignedVersion`), and refuses anything else, so an old signed file can't pose as new.
- **The key** is a secret of the `release` GitHub environment, limited to `main` and `v*` tags,
  with a password. Only `main` or a version tag can publish.
- **Build and publish are separate jobs.** Build jobs have a read-only token and no signing key.
  The publish job runs no project build code: it signs the files with the Tauri CLI, checks every
  signature against the public key in `tauri.conf.json` (`scripts/release-manifest.mjs`, which stops
  the release on any mismatch), writes `latest.json` and creates the release.
- **Where:** `latest.json` and the files are on this repo's public GitHub releases.
- **When:** the app checks 5 seconds after start and once a day, if "Check automatically" is on
  (default). It asks first: the banner offers Update & Restart or Later.
- **Linux:** the updater can only replace AppImages. `.deb` and `.rpm` installs get the same notice
  with the address of the releases page; the version check is a plain request for `latest.json`.

## Alternatives

- **A notice only**: no new dependency, but people still reinstall by hand.
- **tauri-action building and publishing in one step**: simpler, but the signing key and a token
  that can write releases would be present while every build script runs.
- **An AppImage for Linux**: would update itself, at the cost of another, larger download.

## Consequences

- One plugin more (and the crates it pulls in), and a signing key to keep safe. Losing the key
  means installed apps can't update; leaking it means someone could ship an update. Keep a backup
  of the key file and its password outside GitHub.
- macOS: the app is ad-hoc signed, so Gatekeeper warns on the first install. Only an Apple
  Developer ID removes that.
- Version 1.0.0 has no updater; people install the first version with it by hand.
- A database change in a later version must work with the old tables, or ask for a Supabase
  token once to rerun the (rerunnable) schema.
