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
  start: number;
  end: number;
  tool_calls: Record<string, number>;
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
