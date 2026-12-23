export type Tool = "claude-code" | "codex";

export interface Tokens {
  input: number;
  output: number;
  cache_read: number;
  cache_write_5m: number;
  cache_write_1h: number;
  reasoning: number;
}

export interface UsageRecord {
  machine: string;
  tool: Tool;
  account: string;
  profile: string;
  project: string;
  model: string;
  session_id: string;
  subagent: boolean;
  hour: number;
  tokens: Tokens;
  requests: number;
  cost: number;
}

export interface Session {
  machine: string;
  tool: Tool;
  account: string;
  profile: string;
  project: string;
  project_path: string;
  session_id: string;
  /** Title of the session. Only on the device that ran it, while its log exists (ADR 0026). */
  name?: string;
  start: number;
  end: number;
  tool_calls: Record<string, number>;
  /** Branch most requests ran on; empty when unknown. Missing in data from older versions. */
  git_branch?: string;
  features?: Features;
}

/** What a session used, as name → count (ADR 0023). Empty maps are left out. */
export interface Features {
  skills?: Record<string, number>;
  commands?: Record<string, number>;
  agents?: Record<string, number>;
  mcp?: Record<string, number>;
  hooks?: Record<string, number>;
  hooks_failed?: Record<string, number>;
  effort?: Record<string, number>;
  speed?: Record<string, number>;
  /** "skill:check" → where it comes from, e.g. "boosq/.claude/skills", "Plugin · x", "AI Connector". */
  sources?: Record<string, string>;
}

export interface SourceInfo {
  tool: Tool;
  path: string;
  account: string;
  files: number;
  exists: boolean;
  auto_detected: boolean;
}

export interface MachineInfo {
  name: string;
  os: string;
  last_sync: number;
  local: boolean;
}

export interface SyncStatus {
  enabled: boolean;
  signed_in_as: string | null;
  last_push: number;
  pushed_rows: number;
  error: string | null;
  /** The Supabase project needs migration 0003 before skills, hooks and branches sync. */
  schema_outdated?: boolean;
}

export interface Dataset {
  generated_at: number;
  machine: string;
  machines: MachineInfo[];
  sync: SyncStatus;
  records: UsageRecord[];
  sessions: Session[];
  sources: SourceInfo[];
  pricing_source: string;
  estimated_models: string[];
  unpriced_models: string[];
  profiles: string[];
  tracking_since: number;
  /** Plan limit windows from this machine and, with sync on, the others. Missing in old caches. */
  limits?: LimitWindow[];
  /** Start of the earliest hour this machine has usage for, logs and saved history together. */
  history_since?: number;
  /** Rows shown from saved history because their logs are gone (ADR 0020). */
  history_kept?: number;
  /** Ways to use fewer tokens, from this machine's logs (ADR 0022). Missing in old caches. */
  insights?: Insight[];
}

export type InsightKind =
  | "build-files" | "repeated-reads" | "huge-output" | "failing-command" | "loop-while-away"
  | "model-switch" | "break-return" | "agents-on-big-model" | "too-many-agents"
  | "small-edits-on-big-model" | "instructions-long" | "repeated-prompt" | "long-session";

export interface Insight {
  machine: string;
  kind: InsightKind;
  tool: Tool;
  project: string;
  /** 0-100, share of this machine's usage in the last 30 days. */
  share: number;
  /** How often it happened (runs, sessions, extra reads…). */
  count: number;
  /** A second number some texts need (lines in CLAUDE.md, agents in one session…). */
  amount: number;
  /** "Opus" or "Fable" for the texts that name the model, else "". */
  model?: string;
  /** Local only: can name files, commands and agents. */
  cases: InsightCase[];
}

export interface InsightCase {
  label: string;
  count: number;
  tokens: number;
  /** Unix seconds, 0 if it doesn't apply. */
  at: number;
}

/** "session" is the 5-hour limit, "week" the weekly limit. */
export type LimitKind = "session" | "week";

export interface LimitWindow {
  tool: Tool;
  account: string;
  kind: LimitKind;
  /** Unix seconds when the window resets (its end). */
  resets_at: number;
  /** Highest percentage (0-100) seen in the window. */
  used_percent: number;
  /** Unix seconds of the latest reading. */
  seen_at: number;
  /** Start, when not `resets_at` minus the window's length: a window split by a usage reset. */
  started_at?: number;
}

export interface LimitHook {
  path: string;
  account: string;
  state: "on" | "off" | "unreadable";
}

export interface DirSetting {
  path: string;
  label?: string | null;
}

export interface Settings {
  auto_detect: boolean;
  claude_dirs: DirSetting[];
  codex_dirs: DirSetting[];
  machine_name: string;
  sync_enabled: boolean;
  supabase: { url: string; key: string };
  refresh_minutes: number;
  profiles: ProfileSettings;
  /** Look for a new version at start and once a day. */
  check_updates?: boolean;
  /** When the profiles and folders shared through sync last changed here. Kept by the app. */
  shared_changed?: { profiles: number; folders: number };
}

export type Metric = "cost" | "tokens";

export type RuleKind = "config_folder" | "project_path" | "account";

export interface Rule {
  kind: RuleKind;
  pattern: string;
  profile: string;
}

export interface ProfileSettings {
  profiles: string[];
  default_profile: string;
  rules: Rule[];
}

/** What a Supabase access token can see, for setting up sync (ADR 0016). */
export interface SupabaseProject { ref: string; name: string; org: string; region: string; active: boolean; has_tables: boolean }

export interface SupabaseOverview {
  orgs: { slug: string; name: string }[];
  projects: SupabaseProject[];
  /** The token can list organizations, so it may create a project; project tokens can't. */
  can_create: boolean;
  /** [code, name] */
  regions: [string, string][];
}

/** A newer release (ADR 0017). `manual`: this copy can't replace itself (Linux .deb or .rpm). */
export interface UpdateInfo {
  version: string;
  notes: string;
  manual: boolean;
}

export type UpdateProgress = { state: "downloading"; done: number; total: number | null } | { state: "installing" };
