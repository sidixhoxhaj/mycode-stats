# 0002. Read local log files instead of proxying API traffic

- **Status:** Accepted
- **Date:** 2026-12-14

## Context

Usage data could come from a proxy in front of the API, vendor usage APIs, or the logs the tools already write.

## Decision

Read the JSONL session logs that Claude Code and Codex write locally. Never modify them.

## Alternatives

- **HTTP proxy**: Sees everything, but needs certificates, breaks with subscription auth, and adds a point of failure to the user's daily tools.
- **Vendor usage APIs**: Not available for subscription plans, and none give per-project or per-session detail.

## Consequences

Zero setup and full history from day one. The formats are undocumented and change, so parsers must be defensive and tested ([LOG-FORMATS.md](../LOG-FORMATS.md)). claude.ai chats and Cursor are not covered.
