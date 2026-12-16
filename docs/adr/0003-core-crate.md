# 0003. Keep parsing and sync in a UI-free core crate

- **Status:** Accepted
- **Date:** 2026-12-14

## Context

Parsing, aggregation, pricing and sync are the risky parts and need fast tests. The Tauri crate needs system webview libraries to build.

## Decision

Put all logic in `crates/core` (pure Rust, no Tauri). `src-tauri` is a thin shell with commands, settings, keychain, tray. The core also ships a CLI.

## Alternatives

- **Everything in src-tauri**: Tests would need WebKit/GTK installed and are slower to build.

## Consequences

`cargo test -p mycode-core` runs anywhere in seconds. The CLI doubles as a debugging and demo tool. Types are duplicated by hand in `src/types.ts`.
