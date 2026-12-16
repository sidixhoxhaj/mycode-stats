import { useMemo, useState } from "react";
import type { Dataset, Session, UsageRecord } from "../types";
import {
  ALL, type Filters, accountTotals, applyFilters, byDay, fmtDate, fmtDuration, fmtTokens, groupBy, toolCalls, topSessions, usageYears, weekHourGrid,
} from "../stats";
import { Calendar, RankRows, WeekHourHeatmap, toolColor } from "../components/Charts";
import { Screen } from "../components/Screen";
import { DevicePicker } from "../components/Filters";
import type { FilterOptions } from "../App";
import { Card, ListRow, Pager, Select, Swatch, ToolTile, usePages } from "../ui";

/** Activity: all time, so it shows habits rather than a single range. */
export function Usage({ data, records, sessions, f, set, options, mobile }: {
  data: Dataset | null;
  records: UsageRecord[];
  sessions: Session[];
  f: Filters;
  set: (p: Partial<Filters>) => void;
  options: FilterOptions;
  mobile: boolean;
}) {
  // Device, account and profile filters still apply; the range does not.
  const view = useMemo(() => applyFilters(records, { ...f, range: "all", tool: "all" }), [records, f]);
  const years = useMemo(() => usageYears(view), [view]);
  const [year, setYear] = useState(() => new Date().getFullYear());
  const grid = useMemo(() => weekHourGrid(view, "tokens"), [view]);
  const days = useMemo(() => byDay(view, "tokens"), [view]);
  const accounts = useMemo(() => accountTotals(view), [view]);
  const models = useMemo(() => groupBy(view, (r) => r.model).sort((a, b) => b.tokens - a.tokens), [view]);
  const top = useMemo(() => topSessions(view, sessions, "tokens", 25), [view, sessions]);
  const calls = useMemo(() => toolCalls(view, sessions).sort((a, b) => b.tokens - a.tokens), [view, sessions]);

  const accP = usePages(accounts, 3);
  const modP = usePages(models, 5);
  const sesP = usePages(top, 5);
  const callP = usePages(calls, 5);
  const modTotal = models.reduce((a, g) => a + g.tokens, 0);
  const callTotal = calls.reduce((a, g) => a + g.tokens, 0);
  const multiMachine = (data?.machines.length ?? 0) > 1 && f.machine === ALL;

  return (
    <Screen
      title="Activity"
      sub="All time · when and how you use your tools"
      controls={<DevicePicker f={f} set={set} machines={options.machines} local={options.local} />}
    >
      <div className="grid-2-1">
        <Card title="Time of day" sub="Local time · point at an hour for its tokens">
          <WeekHourHeatmap grid={grid} metric="tokens" />
        </Card>
        <Card title="Accounts" actions={<Pager name="accounts" pages={accP} />}>
          <div className="ui-rows">
            {accP.items.map((a) => (
              <ListRow
                key={`${a.tool}|${a.account}`}
                leading={<ToolTile tool={a.tool} />}
                title={a.profile}
                sub={a.account}
                trailing={fmtTokens(a.tokens)}
                label={`${a.tool === "claude-code" ? "Claude Code" : "Codex"}, ${a.profile}, ${a.account}, ${fmtTokens(a.tokens)} tokens`}
              />
            ))}
            {!accounts.length && <p className="ui-empty">No accounts yet</p>}
          </div>
        </Card>
      </div>

      <Card
        title={mobile ? "This year" : `${year}`}
        sub="Tokens per day"
        actions={
          years.length > 1 && (
            <Select aria-label="Year" value={year} onChange={(e) => setYear(Number(e.target.value))}>
              {years.map((y) => <option key={y} value={y}>{y}</option>)}
            </Select>
          )
        }
      >
        <Calendar values={days} year={year} metric="tokens" />
      </Card>

      <div className="grid-3">
        <Card title="Models" actions={<Pager name="models" pages={modP} />}>
          <RankRows items={modP.items.map((g) => ({ key: g.key, value: g.tokens }))} max={models[0]?.tokens ?? 0} total={modTotal} metric="tokens" />
        </Card>
        <Card title="Top sessions" actions={<Pager name="top sessions" pages={sesP} />}>
          <ul className="sessions-list">
            {sesP.items.map((s) => (
              <li key={s.key} title={s.session?.project_path}>
                <Swatch color={toolColor(s.tool)} />
                <span className="ui-row-text">
                  <span>{s.project}</span>
                  <span>{fmtDate(s.start)} · {fmtDuration(s.end - s.start)}{multiMachine ? ` · ${s.machine}` : ""}</span>
                </span>
                <b>{fmtTokens(s.tokens)}</b>
              </li>
            ))}
            {!top.length && <p className="ui-empty">No sessions yet</p>}
          </ul>
        </Card>
        <Card title="Tool calls" actions={<Pager name="tool calls" pages={callP} />}>
          <RankRows items={callP.items.map((g) => ({ key: g.key, value: g.tokens }))} max={calls[0]?.tokens ?? 0} total={callTotal} metric="count" />
        </Card>
      </div>
    </Screen>
  );
}
