use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq, Hash, PartialOrd, Ord)]
#[serde(rename_all = "kebab-case")]
pub enum Tool {
    ClaudeCode,
    Codex,
}

/// Token counts. `input` is fresh (non-cached) input only.
/// `reasoning` is informational: it is already included in `output`.
#[derive(Serialize, Deserialize, Clone, Copy, Default, Debug, PartialEq)]
pub struct Tokens {
    pub input: u64,
    pub output: u64,
    pub cache_read: u64,
    pub cache_write_5m: u64,
    pub cache_write_1h: u64,
    pub reasoning: u64,
}

impl Tokens {
    pub fn add(&mut self, o: &Tokens) {
        self.input += o.input;
        self.output += o.output;
        self.cache_read += o.cache_read;
        self.cache_write_5m += o.cache_write_5m;
        self.cache_write_1h += o.cache_write_1h;
        self.reasoning += o.reasoning;
    }
    pub fn total(&self) -> u64 {
        self.input + self.output + self.cache_read + self.cache_write_5m + self.cache_write_1h
    }
    pub fn is_zero(&self) -> bool {
        self.total() == 0
    }
}

/// Usage aggregated per hour (UTC) and per tool/account/project/model/session.
#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct Record {
    pub machine: String,
    pub tool: Tool,
    pub account: String,
    #[serde(default)]
    pub profile: String,
    pub project: String,
    pub model: String,
    pub session_id: String,
    pub subagent: bool,
    /// Unix seconds at the start of the UTC hour.
    pub hour: i64,
    pub tokens: Tokens,
    pub requests: u64,
    pub cost: f64,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct Session {
    pub machine: String,
    pub tool: Tool,
    pub account: String,
    #[serde(default)]
    pub profile: String,
    pub project: String,
    pub project_path: String,
    pub session_id: String,
    /// Title the tool or the user gave it; empty when none. Says what the chat was about, so it is for
    /// this device's screen only: never saved, never synced (ADR 0026).
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub name: String,
    /// Unix seconds.
    pub start: i64,
    pub end: i64,
    pub tool_calls: BTreeMap<String, u64>,
    /// Git branch most requests ran on; empty when unknown (ADR 0023).
    #[serde(default)]
    pub git_branch: String,
    #[serde(default)]
    pub features: Features,
}

/// What a session used, as name → count. Names only: never arguments, inputs or paths (ADR 0023).
#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq)]
pub struct Features {
    /// Skill name → times run (by Claude, or loaded into a subagent).
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub skills: BTreeMap<String, u64>,
    /// Slash command the user typed, without the `/` → times.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub commands: BTreeMap<String, u64>,
    /// Subagent type → times started.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub agents: BTreeMap<String, u64>,
    /// MCP server → tool calls.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub mcp: BTreeMap<String, u64>,
    /// Hook event (Stop, PostToolUse…) → runs.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub hooks: BTreeMap<String, u64>,
    /// Hook event → failed runs.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub hooks_failed: BTreeMap<String, u64>,
    /// Effort level (low, medium, high, max…) → requests.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub effort: BTreeMap<String, u64>,
    /// Speed other than standard (fast mode) → requests.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub speed: BTreeMap<String, u64>,
    /// `kind:name` (e.g. `skill:check`) → where it comes from: `boosq/.claude/skills`,
    /// `~/.claude/skills`, `Plugin · name`, `Built-in` or `AI Connector`. Never a full path.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub sources: BTreeMap<String, String>,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct SourceInfo {
    pub tool: Tool,
    pub path: String,
    pub account: String,
    pub files: usize,
    pub exists: bool,
    pub auto_detected: bool,
}

/// Plan usage-limit window: the 5-hour session or the weekly limit.
#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq, Hash, PartialOrd, Ord)]
#[serde(rename_all = "kebab-case")]
pub enum LimitKind {
    Session,
    Week,
}

