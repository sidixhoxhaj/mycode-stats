# Insights: build spec

A new **Insights** page for Token Usage. It reads the local logs, finds habits that waste tokens, and
says what to do about each one.

Read `AGENTS.md`, `docs/ARCHITECTURE.md`, `docs/LOG-FORMATS.md` and
`SECURITY.md` first; their rules win over this file. Written against commit `b5500f4` (1.0.0).

## 1. Goal and decisions

| Decided | Meaning |
|---|---|
| Token savings only | No tips about working better or faster unless they save tokens |
| No AI | Fixed rules in code. No model calls, no "Ask Claude" button |
| No tests or tracking | No "Try this", no before/after, no 7-day experiments. Problem, reason, fix |
| Only real findings | An insight shows only when the rule found it in the user's own logs |
| Savings in % of usage | Not tokens. Moving an agent from Opus to Sonnet uses the same tokens but costs less |
| macOS first | Design and check on macOS. The UI kit is shared, so Windows and Linux get the page too; don't fork it |
| Wording | A personal project, not a product for sale. Plain, short text |

Every number in this file and in the design is sample data.

### Not in this version

Screenshots kept in a session, many unrelated tasks in one session, agents repeating work the main
session already did, big searches an agent should have done, effort set too high, unused MCP servers.
They need guesses the logs can't support well yet.

## 2. What exists and what's missing

Already there, reuse it:

- `parse.rs`: reads both tools into `Event` (tokens per request), `Call` (tool name only), `Span`.
- `Scanner` in `lib.rs`: caches parsed files by size and time, dedupes, sums into hourly `Record`s.
- `pricing.rs`: `Pricing::lookup(model)` gives a `Price` with input, output, cache read and both cache writes.
- `collect()` in `src-tauri/src/lib.rs`: scan → prices → history → sync → `Dataset`.
- UI kit: `Screen`, `Card`, `Pager` + `usePages`, `Dialog`, `Meter`, `Button`.
- `limitGroups()` in `stats.ts`: usage inside each plan limit window.

Missing: hourly `Record`s can't answer most questions below. The rules need single requests, in order,
with what each tool call read, returned or failed on. **So insights are computed from parsed log files
in memory, not from `Record`s or `history.json`.** That also means they cover only what's still in the
logs, which is about 30 days with Claude Code's default clean-up.

## 3. Step 0: check the real log format first

The fields below come from public descriptions of the format, **not from the user's own files**. Confirm
them before writing parsers.

Write a throwaway probe, outside the repo, that prints only the *shape*: key paths, value types, counts,
and string lengths. Never print values, except for these harmless ones: `type`, `subtype`, tool `name`,
`isSidechain`, `is_error`. Show the user the output. Don't paste real lines into the chat, fixtures or
commits.

| Question | Expected (Claude Code) | Used by |
|---|---|---|
| Where is subagent work? | `projects/<slug>/<session>/subagents/agent-<id>.jsonl`; older versions inline with `isSidechain: true` | agents |
| Which agent ran? | `agentId` on each line; sidecar `agent-<id>.meta.json` with `agentType`, `toolUseId` | agents |
| Tool inputs | `message.content[].input`: `file_path`, `offset`, `limit` (Read); `command` (Bash); `file_path`, `old_string`, `new_string` (Edit) | tools |
| Tool results | `user` line, `message.content[]` of type `tool_result`: `tool_use_id`, `is_error`, `content` (string **or** array of blocks) | tools |
| `toolUseResult` | Object, array **or** string. Don't rely on one shape | tools |
| Compaction | `type: "system"`, `subtype: "compact_boundary"`, and/or a `user` line with `isCompactSummary: true` | sessions |
| Real prompt or not | `user` line with text content, no `tool_result`, no `isMeta`, no `isCompactSummary`, not sidechain | prompts |
| Slash commands | Text starting with `<command-name>` or `<local-command-stdout>`: not a real prompt | prompts |
| Scheduled and loop prompts | Unknown. Look for how a `/loop` run marks its prompts | background |

