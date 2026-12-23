import { useMemo } from "react";
import type { Dataset, LimitHook, UsageRecord } from "../types";
import { type Filters, daily, dayStart, fmtAgo, fmtTokens, limitGroups, rangeStart, subagentShare, totals } from "../stats";
import type { FilterOptions } from "../App";
import { Screen } from "../components/Screen";
import { AccountPicker, DevicePicker, RangePicker } from "../components/Filters";
import { DailySquares, PlanLimits } from "../components/Charts";
import { Button, Card, Stat } from "../ui";
import { dateText } from "../locale";

export function Overview({ data, records, view, f, set, options, hooks, hookError, onTrackClaude }: {
  data: Dataset | null;
  records: UsageRecord[];
  view: UsageRecord[];
  f: Filters;
  set: (p: Partial<Filters>) => void;
  options: FilterOptions;
  hooks: LimitHook[];
  hookError: string | null;
  onTrackClaude: () => void;
}) {
  const start = useMemo(() => rangeStart(f.range, records), [f.range, records]);
  const t = useMemo(() => totals(view), [view]);
  // Every range includes today, so the filtered records cover it.
  const today = useMemo(() => {
    const from = dayStart(Date.now() / 1000);
    return totals(view.filter((r) => r.hour >= from));
  }, [view]);
  const days = useMemo(() => daily(view, start, "tokens"), [view, start]);
  const sub = useMemo(() => subagentShare(view, "tokens"), [view]);
  // Only accounts used on the device picked (and in the profile or account picked). The usage inside each
  // limit still counts every device: the limit is per account.
  const limits = useMemo(() => limitGroups(data?.limits ?? [], records, f, Infinity), [data?.limits, records, f]);
  const dayCount = days.length || 1;
  const busiest = days.reduce<(typeof days)[number] | null>((a, d) => (d.claude + d.codex > (a ? a.claude + a.codex : 0) ? d : a), null);
  const showClaude = f.tool !== "codex";
  const showCodex = f.tool !== "claude-code" && options.hasCodex;
  const hasClaudeLimits = limits.some((g) => g.tool === "claude-code");
  const hookOn = hooks.some((h) => h.state === "on");
  const askTracking = showClaude && !hasClaudeLimits && hooks.length > 0;

  const trackingNote = askTracking && (
    <div className="banner limit-note">
      {hookOn ? (
        "Tracking Claude Code limits. They show up after your next message in Claude Code (Pro and Max plans)."
      ) : (
        <>
          <span>Claude Code doesn't save its plan limits. Turn on tracking to record them from now on.</span>
          <Button variant="primary" onClick={onTrackClaude}>Turn On</Button>
        </>
      )}
    </div>
  );

  return (
    <Screen
      title="Overview"
      sub={data ? `Updated ${fmtAgo(data.generated_at)}` : undefined}
      controls={
        <>
          <DevicePicker f={f} set={set} machines={options.machines} local={options.local} />
          <AccountPicker f={f} set={set} profiles={options.profiles} accounts={options.accounts} />
          <RangePicker f={f} set={set} />
        </>
      }
    >
      <section className="stats" aria-label="Totals">
        <Stat hero label="Today's tokens" value={fmtTokens(today.tokens)} sub={`${fmtTokens(today.output)} written · ${today.requests.toLocaleString()} requests`} />
        <Stat hero label="Total tokens" value={fmtTokens(t.tokens)} sub={`${fmtTokens(t.tokens / dayCount)} per day`} />
        <Stat label="Sessions" value={t.sessions.toLocaleString()} sub={`${t.requests.toLocaleString()} requests`} />
        <Stat label="Active days" value={t.activeDays} sub={`of ${dayCount}`} />
        <Stat label="Subagents" value={`${Math.round(sub * 100)}%`} sub="of all tokens" />
      </section>

      {hookError && <p className="error">{hookError}</p>}
      {limits.length > 0 ? (
        <PlanLimits groups={limits} metric="tokens" from={start} extra={trackingNote} />
      ) : (
        <Card title="Plan limits" sub="5-hour sessions and weekly limits">
          {trackingNote}
          <p className="ui-empty">No limit readings yet.{options.hasCodex ? " Codex adds them as you use it." : ""}</p>
        </Card>
      )}

      <Card
        title="Daily tokens"
        sub={busiest ? `Busiest: ${dateText(new Date(busiest.day * 1000), { weekday: "short", month: "short", day: "numeric" })}, ${fmtTokens(busiest.claude + busiest.codex)}` : "No usage in this range"}
      >
        <DailySquares height={172} data={days} metric="tokens" showClaude={showClaude} showCodex={showCodex} />
      </Card>
    </Screen>
  );
}
