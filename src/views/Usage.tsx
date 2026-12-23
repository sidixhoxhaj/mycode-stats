import { useMemo, useRef, useState } from "react";
import type { Dataset, Session, UsageRecord } from "../types";
import {
  ALL, type Filters, type SessionRow, accountTotals, applyFilters, byDay, featureUse, fmtModel, groupBy, limitGroups, mergeCopies, toolCalls, toolName, topSessions, usageYears,
  weekHourHabits,
} from "../stats";
import { TopSessions } from "../components/TopSessions";
import { Uses } from "../components/Uses";
import { Calendar, RankRows, WeekCalendar, WeekHourHeatmap } from "../components/Charts";
import { Screen } from "../components/Screen";
import { AccountRows, ACCOUNTS_PER_PAGE } from "../components/Accounts";
import { AccountPicker, DevicePicker } from "../components/Filters";
import { FeatureDialog, ModelDialog, SessionDialog } from "../components/Details";
import type { FilterOptions } from "../App";
import { Sessions } from "./Sessions";
import { Card, CardGroup, Pager, Select, usePages } from "../ui";

/** Activity: all time, so it shows habits rather than a single range. */
export function Usage({ data, records, sessions, f, set, options }: {
  data: Dataset | null;
  records: UsageRecord[];
  sessions: Session[];
  f: Filters;
  set: (p: Partial<Filters>) => void;
  options: FilterOptions;
}) {
  // Device, account and profile filters still apply; the range does not.
  const view = useMemo(() => applyFilters(records, { ...f, range: "all" }), [records, f]);
  const years = useMemo(() => usageYears(view), [view]);
  const [year, setYear] = useState(() => new Date().getFullYear());
  const habits = useMemo(() => weekHourHabits(view), [view]);
  const days = useMemo(() => byDay(view, "tokens"), [view]);
  const accounts = useMemo(() => accountTotals(view), [view]);
  const models = useMemo(() => groupBy(view, (r) => fmtModel(r.model)).sort((a, b) => b.tokens - a.tokens), [view]);
  const allSessions = useMemo(() => mergeCopies(topSessions(view, sessions, "tokens", Infinity)), [view, sessions]);
  const [showAll, setShowAll] = useState(false);
  const scrolled = useRef(0);
  const calls = useMemo(() => toolCalls(view, sessions).sort((a, b) => b.tokens - a.tokens), [view, sessions]);
  const uses = useMemo(() => featureUse(view, sessions), [view, sessions]);
  // Every finished week per tool and account. Usage in a week counts all devices: the limit is per account.
  const limits = useMemo(
    () => limitGroups(data?.limits ?? [], records, f, Infinity).filter((g) => g.pastWeeks.length || g.week),
    [data?.limits, records, f],
  );
  const [limitKey, setLimitKey] = useState("");
  /** The session, model, MCP server or skill whose details are open. */
  const [open, setOpen] = useState<
    { kind: "session"; row: SessionRow } | { kind: "model" | "mcp" | "skills"; name: string } | null
  >(null);
  const limit = limits.find((g) => `${g.tool}|${g.account}` === limitKey) ?? limits[0];
  const [limitYear, setLimitYear] = useState(() => new Date().getFullYear());
  const limitYears = useMemo(() => {
    const ys = new Set([new Date().getFullYear()]);
    for (const r of limit ? [limit.week, ...limit.pastWeeks] : []) if (r) ys.add(new Date(r.start * 1000).getFullYear());
    return [...ys].sort((a, b) => b - a);
  }, [limit]);

  const accP = usePages(accounts, ACCOUNTS_PER_PAGE);
  const modP = usePages(models, 5);
  const callP = usePages(calls, 5);
  const accTotal = accounts.reduce((a, g) => a + g.tokens, 0);
  // With one account picked (or only one in use) there's nothing to compare: the heatmap takes the whole row.
  const showAccounts = f.account === ALL && (accounts.length > 1 || (f.profile !== ALL && accounts.length > 0));
  const modTotal = models.reduce((a, g) => a + g.tokens, 0);
  const callTotal = calls.reduce((a, g) => a + g.tokens, 0);
  const multiMachine = (data?.machines.length ?? 0) > 1 && f.machine === ALL;

  if (showAll) {
    return <Sessions records={records} sessions={sessions} f={f} set={set} options={options} area="activity" from="Activity" onBack={() => setShowAll(false)} />;
  }

  return (
    <Screen
      area="activity"
      title="Activity"
      sub="All time · when and how you use your tools"
      controls={
        <>
          <DevicePicker f={f} set={set} machines={options.machines} local={options.local} />
          <AccountPicker f={f} set={set} profiles={options.profiles} accounts={options.accounts} />
        </>
      }
    >
      <CardGroup title="When you work">
      <div className={showAccounts ? "grid-2-1" : undefined}>
        <Card title="Time of day" sub="How often you work at each hour · point at one for its tokens">
          <WeekHourHeatmap habits={habits} />
        </Card>
        {showAccounts && <Card title="Accounts" sub="Tokens and share of the total" actions={<Pager name="accounts" pages={accP} />}>
          <AccountRows items={accP.items} total={accTotal} />
        </Card>}
      </div>

      <Card
        title="Tokens per day"
        sub="Point at a day to see its tokens"
        actions={
          <Select aria-label="Year" value={year} onChange={(e) => setYear(Number(e.target.value))}>
            {(years.includes(year) ? years : [year, ...years]).map((y) => <option key={y} value={y}>{y}</option>)}
          </Select>
        }
      >
        <Calendar values={days} year={year} metric="tokens" />
      </Card>

      <Card
        title="Weekly limit"
        sub="Point at a week to see how much of the limit you used"
        actions={
          <>
            {limits.length > 1 && (
              <Select aria-label="Account" value={limit ? `${limit.tool}|${limit.account}` : ""} onChange={(e) => setLimitKey(e.target.value)}>
                {limits.map((g) => <option key={`${g.tool}|${g.account}`} value={`${g.tool}|${g.account}`}>{toolName(g.tool)} · {g.account}</option>)}
              </Select>
            )}
            <Select aria-label="Year" value={limitYear} onChange={(e) => setLimitYear(Number(e.target.value))}>
              {limitYears.map((y) => <option key={y} value={y}>{y}</option>)}
            </Select>
          </>
        }
      >
        {limit ? (
          <WeekCalendar rows={limit.week ? [limit.week, ...limit.pastWeeks] : limit.pastWeeks} year={limitYear} metric="tokens" />
        ) : (
          <p className="ui-empty">No limit readings yet. Turn on tracking on the Overview page.</p>
        )}
      </Card>

      </CardGroup>

      <CardGroup title="Where your tokens go">
      <div className="grid-3">
        <Card title="Models" sub="Tokens per model" actions={<Pager name="models" pages={modP} />}>
          <RankRows items={modP.items.map((g) => ({ key: g.key, value: g.tokens }))} total={modTotal} metric="tokens" onPick={(name) => setOpen({ kind: "model", name })} />
        </Card>
        <TopSessions
          rows={allSessions}
          title="Top sessions"
          sub="Most tokens in one session"
          nameRow={(s) => s.project || "(no folder)"}
          scrolled={scrolled}
          onPick={(row) => setOpen({ kind: "session", row })}
          onAll={() => setShowAll(true)}
        />
        <Card title="Tool calls" sub="Times each tool was called" actions={<Pager name="tool calls" pages={callP} />}>
          <RankRows items={callP.items.map((g) => ({ key: g.key, value: g.tokens }))} total={callTotal} metric="count" />
        </Card>
      </div>

      </CardGroup>

      {Object.values(uses).some((x) => x.length > 0) && (
        <CardGroup title="What you use">
          <Uses uses={uses} label="What you use" branches={false} columns={3} projects onPick={(kind, name) => setOpen({ kind, name })} />
        </CardGroup>
      )}

      {open?.kind === "session" && <SessionDialog row={open.row} records={view} multiMachine={multiMachine} local={options.local} onClose={() => setOpen(null)} />}
      {open?.kind === "model" && <ModelDialog name={open.name} records={view} onClose={() => setOpen(null)} />}
      {(open?.kind === "mcp" || open?.kind === "skills") && (
        <FeatureDialog kind={open.kind} name={open.name} records={view} sessions={sessions} onClose={() => setOpen(null)} />
      )}
    </Screen>
  );
}