Known traps:

- One reply is written as several lines with the **same** usage. Keep the existing `message.id:requestId` key.
- Lines can repeat when a session is resumed, and later copies can have extra fields.
- Bash output is cut by Claude Code at about 30,000 characters by default, and failed commands sooner.
  So a single output is at most about 7–8k tokens in the log. Thresholds must sit below that.

**Codex:** confirm how `response_item` records tool inputs (`arguments`) and outputs
(`function_call_output`?). If unclear, ship Codex with only the rules marked *both* in section 6 and say
so in the page's empty state. Don't guess.

Add what you confirm to `docs/LOG-FORMATS.md`, with synthetic examples.

## 4. Data flow

```
log file ─ parse.rs ─► FileParse { events, calls, spans, limits, steps }   (cached per file)
                                                            │
                                Scanner::steps(sources) ────┤  deduped, last 30 days
                                                            ▼
                    insights.rs: rules ─► claims ─► cap overlaps ─► Vec<Insight>
                                                            │   (needs Pricing)
                                     collect() ─► Dataset.insights ─► Insights.tsx
```

### 4.1 Steps (in memory only)

Extend the parsers to also record an ordered list of steps per file. Suggested shape:

```rust
/// One thing that happened in a log, in file order. In memory only: never saved, synced or logged.
#[derive(Clone, Debug)]
pub struct Step {
    pub ts: i64,
    /// None = main session. Some(id) = subagent.
    pub agent: Option<String>,
    pub kind: StepKind,
}

#[derive(Clone, Debug)]
pub enum StepKind {
    /// One API request. `key` is the same dedupe key Event uses.
    Request { key: String, model: String, tokens: Tokens },
    Read { id: String, path: String, range: Option<(u64, u64)> },
    Edit { id: String, path: String, lines: u32 },
    /// `label` is the program and first argument, e.g. "npm test". `hash` is the whole command.
    Command { id: String, label: String, hash: u64 },
    AgentStart { id: String, agent_type: String },
    OtherTool { id: String, name: String },
    /// `error` is a hash of the normalized error text, only when is_error.
    Result { id: String, chars: u64, error: Option<u64> },
    Prompt { hash: u64, words: u32 },
    Compact,
}
```

- Keep hashes and lengths, not text. `path`, `label` and `agent_type` are kept for showing on this
  device only.
- Command labels must not leak secrets: drop leading `KEY=value` parts, `cd … &&`, and anything that
  isn't a plain word. Two words at most.
- Error text: lowercase, replace digits and hex with `#`, first 300 characters, then hash.
- Prompt text: lowercase, collapse spaces, replace digits with `#`, then hash.
- Keep only steps from the last 31 days, so memory stays small.
- Use a stable hash written in the crate or `DefaultHasher` within one run. Hashes never leave memory.

### 4.2 Chains

A **chain** is the requests of one file, for one `agent`, in file order. Use the file, not the session id:
a resumed session copies old lines, and those copies are needed to know what came before.

- Every request has an *owner*: the first file (sorted order) where its key appears. A rule may look at
  copied requests for context, but only owned requests can be counted as waste.
- `context(r) = input + cache_read + cache_write_5m + cache_write_1h`. For Codex, use
  `input + cache_read` after the existing conversion.
- A compaction ends a *stretch*. If no compaction marker exists, treat a context drop of more than 50%
  within a chain as one.

### 4.3 Claims, so nothing counts twice

Each rule returns claims, not totals:

```rust
pub struct Claim {
    pub kind: InsightKind,
    pub request: String,   // dedupe key
    pub saved: f64,        // USD at API prices
    pub case: CaseRef,     // what to list in the popup
}
```

Then, in one pass:

1. `left[request] = cost of that request`.
2. Go through the rules in the order of section 6 (most specific first).
3. Each claim gets `min(claim.saved, left[request])`, and `left[request]` goes down by that.

