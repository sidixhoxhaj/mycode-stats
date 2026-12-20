import { Fragment, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import type { Metric, Tool } from "../types";
import { type DayPoint, type LimitGroup, type LimitRow, fmt, fmtAgo, fmtIn, fmtSpan, fmtWhen } from "../stats";
import { Card, MeterTile } from "../ui";
import { dateText } from "../locale";

// ---- shared hover tooltip ----

type Tip = { x: number; y: number; content: ReactNode } | null;

const GAP = 14;
const EDGE = 8;

/**
 * Next to the pointer, measured after render so it hugs the cursor whatever its size: below and to
 * the right, flipped above or to the left when it would leave the window.
 */
function TooltipBox({ x, y, wide, children }: { x: number; y: number; wide: boolean; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const { width, height } = el.getBoundingClientRect();
    const vw = window.innerWidth, vh = window.innerHeight;
    let left = x + GAP;
    if (left + width > vw - EDGE) left = x - GAP - width;
    let top = y + GAP;
    if (top + height > vh - EDGE) top = y - GAP - height;
    setPos({
      left: Math.max(EDGE, Math.min(left, vw - EDGE - width)),
      top: Math.max(EDGE, Math.min(top, vh - EDGE - height)),
    });
  }, [x, y, children]);
  return (
    <div
      ref={ref}
      className={wide ? "tooltip wide" : "tooltip"}
      style={pos ? { left: pos.left, top: pos.top } : { left: x + GAP, top: y + GAP, visibility: "hidden" }}
    >
      {children}
    </div>
  );
}

/** `wide` is for tooltips with lists in them (feature cards). */
export function useTooltip(wide = false) {
  const [tip, setTip] = useState<Tip>(null);
  const show = (e: React.MouseEvent, content: ReactNode) =>
    setTip({ x: e.clientX, y: e.clientY, content });
  const hide = () => setTip(null);
  const node = tip ? <TooltipBox x={tip.x} y={tip.y} wide={wide}>{tip.content}</TooltipBox> : null;
  return { show, hide, node };
}

function useWidth<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  const [w, setW] = useState(600);
  useEffect(() => {
    if (!ref.current) return;
    const ro = new ResizeObserver(([e]) => setW(Math.max(200, e.contentRect.width)));
    ro.observe(ref.current);
    return () => ro.disconnect();
  }, []);
  return [ref, w] as const;
}

function niceMax(v: number): number {
  if (v <= 0) return 1;
  const p = Math.pow(10, Math.floor(Math.log10(v)));
  for (const m of [1, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10]) if (m * p >= v) return m * p;
  return 10 * p;
}

export const toolColor = (t: Tool) => (t === "claude-code" ? "var(--series-claude)" : "var(--series-codex)");

export { Legend } from "../ui";

// ---- daily stacked bars ----

