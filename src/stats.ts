import type { LimitKind, LimitWindow, Metric, Session, Tokens, Tool, UsageRecord } from "./types";
import { dateText, dateTimeText, timeText } from "./locale";

export type Range = "7d" | "30d" | "90d" | "1y" | "all";

export interface Filters {
  range: Range;
  tool: Tool | "all";
  account: string;
  machine: string;
  project: string;
  profile: string;
}

export const ALL = "__all__";

/** An account: one login in one tool. */
export interface AccountId {
  tool: Tool;
  account: string;
}

const DAY = 86400;

export function tokensOf(r: UsageRecord): number {
  const t = r.tokens;
  return t.input + t.output + t.cache_read + t.cache_write_5m + t.cache_write_1h;
}

export function value(r: UsageRecord, m: Metric): number {
  return m === "cost" ? r.cost : tokensOf(r);
}

/** Local midnight, in unix seconds. */
export function dayStart(ts: number): number {
  const d = new Date(ts * 1000);
  d.setHours(0, 0, 0, 0);
  return Math.floor(d.getTime() / 1000);
}

export function dayKey(ts: number): string {
  const d = new Date(ts * 1000);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

export function rangeStart(range: Range, records: UsageRecord[]): number {
  const today = dayStart(Date.now() / 1000);
  switch (range) {
    case "7d":
      return today - 6 * DAY;
    case "30d":
      return today - 29 * DAY;
    case "90d":
      return today - 89 * DAY;
    case "1y":
      return today - 364 * DAY;
    case "all": {
      let min = today;
      for (const r of records) if (r.hour < min) min = r.hour;
      return dayStart(min);
    }
  }
}

export function applyFilters(records: UsageRecord[], f: Filters): UsageRecord[] {
  const start = rangeStart(f.range, records);
  return records.filter(
    (r) =>
      r.hour >= start &&
      (f.tool === "all" || r.tool === f.tool) &&
      (f.account === ALL || r.account === f.account) &&
      (f.machine === ALL || r.machine === f.machine) &&
      (f.project === ALL || r.project === f.project) &&
      (f.profile === ALL || r.profile === f.profile),
  );
}

export const sessionKey = (s: { machine: string; tool: string; account: string; session_id: string }) =>
  `${s.machine}|${s.tool}|${s.account}|${s.session_id}`;

export function totals(records: UsageRecord[]) {
  let cost = 0, tokens = 0, input = 0, cacheRead = 0, cacheWrite = 0, output = 0, requests = 0;
  const sessions = new Set<string>();
  const days = new Set<string>();
  for (const r of records) {
    cost += r.cost;
    tokens += tokensOf(r);
    input += r.tokens.input;
    output += r.tokens.output;
    cacheRead += r.tokens.cache_read;
    cacheWrite += r.tokens.cache_write_5m + r.tokens.cache_write_1h;
    requests += r.requests;
    sessions.add(sessionKey(r));
    days.add(dayKey(r.hour));
  }
  return {
    cost,
    tokens,
    input,
    output,
    cacheRead,
    cacheWrite,
    requests,
    sessions: sessions.size,
    activeDays: days.size,
  };
}

export interface DayPoint {
  day: number;
  label: string;
  claude: number;
  codex: number;
}

export function daily(records: UsageRecord[], start: number, metric: Metric): DayPoint[] {
  const end = dayStart(Date.now() / 1000);
  const map = new Map<string, DayPoint>();
  const out: DayPoint[] = [];
  // Step by calendar day so DST changes don't skip or repeat days.
  const d = new Date(start * 1000);
  while (d.getTime() / 1000 <= end + 3600) {
    const ts = Math.floor(d.getTime() / 1000);
    const p = { day: ts, label: dayKey(ts), claude: 0, codex: 0 };
    map.set(p.label, p);
    out.push(p);
    d.setDate(d.getDate() + 1);
  }
  for (const r of records) {
    const p = map.get(dayKey(r.hour));
    if (!p) continue;
    if (r.tool === "claude-code") p.claude += value(r, metric);
    else p.codex += value(r, metric);
  }
  return out;
}

/** [weekday Mon=0..Sun=6][hour 0..23] in local time. */
/** One hour of one weekday, over all time. */
export interface HourHabit {
  /** Share of weeks, from first use to last, with any usage in this hour: 0 to 1. */
  share: number;
  /** Weeks with usage in this hour. */
  active: number;
  /** Median tokens in this hour on the days it was used: a typical session size, unmoved by one-off spikes. */
  typical: number;
  /** All-time tokens in this hour. */
  total: number;
}

/** When you usually work: a 7 × 24 grid (Monday first, local hours) of how regular and how big each hour is. */
export function weekHourHabits(records: UsageRecord[]): { grid: HourHabit[][]; weeks: number } {
  // Tokens per local date and hour: one value per time a slot happened.
  const perHour = new Map<string, { day: number; hour: number; tokens: number }>();
  let first = Infinity;
  let last = -Infinity;
  for (const r of records) {
    const t = tokensOf(r);
    if (t <= 0) continue;
    const d = new Date(r.hour * 1000);
    const key = `${dayKey(r.hour)}|${d.getHours()}`;
    const e = perHour.get(key);
    if (e) e.tokens += t;
    else perHour.set(key, { day: (d.getDay() + 6) % 7, hour: d.getHours(), tokens: t });
    first = Math.min(first, r.hour);
    last = Math.max(last, r.hour);
  }
  const weeks = perHour.size ? Math.round((weekStart(last) - weekStart(first)) / (7 * 86400)) + 1 : 0;
  const values: number[][][] = Array.from({ length: 7 }, () => Array.from({ length: 24 }, () => []));
  for (const e of perHour.values()) values[e.day][e.hour].push(e.tokens);
  const grid = values.map((row) =>
    row.map((v) => {
      const sorted = [...v].sort((a, b) => a - b);
      const mid = sorted.length >> 1;
      const typical = !sorted.length ? 0 : sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
      return { share: weeks ? v.length / weeks : 0, active: v.length, typical, total: v.reduce((a, b) => a + b, 0) };
    }),
  );
  return { grid, weeks };
}

export function byDay(records: UsageRecord[], metric: Metric): Map<string, number> {
  const m = new Map<string, number>();
  for (const r of records) {
    const k = dayKey(r.hour);
    m.set(k, (m.get(k) ?? 0) + value(r, metric));
  }
  return m;
}

export interface Group {
  key: string;
  cost: number;
  tokens: number;
  tool?: Tool;
}

export function groupBy(records: UsageRecord[], key: (r: UsageRecord) => string): Group[] {
  const m = new Map<string, Group>();
  for (const r of records) {
    const k = key(r);
    let g = m.get(k);
    if (!g) m.set(k, (g = { key: k, cost: 0, tokens: 0, tool: r.tool }));
    g.cost += r.cost;
    g.tokens += tokensOf(r);
    if (g.tool !== r.tool) g.tool = undefined;
  }
  return [...m.values()];
}

export interface SessionRow {
  key: string;
  profile: string;
  session?: Session;
  tool: Tool;
  account: string;
  machine: string;
  project: string;
  model: string;
  cost: number;
  tokens: number;
  start: number;
  end: number;
  subagentShare: number;
  /** The same session on every device that has it, this row's first. Only set by `mergeCopies`. */
  copies?: SessionRow[];
}

/**
 * One row per session. A session whose logs were copied to another device is there once per device: the
 * copy with the most tokens stands for all, since adding them up would count the same work twice.
 */
export function mergeCopies(rows: SessionRow[]): SessionRow[] {
  const m = new Map<string, SessionRow & { copies: SessionRow[] }>();
  for (const r of rows) {
    const id = r.key.slice(r.machine.length + 1); // the session key without its device
    const first = m.get(id);
    if (first) first.copies.push(r);
    else m.set(id, { ...r, copies: [r] });
  }
  return [...m.values()];
}

/** The title the session has on this device; other devices never send theirs. */
export const nameOf = (row: SessionRow): string =>
  (row.copies ?? [row]).map((r) => r.session?.name).find(Boolean) ?? "";

/** Devices that have the session; `first` leads when it's one of them. */
export function devicesOf(row: SessionRow, first = ""): string[] {
  const all = (row.copies ?? [row]).map((r) => r.machine);
  return all.includes(first) ? [first, ...all.filter((m) => m !== first)] : all;
}

/** How to pick a session up again in its tool, or why it can't be. */
export function resumeSession(row: SessionRow, local: string): { command: string; note: string } | null {
  const id = row.key.split("|").pop() ?? "";
  // The id comes from a log: only offer it as a command when it's a plain id. One that starts with a dash
  // would be read as an option (such as one that turns permission checks off).
  if (!/^[A-Za-z0-9][\w-]{7,}$/.test(id)) return null;
  const tool = toolName(row.tool);
  const run = row.tool === "codex" ? `codex resume ${id}` : `claude --resume ${id}`;
  const here = (row.copies ?? [row]).find((r) => r.machine === local);
  if (!here) return { command: run, note: `Run this on ${devicesOf(row).join(" or ")}, in the ${row.project || "same"} folder.` };
  // The full folder is only known while the tool still has the session's log.
  const folder = here.session?.project_path;
  if (!folder) return { command: "", note: `${tool} no longer has this session's log, so it can't be resumed.` };
  // Claude Code only finds a session from its own folder; Codex finds it from anywhere.
  return { command: run, note: row.tool === "codex" ? "Paste this in a terminal." : `Paste this in a terminal, in ${folder}` };
}

export function topSessions(records: UsageRecord[], sessions: Session[], metric: Metric, n = 12): SessionRow[] {
  const sMap = new Map(sessions.map((s) => [sessionKey(s), s]));
  const m = new Map<string, SessionRow & { models: Map<string, number>; sub: number }>();
  for (const r of records) {
    const k = sessionKey(r);
    let row = m.get(k);
    if (!row) {
      const s = sMap.get(k);
      row = {
        key: k,
        profile: r.profile,
        session: s,
        tool: r.tool,
        account: r.account,
        machine: r.machine,
        project: s?.project || r.project,
        model: "",
        cost: 0,
        tokens: 0,
        start: s?.start ?? r.hour,
        end: s?.end ?? r.hour,
        subagentShare: 0,
        models: new Map(),
        sub: 0,
      };
      m.set(k, row);
    }
    const v = value(r, metric);
    row.cost += r.cost;
    row.tokens += tokensOf(r);
    row.models.set(r.model, (row.models.get(r.model) ?? 0) + v);
    if (r.subagent) row.sub += v;
    if (!row.session) {
      row.start = Math.min(row.start, r.hour);
      row.end = Math.max(row.end, r.hour + 3600);
    }
  }
  const rows = [...m.values()].map((r) => {
    const total = metric === "cost" ? r.cost : r.tokens;
    let best = "";
    let bestV = -1;
    r.models.forEach((v, k) => {
      if (v > bestV) [best, bestV] = [k, v];
    });
    return { ...r, model: best, subagentShare: total ? r.sub / total : 0 };
  });
  rows.sort((a, b) => (metric === "cost" ? b.cost - a.cost : b.tokens - a.tokens));
  return rows.slice(0, n);
}

export function toolCalls(records: UsageRecord[], sessions: Session[]): Group[] {
  const keys = new Set(records.map(sessionKey));
  const m = new Map<string, number>();
  for (const s of sessions) {
    if (!keys.has(sessionKey(s))) continue;
    for (const [name, n] of Object.entries(s.tool_calls)) m.set(name, (m.get(name) ?? 0) + n);
  }
  return [...m.entries()]
    .map(([key, n]) => ({ key, cost: 0, tokens: n }))
    .sort((a, b) => b.tokens - a.tokens);
}

// ---- features used: skills, commands, agents, MCP servers, hooks, effort, branches (ADR 0023) ----

export interface HookRow {
  key: string;
  runs: number;
  failed: number;
  where: string[];
  projects: ProjectCount[];
}

export interface ProjectCount {
  name: string;
  n: number;
  /** Hooks only: failed runs in this project. */
  failed?: number;
}

/** A feature and how often it was used (in `tokens`), with where it comes from. */
export interface FeatureGroup extends Group {
  where: string[];
  /** Projects whose sessions used it, most first. */
  projects: ProjectCount[];
}

export interface FeatureUse {
  /** Counts in `tokens`, like `toolCalls`. */
  skills: FeatureGroup[];
  commands: FeatureGroup[];
  agents: FeatureGroup[];
  mcp: FeatureGroup[];
  effort: Group[];
  speed: Group[];
  hooks: HookRow[];
  /** Real tokens and cost per git branch. Empty when no session knows its branch. */
  branches: Group[];
}

function countMap(into: Map<string, number>, from?: Record<string, number>) {
  for (const [k, n] of Object.entries(from ?? {})) into.set(k, (into.get(k) ?? 0) + n);
}

function countGroups(
  m: Map<string, number>,
  where: (key: string) => string[],
  projects: (key: string) => ProjectCount[],
  tool: (key: string) => Tool | undefined = () => undefined,
): FeatureGroup[] {
  return [...m.entries()]
    .map(([key, n]) => ({ key, cost: 0, tokens: n, where: where(key), projects: projects(key), tool: tool(key) }))
    .sort((a, b) => b.tokens - a.tokens || a.key.localeCompare(b.key));
}

export const NO_BRANCH = "(no branch)";

/** What the sessions behind `records` used. */
export function featureUse(records: UsageRecord[], sessions: Session[]): FeatureUse {
  const byKey = new Map(sessions.map((s) => [sessionKey(s), s]));
  const used = new Set(records.map(sessionKey));
  const maps = {
    skills: new Map<string, number>(), commands: new Map<string, number>(), agents: new Map<string, number>(),
    mcp: new Map<string, number>(), effort: new Map<string, number>(), speed: new Map<string, number>(),
    hooks: new Map<string, number>(), failed: new Map<string, number>(),
  };
  // "skill:check" → places it comes from. A hook can name several, comma-separated.
  const sources = new Map<string, Set<string>>();
  const inProjects = new Map<string, Map<string, number>>();
  const failedIn = new Map<string, Map<string, number>>();
  // "skill:check" → the tool it was used with; undefined once both tools used it.
  const toolOf = new Map<string, Tool | undefined>();
  for (const k of used) {
    const s = byKey.get(k);
    const f = s?.features;
    if (!f) continue;
    const project = s.project || "(no folder)";
    for (const [kind, map] of [
      ["skill", f.skills], ["command", f.commands], ["agent", f.agents], ["mcp", f.mcp], ["hook", f.hooks],
    ] as const) {
      for (const [name, n] of Object.entries(map ?? {})) {
        const key = `${kind}:${name}`;
        toolOf.set(key, !toolOf.has(key) || toolOf.get(key) === s.tool ? s.tool : undefined);
        let m = inProjects.get(key);
        if (!m) inProjects.set(key, (m = new Map()));
        m.set(project, (m.get(project) ?? 0) + n);
      }
    }
    for (const [name, n] of Object.entries(f.hooks_failed ?? {})) {
      const key = `hook:${name}`;
      let m = failedIn.get(key);
      if (!m) failedIn.set(key, (m = new Map()));
      m.set(project, (m.get(project) ?? 0) + n);
    }
    for (const [key, label] of Object.entries(f.sources ?? {})) {
      let set = sources.get(key);
      if (!set) sources.set(key, (set = new Set()));
      for (const l of label.split(", ")) set.add(l);
    }
    countMap(maps.skills, f.skills);
    countMap(maps.commands, f.commands);
    countMap(maps.agents, f.agents);
    countMap(maps.mcp, f.mcp);
    countMap(maps.effort, f.effort);
    countMap(maps.speed, f.speed);
    countMap(maps.hooks, f.hooks);
    countMap(maps.failed, f.hooks_failed);
  }
  const where = (kind: string) => (name: string) => [...(sources.get(`${kind}:${name}`) ?? [])].sort();
  const projectsOf = (kind: string) => (name: string) =>
    [...(inProjects.get(`${kind}:${name}`) ?? new Map<string, number>()).entries()]
      .map(([p, n]) => ({ name: p, n, failed: failedIn.get(`${kind}:${name}`)?.get(p) }))
      .sort((a, b) => b.n - a.n || a.name.localeCompare(b.name));
  const toolFor = (kind: string) => (name: string) => toolOf.get(`${kind}:${name}`);
  const hooks = [...maps.hooks.entries()]
    .map(([key, runs]) => ({ key, runs, failed: maps.failed.get(key) ?? 0, where: where("hook")(key), projects: projectsOf("hook")(key) }))
    .sort((a, b) => b.runs - a.runs || a.key.localeCompare(b.key));

  const branches = new Map<string, Group>();
  let known = false;
  for (const r of records) {
    const b = byKey.get(sessionKey(r))?.git_branch || NO_BRANCH;
    if (b !== NO_BRANCH) known = true;
    let g = branches.get(b);
    if (!g) branches.set(b, (g = { key: b, cost: 0, tokens: 0 }));
    g.cost += r.cost;
    g.tokens += tokensOf(r);
  }
  return {
    skills: countGroups(maps.skills, where("skill"), projectsOf("skill"), toolFor("skill")),
    commands: countGroups(maps.commands, where("command"), projectsOf("command")),
    agents: countGroups(maps.agents, where("agent"), projectsOf("agent")),
    mcp: countGroups(maps.mcp, where("mcp"), projectsOf("mcp"), toolFor("mcp")),
    effort: countGroups(maps.effort, () => [], () => []),
    speed: countGroups(maps.speed, () => [], () => []),
    hooks,
    branches: known ? [...branches.values()].sort((a, b) => b.tokens - a.tokens) : [],
  };
}

export function subagentShare(records: UsageRecord[], metric: Metric): number {
  let sub = 0, all = 0;
  for (const r of records) {
    const v = value(r, metric);
    all += v;
    if (r.subagent) sub += v;
  }
  return all ? sub / all : 0;
}

// ---- breakdowns (projects, devices) ----

export interface BreakdownRow {
  key: string;
  tokens: number;
  claude: number;
  codex: number;
  sessions: number;
  activeDays: number;
  /** Unix seconds of the latest hour with usage. */
  last: number;
  /** Model with the most tokens. */
  model: string;
  machines: number;
  projects: number;
}

export function breakdown(records: UsageRecord[], key: (r: UsageRecord) => string): BreakdownRow[] {
  const m = new Map<string, BreakdownRow & { s: Set<string>; d: Set<string>; mc: Set<string>; pr: Set<string>; models: Map<string, number> }>();
  for (const r of records) {
    const k = key(r);
    let row = m.get(k);
    if (!row) {
      row = { key: k, tokens: 0, claude: 0, codex: 0, sessions: 0, activeDays: 0, last: 0, model: "", machines: 0, projects: 0,
        s: new Set(), d: new Set(), mc: new Set(), pr: new Set(), models: new Map() };
      m.set(k, row);
    }
    const t = tokensOf(r);
    row.tokens += t;
    if (r.tool === "claude-code") row.claude += t;
    else row.codex += t;
    row.s.add(sessionKey(r));
    row.d.add(dayKey(r.hour));
    row.mc.add(r.machine);
    row.pr.add(r.project);
    row.last = Math.max(row.last, r.hour);
    row.models.set(r.model, (row.models.get(r.model) ?? 0) + t);
  }
  return [...m.values()]
    .map(({ s, d, mc, pr, models, ...row }) => {
      let best = "", bestV = -1;
      models.forEach((v, k) => { if (v > bestV) [best, bestV] = [k, v]; });
      return { ...row, sessions: s.size, activeDays: d.size, machines: mc.size, projects: pr.size, model: best };
    })
    .sort((a, b) => b.tokens - a.tokens);
}

export interface AccountTotal {
  tool: Tool;
  account: string;
  /** Profile with the most tokens for this account. */
  profile: string;
  tokens: number;
}

/** Tokens per tool and account, biggest first. */
export function accountTotals(records: UsageRecord[]): AccountTotal[] {
  const m = new Map<string, AccountTotal & { profiles: Map<string, number> }>();
  for (const r of records) {
    const k = `${r.tool}|${r.account}`;
    let a = m.get(k);
    if (!a) m.set(k, (a = { tool: r.tool, account: r.account, profile: "", tokens: 0, profiles: new Map() }));
    const t = tokensOf(r);
    a.tokens += t;
    a.profiles.set(r.profile, (a.profiles.get(r.profile) ?? 0) + t);
  }
  return [...m.values()]
    .map(({ profiles, ...a }) => {
      let best = "", bestV = -1;
      profiles.forEach((v, k) => { if (v > bestV) [best, bestV] = [k, v]; });
      return { ...a, profile: best };
    })
    .sort((a, b) => b.tokens - a.tokens);
}

/** Calendar years that have usage, newest first; always includes this year. */
export function usageYears(records: UsageRecord[]): number[] {
  const ys = new Set<number>([new Date().getFullYear()]);
  for (const r of records) ys.add(new Date(r.hour * 1000).getFullYear());
  return [...ys].sort((a, b) => b - a);
}

/** Local Monday 00:00 of the week containing ts, in unix seconds. */
export function weekStart(ts: number): number {
  const d = new Date(ts * 1000);
  d.setHours(0, 0, 0, 0);
  d.setDate(d.getDate() - ((d.getDay() + 6) % 7));
  return Math.floor(d.getTime() / 1000);
}

// ---- menu bar summary ----

export interface TrayAccount {
  tool: Tool;
  profile: string;
  /** "Personal · me@personal.dev", the label in the native menu (Linux). */
  account: string;
  email: string;
  today: string;
  week: string;
  /** Current 5-hour limit use (0-100), if known. */
  session: number | null;
  /** When the current 5-hour window resets, unix seconds. */
  session_resets?: number | null;
  /** Current weekly limit use (0-100), if known. */
  week_used?: number | null;
  /** When the current weekly window resets, unix seconds. */
  week_resets?: number | null;
  /** Whether any limit reading exists for this account (else the popover shows token totals). */
  has_limits?: boolean;
  /** Native menu lines, e.g. "5-hour 39% · week 12%". */
  limits: string[];
}

export interface TraySummary {
  today: string;
  /** Unix seconds when the numbers were read. */
  updated: number;
  accounts: TrayAccount[];
  /** A weekly-limit warning ("You could hit your weekly limit on Wed"), when you're close or over pace. */
  pace?: string | null;
}

/** Today's total over all synced devices, and per tool and account: today, this week and the current limits. */
export function traySummary(records: UsageRecord[], limits: LimitWindow[], updated: number): TraySummary {
  const now = Date.now() / 1000;
  const today = dayStart(now), week = weekStart(now);
  let total = 0;
  const acc = new Map<string, { tool: Tool; account: string; today: number; week: number; profile: string }>();
  for (const r of records) {
    if (r.hour < week) continue; // the week starts on or before today
    const t = tokensOf(r);
    const k = `${r.tool}|${r.account}`;
    let a = acc.get(k);
    if (!a) acc.set(k, (a = { tool: r.tool, account: r.account, today: 0, week: 0, profile: r.profile }));
    a.week += t;
    if (r.hour >= today) {
      a.today += t;
      total += t;
    }
  }
  const pct = (w?: LimitWindow) => (w ? `${Math.round(w.used_percent)}%` : "–");
  const current = limits.filter((w) => w.resets_at > now);
  return {
    today: fmtTokens(total),
    updated,
    accounts: [...acc.values()]
      .filter((a) => a.week > 0)
      .sort((a, b) => b.week - a.week)
      .slice(0, 6)
      .map((a) => {
        const mine = current.filter((w) => w.tool === a.tool && w.account === a.account);
        const session = mine.find((w) => w.kind === "session");
        const wk = mine.find((w) => w.kind === "week");
        return {
          tool: a.tool,
          profile: a.profile,
          account: `${toolName(a.tool)} · ${a.profile ? `${a.profile} · ` : ""}${a.account}`,
          email: a.account,
          today: fmtTokens(a.today),
          week: fmtTokens(a.week),
          session: session ? Math.round(session.used_percent) : null,
          session_resets: session?.resets_at ?? null,
          week_used: wk ? Math.round(wk.used_percent) : null,
          week_resets: wk?.resets_at ?? null,
          has_limits: limits.some((w) => w.tool === a.tool && w.account === a.account),
          limits: mine.length ? [`5-hour ${pct(session)} · week ${pct(mine.find((w) => w.kind === "week"))}`] : [],
        };
      }),
  };
}

/** "resets in 2 h 14 min" within a day, else "resets Mon 09:00". */
export function fmtResets(ts: number, now = Date.now() / 1000): string {
  const s = ts - now;
  if (s <= 60) return "resets now";
  if (s < 3600) return `resets in ${Math.round(s / 60)} min`;
  if (s < DAY) {
    const h = Math.floor(s / 3600), m = Math.round((s % 3600) / 60);
    return `resets in ${h} h${m ? ` ${m} min` : ""}`;
  }
  const d = new Date(ts * 1000);
  return `resets ${dateText(d, { weekday: "short" })} ${timeText(d, { hour: "2-digit", minute: "2-digit" })}`;
}

/** When a limit resets, for tight rows: the time today ("1:35 PM"), else weekday and time ("Sat 11:21 AM"). */
export function fmtResetAt(ts: number, now = Date.now() / 1000): string {
  const d = new Date(ts * 1000);
  const time = timeText(d, { hour: "numeric", minute: "2-digit" });
  return d.toDateString() === new Date(now * 1000).toDateString() ? time : `${dateText(d, { weekday: "short" })} ${time}`;
}

// ---- plan limits (5-hour session and weekly) ----

export const LIMIT_SECONDS: Record<LimitKind, number> = { session: 5 * 3600, week: 7 * 86400 };

/** When a window started. A usage reset splits a window; each part has its own start. */
export const limitStart = (w: LimitWindow) => (w.started_at ? w.started_at : w.resets_at - LIMIT_SECONDS[w.kind]);

export interface LimitRow {
  w: LimitWindow;
  start: number;
  tokens: number;
  cost: number;
  /** The provider reset usage early: this part ended at the reset. */
  endedByReset?: boolean;
  /** This part began at an early usage reset. */
  startedByReset?: boolean;
}

export interface LimitGroup {
  tool: Tool;
  account: string;
  /** Window still running now, if any reading exists for it. */
  session: LimitRow | null;
  week: LimitRow | null;
  /** Finished windows, newest first. */
  pastSessions: LimitRow[];
  pastWeeks: LimitRow[];
}

/**
 * Limits per tool and account. Usage inside each window comes from all machines' records for
 * that tool and account: the limit is per account, not per machine or project.
 */
export function limitGroups(limits: LimitWindow[], records: UsageRecord[], f: Filters, past = 8): LimitGroup[] {
  const now = Date.now() / 1000;
  // With a device or profile picked, only accounts used there. Usage in a window still counts
  // every device: the limit is per account.
  const used = f.machine !== ALL || f.profile !== ALL
    ? new Set(records.filter((r) => (f.machine === ALL || r.machine === f.machine) && (f.profile === ALL || r.profile === f.profile)).map((r) => `${r.tool}|${r.account}`))
    : null;
  const shown = limits.filter(
    (w) =>
      (f.tool === "all" || w.tool === f.tool) &&
      (f.account === ALL || w.account === f.account) &&
      (!used || used.has(`${w.tool}|${w.account}`)),
  );
  const groups = new Map<string, LimitGroup>();
  for (const w of shown) {
    const key = `${w.tool}|${w.account}`;
    if (!groups.has(key)) groups.set(key, { tool: w.tool, account: w.account, session: null, week: null, pastSessions: [], pastWeeks: [] });
  }
  const row = (w: LimitWindow): LimitRow => {
    const start = limitStart(w);
    let tokens = 0, cost = 0;
    for (const r of records) {
      if (r.tool !== w.tool || r.account !== w.account || r.hour < start - 3599 || r.hour >= w.resets_at) continue;
      tokens += tokensOf(r);
      cost += r.cost;
    }
    // Parts of a reset window meet: one ends where the next starts.
    const peers = shown.filter((o) => o !== w && o.tool === w.tool && o.account === w.account && o.kind === w.kind && o.started_at);
    const endedByReset = !!w.started_at && peers.some((o) => Math.abs(limitStart(o) - w.resets_at) < 900);
    const startedByReset = !!w.started_at && peers.some((o) => Math.abs(o.resets_at - w.started_at!) < 900);
    return { w, start, tokens, cost, endedByReset, startedByReset };
  };
  const sorted = [...shown].sort((a, b) => b.resets_at - a.resets_at);
  for (const w of sorted) {
    const g = groups.get(`${w.tool}|${w.account}`)!;
    const current = w.resets_at > now;
    if (w.kind === "session") {
      if (current) g.session ??= row(w);
      else if (g.pastSessions.length < past) g.pastSessions.push(row(w));
    } else {
      if (current) g.week ??= row(w);
      else if (g.pastWeeks.length < past) g.pastWeeks.push(row(w));
    }
  }
  return [...groups.values()].sort((a, b) => a.tool.localeCompare(b.tool) || a.account.localeCompare(b.account));
}

/** "in 2 h 10 min" style text for a future time. */
export function fmtIn(ts: number): string {
  const s = Math.max(0, ts - Date.now() / 1000);
  if (s < 60) return "in under a minute";
  const d = Math.floor(s / 86400), h = Math.floor((s % 86400) / 3600), m = Math.floor((s % 3600) / 60);
  if (d) return `in ${d} d ${h} h`;
  if (h) return `in ${h} h ${m} min`;
  return `in ${m} min`;
}

export function fmtWhen(ts: number, withDate = true): string {
  return dateTimeText(new Date(ts * 1000), {
    ...(withDate ? { weekday: "short", month: "short", day: "numeric" } : {}),
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function fmtSpan(start: number, end: number, kind: LimitKind): string {
  if (kind === "week") {
    const o: Intl.DateTimeFormatOptions = { month: "short", day: "numeric" };
    return `${dateText(new Date(start * 1000), o)} – ${dateText(new Date(end * 1000), o)}`;
  }
  return `${fmtWhen(start)} – ${fmtWhen(end, false)}`;
}

// ---- formatting ----

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** "Opus 4.5" for `claude-opus-4-5-20251101`, "GPT-5.1 Codex Max" for `gpt-5.1-codex-max`. Unknown ids stay as they are. */
export function fmtModel(id: string): string {
  const base = id.replace(/\[1m\]$/i, "");
  const long = base !== id ? " (1M)" : "";
  let m = /^claude-(opus|sonnet|haiku|fable)-(\d+)(?:-(\d{1,2}))?(?:-\d{8})?$/.exec(base);
  if (m) return `${cap(m[1])} ${m[2]}${m[3] ? `.${m[3]}` : ""}${long}`;
  m = /^claude-(\d+)(?:-(\d))?-(opus|sonnet|haiku)(?:-\d{8})?$/.exec(base);
  if (m) return `${cap(m[3])} ${m[1]}${m[2] ? `.${m[2]}` : ""}${long}`;
  m = /^gpt-(\d+(?:\.\d+)?)((?:-[a-z]+)*)$/.exec(base);
  if (m) return `GPT-${m[1]}${m[2].split("-").filter(Boolean).map((w) => ` ${cap(w)}`).join("")}${long}`;
  return id;
}

export function fmtCost(n: number): string {
  if (n >= 1000) return `$${(n / 1000).toFixed(n >= 10000 ? 0 : 1)}k`;
  if (n >= 100) return `$${n.toFixed(0)}`;
  return `$${n.toFixed(2)}`;
}

export function fmtTokens(n: number): string {
  if (n >= 1e9) return `${(n / 1e9).toFixed(2)}B`;
  if (n >= 1e6) return `${(n / 1e6).toFixed(1)}M`;
  if (n >= 1e3) return `${(n / 1e3).toFixed(1)}K`;
  return String(Math.round(n));
}

export function fmt(n: number, m: Metric): string {
  return m === "cost" ? fmtCost(n) : fmtTokens(n);
}

/** Splits `count` squares over parts by size. Every part above zero gets at least one. */
export function splitSquares(values: number[], count: number): number[] {
  const total = values.reduce((a, v) => a + v, 0);
  if (!total) return values.map(() => 0);
  const exact = values.map((v) => (v / total) * count);
  const out = exact.map((x) => (x > 0 ? Math.max(1, Math.floor(x)) : 0));
  let left = count - out.reduce((a, n) => a + n, 0);
  // Spare squares go to the part furthest below its true size; missing ones come from the largest.
  for (; left > 0; left--) out[exact.reduce((b, x, i) => (x - out[i] > exact[b] - out[b] ? i : b), 0)]++;
  for (; left < 0; left++) out[out.indexOf(Math.max(...out))]--;
  return out;
}

export function fmtDuration(sec: number): string {
  if (sec < 60) return "<1m";
  const h = Math.floor(sec / 3600);
  const m = Math.round((sec % 3600) / 60);
  return h ? `${h}h ${m}m` : `${m}m`;
}

export function fmtDate(ts: number): string {
  return dateTimeText(new Date(ts * 1000), {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function fmtAgo(ts: number): string {
  const s = Date.now() / 1000 - ts;
  if (s < 90) return "just now";
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  return `${Math.round(s / 86400)} d ago`;
}

export const toolName = (t: Tool) => (t === "claude-code" ? "Claude Code" : "Codex");

/** Shortens a folder in the user's home to `~/…` for display: /Users/me/.claude → ~/.claude. */
export function tildePath(p: string): string {
  const m = p.match(/^(?:\/Users\/[^/]+|\/home\/[^/]+|[A-Za-z]:\\Users\\[^\\]+)([\\/].*)?$/);
  if (!m) return p;
  return `~${(m[1] ?? "").replace(/\\/g, "/")}`;
}

// ---- details (the dialogs behind a session, a model or an MCP server) ----

/** One line of a detail list: a name and its amount, biggest first. */
export interface DetailRow {
  key: string;
  value: number;
}

export interface UsageDetail {
  tokens: number;
  cost: number;
  requests: number;
  sessions: number;
  /** Tokens by kind: input, output, cache reads and writes, reasoning. */
  parts: Tokens;
  /** Unix seconds of the first and last hour with usage; 0 without any. */
  first: number;
  last: number;
  models: DetailRow[];
  projects: DetailRow[];
  /** "Work · me@example.com". */
  accounts: DetailRow[];
  devices: DetailRow[];
}

const ranked = (m: Map<string, number>): DetailRow[] =>
  [...m.entries()].map(([key, value]) => ({ key, value })).sort((a, b) => b.value - a.value || a.key.localeCompare(b.key));

const bump = (m: Map<string, number>, k: string, n: number) => m.set(k, (m.get(k) ?? 0) + n);

const accountLabel = (r: { profile: string; account: string }) =>
  [r.profile, r.account || "Unknown account"].filter(Boolean).join(" · ");

/** Totals and breakdowns over some usage records. */
export function usageDetail(rs: UsageRecord[]): UsageDetail {
  const parts: Tokens = { input: 0, output: 0, cache_read: 0, cache_write_5m: 0, cache_write_1h: 0, reasoning: 0 };
  const models = new Map<string, number>(), projects = new Map<string, number>();
  const accounts = new Map<string, number>(), devices = new Map<string, number>();
  const sessions = new Set<string>();
  let tokens = 0, cost = 0, requests = 0, first = 0, last = 0;
  for (const r of rs) {
    const t = tokensOf(r);
    tokens += t;
    cost += r.cost;
    requests += r.requests;
    for (const k of Object.keys(parts) as (keyof Tokens)[]) parts[k] += r.tokens[k];
    bump(models, fmtModel(r.model), t);
    bump(projects, r.project || "(no folder)", t);
    bump(accounts, accountLabel(r), t);
    bump(devices, r.machine, t);
    sessions.add(sessionKey(r));
    if (!first || r.hour < first) first = r.hour;
    if (r.hour > last) last = r.hour;
  }
  return {
    tokens, cost, requests, sessions: sessions.size, parts, first, last,
    models: ranked(models), projects: ranked(projects), accounts: ranked(accounts), devices: ranked(devices),
  };
}

/** Everything about one session: its usage, tool calls and what it used. */
export function sessionDetail(row: SessionRow, records: UsageRecord[]) {
  const usage = usageDetail(records.filter((r) => sessionKey(r) === row.key));
  const f = row.session?.features;
  const list = (m?: Record<string, number>) => ranked(new Map(Object.entries(m ?? {})));
  return {
    usage,
    toolCalls: list(row.session?.tool_calls),
    skills: list(f?.skills),
    agents: list(f?.agents),
    mcp: list(f?.mcp),
    commands: list(f?.commands),
  };
}

/** Everything about one model, by its shown name ("Opus 4.5"). */
export function modelDetail(name: string, records: UsageRecord[]): UsageDetail {
  return usageDetail(records.filter((r) => fmtModel(r.model) === name));
}

export interface FeatureSessionRow {
  key: string;
  project: string;
  start: number;
  count: number;
}

export interface FeatureDetail {
  /** Times used: tool calls for an MCP server, runs for a skill. */
  count: number;
  sessions: number;
  first: number;
  last: number;
  projects: DetailRow[];
  accounts: DetailRow[];
  devices: DetailRow[];
  /** Sessions that used it most. */
  top: FeatureSessionRow[];
}

/** One MCP server or skill across the sessions in `records`. */
export function featureDetail(kind: "mcp" | "skills", name: string, records: UsageRecord[], sessions: Session[]): FeatureDetail {
  const used = new Set(records.map(sessionKey));
  const projects = new Map<string, number>(), accounts = new Map<string, number>(), devices = new Map<string, number>();
  const top: FeatureSessionRow[] = [];
  let count = 0, first = 0, last = 0;
  for (const s of sessions) {
    const key = sessionKey(s);
    const n = s.features?.[kind]?.[name] ?? 0;
    if (!n || !used.has(key)) continue;
    count += n;
    bump(projects, s.project || "(no folder)", n);
    bump(accounts, accountLabel(s), n);
    bump(devices, s.machine, n);
    top.push({ key, project: s.project || "(no folder)", start: s.start, count: n });
    if (!first || s.start < first) first = s.start;
    if (s.end > last) last = s.end;
  }
  top.sort((a, b) => b.count - a.count || b.start - a.start);
  return {
    count, sessions: top.length, first, last,
    projects: ranked(projects), accounts: ranked(accounts), devices: ranked(devices), top: top.slice(0, 8),
  };
}