So the total can never pass what was spent.

### 4.4 From claims to insights

- Group by `kind + tool + project`. One row each.
- `share = saved / total * 100`, where `total` is the cost of **all** priced requests in the same window
  on this machine, all projects and both tools.
- Hide a row below `MIN_SHARE`.
- Sort by `share`, highest first.
- Models without a price (local models, for example) have cost 0: they add nothing to waste or total.

API prices stand in for "usage". How plans weigh models isn't public, so always write "about" or "up to".

### 4.5 Types

Add to `model.rs`, mirror in `src/types.ts`, with `#[serde(default)]` on the `Dataset` field:

```rust
#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq, Hash, PartialOrd, Ord)]
#[serde(rename_all = "kebab-case")]
pub enum InsightKind {
    BuildFiles, RepeatedReads, HugeOutput, FailingCommand, LoopWhileAway, ModelSwitch, BreakReturn,
    AgentsOnBigModel, TooManyAgents, SmallEditsOnBigModel, InstructionsLong, RepeatedPrompt, LongSession,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct Insight {
    pub machine: String,
    pub kind: InsightKind,
    pub tool: Tool,
    pub project: String,
    /// 0–100, share of this machine's usage in the window.
    pub share: f64,
    /// How often it happened (runs, sessions, extra reads…).
    pub count: u64,
    /// A second number some texts need (lines in CLAUDE.md, agents in one session…).
    pub amount: u64,
    /// Local only. Can name files, commands and agents. Never synced, never saved.
    #[serde(default)]
    pub cases: Vec<InsightCase>,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct InsightCase {
    pub label: String,
    /// Number for the sub line (runs, reads, tokens per request…).
    pub count: u64,
    pub tokens: u64,
    /// Unix seconds, 0 if it doesn't apply.
    pub at: i64,
}
```

Percentages aren't cost, so this keeps rule 4 of `AGENTS.md` (cost is computed, never stored).

### 4.6 Where it runs

In `collect()`, after the price list is loaded:
`let insights = insights::compute(&scanner.steps(&srcs, since), &pricing, &machine);`

- Share the file cache with `scan()`; don't parse files twice.
- Add it to the CLI's `--json` output, and print a short "Insights" list in the summary.
- Target: under 1 second extra on a normal machine after the first scan. Measure it.

## 5. Two formulas

**Carry cost.** Text added to a session is written to the cache once, then read again with every later
request. For `N` extra tokens added just before request `i`:

```
carry(N, i) = N × write price of request i
            + Σ N × cache read price, for each later request in the same chain until a compaction
```

Put one claim on each of those requests. Write price: use the 1-hour price if that request wrote 1-hour
cache tokens, else the 5-minute price. For Codex: input price, then cached input price.

**Tokens in a tool result** = `chars / 4`, but never more than the context growth between the request
before and the request after it. When several results arrive together, split by size.

**Cheaper model.** Cost of the same tokens at the price of the `sonnet` the user used most recently, or
`CHEAPER_MODEL` if none. Never hard-code "half the price"; read it from `Pricing`.

## 6. Rules

Put every number in one `limits` block at the top of `insights.rs`. They're starting points, to adjust
after looking at real results.

```rust
pub const WINDOW_DAYS: i64 = 30;
pub const MIN_SHARE: f64 = 0.1;          // % of usage
pub const LONG_CONTEXT: u64 = 200_000;
pub const BREAK_SECS: i64 = 3600;
pub const BASE_CONTEXT: u64 = 20_000;    // a fresh session's own size
pub const HUGE_OUTPUT_CHARS: u64 = 12_000;
pub const KEPT_OUTPUT_TOKENS: u64 = 1_000;
pub const INSTRUCTIONS_LINES: usize = 200;
pub const CHEAPER_MODEL: &str = "claude-sonnet-5-5";
```

In this order, for the claims:

