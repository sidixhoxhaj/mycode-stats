import { useMemo, useState } from "react";
import type { Session, UsageRecord } from "../types";
import { ALL, type Filters, applyFilters, breakdown, byDay, daily, featureUse, fmtAgo, fmtModel, fmtTokens, rangeStart, toolName, usageYears } from "../stats";
import { Calendar, ShareBar, toolColor, toolTextColor } from "../components/Charts";
import { Uses } from "../components/Uses";
import { Screen } from "../components/Screen";
import { ChevronLeftIcon, ChevronRightIcon } from "../components/Icons";
import { DevicePicker } from "../components/Filters";
import type { FilterOptions } from "../App";
import { Card, IconButton, PageNav, Select, Stat, ToolTile, usePages } from "../ui";

const NO_FOLDER = "(no folder)";
const projectOf = (r: UsageRecord) => r.project || NO_FOLDER;

/** Projects: all time, so a project's total is its whole history. */
export function Projects({ records, sessions, f, set, options }: {
  records: UsageRecord[];
  sessions: Session[];
  f: Filters;
  set: (p: Partial<Filters>) => void;
  options: FilterOptions;
}) {
  const [open, setOpen] = useState<string | null>(null);
  // All time; device, account and profile filters still apply. The open project is this screen's own selection.
  const pf: Filters = useMemo(() => ({ ...f, range: "all", tool: "all", project: ALL }), [f]);
  const view = useMemo(() => applyFilters(records, pf), [records, pf]);
  const rows = useMemo(() => breakdown(view, projectOf), [view]);
  const pages = usePages(rows, 18);
  const detail = open ? rows.find((r) => r.key === open) : undefined;

  if (open) {
    return (
      <Screen
        title={open}
        sub={detail ? `Last used ${fmtAgo(detail.last + 3600)} · all time` : "All time"}
        leading={<IconButton label="Back to Projects" onClick={() => setOpen(null)}><ChevronLeftIcon /></IconButton>}
      >
        <ProjectDetail name={open} records={records} sessions={sessions} view={view} f={pf} total={rows.reduce((a, r) => a + r.tokens, 0)} />
      </Screen>
    );
  }

  return (
    <Screen
      title="Projects"
      sub={`${rows.length} project${rows.length === 1 ? "" : "s"} · all time`}
      controls={
        <>
          <DevicePicker f={f} set={set} machines={options.machines} local={options.local} />
          <PageNav name="Project" pages={pages} />
        </>
      }
    >
      <section aria-label="Projects">
        <div className="tiles">
          {pages.items.map((r) => (
            <button key={r.key} type="button" className="tile" onClick={() => setOpen(r.key)}>
              <span className="tile-top">
                <span className="tile-name" title={r.key}>{r.key}</span>
                <span className="tile-arrow" aria-hidden="true"><ChevronRightIcon /></span>
              </span>
              <span className="tile-tokens"><b>{fmtTokens(r.tokens)}</b> tokens</span>
            </button>
          ))}
        </div>
        {!rows.length && <p className="ui-empty">No projects yet</p>}
      </section>
    </Screen>
  );
}