export function DailyBars({ data, metric, showClaude, showCodex }: {
  data: DayPoint[];
  metric: Metric;
  showClaude: boolean;
  showCodex: boolean;
}) {
  const [ref, width] = useWidth<HTMLDivElement>();
  const tip = useTooltip();
  const [hover, setHover] = useState<number | null>(null);
  const h = 220, top = 8, bottom = 24, left = 52, right = 8;
  const plotW = width - left - right;
  const plotH = h - top - bottom;
  const tot = (d: DayPoint) => (showClaude ? d.claude : 0) + (showCodex ? d.codex : 0);
  const max = niceMax(Math.max(0, ...data.map(tot)));
  const step = plotW / Math.max(1, data.length);
  const bw = Math.max(1, Math.min(28, step - (data.length > 120 ? 1 : 3)));
  const y = (v: number) => (v / max) * plotH;
  const ticks = [0, 0.25, 0.5, 0.75, 1].map((f) => f * max);
  const labelEvery = Math.ceil(data.length / Math.max(2, Math.floor(plotW / 64)));
  const r = Math.min(4, bw / 2);

  // Bar with rounded top only, anchored to the baseline.
  const bar = (x: number, yTop: number, w: number, hh: number, rounded: boolean) => {
    if (hh <= 0) return "";
    const rr = rounded ? Math.min(r, hh) : 0;
    return `M${x},${yTop + hh}V${yTop + rr}Q${x},${yTop} ${x + rr},${yTop}H${x + w - rr}Q${x + w},${yTop} ${x + w},${yTop + rr}V${yTop + hh}Z`;
  };

  return (
    <div ref={ref} className="chart" onMouseLeave={() => { tip.hide(); setHover(null); }}>
      <svg width={width} height={h} role="img" aria-label="Daily usage by tool">
        {ticks.map((t) => (
          <g key={t}>
            <line x1={left} x2={width - right} y1={top + plotH - y(t)} y2={top + plotH - y(t)} className="grid" />
            <text x={left - 8} y={top + plotH - y(t) + 4} className="axis" textAnchor="end">
              {fmt(t, metric)}
            </text>
          </g>
        ))}
        {data.map((d, i) => {
          const x = left + i * step + (step - bw) / 2;
          const c = showClaude ? y(d.claude) : 0;
          const o = showCodex ? y(d.codex) : 0;
          const gap = c > 0 && o > 0 ? 2 : 0; // surface gap between stacked fills
          const base = top + plotH;
          return (
            <g key={d.label}>
              <rect
                x={left + i * step}
                y={top}
                width={step}
                height={plotH}
                fill={hover === i ? "var(--hover)" : "transparent"}
                onMouseMove={(e) => {
                  setHover(i);
                  tip.show(e,
                    <>
                      <b>{dateText(new Date(d.day * 1000), { weekday: "short", month: "short", day: "numeric" })}</b>
                      {showClaude && <div><i style={{ background: "var(--series-claude)" }} />Claude Code <span>{fmt(d.claude, metric)}</span></div>}
                      {showCodex && <div><i style={{ background: "var(--series-codex)" }} />Codex <span>{fmt(d.codex, metric)}</span></div>}
                      <div className="tot">Total <span>{fmt(tot(d), metric)}</span></div>
                    </>);
                }}
              />
              <path d={bar(x, base - c, bw, c, o === 0)} fill="var(--series-claude)" pointerEvents="none" />
              <path d={bar(x, base - c - o - gap, bw, Math.max(0, o), true)} fill="var(--series-codex)" pointerEvents="none" />
              {i % labelEvery === 0 && (
                <text x={left + i * step + step / 2} y={h - 6} className="axis" textAnchor="middle">
                  {dateText(new Date(d.day * 1000), { month: "short", day: "numeric" })}
                </text>
              )}
            </g>
          );
        })}
        <line x1={left} x2={width - right} y1={top + plotH} y2={top + plotH} className="baseline" />
      </svg>
      {tip.node}
    </div>
  );
}

// ---- sequential color (one hue, light → dark) ----

// Steps live in CSS (--seq-0..6) so light and dark mode each run low → high contrast.
const SEQ = [0, 1, 2, 3, 4, 5, 6].map((i) => `var(--seq-${i})`);

export function seqColor(v: number, max: number): string {
  if (v <= 0 || max <= 0) return "var(--empty)";
  const t = Math.sqrt(v / max); // sqrt keeps light days visible
  return SEQ[Math.min(SEQ.length - 1, Math.floor(t * SEQ.length))];
}

export function SeqLegend({ max, metric }: { max: number; metric: Metric }) {
  return (
    <div className="seq-legend">
      <span>Less</span>
      <i style={{ background: "var(--empty)" }} />
      {SEQ.map((c) => <i key={c} style={{ background: c }} />)}
      <span>More · max {fmt(max, metric)}</span>
    </div>
  );
}

// ---- weekday × hour heatmap ----

const DAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
/** Every row of the year calendar is labelled, Monday first. */
const CAL_DAYS = ["MO", "TU", "WE", "TH", "FR", "SA", "SU"];