| # | Kind | Tool | Found when | Waste claimed |
|---|---|---|---|---|
| 1 | `BuildFiles` | Claude | A Read of a generated file: a path part `node_modules`, `dist`, `build`, `target`, `.next`, `out`, `coverage`, or a name `package-lock.json`, `yarn.lock`, `pnpm-lock.yaml`, `Cargo.lock`, `*.min.js`, `*.map` | `carry(result)` |
| 2 | `RepeatedReads` | Claude | Same path and range read again in the same stretch, with no Edit or Write to it in between. At least 3 extra reads | `carry(result)` for each extra read |
| 3 | `HugeOutput` | Claude | Command result of `HUGE_OUTPUT_CHARS` or more. At least 3 in the project | `carry(result − KEPT_OUTPUT_TOKENS)` |
| 4 | `FailingCommand` | Claude | Same command hash and error hash 3+ times in a row, no success in between | Full cost of requests from the 3rd try to the last |
| 5 | `LoopWhileAway` | Claude | Same prompt hash 5+ times in a session at a steady interval (80% within ±20% of the median), no other prompt in between | Full cost of the runs that made no edits |
| 6 | `ModelSwitch` | Claude | Model differs from the request before it, under `BREAK_SECS` apart, and cache writes ≥ `BASE_CONTEXT` | `min(cache write, previous context) × write price` |
| 7 | `BreakReturn` | Claude | Main chain, `BREAK_SECS` or more since the request before, cache read under half the previous context, cache write ≥ 50k | `(min(cache write, previous context) − BASE_CONTEXT) × write price` |
| 8 | `AgentsOnBigModel` | Claude | Subagent on an `opus` or `fable` model that made no edits and only used Read, Grep, Glob, LS, WebFetch, WebSearch, or Bash for tests and searches. At least 3 runs of that agent type | Its cost − cost on the cheaper model |
| 9 | `TooManyAgents` *(possible)* | Claude | 4+ agents in one session, and 1–2 files edited in total, agents included. Zero edits doesn't count: that's research | First request of every agent after the first |
| 10 | `SmallEditsOnBigModel` *(possible)* | Claude | Session on `opus` or `fable` with 5 requests or fewer, 1 file edited, 10 changed lines or fewer, no agents. At least 5 such sessions | Its cost − cost on the cheaper model |
| 11 | `InstructionsLong` | both | `CLAUDE.md` (Codex: `AGENTS.md`) in the project folder has over `INSTRUCTIONS_LINES` lines, files it imports with `@` included | `(tokens past the limit) × cache read price` per main-chain request, plus one cache write per session |
| 12 | `RepeatedPrompt` *(possible)* | both | Same prompt hash, 8+ words, 5+ times in 3+ sessions of one project, not a loop | `carry(prompt tokens − 50)` |
| 13 | `LongSession` | both | Main chain, context over `LONG_CONTEXT`. At least 10 such requests in the project | `min(context − LONG_CONTEXT, cache read) × cache read price` |

Notes:

- *(possible)* rules are guesses. Show "Possible" in their sub line.
- **6:** an automatic model fallback or the `opusplan` setting also switches models. The text says "was
  switched", not "you switched".
- **7:** Claude Code keeps the main session's cache for an hour on a plan, and 5 minutes on usage credits,
  API keys and for agents. `BREAK_SECS` uses the hour so it never blames a normal pause.
- **11:** this is the first time the app reads a file in a project folder. Read it only to count lines and
  characters per heading. Follow `@` imports only inside the project, 5 levels at most, no symlink
  loops. Skip it when the folder doesn't exist on this machine. See section 9.
- **13** comes last on purpose: huge outputs and repeated reads are often *why* a session got long, so
  they're counted first.

### Example calculations, for the tests

With the built-in prices (`claude-opus-4-5` and `claude-sonnet-4-5`), by hand:

