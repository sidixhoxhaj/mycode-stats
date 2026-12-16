---
description: Update a log parser for a new Claude Code or Codex log format
argument-hint: <claude-code|codex> <what changed>
---

A log format changed: $ARGUMENTS

1. Read `docs/LOG-FORMATS.md` and the parser in `crates/core/src/parse.rs`.
2. Ask for (or write) a **synthetic** example of the new lines. Never copy real log lines: they hold
   prompts, code and paths.
3. Add a failing fixture test in `crates/core/tests/parse.rs` with that example.
4. Change the parser so both the old and the new format work. Unknown fields and bad lines are skipped,
   never a panic.
5. Check the double-counting rules still hold (Claude dedupe key, Codex deltas).
6. Update `docs/LOG-FORMATS.md` with the new format and the tool version it appeared in.
7. Run `/check`.