export function WeekHourHeatmap({ grid, metric }: { grid: number[][]; metric: Metric }) {
  const tip = useTooltip();
  const max = Math.max(0, ...grid.flat());
  return (
    <div className="heat" onMouseLeave={tip.hide}>
      <div className="heat-grid">
        <span />
        {Array.from({ length: 24 }, (_, h) => (
          <span key={h} className="axis hour">{h % 3 === 0 ? String(h).padStart(2, "0") : ""}</span>
        ))}
        {grid.map((row, d) => (
          <Row key={d}>
            <span className="axis day">{DAYS[d]}</span>
            {row.map((v, h) => (
              <i
                key={h}
                style={{ background: seqColor(v, max) }}
                onMouseMove={(e) =>
                  tip.show(e, <><b>{DAYS[d]} {String(h).padStart(2, "0")}:00–{String(h + 1).padStart(2, "0")}:00</b><div>Total <span>{fmt(v, metric)}</span></div></>)
                }
              />
            ))}
          </Row>
        ))}
      </div>
      <SeqLegend max={max} metric={metric} />
      {tip.node}
    </div>
  );
}

function Row({ children }: { children: ReactNode }) {
  return <>{children}</>;
}

// ---- calendar (GitHub style), one calendar year ----

export function Calendar({ values, year, metric }: { values: Map<string, number>; year: number; metric: Metric }) {
  const tip = useTooltip();
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const first = new Date(year, 0, 1);
  const start = new Date(first);
  start.setDate(start.getDate() - ((start.getDay() + 6) % 7)); // back to Monday
  const end = new Date(year, 11, 31);
  const cells: { date: Date; key: string; v: number; inYear: boolean }[] = [];
  for (const d = new Date(start); d <= end; d.setDate(d.getDate() + 1)) {
    const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
    cells.push({ date: new Date(d), key, v: values.get(key) ?? 0, inYear: d.getFullYear() === year });
  }
  const shown = cells.filter((c) => c.inYear);
  const max = Math.max(0, ...shown.map((c) => c.v));
  const total = shown.reduce((a, c) => a + c.v, 0);
  const weeks = Math.ceil(cells.length / 7);
  const months: { col: number; label: string }[] = [];
  for (let m = 0; m < 12; m++) {
    const d = new Date(year, m, 1);
    const col = Math.floor((d.getTime() - start.getTime()) / (7 * 86400000));
    months.push({ col, label: dateText(d, { month: "short" }) });
  }
  const cols = { gridTemplateColumns: `repeat(${weeks}, minmax(0, 1fr))` };
  return (
    <div className="calendar" onMouseLeave={tip.hide}>
      <div className="cal-body">
        <div className="cal-days axis" aria-hidden="true"><span />{CAL_DAYS.map((d) => <span key={d}>{d}</span>)}</div>
        <div className="cal-main">
          <div className="cal-months" style={cols}>
            {months.map((m) => (
              <span key={m.label} className="axis" style={{ gridColumn: m.col + 1 }}>{m.label}</span>
            ))}
          </div>
          <div className="cal-grid" style={cols}>
            {cells.map((c) => (
              <i
                key={c.key}
                className={c.inYear && c.date > today ? "upcoming" : undefined}
                style={!c.inYear ? { background: "transparent" } : c.date > today ? undefined : { background: seqColor(c.v, max) }}
                onMouseMove={c.inYear ? (e) =>
                  tip.show(e, <>
                    <b>{dateText(c.date, { weekday: "short", month: "short", day: "numeric", year: "numeric" })}</b>
                    {c.date > today ? <div>Upcoming</div> : <div>Total <span>{fmt(c.v, metric)}</span></div>}
                  </>)
                  : undefined}
              />
            ))}
          </div>
        </div>
      </div>
      <div className="cal-foot">
        <span>{fmt(total, metric)} in {year}</span>
        <SeqLegend max={max} metric={metric} />
      </div>
      {tip.node}
    </div>
  );
}

// ---- weekly limit, one calendar year: one square per week, laid out like the day calendar ----