| Case | Expected |
|---|---|
| `LongSession`, Opus 4.5, 10 requests at 240,000 context, all cache reads | 10 × 40,000 × $0.50/M = **$0.20** |
| `BreakReturn`, Sonnet 4.5, previous context 200,000, back after 2 h, 190,000 written to the 1-hour cache, 0 read | 170,000 × $6/M = **$1.02** |
| `AgentsOnBigModel`, Opus 4.5 agent, 1M cache read, 10,000 output | $0.75 − $0.45 = **$0.30** |
| `HugeOutput`, Sonnet 4.5, 5,000-token result, 10 requests after it, 1-hour cache | 4,000 × $6/M + 9 × 4,000 × $0.30/M = **$0.0348** |

## 7. The page

Design: artboard **Insights** on the macOS page of
https://claude.ai/artifact/MmQC3y6EKURk9Vb5MU9Dmw (private). Everything needed is also described here.

**Sidebar:** new view `insights`, between Projects and Settings. Label "Insights", sub line "Ways to use
less", a light bulb icon in the line style of `Icons.tsx`. Add it to `ViewId` and `VIEWS`.

**Header:** title "Insights", sub line "Last 30 days · ways to use fewer tokens". Always 30 days, so no
range picker. Show `DevicePicker` only once insights sync (phase 4).

Top to bottom:

### 7.1 Summary card

- Title: "You could use about 19% less" (the sum of all shares, rounded).
- Sub line: "Estimated from your last 30 days. Pick a group to see only its insights."
- Six tiles in one row, each with its name and the sum of its shares, one decimal. A tile is a toggle
  button (`aria-pressed`): click to filter the list, click again to show all. Selected tile: accent
  background, white text. A group with nothing: show a check and "Nothing to fix", and disable it.

| Group | Kinds |
|---|---|
| Sessions | `LongSession`, `BreakReturn`, `ModelSwitch` |
| Tools | `HugeOutput`, `RepeatedReads`, `FailingCommand`, `BuildFiles` |
| Agents | `AgentsOnBigModel`, `TooManyAgents` |
| Setup | `InstructionsLong`, `RepeatedPrompt` |
| Models | `SmallEditsOnBigModel` |
| Background | `LoopWhileAway` |

### 7.2 Insight list

- Card titled "All insights", or the group's name when filtered. `Pager` arrows top right, **7 per page**,
  no page numbers or counts. The card keeps its height on a short page. Go back to page 1 when the
  filter changes.
- Each row is one button, 52 px high, with a line between rows. Columns:
  1. Title (semibold), and under it `project · detail`
  2. The fix, one line
  3. Small bar (relative to the biggest share) and the share, e.g. "5.6%"
  4. Chevron
- One line per text, cut with an ellipsis.

### 7.3 Details popup

`Dialog` (header, content and footer bands, like the cards), opened by clicking a row:

1. Title, then why it costs tokens, then where: project, tool and how often in the last 30 days
2. A small heading and up to 3 cases: label, sub line, tokens on the right
3. "What to do": up to 2 steps. A step with a command has a button showing the command in a monospace
   font; click copies it and shows "Copied". A slash command also says which tool to type it in
4. Footer: "Up to 5.6% less usage" in the success color, and a **Done** button

Esc and a click outside close it (`Dialog` does this already).

### 7.4 Weekly limit card (left half)

Uses `limitGroups()`. With more than one account, show the one on the highest pace.

- `pace = used_percent ÷ time passed × window length`
- Titles: "You should stay under your weekly limit" (pace under 90%), "You're close to your weekly limit"
  (90–100%), "You could hit your weekly limit on Thu" (over 100%, with the day).
- Sub line: "61% used, on pace for 81% by Thu 09:00".
- Chart: solid line up to now, dotted line to the pace, dashed line at the limit. Only the highest
  reading per window is stored, so draw the solid line from the usage in `records` inside the window,
  scaled so it ends at `used_percent`. No new storage needed.
- Less than 1 day into the window: "Too early to tell", with artwork and when the forecast starts
  instead of the chart. No limit readings: the text Overview uses.

