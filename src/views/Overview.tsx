import { useMemo } from "react";
import type { Dataset, LimitHook, UsageRecord } from "../types";
import { type Filters, daily, fmtAgo, fmtTokens, limitGroups, rangeStart, subagentShare, totals } from "../stats";
import type { FilterOptions } from "../App";
import { Screen } from "../components/Screen";
import { AccountPicker, DevicePicker, RangePicker } from "../components/Filters";
import { DailyBars, PlanLimits } from "../components/Charts";
import { Button, Card, Legend, Stat } from "../ui";

export function Overview({ data, records, view, f, set, options, mobile, hooks, hookError, onTrackClaude }: {
  data: Dataset | null;
  records: UsageRecord[];
  view: UsageRecord[];
  f: Filters;
  set: (p: Partial<Filters>) => void;
  options: FilterOptions;
  mobile: boolean;
  hooks: LimitHook[];
  hookError: string | null;
  onTrackClaude: () => void;
}) {
  const start = useMemo(() => rangeStart(f.range, records), [f.range, records]);
  const t = useMemo(() => totals(view), [view]);
  const days = useMemo(() => daily(view, start, "tokens"), [view, start]);
  const sub = useMemo(() => subagentShare(view, "tokens"), [view]);
  // Limits are per account: they ignore the range, machine, project and profile filters.
  const limits = useMemo(() => limitGroups(data?.limits ?? [], records, f, 20), [data?.limits, records, f]);
  const dayCount = days.length || 1;
  const showClaude = f.tool !== "codex";
  const showCodex = f.tool !== "claude-code" && options.hasCodex;
  const hasClaudeLimits = limits.some((g) => g.tool === "claude-code");
  const hookOn = hooks.some((h) => h.state === "on");
  const askTracking = !mobile && showClaude && !hasClaudeLimits && hooks.length > 0;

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
        <Stat hero label="Tokens" value={fmtTokens(t.tokens)} sub={`${fmtTokens(t.tokens / dayCount)} per day · ${fmtTokens(t.output)} written`} />
        <Stat label="Sessions" value={t.sessions.toLocaleString()} sub={`${t.requests.toLocaleString()} requests`} />
        <Stat label="Active days" value={t.activeDays} sub={`of ${dayCount}`} />
        <Stat label="Cache hit rate" value={`${Math.round(t.cacheHit * 100)}%`} sub="of input from cache" />
        <Stat label="Subagents" value={`${Math.round(sub * 100)}%`} sub="of all tokens" />
      </section>

      <Card
        title="Daily tokens"
        sub="Point at a day to see its tokens"
        actions={
          <Legend
            items={[
              ...(showClaude ? [{ label: "Claude Code", color: "var(--series-claude)" }] : []),
              ...(showCodex ? [{ label: "Codex", color: "var(--series-codex)" }] : []),
            ]}
          />
        }
      >
        <DailyBars data={days} metric="tokens" showClaude={showClaude} showCodex={showCodex} />
      </Card>

      {hookError && <p className="error">{hookError}</p>}
      {limits.length > 0 ? (
        <PlanLimits groups={limits} metric="tokens" extra={trackingNote} />
      ) : (
        !mobile && (
          <Card title="Plan limits" sub="5-hour sessions and weekly limits">
            {trackingNote}
            <p className="ui-empty">No limit readings yet.{options.hasCodex ? " Codex adds them as you use it." : ""}</p>
          </Card>
        )
      )}
    </Screen>
  );
}