/** Shade for a % of the weekly limit: linear, so the darkest squares are the weeks near the limit. */
const pctColor = (p: number) => (p <= 0 ? "var(--empty)" : SEQ[Math.min(SEQ.length - 1, Math.floor((p / 100) * SEQ.length))]);

export function WeekCalendar({ rows, year, metric }: { rows: LimitRow[]; year: number; metric: Metric }) {
  const tip = useTooltip();
  const now = Date.now();
  const first = new Date(year, 0, 1);
  const start = new Date(first);
  start.setDate(start.getDate() - ((start.getDay() + 6) % 7)); // back to Monday, as in Calendar
  const WEEK = 7 * 86400000;
  const count = Math.ceil((new Date(year, 11, 31).getTime() - start.getTime() + 86400000) / WEEK);
  // A limit window goes in the column where most of it ran (its middle). A week the provider
  // reset early holds both parts; its square shows the higher one.
  const slots: LimitRow[][] = Array.from({ length: count }, () => []);
  for (const r of rows) {
    const mid = ((r.start + r.w.resets_at) / 2) * 1000;
    const col = Math.floor((mid - start.getTime()) / WEEK);
    if (col >= 0 && col < count) slots[col].push(r);
  }
  for (const parts of slots) parts.sort((a, b) => a.start - b.start);
  const peakOf = (parts: LimitRow[]) => Math.max(0, ...parts.map((r) => r.w.used_percent));
  const read = slots.filter((p) => p.length);
  const avg = read.length ? Math.round(read.reduce((a, p) => a + peakOf(p), 0) / read.length) : 0;
  const near = read.filter((p) => peakOf(p) >= NEAR_LIMIT).length;
  const day = (d: Date) => dateText(d, { weekday: "short", month: "short", day: "numeric" });
  const months: { col: number; label: string }[] = [];
  for (let m = 0; m < 12; m++) {
    const d = new Date(year, m, 1);
    months.push({ col: Math.floor((d.getTime() - start.getTime()) / WEEK), label: dateText(d, { month: "short" }) });
  }
  const cols = { gridTemplateColumns: `repeat(${count}, minmax(0, 1fr))` };
  return (
    <div className="calendar" onMouseLeave={tip.hide}>
      <div className="cal-body">
        <div className="cal-days axis" aria-hidden="true" style={{ gridTemplateRows: "16px 1fr" }}><span /><span>WK</span></div>
        <div className="cal-main">
          <div className="cal-months" style={cols}>
            {months.map((m) => <span key={m.label} className="axis" style={{ gridColumn: m.col + 1 }}>{m.label}</span>)}
          </div>
          <div className="cal-grid week-grid" style={cols}>
            {slots.map((parts, i) => {
              const from = new Date(start.getTime() + i * WEEK);
              const to = new Date(from.getTime() + WEEK - 86400000);
              const upcoming = from.getTime() > now;
              const content = parts.length === 1 ? limitTip(parts[0], metric, "Week")
                : parts.length > 1 ? (
                  <>
                    <b>Week · usage reset</b>
                    {parts.map((r) => (
                      <Fragment key={r.w.resets_at}>
                        <div className="tot">{r.endedByReset ? "Before the reset" : "After the reset"} <span>{Math.round(r.w.used_percent)}%</span></div>
                        <div>Start <span>{fmtWhen(r.start)}</span></div>
                        <div>End <span>{fmtWhen(r.w.resets_at)}</span></div>
                        <div>{metric === "cost" ? "Cost" : "Tokens"} <span>{fmt(metric === "cost" ? r.cost : r.tokens, metric)}</span></div>
                      </Fragment>
                    ))}
                  </>
                ) : (
                  <>
                    <b>{upcoming ? "Upcoming week" : "Week"}</b>
                    <div>Start <span>{day(from)}</span></div>
                    <div>End <span>{day(to)}</span></div>
                    {!upcoming && <div className="tot">No limit reading</div>}
                  </>
                );
              return (
                <i
                  key={i}
                  className={upcoming && !parts.length ? "upcoming" : undefined}
                  style={upcoming && !parts.length ? undefined : { background: pctColor(peakOf(parts)) }}
                  aria-label={parts.length ? `${day(from)}: ${Math.round(peakOf(parts))}%` : undefined}
                  onMouseMove={(e) => tip.show(e, content)}
                />
              );
            })}
          </div>
        </div>
      </div>
      <div className="cal-foot">
        <span>
          {read.length
            ? `${read.length} week${read.length === 1 ? "" : "s"} in ${year} · average ${avg}% · ${near} near the limit`
            : `No limit readings in ${year}`}
        </span>
        <div className="seq-legend">
          <span>0%</span>
          <i style={{ background: "var(--empty)" }} />
          {SEQ.map((c) => <i key={c} style={{ background: c }} />)}
          <span>100% of the limit</span>
        </div>
      </div>
      {tip.node}
    </div>
  );
}

