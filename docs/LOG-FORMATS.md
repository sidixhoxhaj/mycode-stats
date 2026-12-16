# Log formats

Neither tool documents these files, and both change them between versions. Everything here is what the
parsers in `crates/core/src/parse.rs` rely on. When a format changes, use `/log-format` and add a
fixture test. All examples are synthetic.

## Claude Code

**Where:** `<config>/projects/<path-slug>/<session-id>.jsonl`, plus subfolders (subagents). `<config>`
is `~/.claude`, `~/.config/claude`, or `$CLAUDE_CONFIG_DIR`.
**Login:** `<config>/.claude.json`, or `~/.claude.json` for the default folder → `oauthAccount.emailAddress`.

One JSON object per line. Lines used:

```json
{"type":"assistant","sessionId":"s1","cwd":"/Users/me/code/app","isSidechain":false,
 "timestamp":"2026-01-05T09:00:05.000Z","requestId":"req_1",
 "message":{"id":"msg_1","model":"claude-sonnet-4-5-20250929",
  "content":[{"type":"tool_use","id":"toolu_1","name":"Bash","input":{}}],
  "usage":{"input_tokens":10,"output_tokens":100,"cache_read_input_tokens":1000,
           "cache_creation_input_tokens":200,
           "cache_creation":{"ephemeral_5m_input_tokens":200,"ephemeral_1h_input_tokens":0}}}}
```

Every line with `timestamp` + `sessionId` (also `user` lines) extends the session span.

**Traps**

- **One message, several lines.** A reply with several content blocks is written as several lines, each
  with the *same* `usage`. Count usage once per `message.id:requestId`.
- **Resume copies history.** Resuming a session writes earlier lines into a new file. The same dedupe
  key handles it, so the key is global per config folder, not per file.
- **Tool calls** are deduped by `tool_use.id` for the same reason.
- **`<synthetic>` model**: internal messages with no real usage. Skipped.
- **Cache writes:** prefer `cache_creation.ephemeral_5m/1h_input_tokens` (priced differently); older
  versions only have `cache_creation_input_tokens` (treated as 5 min).
- **`isSidechain: true`** = subagent work. Kept, flagged as `subagent`.
- `input_tokens` is fresh input only; cache reads are separate.

## Codex

**Where:** `<home>/sessions/YYYY/MM/DD/rollout-<time>-<id>.jsonl` and `<home>/archived_sessions/`.
`<home>` is `~/.codex` or `$CODEX_HOME`.
**Login:** `<home>/auth.json` → `tokens.id_token` (a JWT) → `email` claim.

Every line is `{"timestamp", "type", "payload"}`. Types used:

```json
{"timestamp":"…","type":"session_meta","payload":{"id":"cx1","cwd":"/code/api","cli_version":"0.63.0"}}
{"timestamp":"…","type":"turn_context","payload":{"cwd":"/code/api","model":"gpt-5.1-codex","effort":"medium"}}
{"timestamp":"…","type":"event_msg","payload":{"type":"token_count","info":{
   "total_token_usage":{"input_tokens":3000,"cached_input_tokens":2000,"output_tokens":150,"reasoning_output_tokens":10,"total_tokens":3150},
   "last_token_usage":{"input_tokens":2000,"cached_input_tokens":1400,"output_tokens":100,"reasoning_output_tokens":5,"total_tokens":2100}}}}
{"timestamp":"…","type":"response_item","payload":{"type":"function_call","name":"shell","arguments":"{}","call_id":"c1"}}
```

**Traps**

- **Running totals.** `total_token_usage` accumulates over the session. Usage per event = total − previous
  total. The same total repeated means a duplicate event (skip). A smaller total means a reset: use
  `last_token_usage`. With no previous total, use `last_token_usage`.
- **OpenAI token convention:** `input_tokens` *includes* `cached_input_tokens`, so fresh input =
  input − cached. `output_tokens` *includes* reasoning; `reasoning` is kept only for information.
- `info` can be `null` (rate-limit-only events). No usage, but the plan limits are read (below).
- **Plan limits:** `token_count` payloads can carry `rate_limits`:
  `{"primary":{"used_percent":12.0,"window_minutes":300,"resets_at":1767628800},"secondary":{…,"window_minutes":10080}}`.
  `window_minutes` decides the kind (300 = 5-hour session, 10080 = week); don't rely on primary/secondary.
  Older versions send `resets_in_seconds` (relative to the event) instead of `resets_at`.
- Model comes from the latest `turn_context`; it can change mid-session.
- Tool calls: `response_item` with `function_call`, `custom_tool_call` or `local_shell_call`.
- Files from before about v0.30 have a different first line and no token counts. They are ignored.

## Claude Code plan limits (status line snapshot)

Claude Code doesn't log its plan limits. When tracking is on (ADR 0012), its status line saves its input
to `<config>/mycode-stats-limits.json`. Only this part is read:

```json
{"rate_limits":{"five_hour":{"used_percentage":23.5,"resets_at":1738425600},
                "seven_day":{"used_percentage":41.2,"resets_at":1738857600}}}
```

- Percentages are 0–100; `resets_at` is unix seconds. The reading time is the file's modification time.
- `rate_limits`, or either window, can be missing (API key users, before the first reply, after a reset).
- The file can be half-written while the app reads it: skip it until the next refresh.

## Not supported (yet)

- **claude.ai web/app chats:** no local logs; the data export has no token counts.
- **Cursor:** local SQLite (`state.vscdb`) has sessions but not reliable token counts.
