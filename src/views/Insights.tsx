import { useMemo, useState } from "react";
import type { Dataset, Insight, UsageRecord } from "../types";
import { type DayPoint, fmtTokens, toolName } from "../stats";
import {
  GROUPS, type GroupId, type PaceView, type UnusualDay, caseText, fmtShare, groupOf, groupShares, textFor, unusualDay, weeklyPaces,
} from "../insights";
import { Screen } from "../components/Screen";
import { DailySquares, useTooltip } from "../components/Charts";
import { ChevronRightIcon } from "../components/Icons";
import { Button, Card, Dialog, Pager, Select, usePages } from "../ui";
import { dateText } from "../locale";

const PER_PAGE = 7;
const DAY = 86400;

export function Insights({ data, records }: { data: Dataset | null; records: UsageRecord[] }) {
  const insights = useMemo(() => data?.insights ?? [], [data?.insights]);
  // Insights are this device's; the cards use the same device's usage.
  const local = useMemo(() => records.filter((r) => r.machine === data?.machine), [records, data?.machine]);
  const recent = useMemo(() => {
    const since = Date.now() / 1000 - 30 * DAY;
    return local.filter((r) => r.hour >= since);
  }, [local]);
  const [group, setGroup] = useState<GroupId | null>(null);
  const [open, setOpen] = useState<Insight | null>(null);
  const shares = useMemo(() => groupShares(insights), [insights]);
  const total = insights.reduce((a, i) => a + i.share, 0);
  const shown = group ? insights.filter((i) => groupOf(i.kind) === group) : insights;
  const onlyCodex = recent.length > 0 && recent.every((r) => r.tool === "codex");
  const paces = useMemo(() => weeklyPaces(data?.limits ?? [], records), [data?.limits, records]);
  const unusual = useMemo(() => unusualDay(local), [local]);

  return (
    <Screen title="Insights" sub="Last 30 days · ways to use fewer tokens">
      {onlyCodex && <div className="banner">Codex logs have less detail, so only some insights work.</div>}
      {!recent.length ? (
        <Card title="Insights"><p className="ui-empty">No usage in the last 30 days.</p></Card>
      ) : insights.length === 0 ? (
        <Card plain title="Nothing to fix right now" sub="Your last 30 days look good."><span /></Card>
      ) : (
        <>
          <Card
            plain
            title={total < 1 ? "You could use a little less" : `You could use about ${Math.round(total)}% less`}
            sub="Estimated from your last 30 days. Pick a group to see only its insights."
          >
            <div className="ins-tiles" role="group" aria-label="Groups">
              {GROUPS.map((g) => {
                const on = group === g.id;
                const share = shares[g.id];
                return (
                  <button
                    key={g.id}
                    type="button"
                    className="ins-tile"
                    aria-pressed={on}
                    disabled={share <= 0}
                    onClick={() => setGroup(on ? null : g.id)}
                  >
                    <span>{g.label}</span>
                    <b>{fmtShare(share)}</b>
                  </button>
                );
              })}
            </div>
          </Card>
          <InsightList key={group ?? "all"} title={group ? GROUPS.find((g) => g.id === group)!.label : "All insights"} items={shown} onOpen={setOpen} />
        </>
      )}

      <div className="grid-3-2">
        <WeeklyCard paces={paces} />
        <UnusualCard u={unusual} />
      </div>

      {open && <InsightDialog insight={open} onClose={() => setOpen(null)} />}
    </Screen>
  );
}

function InsightList({ title, items, onOpen }: { title: string; items: Insight[]; onOpen: (i: Insight) => void }) {
  const pages = usePages(items, PER_PAGE);
  const max = Math.max(...items.map((i) => i.share), 0.0001);
  return (
    <Card title={title} actions={<Pager name="insights" pages={pages} />}>
      <ul className="ins-list" style={{ minHeight: `${Math.min(items.length, PER_PAGE) * 52}px` }}>
        {pages.items.map((i) => {
          const t = textFor(i);
          return (
            <li key={`${i.kind}|${i.tool}|${i.project}`}>
              <button type="button" className="ins-row" onClick={() => onOpen(i)} aria-label={`${t.title}, ${i.project}, up to ${fmtShare(i.share)} of usage`}>
                <span className="ins-row-title">
                  <b>{t.title}</b>
                  <span>{i.project} · {t.possible ? "Possible · " : ""}{t.detail}</span>
                </span>
                <span className="ins-row-fix">{t.fix}</span>
                <span className="ins-row-share">
                  <span className="ins-bar" aria-hidden="true"><i style={{ width: `${(i.share / max) * 100}%` }} /></span>
                  <span>{fmtShare(i.share)}</span>
                </span>
                <span className="ins-row-chev" aria-hidden="true"><ChevronRightIcon /></span>
              </button>
            </li>
          );
        })}
      </ul>
    </Card>
  );
}

