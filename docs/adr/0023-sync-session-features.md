# 0023. Record and sync what each session used

- **Status:** Accepted
- **Date:** 2026-12-20

## Context

Users want to see, per project and on every device, which skills, slash commands, subagents, MCP
servers and hooks they use, at which effort level, and how much each git branch costs. Claude Code
logs all of it (checked against real logs, Claude Code 2.1.306–2.1.348). Sync so far sent only token
counts and tool-call counts by tool name.

## Decision

Each `Session` gets `git_branch` (the branch most of its requests ran on) and `features`: name → count
maps for `skills`, `commands`, `agents`, `mcp`, `hooks`, `hooks_failed`, `effort` and `speed`. They sync
in two new columns of `mycode_sessions` (migration 0003): `git_branch text` and `features jsonb`.

- **Names only.** Never command arguments, skill or agent prompts, hook commands, hook output or
  paths. Names, MCP servers included, must be plain words (`a-z0-9_-.:`, 40 characters at most);
  branch names may also hold `/` and `+` (100 at most) but not a leading `/` or `..`. Anything else
  is dropped. A command counts only from a line that starts with a `<command-…>` tag, so a tag pasted
  into a prompt is ignored.
- **Counted once.** Tool-based uses dedupe by tool-use id, line-based uses by line `uuid`, per-request
  values (effort, speed, branch) by the request key, so resumed copies don't double count.
- **Sources:** `Skill` tool calls and skills loaded into subagents (hidden `<command-name>` lines with
  `<skill-format>`); typed commands from the user's own `<command-name>` lines in the main session;
  `Agent`/`Task` → `subagent_type`; MCP servers from tool names `mcp__<server>__<tool>`; Stop hooks from
  `stop_hook_summary`, other hooks from `hook_*` attachments; `effort` and `usage.speed` per request.
- **Where each comes from** (`features.sources`, `kind:name` → label), worked out on the device that
  ran the session (`crates/core/src/origins.rs`): the project's `.claude/skills|commands|agents`, the
  Claude folder's own (`~/.claude/skills`), a plugin under `<root>/plugins` (`Plugin · name`),
  `Built-in`, or `AI Connector` for what comes with the claude.ai account (`claude_ai_*` connectors,
  synced plugins and skills, `anthropic-skills:`). MCP servers also from `.mcp.json` and
  `.claude.json`; hooks from the settings files that define the event. A label names a kind of place,
  never a full path: only the project folder name, a `~/` path inside the Claude folder, or a plugin name.
- **Older Supabase projects** keep syncing: if the new columns are missing, sessions are pushed
  without them, Settings shows how to update, and once the columns exist every session is pushed again.
- Codex is not covered yet; its logs couldn't be checked.

## Alternatives

- **Keep it local only:** simplest for privacy, but the user wants every device to show it.
- **One column per feature:** easier SQL, but every new feature would need a migration. `features`
  as jsonb grows without one; `git_branch` is its own column because it is the one most worth filtering.
- **Branch per hourly record:** exact cost per branch, but changes the usage table's primary key.
  The session's main branch is close enough.

## Consequences

- SECURITY.md lists the new data. Branch names can hint at what is being worked on (client or ticket
  names); they go only to the user's own Supabase project.
- Hook runs are a lower bound: Claude Code logs tool hooks only when they leave output.
- Log formats change: every new source needs a fixture test (`session_features_are_counted_once…`).