### 7.5 Unusual day card (right half)

- Normal day = median tokens of active days in the last 30, today left out. Unusual = 2× that or more.
  Look at the last 14 days and take the highest.
- Title: "Mon, Dec 7 was 2.2× your normal day". Sub line: "41.4M tokens, 38.2M of it in one boosq
  session" (from the biggest session that day).
- 14 bars, the unusual day darker. Point at a bar to see that day's tokens in the sub line.
- Nothing unusual: "No unusual days in the last two weeks", bars all the same color.
- Fewer than 7 active days: don't show a verdict.

### 7.6 Empty states

| When | Text |
|---|---|
| No logs in the window | "No usage in the last 30 days." |
| Logs, but nothing found | Title "Nothing to fix right now", sub line "Your last 30 days look good." Hide the tiles |
| Only Codex usage | "Codex logs have less detail, so only some insights work." |

### 7.7 Code

- `src/views/Insights.tsx`: the page. `src/insights.ts`: groups, texts and the pace and unusual-day
  maths. `src/stats.ts` stays for general helpers.
- Semantic tokens from `tokens.css` only. No raw colors, no chart library.
- Works with the keyboard and in dark mode. Color is never the only signal.

## 8. Texts

Texts live in the UI; Rust only sends kinds and numbers. `{n}` is `count`, `{a}` is `amount`.