function CopyStep({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      /* no clipboard: the text is still there to select */
    }
  };
  return (
    <button type="button" className="ins-copy" onClick={copy} aria-label={`Copy ${text}`}>
      <code>{text}</code>
      <span aria-live="polite">{copied ? "Copied" : "Copy"}</span>
    </button>
  );
}

function InsightDialog({ insight, onClose }: { insight: Insight; onClose: () => void }) {
  const t = textFor(insight);
  const cases = insight.cases.slice(0, 3);
  return (
    <Dialog
      open
      onClose={onClose}
      title={t.title}
      body={`${t.possible ? "Possible. " : ""}${t.why}`}
      actions={
        <>
          <span className="ins-save">Up to {fmtShare(insight.share)} less usage</span>
          <Button variant="primary" onClick={onClose}>Done</Button>
        </>
      }
    >
      {cases.length > 0 && (
        <div className="ins-cases">
          <h3>{t.list}</h3>
          <ul>
            {cases.map((c, k) => {
              const ct = caseText(insight.kind, c);
              return (
                <li key={k}>
                  <span className="ins-case-text">
                    <span>{ct.label}</span>
                    {ct.sub && <span>{ct.sub}</span>}
                  </span>
                  {c.tokens > 0 && <span className="ins-case-tokens">{fmtTokens(c.tokens)} tokens</span>}
                </li>
              );
            })}
          </ul>
        </div>
      )}
      <div className="ins-steps">
        <h3>What to do</h3>
        <ol>
          {t.steps.slice(0, 2).map((s, k) => (
            <li key={k}>
              <span>{s.text}</span>
              {s.copy && <CopyStep text={s.copy} />}
            </li>
          ))}
        </ol>
      </div>
    </Dialog>
  );
}

// ---- weekly limit ----