function ProjectDetail({ name, records, sessions, view, f, total }: {
  name: string;
  records: UsageRecord[];
  sessions: Session[];
  view: UsageRecord[];
  f: Filters;
  total: number;
}) {
  const mine = useMemo(() => view.filter((r) => projectOf(r) === name), [view, name]);
  const start = useMemo(() => rangeStart(f.range, records), [f.range, records]);
  const days = useMemo(() => daily(mine, start, "tokens"), [mine, start]);
  const row = useMemo(() => breakdown(mine, () => name)[0], [mine, name]);
  const devices = useMemo(() => breakdown(mine, (r) => r.machine), [mine]);
  const accounts = useMemo(() => breakdown(mine, (r) => `${r.profile} · ${r.account}`), [mine]);
  const uses = useMemo(() => featureUse(mine, sessions), [mine, sessions]);
  // Same as Activity's "Tokens per day": a year of days, for this project.
  const perDay = useMemo(() => byDay(mine, "tokens"), [mine]);
  const years = useMemo(() => usageYears(mine), [mine]);
  const [year, setYear] = useState(() => new Date().getFullYear());
  if (!row) return <p className="ui-empty">No usage for this project yet.</p>;

  const dayCount = days.length;
  const facts = [
    { label: "Sessions", value: row.sessions.toLocaleString() },
    { label: "Tokens per session", value: fmtTokens(row.tokens / Math.max(1, row.sessions)) },
    { label: "Active days", value: `${row.activeDays} of ${dayCount}` },
    { label: "Main model", value: fmtModel(row.model) },
  ];

  const share = total ? Math.round((row.tokens / total) * 100) : 0;
  // The account with the most tokens here: "Profile · email".
  const [mainProfile, ...rest] = (accounts[0]?.key ?? "").split(" · ");
  const mainAccount = accounts[0] ? { profile: mainProfile, email: rest.join(" · ") } : null;
  const tools = (["claude-code", "codex"] as const).filter((tool) => (tool === "claude-code" ? row.claude : row.codex) > 0);
  return (
    <>
      {tools.length === 1 ? (
        // One tool: one card, split 1/3 + 2/3. Left: label with the tool beside it, then the account. Right: the total.
        <div className="ui-stat ui-stat--hero detail-single">
          <div className="detail-single-who">
            <span className="detail-tool-name">
              Total tokens
              <span className="detail-tool-tag"><ToolTile tool={tools[0]} />{toolName(tools[0])}</span>
            </span>
            {mainAccount && (
              <span className="detail-who-account">
                <span>{mainAccount.profile}</span> · {mainAccount.email}{accounts.length > 1 ? ` +${accounts.length - 1}` : ""}
              </span>
            )}
          </div>
          {/* One line, centred: the total and its share bar, the share written in the bar. */}
          <div className="detail-total detail-total--inline">
            <b>{fmtTokens(row.tokens)}</b>
            <div><ShareBar share={share / 100} label={`${share}% of all projects`} /></div>
          </div>
        </div>
      ) : (
        // Both tools: the total, then one figure per tool. Each card: label and number on one line, the bar under it.
        <div className="grid-1-2">
          <div className="ui-stat ui-stat--hero detail-total detail-compact">
            <div className="detail-compact-head"><span>Total tokens</span><b>{fmtTokens(row.tokens)}</b></div>
            <ShareBar share={share / 100} label={`${share}% of all projects`} />
          </div>
          <div className="detail-tools">
            {tools.map((tool) => {
              const t = tool === "claude-code" ? row.claude : row.codex;
              const pct = row.tokens ? Math.round((t / row.tokens) * 100) : 0;
              return (
                <div key={tool} className="ui-stat ui-stat--hero detail-total detail-compact">
                  <div className="detail-compact-head">
                    <span className="detail-tool-name"><ToolTile tool={tool} />{toolName(tool)}</span>
                    <b>{fmtTokens(t)}</b>
                  </div>
                  <ShareBar share={pct / 100} label={`${pct}% of this project`} color={toolColor(tool)} textColor={toolTextColor(tool)} />
                </div>
              );
            })}
          </div>
        </div>
      )}

      <Card
        title="Tokens per day"
        sub="Point at a day to see its tokens"
        actions={
          <Select aria-label="Year" value={year} onChange={(e) => setYear(Number(e.target.value))}>
            {years.map((y) => <option key={y} value={y}>{y}</option>)}
          </Select>
        }
      >
        <Calendar values={perDay} year={year} metric="tokens" />
      </Card>

      <div className="facts">
        {facts.map((x) => <Stat key={x.label} label={x.label} value={x.value} />)}
      </div>

      <section aria-label="Devices, accounts and what this project uses" className="grid-3">
        <Card title="Devices" sub="Tokens per device">
          {devices.map((d) => <div key={d.key} className="kv"><span>{d.key}</span><span>{fmtTokens(d.tokens)}</span></div>)}
        </Card>
        <Card title="Accounts" sub="Tokens per profile and account">
          {accounts.map((d) => <div key={d.key} className="kv"><span>{d.key}</span><span>{fmtTokens(d.tokens)}</span></div>)}
        </Card>
        <Uses uses={uses} label="What this project uses" bare />
      </section>
    </>
  );
}
