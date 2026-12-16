import { useMemo, useState } from "react";
import type { UsageRecord } from "../types";
import { ALL, type Filters, applyFilters, breakdown, daily, fmtAgo, fmtTokens, rangeStart } from "../stats";
import { DailyBars } from "../components/Charts";
import { Screen } from "../components/Screen";
import { ChevronLeftIcon, ChevronRightIcon } from "../components/Icons";
import { IconButton, Legend, Swatch, usePages } from "../ui";

const NO_FOLDER = "(no folder)";
const projectOf = (r: UsageRecord) => r.project || NO_FOLDER;

/** Projects: all time, so a project's total is its whole history. */
export function Projects({ records, f }: {
  records: UsageRecord[];
  f: Filters;
}) {
  const [open, setOpen] = useState<string | null>(null);
  // All time; account and profile filters still apply. The open project is this screen's own selection.
  const pf: Filters = useMemo(() => ({ ...f, range: "all", tool: "all", project: ALL }), [f]);
  const view = useMemo(() => applyFilters(records, pf), [records, pf]);
  const rows = useMemo(() => breakdown(view, projectOf), [view]);
  const pages = usePages(rows, 18);
  const max = rows[0]?.tokens ?? 0;
  const detail = open ? rows.find((r) => r.key === open) : undefined;

  if (open) {
    return (
      <Screen
        title={open}
        sub={detail ? `Last used ${fmtAgo(detail.last + 3600)} · all time` : "All time"}
        leading={<IconButton label="Back to Projects" onClick={() => setOpen(null)}><ChevronLeftIcon /></IconButton>}
      >
        <ProjectDetail name={open} records={records} view={view} f={pf} total={rows.reduce((a, r) => a + r.tokens, 0)} />
      </Screen>
    );
  }

  return (
    <Screen
      title="Projects"
      sub={`${rows.length} project${rows.length === 1 ? "" : "s"} · all time`}
    >
      <section aria-label="Projects">
        <div className="tiles">
          {pages.items.map((r) => (
            <button key={r.key} type="button" className="tile" onClick={() => setOpen(r.key)}>
              <span className="tile-name">
                <span>{r.key}</span>
                <span className="tile-arrow" aria-hidden="true"><ChevronRightIcon /></span>
              </span>
              <span className="tile-value"><b>{fmtTokens(r.tokens)}</b><span>tokens</span></span>
              <span className="split" aria-hidden="true">
                <i style={{ width: `${max ? (r.claude / max) * 100 : 0}%`, background: "var(--series-claude)" }} />
                <i style={{ width: `${max ? (r.codex / max) * 100 : 0}%`, background: "var(--series-codex)" }} />
              </span>
            </button>
          ))}
        </div>
        {!rows.length && <p className="ui-empty">No projects yet</p>}
        {pages.pages > 1 && (
          <nav className="page-nav" aria-label="Project pages">
            <span role="status">{pages.items.length ? `${rows.indexOf(pages.items[0]) + 1}–${rows.indexOf(pages.items[pages.items.length - 1]) + 1} of ${rows.length}` : ""}</span>
            <IconButton label="Previous page" disabled={pages.atStart} onClick={pages.prev}><ChevronLeftIcon /></IconButton>
            <IconButton label="Next page" disabled={pages.atEnd} onClick={pages.next}><ChevronRightIcon /></IconButton>
          </nav>
        )}
      </section>
    </Screen>
  );
}

function ProjectDetail({ name, records, view, f, total }: {
  name: string;
  records: UsageRecord[];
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
  if (!row) return <p className="ui-empty">No usage for this project yet.</p>;

  const peak = Math.max(0, ...days.map((d) => d.claude + d.codex));
  const dayCount = days.length;
  const facts = [
    { label: "Sessions", value: row.sessions.toLocaleString() },
    { label: "Tokens per session", value: fmtTokens(row.tokens / Math.max(1, row.sessions)) },
    { label: "Active days", value: `${row.activeDays} of ${dayCount}` },
    { label: "Main model", value: row.model },
  ];

  return (
    <section className="ui-card detail" aria-label="Project details">
      <div className="detail-total">
        <div className="tile-value"><b>{fmtTokens(row.tokens)}</b><span>tokens · {total ? Math.round((row.tokens / total) * 100) : 0}% of all projects</span></div>
        <div className="split split--big" aria-hidden="true">
          <i style={{ width: `${(row.claude / row.tokens) * 100}%`, background: "var(--series-claude)" }} />
          <i style={{ width: `${(row.codex / row.tokens) * 100}%`, background: "var(--series-codex)" }} />
        </div>
        <div className="ui-legend">
          <span><Swatch color="var(--series-claude)" />Claude Code {fmtTokens(row.claude)}</span>
          <span><Swatch color="var(--series-codex)" />Codex {fmtTokens(row.codex)}</span>
        </div>
      </div>

      <div>
        <div className="detail-head"><h3>Tokens per day</h3><span>Busiest day {fmtTokens(peak)}</span></div>
        <DailyBars data={days} metric="tokens" showClaude={row.claude > 0} showCodex={row.codex > 0} />
        {row.claude > 0 && row.codex > 0 && (
          <Legend items={[{ label: "Claude Code", color: "var(--series-claude)" }, { label: "Codex", color: "var(--series-codex)" }]} />
        )}
      </div>

      <div className="facts">
        {facts.map((x) => (
          <div key={x.label}><span>{x.label}</span><b>{x.value}</b></div>
        ))}
      </div>

      <div className="grid-2">
        <div>
          <h3 className="detail-sub">Devices</h3>
          {devices.map((d) => <div key={d.key} className="kv"><span>{d.key}</span><span>{fmtTokens(d.tokens)}</span></div>)}
        </div>
        <div>
          <h3 className="detail-sub">Accounts</h3>
          {accounts.map((d) => <div key={d.key} className="kv"><span>{d.key}</span><span>{fmtTokens(d.tokens)}</span></div>)}
        </div>
      </div>
    </section>
  );
}