// ---- ranked rows (models, tool calls): name, value, bar ----

export interface RankItem {
  key: string;
  value: number;
  /** Shown instead of the formatted value. */
  text?: string;
  /** Replaces the whole tooltip. */
  tip?: ReactNode;
}

/** Share from 0 to 1 as "21%", "<1%" for a sliver. */
function pctLabel(share: number): string {
  if (share > 0 && share < 0.01) return "<1%";
  return `${Math.round(share * 100)}%`;
}

/** Below this share the label goes after the bar, where it has room. */
const LABEL_INSIDE = 0.12;

function RankBar({ share, color }: { share: number; color: string }) {
  const label = pctLabel(share);
  const inside = share >= LABEL_INSIDE;
  return (
    <div className="rank-track" aria-hidden="true">
      <i style={{ width: `${share * 100}%`, background: color }}>{inside && <span>{label}</span>}</i>
      {!inside && <span className="rank-pct">{label}</span>}
    </div>
  );
}

/** Ranked rows. A bar's length is the row's share of `total`, the same number the tooltip shows. */
export function RankRows({ items, total, metric, color = "var(--bar)", wideTip = false }: {
  items: RankItem[];
  total: number;
  metric: Metric | "count";
  color?: string;
  wideTip?: boolean;
}) {
  const tip = useTooltip(wideTip);
  if (!items.length) return <p className="ui-empty">Nothing in this range</p>;
  const show = (v: number) => (metric === "count" ? v.toLocaleString() : fmt(v, metric));
  return (
    <ul className="rank" onMouseLeave={tip.hide}>
      {items.map((it) => (
        <li
          key={it.key}
          onMouseMove={(e) => tip.show(e, it.tip ?? <><b>{it.key}</b><div>Total <span>{it.text ?? show(it.value)}</span></div><div>Share <span>{total ? Math.round((it.value / total) * 100) : 0}%</span></div></>)}
        >
          <div className="rank-top"><span>{it.key}</span><span>{it.text ?? show(it.value)}</span></div>
          <RankBar share={total ? it.value / total : 0} color={color} />
        </li>
      ))}
      {tip.node}
    </ul>
  );
}

// ---- plan limits ----

function limitTip(r: LimitRow, metric: Metric, title: string) {
  return (
    <>
      <b>{title}</b>
      <div>Start <span>{fmtWhen(r.start)}</span></div>
      <div>End <span>{fmtWhen(r.w.resets_at)}</span></div>
      <div className="tot">Peak use <span>{Math.round(r.w.used_percent)}%</span></div>
      <div>{metric === "cost" ? "Cost" : "Tokens"} in window <span>{fmt(metric === "cost" ? r.cost : r.tokens, metric)}</span></div>
      {r.startedByReset && <div>Started at a usage reset</div>}
      {r.endedByReset && <div>Ended early: usage was reset</div>}
    </>
  );
}