```ts
export interface InsightText {
  title: string; detail: string; fix: string; why: string; list: string;
  steps: { text: string; copy?: string }[]; possible?: boolean;
}

export const INSIGHT_TEXT: Record<InsightKind, InsightText> = {
  "long-session": {
    title: "Sessions kept going too long",
    detail: "{n} sessions over 200k",
    fix: "Clear between tasks, compact at a natural break",
    why: "Every request sends the whole session again, so each reply in a long one costs more than the last.",
    list: "Longest sessions",
    steps: [{ text: "Switching to another task", copy: "/clear" }, { text: "Same task, at a natural break", copy: "/compact" }],
  },
  "break-return": {
    title: "Old sessions opened after a break",
    detail: "{n} times",
    fix: "Compact before you leave, or start a new session",
    why: "After about an hour, the saved copy of your session expires. The next message has to send and save all of it again.",
    list: "Most expensive returns",
    steps: [{ text: "Before you step away", copy: "/compact" }, { text: "Starting on something new", copy: "/clear" }],
  },
  "model-switch": {
    title: "Model switched mid-session",
    detail: "{n} times",
    fix: "Pick the model before you start",
    why: "Each model keeps its own saved copy. After a switch, the whole session is sent and saved again.",
    list: "Most expensive switches",
    steps: [{ text: "Before switching, start fresh", copy: "/clear" }],
  },
  "huge-output": {
    title: "Huge command output",
    detail: "{n} runs, about {a} tokens each",
    fix: "Keep only the last 100 lines",
    why: "The full output stays in the session and is sent again with every request after it.",
    list: "Biggest outputs",
    steps: [{ text: "Run tests like this", copy: "npm test 2>&1 | tail -n 100" }, { text: "Add this rule to CLAUDE.md so it happens every time" }],
  },
  "repeated-reads": {
    title: "Same files read again",
    detail: "{a} files, {n} extra reads",
    fix: "Describe the project structure in a skill",
    why: "Each read adds the file to the session again, even when nothing changed.",
    list: "Most repeated files",
    steps: [{ text: "Ask Claude to read only the lines it needs" }, { text: "Put the structure of these files in a skill" }],
  },
  "failing-command": {
    title: "Same command kept failing",
    detail: "same error {n} times",
    fix: "Stop after two tries and fix the cause",
    why: "Each failed try adds the error to the session and sends everything again.",
    list: "Repeated errors",
    steps: [{ text: "Press Esc when the same error comes back" }, { text: "Add the fix to CLAUDE.md" }],
  },
  "build-files": {
    title: "Build files were read",
    detail: "{n} reads",
    fix: "Block these folders in the project settings",
    why: "Generated files are large and rarely help with the task.",
    list: "Files",
    // Build these from the cases found, relative to the project folder.
    steps: [{ text: "Add to “deny” in .claude/settings.json", copy: "Read(./dist/**)" }],
  },
  "agents-on-big-model": {
    title: "Opus used for simple agents",
    detail: "{n} runs",
    fix: "Use Sonnet or Haiku for searches and tests",
    why: "Agents use the same model as your session unless you set another. Opus costs more than Sonnet for the same tokens.",
    list: "Agents on Opus",
    steps: [{ text: "In the agent’s file", copy: "model: sonnet" }, { text: "For simple lookups", copy: "model: haiku" }],
  },
  "too-many-agents": {
    title: "Too many agents for one task",
    detail: "{a} agents, few files changed",
    fix: "Ask for one agent, or none, on small tasks",
    why: "Every agent starts from zero and loads the project again before it does any work.",
    list: "Sessions with the most agents",
    steps: [{ text: "Add to your prompt: “Don’t use agents for this”" }],
    possible: true,
  },
  "small-edits-on-big-model": {
    title: "Opus used for small edits",
    detail: "{n} sessions",
    fix: "Start small edits on Sonnet",
    why: "These sessions were short and changed only a few lines, so a lighter model would likely do.",
    list: "Examples",
    steps: [{ text: "At the start of the session", copy: "/model sonnet" }],
    possible: true,
  },
  "instructions-long": {
    title: "CLAUDE.md is long",
    detail: "{a} lines, loads every time",
    fix: "Trim to 200 lines, move the rest to skills",
    why: "It loads at the start of every session, also when most of it has nothing to do with the task.",
    list: "Longest parts",
    steps: [{ text: "Move instructions for one kind of task to a skill" }, { text: "Keep only what every task needs" }],
  },
  "repeated-prompt": {
    title: "Same instructions typed often",
    detail: "one prompt, {n} times",
    fix: "Turn it into a skill",
    why: "A skill loads only when you need it, so you don’t have to type it again.",
    list: "When you typed it",
    steps: [{ text: "Ask Claude to turn the prompt into a skill" }],
    possible: true,
  },
  "loop-while-away": {
    title: "A loop ran while you were away",
    detail: "{n} runs without changes",
    fix: "Stop loops before you leave",
    why: "A loop sends the whole session each time it runs, also when nothing has changed.",
    list: "Loops",
    steps: [{ text: "In the session with the loop, see what is still running", copy: "/tasks" }],
  },
};
```

- Use "Fable" instead of "Opus" in the title when that's the model found. For Codex, use "AGENTS.md" and
  leave out steps with commands Codex doesn't have.
- `repeated-prompt` cases show the date and project, never the prompt text: the app keeps only its hash.
- `failing-command` cases show the command label and how often, never the error text.
- Before shipping, try each copied command once in the current Claude Code.

## 9. Privacy

Nothing in this feature changes the main rule: content stays on the machine.

- `Step`s live in memory only. Never write them to `history.json`, caches, logs or error messages.
- `cases` can name files, commands and agents. They go from Rust to the UI and nowhere else. Make sure
  they can't reach `supabase.rs` or disk.
- Update `SECURITY.md`:
  - "Reading logs": the app now also looks at tool inputs and results in memory, and keeps only sizes,
    hashes and names of files, commands and agents.
  - New: it reads `CLAUDE.md` / `AGENTS.md` in project folders, only to count lines and characters.
- Run the `privacy-reviewer` agent on the diff before every commit of this feature.

## 10. Sync (phase 4, optional, ask first)

Phases 1–3 show this device's insights only. To show other devices, sync numbers and no cases.

`supabase/migrations/0003_insights.sql`, same pattern as `0002` (RLS, four "own rows" policies, the
`updated_at` trigger, the index, nothing for `anon`):