function WeeklyCard({ paces }: { paces: PaceView[] }) {
  const tip = useTooltip();
  const [hover, setHover] = useState<number | null>(null);
  // Starts on the account closest to its limit; the choice holds while that account has a week.
  const [chosen, setChosen] = useState<string | null>(null);
  const pace = paces.find((p) => p.key === chosen) ?? paces[0];
  if (!pace) {
    return (
      <Card title="Weekly limit" sub="5-hour sessions and weekly limits">
        <p className="ui-empty">No limit readings yet. Turn on tracking on the Overview page.</p>
      </Card>
    );
  }
  const W = 300, H = 120;
  const top = Math.max(100, pace.pace, pace.used) * 1.08;
  const x = (f: number) => f * W;
  const y = (p: number) => H - (p / top) * H;
  const solid = pace.line.map((p, k) => `${k ? "L" : "M"}${x(p.x).toFixed(1)},${y(p.y).toFixed(1)}`).join("");
  const over = pace.pace > 100;
  // Where the dotted line meets the limit, 0–1 along the week.
  const hit = over && pace.hitAt !== null ? pace.now + ((100 - pace.used) / (pace.pace - pace.used)) * (1 - pace.now) : null;
  const hitDay = pace.hitAt !== null ? dateText(new Date(pace.hitAt * 1000), { weekday: "short" }) : "";
  // Under the chart: the start and reset dates at the ends, a weekday at each local midnight between.
  const len = Math.max(1, pace.resetsAt - pace.start);
  const ticks: { at: number; text: string }[] = [];
  for (let d = new Date(pace.start * 1000); ; ) {
    d.setHours(24, 0, 0, 0);
    const at = (d.getTime() / 1000 - pace.start) / len;
    if (at >= 0.9) break;
    if (at > 0.1) ticks.push({ at, text: dateText(d, { weekday: "short" }) });
  }
  const dateAt = (ts: number) => dateText(new Date(ts * 1000), { month: "short", day: "numeric" });
  return (
    <Card
      title={pace.title}
      sub={pace.sub}
      actions={paces.length > 1 ? (
        <Select aria-label="Account" value={pace.key} onChange={(e) => { setChosen(e.target.value); setHover(null); }}>
          {[...new Set(paces.map((p) => p.tool))].map((tool) => (
            <optgroup key={tool} label={toolName(tool)}>
              {paces.filter((p) => p.tool === tool).map((p) => <option key={p.key} value={p.key}>{p.name}</option>)}
            </optgroup>
          ))}
        </Select>
      ) : undefined}
    >
      {pace.line.length > 0 && (
        <div className="ins-pace">
          <div className="ins-pace-y" aria-hidden="true">
            {[0, 50, 100].map((v) => <span key={v} style={{ top: `${(y(v) / H) * 100}%` }}>{v}%</span>)}
          </div>
          <div
            className="ins-pace-plot"
            onMouseMove={(e) => {
              const r = e.currentTarget.getBoundingClientRect();
              const f = Math.min(1, Math.max(0, (e.clientX - r.left) / r.width));
              setHover(f);
              const when = dateText(new Date((pace.start + f * len) * 1000), { weekday: "short", month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
              // The value under the pointer: the used line up to now, the pace line after.
              const at = f <= pace.now
                ? (pace.line.filter((p) => p.x <= f).pop()?.y ?? 0)
                : pace.used + ((pace.pace - pace.used) * (f - pace.now)) / Math.max(1e-6, 1 - pace.now);
              tip.show(e, f <= pace.now
                ? <><b>{when}</b><div>Used <span>{Math.round(at)}%</span></div></>
                : <><b>{when}</b><div>At this pace <span>{Math.round(at)}%</span></div><div>When it resets <span>{Math.round(pace.pace)}%</span></div></>);
            }}
            onMouseLeave={() => { setHover(null); tip.hide(); }}
          >
            <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" role="img" aria-label={`${Math.round(pace.used)}% used, on pace for ${Math.round(pace.pace)}%`}>
              <line x1={0} x2={W} y1={y(50)} y2={y(50)} className="grid" vectorEffect="non-scaling-stroke" />
              <line x1={0} x2={W} y1={y(0)} y2={y(0)} className="baseline" vectorEffect="non-scaling-stroke" />
              <line x1={0} x2={W} y1={y(100)} y2={y(100)} className="ins-limit" vectorEffect="non-scaling-stroke" />
              <path d={solid} className="ins-used" vectorEffect="non-scaling-stroke" />
              <line x1={x(pace.now)} y1={y(pace.used)} x2={W} y2={y(pace.pace)} className={`ins-proj${over ? " ins-proj--over" : ""}`} vectorEffect="non-scaling-stroke" />
            </svg>
            {/* Labels sit on top in HTML: the chart stretches, text must not. */}
            <span className="ins-limit-label" style={{ top: `${(y(100) / H) * 100}%` }}>Limit</span>
            {hit !== null && (
              <>
                <i className="ins-hit" style={{ left: `${hit * 100}%`, top: `${(y(100) / H) * 100}%` }} aria-hidden="true" />
                <span className="ins-hit-label" style={{ left: `${hit * 100}%`, top: `${(y(100) / H) * 100}%` }}>{hitDay}</span>
              </>
            )}
            {hover !== null && <i className="ins-guide" style={{ left: `${hover * 100}%` }} aria-hidden="true" />}
          </div>
          <div className="ins-pace-x" aria-hidden="true">
            <span style={{ left: 0, transform: "none" }}>{dateAt(pace.start)}</span>
            {ticks.map((t) => <span key={t.at} style={{ left: `${t.at * 100}%` }}>{t.text}</span>)}
            <span style={{ left: "100%", transform: "translateX(-100%)" }}>{dateAt(pace.resetsAt)}</span>
          </div>
        </div>
      )}
      {tip.node}
    </Card>
  );
}

// ---- unusual day ----

function UnusualCard({ u }: { u: UnusualDay }) {
  const label = (ts: number) => dateText(new Date(ts * 1000), { weekday: "short", month: "short", day: "numeric" });
  // Same chart as the Overview's Daily tokens: one column of cells per day, the unusual day labelled.
  const days: DayPoint[] = u.bars.map((b) => ({ day: b.day, label: String(b.day), claude: b.tokens, codex: 0 }));
  return (
    <Card title={u.title ?? "Unusual days"} sub={u.sub}>
      <DailySquares
        data={days}
        metric="tokens"
        showClaude
        showCodex={false}
        legend={false}
        color="var(--bar)"
        mark={u.peak >= 0 ? { index: u.peak, text: `${u.ratio.toFixed(1)}×` } : undefined}
        tipFor={(d) => (
          <>
            <b>{label(d.day)}</b>
            <div>Tokens <span>{fmtTokens(d.claude)}</span></div>
            {u.normal > 0 && <div>Normal day <span>{fmtTokens(u.normal)}</span></div>}
          </>
        )}
      />
    </Card>
  );
}