/// One limit window as seen by the tool: how much of the plan limit was used.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct LimitWindow {
    pub tool: Tool,
    pub account: String,
    pub kind: LimitKind,
    /// Unix seconds when the window resets (its end). For a window cut short by a usage reset,
    /// the moment of that reset.
    pub resets_at: i64,
    /// Highest percentage (0–100) seen in this window.
    pub used_percent: f64,
    /// Unix seconds of the latest reading.
    pub seen_at: i64,
    /// Unix seconds when the window started, when that isn't `resets_at` minus its length: the
    /// part after a usage reset, or the part before one. 0 for an ordinary window.
    #[serde(default)]
    pub started_at: i64,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
pub struct Dataset {
    pub generated_at: i64,
    pub machine: String,
    pub machines: Vec<MachineInfo>,
    pub sync: SyncStatus,
    pub records: Vec<Record>,
    pub sessions: Vec<Session>,
    pub sources: Vec<SourceInfo>,
    pub pricing_source: String,
    /// Models priced by family fallback (approximate).
    pub estimated_models: Vec<String>,
    /// Models with no known price (cost counted as 0).
    pub unpriced_models: Vec<String>,
    /// Profile names, in the order set in settings.
    #[serde(default)]
    pub profiles: Vec<String>,
    /// Unix seconds when login tracking began (0 if never).
    #[serde(default)]
    pub tracking_since: i64,
    /// Plan limit windows from this machine and, with sync on, the others.
    #[serde(default)]
    pub limits: Vec<LimitWindow>,
    /// Start of the earliest hour this machine has usage for, logs and saved history together.
    #[serde(default)]
    pub history_since: i64,
    /// Rows shown from saved history because their logs are gone (ADR 0020).
    #[serde(default)]
    pub history_kept: u64,
    /// Ways to use fewer tokens, from this machine's logs (ADR 0022). Never synced or saved.
    #[serde(default)]
    pub insights: Vec<Insight>,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
pub struct MachineInfo {
    pub name: String,
    pub os: String,
    /// Unix seconds of the last sync (0 for this machine).
    pub last_sync: i64,
    pub local: bool,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
pub struct SyncStatus {
    pub enabled: bool,
    pub signed_in_as: Option<String>,
    pub last_push: i64,
    pub pushed_rows: usize,
    pub error: Option<String>,
    /// The Supabase project needs migration 0003 before skills, hooks and branches sync.
    #[serde(default)]
    pub schema_outdated: bool,
}

/// A habit that wastes tokens, found by a fixed rule (docs/INSIGHTS.md section 6).
#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq, Hash, PartialOrd, Ord)]
#[serde(rename_all = "kebab-case")]
pub enum InsightKind {
    BuildFiles,
    RepeatedReads,
    HugeOutput,
    FailingCommand,
    LoopWhileAway,
    ModelSwitch,
    BreakReturn,
    AgentsOnBigModel,
    TooManyAgents,
    SmallEditsOnBigModel,
    InstructionsLong,
    RepeatedPrompt,
    LongSession,
}

/// One row on the Insights page: one kind, tool and project.
#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct Insight {
    pub machine: String,
    pub kind: InsightKind,
    pub tool: Tool,
    pub project: String,
    /// 0–100, share of this machine's usage in the window. A share, not a cost (AGENTS.md rule 4).
    pub share: f64,
    /// How often it happened (runs, sessions, extra reads…).
    pub count: u64,
    /// A second number some texts need (lines in CLAUDE.md, agents in one session…).
    pub amount: u64,
    /// The big model family found, "Opus" or "Fable", for the texts that name it. Else empty.
    #[serde(default)]
    pub model: String,
    /// Local only. Can name files, commands and agents. Never synced, never saved.
    #[serde(default)]
    pub cases: Vec<InsightCase>,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct InsightCase {
    pub label: String,
    /// Number for the sub line (runs, reads, minutes away…).
    pub count: u64,
    pub tokens: u64,
    /// Unix seconds, 0 if it doesn't apply.
    pub at: i64,
}