```sql
create table if not exists public.tokenusage_insights (
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  machine text not null,
  tool text not null check (tool in ('claude-code', 'codex')),
  project text not null,
  kind text not null,
  share double precision not null default 0 check (share between 0 and 100),
  count bigint not null default 0,
  amount bigint not null default 0,
  updated_at timestamptz not null default now(),
  primary key (user_id, machine, tool, project, kind)
);
```

- Also: add it to `SCHEMA_SQL` in `provision.rs`, to push, pull and `delete_machine` in `supabase.rs`, and
  to the "Sent" table in `SECURITY.md`.
- An insight that's gone must disappear: after a push, delete this machine's rows that weren't in it.
- "All devices": weigh each device's share by its part of the total cost, then add up equal
  `kind + tool + project`.
- Popup for another device: no cases. Say "Open Token Usage on <device> to see where".
- The existing Supabase project needs this migration. **Ask the user before running it.**

## 11. Order of work

| Phase | What | Done when |
|---|---|---|
| 0 | Probe the real log shape (section 3). Update `LOG-FORMATS.md` | The table in section 3 has confirmed answers |
| 1 | `Step`s in both parsers, `insights.rs` with claims and these rules first: `LongSession`, `BreakReturn`, `ModelSwitch`, `AgentsOnBigModel`. CLI output. ADR | Tests pass, and the CLI's list makes sense to the user on his own logs |
| 2 | The page: sidebar, summary, list, popup, the two cards, empty states | Works in the app on macOS, light and dark |
| 3 | The other 9 rules, "possible" ones last | Each has tests for a hit, a near miss and a repeated line |
| 4 | Sync, only if the user wants it | Another device's insights show without cases |

Stop after phase 1 and go through the results with the user. If a rule finds things that aren't real
problems, fix its limits before building the page on top.

## 12. Tests and checks

Fixtures are synthetic, as `AGENTS.md` asks: made-up paths, emails and prompts.

- The four calculations in section 6, exact to 4 decimals.
- A resumed session: copied lines give context but no second claim.
- One reply split over several lines counts once.
- Overlap: a huge output in a long session. The total claimed per request never passes its cost.
- Shares never add up to more than 100.
- Bad input: missing fields, `content` as string and as array, `toolUseResult` as string. No panics.
- `BreakReturn` at 59 minutes: no hit. At 61 minutes: a hit.
- A model without a price: no waste, no division by zero, no insights at all if total cost is 0.
- Windows paths: `C:\code\app\node_modules\x.js` counts as a build file.
- `history.json` and the Supabase rows contain nothing from `cases`.

Extend `scripts/make-demo-logs.py` with tool inputs, tool results, agents, a long session and a break, so
the browser preview shows a full page.

Before finishing each phase, run `/check`:

```sh
cargo fmt --all -- --check
cargo test -p tokenusage-core
cargo check -p tokenusage
npm run build
```

Docs to update: a new ADR (`0022`, "Insights from fixed rules on local logs", linked in
`docs/adr/README.md`), `ARCHITECTURE.md` (module table, data model, load flow), `LOG-FORMATS.md`,
`SECURITY.md`, the layout in `AGENTS.md`, and `README.md`.

## 13. Sources

- Claude Code costs and habits: https://code.claude.com/docs/en/costs
- Prompt caching (lifetimes, what breaks the cache): https://code.claude.com/docs/en/prompt-caching.md
- Claude prices: https://platform.claude.com/docs/en/about-claude/pricing
- Log format, unofficial: https://claude-dev.tools/docs/jsonl-format,
  https://www.bough.run/docs/format/claude-code,
  https://github.com/ac8318740/agentic-retro/issues/9

## 14. Prompt to start with

> Read docs/INSIGHTS.md and AGENTS.md. Do phase 0 only: probe the shape of my local logs without printing
> any content, then show me which answers in section 3 are confirmed, different or unknown. Don't change
> app code yet.
