# CLAUDE.md

@AGENTS.md

## Claude Code specifics

- Project commands live in `.claude/commands/`: `/check` (tests + builds), `/new-adr <title>`,
  `/demo` (sample data for a UI preview), `/log-format <tool>` (update a parser safely).
- Subagent `privacy-reviewer` (`.claude/agents/`) checks a diff against SECURITY.md. Use it before
  committing anything that touches `crates/core/src/supabase.rs`, `parse.rs` or the migrations.
- Shared permissions are in `.claude/settings.json`. Put personal overrides in
  `.claude/settings.local.json` (git-ignored).
- This app reads `~/.claude` itself. When testing, point it at demo data
  (`HOME=/tmp/demo-home`), not your real logs, and never paste real log lines into fixtures or commits.
