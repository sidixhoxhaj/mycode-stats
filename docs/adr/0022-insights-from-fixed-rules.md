# 0022. Insights from fixed rules on local logs

- **Status:** Accepted
- **Date:** 2026-12-18

## Context

Users see how many tokens they use, but not why, or what would use fewer. The logs say more than the
hourly `Record`s keep: what each tool call read, returned or failed on, when a session was compacted,
which model ran which agent. Most token waste shows up there: long sessions, huge command output,
breaks that expire the cache, big models doing small jobs. The full spec is
[docs/INSIGHTS.md](../INSIGHTS.md).

## Decision

Add an **Insights** page fed by 13 fixed rules in `crates/core/src/insights.rs`. No model calls.

- The parsers also record an ordered list of `Step`s per file: requests, reads, edits, commands, agent
  starts, tool results, prompts and compactions. A step keeps sizes, hashes and names of files,
  commands and agents, never text. Steps stay in memory, from the same file cache as the scan.
- Rules work on *chains* (one file, one agent, in order) over the last 30 days of logs, not on `Record`s
  or saved history. A request is counted only in the first file its dedupe key appears in.
- Each rule returns *claims* (request, USD saved). Claims are applied in rule order and each takes at
  most what is left of that request's cost, so the totals never pass what was spent.
- The UI gets percentages of this machine's usage, not costs (cost is never stored, AGENTS.md rule 4).
  Texts live in the UI (`src/insights.ts`); Rust sends kinds and numbers.
- `CLAUDE.md` / `AGENTS.md` in a project folder are read only to count lines and characters, following
  `@` imports inside the project.
- Insights are not synced. Syncing their numbers (never the cases) is a later, optional step.

## Alternatives

- **Ask a model to review the logs**: costs tokens to save tokens, sends content off the machine.
- **Compute from hourly `Record`s or history**: they can't tell a huge output or a repeated read apart.
- **Store steps in `history.json`**: more data to protect for little gain; logs cover 30 days anyway.

## Consequences

- Insights cover only what is still in the logs, about 30 days with Claude Code's default clean-up.
- The log fields for tool inputs and results are not documented and can change. The parsers skip what
  they can't read. The field list still has to be checked against real logs (INSIGHTS.md section 3).
- The rules' limits are guesses. They live in one block at the top of `insights.rs`, to tune after
  seeing real results. Three rules are marked "Possible" in the UI.
- Codex logs carry less detail: only the rules marked *both* apply there.
