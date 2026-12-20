import { useMemo, useState } from "react";
import type { Session, UsageRecord } from "../types";
import { ALL, type Filters, applyFilters, breakdown, daily, featureUse, fmtAgo, fmtModel, fmtTokens, rangeStart } from "../stats";
import { DailyBars } from "../components/Charts";
import { Uses } from "../components/Uses";
import { Screen } from "../components/Screen";
import { ChevronLeftIcon, ChevronRightIcon } from "../components/Icons";
import { DevicePicker } from "../components/Filters";
import type { FilterOptions } from "../App";
import { Card, IconButton, Legend, PageNav, Stat, Swatch, usePages } from "../ui";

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
  if (!row) return <p className="ui-empty">No usage for this project yet.</p>;

  const peak = Math.max(0, ...days.map((d) => d.claude + d.codex));
  const dayCount = days.length;
  const facts = [
    { label: "Sessions", value: row.sessions.toLocaleString() },
    { label: "Tokens per session", value: fmtTokens(row.tokens / Math.max(1, row.sessions)) },
    { label: "Active days", value: `${row.activeDays} of ${dayCount}` },
    { label: "Main model", value: fmtModel(row.model) },
  ];

  return (
    <>
      <Card label="Total" className="detail-total">
        <div className="tile-value"><b>{fmtTokens(row.tokens)}</b><span>tokens · {total ? Math.round((row.tokens / total) * 100) : 0}% of all projects</span></div>
        <div className="split split--big" aria-hidden="true">
          <i style={{ width: `${(row.claude / row.tokens) * 100}%`, background: "var(--series-claude)" }} />
          <i style={{ width: `${(row.codex / row.tokens) * 100}%`, background: "var(--series-codex)" }} />
        </div>
        <div className="ui-legend">
          {row.claude > 0 && <span><Swatch color="var(--series-claude)" />Claude Code {fmtTokens(row.claude)}</span>}
          {row.codex > 0 && <span><Swatch color="var(--series-codex)" />Codex {fmtTokens(row.codex)}</span>}
        </div>
      </Card>

      <Card plain title="Tokens per day" actions={<span>Busiest day {fmtTokens(peak)}</span>}>
        <DailyBars data={days} metric="tokens" showClaude={row.claude > 0} showCodex={row.codex > 0} />
        {row.claude > 0 && row.codex > 0 && (
          <Legend items={[{ label: "Claude Code", color: "var(--series-claude)" }, { label: "Codex", color: "var(--series-codex)" }]} />
        )}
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
