// Insights page: groups, texts, and the weekly pace and unusual-day maths (docs/INSIGHTS.md).
// Rust sends only kinds and numbers; all wording lives here.
import type { Insight, InsightCase, InsightKind, LimitWindow, UsageRecord } from "./types";
import { ALL, type Filters, dayKey, dayStart, fmtDate, fmtTokens, limitGroups, toolName, tokensOf } from "./stats";
import { dateText, timeText } from "./locale";

export interface InsightStep {
  text: string;
  copy?: string;
}

export interface InsightText {
  title: string;
  detail: string;
  fix: string;
  why: string;
  list: string;
  steps: InsightStep[];
  possible?: boolean;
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
    // Replaced by rules built from the cases found (see buildFileSteps).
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

export type GroupId = "sessions" | "tools" | "agents" | "setup" | "models" | "background";

export const GROUPS: { id: GroupId; label: string; kinds: InsightKind[] }[] = [
  { id: "sessions", label: "Sessions", kinds: ["long-session", "break-return", "model-switch"] },
  { id: "tools", label: "Tools", kinds: ["huge-output", "repeated-reads", "failing-command", "build-files"] },
  { id: "agents", label: "Agents", kinds: ["agents-on-big-model", "too-many-agents"] },
  { id: "setup", label: "Setup", kinds: ["instructions-long", "repeated-prompt"] },
  { id: "models", label: "Models", kinds: ["small-edits-on-big-model"] },
  { id: "background", label: "Background", kinds: ["loop-while-away"] },
];

export const groupOf = (k: InsightKind): GroupId => GROUPS.find((g) => g.kinds.includes(k))!.id;

/** Share per group, for the summary tiles. */
export function groupShares(insights: Insight[]): Record<GroupId, number> {
  const out = Object.fromEntries(GROUPS.map((g) => [g.id, 0])) as Record<GroupId, number>;
  for (const i of insights) out[groupOf(i.kind)] += i.share;
  return out;
}

/** "5.6%": one decimal, never "0.0%" for something that is there. */
export function fmtShare(n: number): string {
  if (n <= 0) return "0%";
  return `${Math.max(0.1, Math.round(n * 10) / 10).toFixed(1)}%`;
}

const num = (n: number) => Math.round(n).toLocaleString();

/** Codex has /compact and /model, but no /clear or /tasks. */
const CODEX_COMMANDS = ["/compact", "/model"];

/** The texts for one insight, with its numbers, model and tool filled in. */
export function textFor(i: Insight): InsightText {
  const base = INSIGHT_TEXT[i.kind];
  const codex = i.tool === "codex";
  const fill = (s: string) => {
    let out = s
      .replace("{n}", num(i.count))
      .replace("{a}", i.kind === "huge-output" ? fmtTokens(i.amount) : num(i.amount));
    if (i.model === "Fable") out = out.replace(/\bOpus\b/g, "Fable");
    if (codex) out = out.replace(/CLAUDE\.md/g, "AGENTS.md").replace(/\bClaude\b/g, "Codex");
    return out;
  };
  let steps = base.steps;
  if (i.kind === "build-files") steps = buildFileSteps(i.cases);
  if (codex) steps = steps.filter((s) => !s.copy?.startsWith("/") || CODEX_COMMANDS.some((c) => s.copy!.startsWith(c)));
  return {
    ...base,
    title: fill(base.title),
    detail: fill(base.detail),
    fix: fill(base.fix),
    why: fill(base.why),
    list: fill(base.list),
    steps: steps.map((s) => ({ ...s, text: fill(s.text) })),
  };
}

const BUILD_DIRS = ["node_modules", "dist", "build", "target", ".next", "out", "coverage"];

/** "Read(./dist/**)" deny rules from the files found, relative to the project folder. */
export function denyRule(label: string): string {
  const parts = label.replace(/\\/g, "/").split("/").filter(Boolean);
  if (label.startsWith("…/") || label.startsWith("/") || /^[A-Za-z]:/.test(label)) {
    // Outside the project folder: block by name, anywhere.
    const dir = parts.findIndex((p) => BUILD_DIRS.includes(p));
    return dir >= 0 ? `Read(**/${parts[dir]}/**)` : `Read(**/${parts[parts.length - 1]})`;
  }
  const dir = parts.findIndex((p, k) => k < parts.length - 1 && BUILD_DIRS.includes(p));
  if (dir >= 0) return `Read(./${parts.slice(0, dir + 1).join("/")}/**)`;
  return `Read(./${parts.join("/")})`;
}

export function buildFileSteps(cases: InsightCase[]): InsightStep[] {
  const rules = [...new Set(cases.map((c) => denyRule(c.label)))].slice(0, 2);
  if (!rules.length) return INSIGHT_TEXT["build-files"].steps;
  return rules.map((r, k) => ({ text: k === 0 ? "Add to “deny” in .claude/settings.json" : "And this one", copy: r }));
}

const day = (ts: number) => dateText(new Date(ts * 1000), { weekday: "short", month: "short", day: "numeric" });
const plural = (n: number, one: string, many = `${one}s`) => `${num(n)} ${n === 1 ? one : many}`;

/** Left and sub line of one case in the popup. */
export function caseText(kind: InsightKind, c: InsightCase): { label: string; sub: string } {
  const when = c.at ? fmtDate(c.at) : "";
  switch (kind) {
    case "build-files":
      return { label: c.label, sub: plural(c.count, "read") };
    case "repeated-reads":
      return { label: c.label, sub: plural(c.count, "extra read") };
    case "huge-output":
      return { label: c.label, sub: `${plural(c.count, "run")}, biggest output` };
    case "failing-command":
      return { label: c.label, sub: `same error ${plural(c.count, "time")} in a row` };
    case "loop-while-away":
      return { label: `Loop from ${when}`, sub: plural(c.count, "run") + " without changes" };
    case "model-switch":
      return { label: c.label, sub: when };
    case "break-return": {
      const h = c.count / 60;
      return { label: when, sub: `back after ${h >= 1.5 ? `${Math.round(h)} h` : `${c.count} min`}` };
    }
    case "agents-on-big-model":
      return { label: c.label, sub: plural(c.count, "run") };
    case "too-many-agents":
      return { label: when, sub: `${plural(c.count, "agent")} in one session` };
    case "small-edits-on-big-model":
      return { label: c.label, sub: when };
    case "instructions-long":
      return { label: c.label || "(top)", sub: "" };
    case "repeated-prompt":
      return { label: day(c.at), sub: c.label };
    case "long-session":
      return { label: when, sub: "Peak size" };
  }
}

// ---- weekly limit card ----

export interface PaceView {
  /** Which limit this is: tool and account, unique per card choice. */
  key: string;
  /** "Claude Code · me@example.com": the account the card talks about. */
  account: string;
  title: string;
  sub: string;
  /** Usage in the window, 0–1 along x, percent on y. Empty when there's nothing to draw. */
  line: { x: number; y: number }[];
  now: number;
  used: number;
  pace: number;
  /** When the limit is reached at this pace, in unix seconds; null when it isn't before the reset. */
  hitAt: number | null;
  /** The window, in unix seconds: x = 0 is `start`, x = 1 is `resetsAt`. */
  start: number;
  resetsAt: number;
  /** Set in the week's first day, too early for a forecast: when the forecast starts, as text. */
  forecastFrom?: string;
}

const weekday = (ts: number) => dateText(new Date(ts * 1000), { weekday: "short" });
const weekdayTime = (ts: number) =>
  `${weekday(ts)} ${timeText(new Date(ts * 1000), { hour: "2-digit", minute: "2-digit" })}`;

/**
 * The running weekly window on the highest pace. `pace = used ÷ time passed × window length`.
 * Only the highest reading is stored, so the line is drawn from usage in `records` inside the
 * window, scaled so it ends at `used_percent`.
 */
/** The account closest to its weekly limit, or null without readings. */
export function weeklyPace(limits: LimitWindow[], records: UsageRecord[], now = Date.now() / 1000): PaceView | null {
  return weeklyPaces(limits, records, now)[0] ?? null;
}

/** One weekly pace per tool and account with a running week, the one closest to its limit first. */
export function weeklyPaces(limits: LimitWindow[], records: UsageRecord[], now = Date.now() / 1000): PaceView[] {
  const f: Filters = { range: "all", tool: "all", account: ALL, machine: ALL, project: ALL, profile: ALL };
  const rows = limitGroups(limits, records, f, 0)
    .map((g) => g.week)
    .filter((w) => w !== null);
  // A week that started at a usage reset is shorter: pace it over its own length.
  return rows
    .map((r) => {
      const len = Math.max(1, r.w.resets_at - r.start);
      const passed = Math.max(1, Math.min(len, now - r.start));
      return { r, len, passed, pace: (r.w.used_percent / passed) * len };
    })
    // A first day says little about the week: those accounts go last, so they never hide a real warning.
    .sort((a, b) => Number(a.passed < 86400) - Number(b.passed < 86400) || b.pace - a.pace || b.r.w.used_percent - a.r.w.used_percent)
    .map(({ r, len, passed, pace }) => {
      const key = `${r.w.tool}|${r.w.account}`;
      const account = `${toolName(r.w.tool)} · ${r.w.account || "Unknown account"}`;
      return { key, account, ...paceFor(r, records, len, passed, pace, now) };
    });
}

function paceFor(
  r: { w: LimitWindow; start: number },
  records: UsageRecord[],
  len: number,
  passed: number,
  pace: number,
  now: number,
): Omit<PaceView, "key" | "account"> {
  const used = r.w.used_percent;
  const resets = weekdayTime(r.w.resets_at);
  if (passed < 86400) {
    return { title: "Too early to tell", sub: `${Math.round(used)}% used so far. It resets ${resets}.`, line: [], now: passed / len, used, pace: used, hitAt: null, start: r.start, resetsAt: r.w.resets_at, forecastFrom: weekdayTime(r.start + 86400) };
  }
  // Hourly usage for this tool and account inside the window, as a running total.
  const hours = new Map<number, number>();
  let total = 0;
  for (const rec of records) {
    if (rec.tool !== r.w.tool || rec.account !== r.w.account || rec.hour < r.start || rec.hour > now) continue;
    const t = tokensOf(rec);
    hours.set(rec.hour, (hours.get(rec.hour) ?? 0) + t);
    total += t;
  }
  const line: { x: number; y: number }[] = [{ x: 0, y: 0 }];
  let run = 0;
  for (const [h, t] of [...hours.entries()].sort((a, b) => a[0] - b[0])) {
    run += t;
    line.push({ x: (h + 3600 - r.start) / len, y: total ? (run / total) * used : 0 });
  }
  line.push({ x: passed / len, y: used });
  const hitAt = pace > 100 ? r.start + (100 / used) * passed : null;
  // Running out in the last hours before the reset is "close", not a warning about a day.
  const hitEarly = hitAt !== null && r.w.resets_at - hitAt > 6 * 3600;
  let title: string;
  if (used >= 100) title = "You've used your weekly limit";
  else if (hitEarly) title = `You could hit your weekly limit on ${weekday(hitAt!)}`;
  else if (used >= 90) title = "You've almost used your weekly limit";
  else if (pace >= 90) title = "You're close to your weekly limit";
  else title = "You should stay under your weekly limit";
  return {
    title,
    sub: `${Math.round(used)}% used, on pace for ${Math.round(pace)}% by ${resets}`,
    line,
    now: passed / len,
    used,
    pace,
    hitAt: hitEarly ? hitAt : null,
    start: r.start,
    resetsAt: r.w.resets_at,
  };
}

// ---- unusual day card ----

export interface DayBar {
  day: number;
  tokens: number;
}

export interface UnusualDay {
  bars: DayBar[];
  /** Index of the unusual day in `bars`, or -1. */
  peak: number;
  ratio: number;
  /** Median tokens of an active day, today left out. */
  normal: number;
  /** null when there are fewer than 7 active days: no verdict. */
  title: string | null;
  sub: string;
}

/** Biggest session on a day: its tokens and project. */
function biggestSession(records: UsageRecord[], start: number): { tokens: number; project: string } {
  const by = new Map<string, { tokens: number; project: string }>();
  for (const r of records) {
    if (dayStart(r.hour) !== start) continue;
    const k = `${r.tool}|${r.session_id}`;
    const e = by.get(k) ?? { tokens: 0, project: r.project };
    e.tokens += tokensOf(r);
    by.set(k, e);
  }
  return [...by.values()].sort((a, b) => b.tokens - a.tokens)[0] ?? { tokens: 0, project: "" };
}

export function unusualDay(records: UsageRecord[], now = Date.now() / 1000): UnusualDay {
  const today = dayStart(now);
  const perDay = new Map<string, number>();
  for (const r of records) perDay.set(dayKey(r.hour), (perDay.get(dayKey(r.hour)) ?? 0) + tokensOf(r));
  const days: DayBar[] = [];
  for (let k = 29; k >= 0; k--) {
    const d = new Date(today * 1000);
    d.setDate(d.getDate() - k);
    const ts = Math.floor(d.getTime() / 1000);
    days.push({ day: ts, tokens: perDay.get(dayKey(ts)) ?? 0 });
  }
  const bars = days.slice(-14);
  const active = days.filter((d) => d.day !== today && d.tokens > 0).map((d) => d.tokens).sort((a, b) => a - b);
  const empty = { bars, peak: -1, ratio: 0, normal: 0 };
  if (active.length < 7) return { ...empty, title: null, sub: "Needs a week of use to tell what's normal." };
  const mid = active.length >> 1;
  const normal = active.length % 2 ? active[mid] : (active[mid - 1] + active[mid]) / 2;
  let peak = -1;
  bars.forEach((b, k) => { if (b.tokens >= 2 * normal && (peak < 0 || b.tokens > bars[peak].tokens)) peak = k; });
  if (peak < 0) return { ...empty, normal, title: "No unusual days in the last two weeks", sub: `A normal day is about ${fmtTokens(normal)} tokens.` };
  const b = bars[peak];
  const ratio = b.tokens / normal;
  const big = biggestSession(records, b.day);
  const sub = big.tokens > b.tokens / 2 && big.project
    ? `${fmtTokens(b.tokens)} tokens, ${fmtTokens(big.tokens)} of it in one ${big.project} session`
    : `${fmtTokens(b.tokens)} tokens`;
  return { bars, peak, ratio, normal, title: `${day(b.day)} was ${ratio.toFixed(1)}× your normal day`, sub };
}