function LimitMeter({ label, row, metric, tip, color }: {
  label: string;
  color: string;
  row: LimitRow | null;
  metric: Metric;
  tip: ReturnType<typeof useTooltip>;
}) {
  const pct = row ? row.w.used_percent : null;
  return (
    <MeterTile
      label={label}
      pct={pct}
      color={color}
      warn={(pct ?? 0) >= 90}
      sub={row ? `Resets ${fmtWhen(row.w.resets_at)} · ${fmtIn(row.w.resets_at)}` : "No reading since the last reset"}
      onMouseMove={row ? (e) => tip.show(e, limitTip(row, metric, label)) : undefined}
      onMouseLeave={tip.hide}
    />
  );
}

const NEAR_LIMIT = 80;

/** Peak use of each past week, oldest first, with the 80% "near the limit" line. */
export function WeekBars({ rows, metric, color }: { rows: LimitRow[]; metric: Metric; color: string }) {
  const tip = useTooltip();
  const [hover, setHover] = useState<number | null>(null);
  const weeks = [...rows].reverse();
  if (!weeks.length) return <p className="ui-empty">No finished weeks yet</p>;
  const avg = Math.round(weeks.reduce((a, r) => a + r.w.used_percent, 0) / weeks.length);
  const near = weeks.filter((r) => r.w.used_percent >= NEAR_LIMIT).length;
  const span = (r: LimitRow) => fmtSpan(r.start, r.w.resets_at, "week");
  return (
    <div className="weeks">
      <div className="weeks-head">
        <h3>Past weeks</h3>
        <span role="status">
          {hover !== null
            ? `${span(weeks[hover])} · ${Math.round(weeks[hover].w.used_percent)}%${weeks[hover].w.used_percent >= NEAR_LIMIT ? " · near limit" : ""}`
            : `${weeks.length} week${weeks.length === 1 ? "" : "s"} · average ${avg}% · ${near} near the limit`}
        </span>
      </div>
      <div className="weeks-chart">
        <div className="weeks-y" aria-hidden="true"><span>100%</span><span>50%</span><span>0</span></div>
        <div className="weeks-plot" onMouseLeave={() => { setHover(null); tip.hide(); }}>
          <div className="weeks-line" style={{ bottom: `${NEAR_LIMIT}%` }} aria-hidden="true"><span>Near limit {NEAR_LIMIT}%</span></div>
          {weeks.map((r, i) => (
            <div
              key={r.w.resets_at}
              className="weeks-col"
              style={{ opacity: hover === null || hover === i ? 1 : 0.4 }}
              aria-label={`${span(r)}: ${Math.round(r.w.used_percent)}%`}
              onMouseMove={(e) => { setHover(i); tip.show(e, limitTip(r, metric, "Week")); }}
            >
              <i style={{ height: `${Math.min(100, r.w.used_percent)}%`, background: color }} />
            </div>
          ))}
        </div>
      </div>
      <div className="weeks-x" aria-hidden="true">
        <span>{dateText(new Date(weeks[0].start * 1000), { month: "short", day: "numeric" })}</span>
        <span>Last week</span>
      </div>
      {tip.node}
    </div>
  );
}

/** One card per tool and account: the running 5-hour and weekly windows, then past weeks. */
export function PlanLimits({ groups, metric, extra }: { groups: LimitGroup[]; metric: Metric; extra?: ReactNode }) {
  const tip = useTooltip();
  return (
    <>
      {groups.map((g, i) => {
        const seen = Math.max(g.session?.w.seen_at ?? 0, g.week?.w.seen_at ?? 0);
        return (
          <Card
            plain
            key={`${g.tool}|${g.account}`}
            title="Plan limits"
            sub={`${g.tool === "claude-code" ? "Claude Code" : "Codex"} · ${g.account}`}
            actions={seen ? `Read ${fmtAgo(seen)}` : undefined}
          >
            {i === 0 && extra}
            <div className="limit-meters">
              <LimitMeter label="5-hour session" row={g.session} metric={metric} tip={tip} color={toolColor(g.tool)} />
              <LimitMeter label="This week" row={g.week} metric={metric} tip={tip} color={toolColor(g.tool)} />
            </div>
            <WeekBars rows={g.pastWeeks} metric={metric} color={toolColor(g.tool)} />
          </Card>
        );
      })}
      {tip.node}
    </>
  );
}
