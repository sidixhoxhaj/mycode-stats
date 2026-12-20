# 0024. Split a plan-limit window at a usage reset

- **Status:** Accepted
- **Date:** 2026-12-20

## Context

A plan-limit window (5-hour or weekly) was stored once per tool, account, kind and reset time,
keeping its highest reading. When the provider resets usage early, that goes wrong:

- **Same reset time** (use drops to 0, the week still ends on Thursday): the low readings matched
  the old window and were dropped, so the app kept showing the old peak until the week ended.
- **New window** (a fresh 7 days from the reset): the old window kept its original end and
  overlapped the new one, so tokens after the reset counted in both.

## Decision

A window can be split. `LimitWindow` gets `started_at` (0 = its end minus its length). `limits::merge`
treats a newer reading that is at least 15 points lower and at most half the peak as a reset: the
part before ends at that reading and keeps its peak; the part after starts there. A new window that
starts inside a still-running one ends that one at its start. Batches are sorted by reading time,
so merging saved history, a fresh scan and other devices' copies gives the same parts.

The part before a reset takes the reset moment as its `resets_at`, so the synced primary key
(`machine, tool, account, kind, resets_at`) stays unique without changing it. Migration 0004 adds
`mycode_limits.started_at`; projects without it keep syncing without the field (same fallback as
0003).

## Alternatives

- **Keep every reading** and work out windows when showing them: exact, but stores and syncs far
  more rows for little gain.
- **Keep the latest reading instead of the peak**: fixes resets but loses the peak when readings
  come in out of order or from another device.

## Consequences

- A reset week shows as two parts: Activity's week strip lists both in its tooltip, Overview's past
  weeks show two bars, and the pace insight uses the part's own length.
- Single readings fed in reverse order one at a time can't be told apart; real readings come in
  time order or in batches.
- A project on the old schema shows the part before a reset as an ordinary window on other devices.
