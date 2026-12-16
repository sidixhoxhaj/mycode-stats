# 0004. Store usage aggregated per hour

- **Status:** Accepted
- **Date:** 2026-12-14

## Context

Raw events can reach millions per year; the UI needs daily charts, hour-of-day heatmaps and per-session/model/project breakdowns. Sync must stay small.

## Decision

Aggregate into one Record per (machine, tool, account, profile, project, model, session, subagent, UTC hour).

## Alternatives

- **Per event**: Too large to sync and slow in the UI.
- **Per day**: Loses hour-of-day and breaks for time zones (a day in UTC isn't a local day).

## Consequences

Small data and fast UI. Hour-of-day is exact for whole-hour time zones; half-hour zones are off by 30 minutes. Session start/end come from the Session table, not from records.
