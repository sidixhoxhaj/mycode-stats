import { Fragment, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import type { Metric, Tool } from "../types";
import { type DayPoint, type HourHabit, type LimitGroup, type LimitRow, fmt, fmtTokens, fmtAgo, fmtIn, fmtWhen } from "../stats";
import { Card, MeterTile, pressable } from "../ui";
import { dateText, hourText, weekdayNames } from "../locale";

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
/** Text that reads on toolColor(t). */
export const toolTextColor = (t: Tool) => (t === "claude-code" ? "var(--series-claude-text)" : "var(--series-codex-text)");

export { Legend } from "../ui";

// ---- daily stacked bars ----

/**
 * Tokens per day as columns of squares, in the style of the Activity calendar: a column's height is the
 * day's tokens, its colour the same light-to-dark scale. Hover shows the day's split by tool.
 */
export function DailySquares({ data, metric, showClaude, showCodex, mark, tipFor, legend = true, color: fixed, height = 220 }: {
  data: DayPoint[];
  metric: Metric;
  showClaude: boolean;
  showCodex: boolean;
  /** A day to call out: its column stays bright while the others dim, a short label above it (Insights: the unusual day). */
  mark?: { index: number; text: string };
  /** Tooltip body for a day, in place of the split by tool. */
  tipFor?: (d: DayPoint) => ReactNode;
  legend?: boolean;
  /** One colour for every column, in place of the light-to-dark scale. */
  color?: string;
  /** Chart height in pixels, axis and dates included. */
  height?: number;
}) {
  const [ref, width] = useWidth<HTMLDivElement>();
  const tip = useTooltip();
  const [hover, setHover] = useState<number | null>(null);
  const h = height, top = mark ? 26 : 8, bottom = 24, left = 52, right = 8, gap = 2;
  const plotW = width - left - right;
  const plotH = h - top - bottom;
  const base = top + plotH;
  const tot = (d: DayPoint) => (showClaude ? d.claude : 0) + (showCodex ? d.codex : 0);
  const max = niceMax(Math.max(0, ...data.map(tot)));
  const step = plotW / Math.max(1, data.length);
  // Cells fill the day's column (only the calendar's 2px between days); 7 rows over the chart's height.
  const ROWS = 7;
  const cell = Math.max(1, step - gap);
  const rows = ROWS;
  const rowH = (plotH + gap) / rows;
  const size = rowH - gap;
  const gridH = rows * rowH - gap; // the cells' full height; the axis follows it
  const ticks = [0, 0.5, 1].map((f) => f * max);
  const labelEvery = Math.ceil(data.length / Math.max(2, Math.floor(plotW / 64)));

  return (
    <div ref={ref} className="chart" onMouseLeave={() => { tip.hide(); setHover(null); }}>
      <svg width={width} height={h} role="img" aria-label="Daily usage">
        {ticks.map((t) => (
          <text key={t} x={left - 8} y={base - (t / max) * gridH + 4} className="axis" textAnchor="end">{fmt(t, metric)}</text>
        ))}
        {data.map((d, i) => {
          const v = tot(d);
          const n = v > 0 ? Math.max(1, Math.round((v / max) * rows)) : 0;
          const x = left + i * step + gap / 2;
          const color = fixed ?? seqColor(v, max);
          return (
            <g key={d.label}>
              {Array.from({ length: rows }, (_, r) => (
                <rect
                  key={r}
                  x={x}
                  y={base - (r + 1) * rowH + gap}
                  width={cell}
                  height={size}
                  rx={2}
                  fill={r < n ? color : "var(--empty)"}
                  opacity={r < n ? ((hover ?? mark?.index ?? i) === i ? 1 : 0.55) : 0.5}
                  pointerEvents="none"
                />
              ))}
              <rect
                x={left + i * step}
                y={top}
                width={step}
                height={plotH}
                fill="transparent"
                onMouseMove={(e) => {
                  setHover(i);
                  tip.show(e, tipFor ? tipFor(d) :
                    <>
                      <b>{dateText(new Date(d.day * 1000), { weekday: "short", month: "short", day: "numeric" })}</b>
                      {showClaude && <div><i style={{ background: "var(--series-claude)" }} />Claude Code <span>{fmt(d.claude, metric)}</span></div>}
                      {showCodex && <div><i style={{ background: "var(--series-codex)" }} />Codex <span>{fmt(d.codex, metric)}</span></div>}
                      <div className="tot">Total <span>{fmt(v, metric)}</span></div>
                    </>);
                }}
              />
              {mark?.index === i && (
                <text x={left + i * step + step / 2} y={base - gridH - 12} className="chart-mark" textAnchor="middle">{mark.text}</text>
              )}
              {i % labelEvery === 0 && (
                <text x={left + i * step + step / 2} y={h - 6} className="axis" textAnchor="middle">
                  {dateText(new Date(d.day * 1000), { month: "short", day: "numeric" })}
                </text>
              )}
            </g>
          );
        })}
      </svg>
      {legend && <SeqLegend max={max} metric={metric} />}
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

export function SeqLegend({ max, metric, maxText }: { max: number; metric: Metric; maxText?: string }) {
  return (
    <div className="seq-legend">
      <span>Less</span>
      <i style={{ background: "var(--empty)" }} />
      {SEQ.map((c) => <i key={c} style={{ background: c }} />)}
      <span>More · max {maxText ?? fmt(max, metric)}</span>
    </div>
  );
}

// ---- weekday × hour heatmap ----

// Weekday names follow the OS language. Worked out when drawn: the OS formats load after this module.
/** Every row of the year calendar is labelled: two letters, "MO", "TU"… */
const calDays = () => weekdayNames().map((d) => d.slice(0, 2).toUpperCase());

/** How regularly you use each hour of the week (colour), with its typical and all-time tokens (tooltip). */
export function WeekHourHeatmap({ habits }: { habits: { grid: HourHabit[][]; weeks: number } }) {
  const tip = useTooltip();
  const { grid, weeks } = habits;
  const DAYS = weekdayNames();
  const max = Math.max(0, ...grid.flat().map((c) => c.share));
  const pct = (x: number) => (x > 0 && x < 0.01 ? "<1%" : `${Math.round(x * 100)}%`);
  return (
    <div className="heat" onMouseLeave={tip.hide}>
      <div className="heat-grid">
        <span />
        {Array.from({ length: 24 }, (_, h) => (
          <span key={h} className="axis hour">{h % 3 === 0 ? hourText(h) : ""}</span>
        ))}
        {grid.map((row, d) => (
          <Row key={d}>
            <span className="axis day">{DAYS[d]}</span>
            {row.map((c, h) => (
              <i
                key={h}
                style={{ background: seqColor(c.share, max) }}
                onMouseMove={(e) =>
                  tip.show(e, (
                    <>
                      <b>{DAYS[d]} {hourText(h, true)}–{hourText((h + 1) % 24, true)}</b>
                      <div>Active <span>{pct(c.share)} of weeks</span></div>
                      {c.active > 0 && <div>Usually <span>{fmtTokens(c.typical)}</span></div>}
                      <div>All time <span>{fmtTokens(c.total)}</span></div>
                    </>
                  ))
                }
              />
            ))}
          </Row>
        ))}
      </div>
      <SeqLegend max={max} metric="tokens" maxText={`${pct(max)} of ${weeks} week${weeks === 1 ? "" : "s"}`} />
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
        <div className="cal-days axis" aria-hidden="true"><span />{calDays().map((d, i) => <span key={i}>{d}</span>)}</div>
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
/** Up to this many weeks (about 90 days) a column is wide enough to show its percentage. */
const LABELED_WEEKS = 14;
const pctStep = (p: number) => Math.min(SEQ.length - 1, Math.floor((p / 100) * SEQ.length));
const pctColor = (p: number) => (p <= 0 ? "var(--empty)" : SEQ[pctStep(p)]);
/** Text that reads on pctColor(p). */
const pctText = (p: number) => (p <= 0 ? "var(--text-secondary)" : `var(--seq-text-${pctStep(p)})`);

/**
 * Weekly limit, one square per week coloured by its peak use. Either a calendar `year` (Activity) or
 * the weeks from `from` (unix seconds) to today, for a page's time range (Overview).
 */
export function WeekCalendar({ rows, year, from, metric }: { rows: LimitRow[]; year?: number; from?: number; metric: Metric }) {
  const tip = useTooltip();
  const now = Date.now();
  const first = year !== undefined ? new Date(year, 0, 1) : new Date((from ?? now / 1000) * 1000);
  const last = year !== undefined ? new Date(year, 11, 31) : new Date(now);
  const WEEK = 7 * 86400000;
  // Columns follow the account's own weekly period: back from its latest reset in steps of 7 days,
  // so each square is one real limit week. With no reading yet, plain Monday-to-Monday weeks.
  const anchor = rows.length ? Math.max(...rows.map((r) => r.w.resets_at)) * 1000 : null;
  let start: Date;
  if (anchor !== null) {
    start = new Date(anchor - Math.ceil((anchor - first.getTime()) / WEEK) * WEEK);
  } else {
    start = new Date(first);
    start.setHours(0, 0, 0, 0);
    start.setDate(start.getDate() - ((start.getDay() + 6) % 7));
  }
  const count = Math.max(1, Math.ceil((last.getTime() - start.getTime() + 86400000) / WEEK));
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
  // A label at each month's first week; in a short range, also at the first column.
  const months: { col: number; label: string }[] = [];
  for (let d = new Date(start.getFullYear(), start.getMonth(), 1); d <= last; d = new Date(d.getFullYear(), d.getMonth() + 1, 1)) {
    const col = Math.max(0, Math.floor((d.getTime() - start.getTime()) / WEEK));
    if (d < first && year !== undefined) continue;
    if (months.some((m) => m.col === col)) months[months.length - 1] = { col, label: dateText(d, { month: "short" }) };
    else months.push({ col, label: dateText(d, { month: "short" }) });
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
          <div className={`cal-grid week-grid${year === undefined ? " week-grid--range" : ""}`} style={cols}>
            {slots.map((parts, i) => {
              const from = new Date(start.getTime() + i * WEEK);
              const to = new Date(from.getTime() + WEEK);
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
                    <div>Start <span>{fmtWhen(from.getTime() / 1000)}</span></div>
                    <div>End <span>{fmtWhen(to.getTime() / 1000)}</span></div>
                    {!upcoming && <div className="tot">No limit reading</div>}
                  </>
                );
              return (
                <i
                  key={i}
                  className={upcoming && !parts.length ? "upcoming" : undefined}
                  style={upcoming && !parts.length ? undefined : { background: pctColor(peakOf(parts)), color: pctText(peakOf(parts)) }}
                  aria-label={parts.length ? `${day(from)}: ${Math.round(peakOf(parts))}%` : undefined}
                  onMouseMove={(e) => tip.show(e, content)}
                >
                  {/* A short time range has few, wide columns: room for the percentage in the middle. */}
                  {year === undefined && count <= LABELED_WEEKS && parts.length > 0 && <span>{Math.round(peakOf(parts))}%</span>}
                </i>
              );
            })}
          </div>
        </div>
      </div>
      <div className="cal-foot">
        <span>
          {read.length
            ? `${read.length} week${read.length === 1 ? "" : "s"}${year !== undefined ? ` in ${year}` : ""} · average ${avg}% · ${near} near the limit`
            : year !== undefined ? `No limit readings in ${year}` : "No limit readings in this range"}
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

/** Room a label needs inside a bar, in pixels: about 7 per character in the caption size, plus padding. */
const labelRoom = (label: string) => 14 + 7 * label.length;

/** A bar at its true length, its label inside or just after it (the list decides, so every row matches). */
function RankBar({ share, color, inside }: { share: number; color: string; inside: boolean }) {
  const label = pctLabel(share);
  return (
    <div className="rank-track" aria-hidden="true">
      <i style={{ width: `${share * 100}%`, background: color }}>{inside && <span>{label}</span>}</i>
      {!inside && <span className="rank-pct">{label}</span>}
    </div>
  );
}

/**
 * One share bar in the ranked-rows style (same height), with a text label: inside the fill when it fits,
 * else at the right end of the track.
 */
export function ShareBar({ share, label, color = "var(--bar)", textColor = "var(--bar-text)" }: { share: number; label: string; color?: string; textColor?: string }) {
  const track = useRef<HTMLDivElement>(null);
  const [w, setW] = useState(0);
  useLayoutEffect(() => {
    const el = track.current;
    if (!el) return;
    const measure = () => setW(el.clientWidth);
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const inside = w > 0 && share * w >= labelRoom(label);
  return (
    <div className="rank-track" ref={track} role="img" aria-label={label}>
      <i style={{ width: `${Math.min(1, Math.max(0, share)) * 100}%`, background: color }}>{inside && <span style={{ color: textColor }}>{label}</span>}</i>
      {!inside && <span className="rank-pct share-pct">{label}</span>}
    </div>
  );
}

/** Ranked rows. A bar's length is the row's share of `total`, the same number the tooltip shows. */
/** Hover hint on a row that opens details: what it is, and that a click shows the rest. */
export function PickHint({ name, amount }: { name: string; amount: string }) {
  return (
    <>
      <b>{name}</b>
      <div>Total <span>{amount}</span></div>
      <div className="tip-hint">Click for details</div>
    </>
  );
}

export function RankRows({ items, total, metric, color = "var(--bar)", wideTip = false, onPick }: {
  items: RankItem[];
  total: number;
  metric: Metric | "count";
  color?: string;
  wideTip?: boolean;
  /** Makes each row open its details. */
  onPick?: (key: string) => void;
}) {
  const tip = useTooltip(wideTip);
  // Track width on screen, so the list can tell whether every label fits inside its bar.
  const list = useRef<HTMLUListElement>(null);
  const [trackW, setTrackW] = useState(0);
  useLayoutEffect(() => {
    const track = list.current?.querySelector<HTMLElement>(".rank-track");
    if (!track) return;
    const measure = () => setTrackW(track.clientWidth);
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(track);
    return () => ro.disconnect();
  }, [items.length]);
  if (!items.length) return <p className="ui-empty">Nothing in this range</p>;
  const show = (v: number) => (metric === "count" ? v.toLocaleString() : fmt(v, metric));
  const shareOf = (it: RankItem) => (total ? it.value / total : 0);
  // All inside or all after: one row that can't fit moves every label out, so rows never mix.
  const inside = trackW > 0 && items.every((it) => shareOf(it) * trackW >= labelRoom(pctLabel(shareOf(it))));
  return (
    <ul className="rank" ref={list} onMouseLeave={tip.hide}>
      {items.map((it) => (
        <li
          key={it.key}
          {...(onPick ? pressable(() => { tip.hide(); onPick(it.key); }, `${it.key}, ${it.text ?? show(it.value)}: details`) : {})}
          onMouseMove={(e) => tip.show(e, onPick
            ? <PickHint name={it.key} amount={it.text ?? show(it.value)} />
            : it.tip ?? <><b>{it.key}</b><div>Total <span>{it.text ?? show(it.value)}</span></div><div>Share <span>{total ? Math.round((it.value / total) * 100) : 0}%</span></div></>)}
        >
          <span className="rank-name">{it.key}</span>
          <RankBar share={shareOf(it)} color={color} inside={inside} />
          <span className="rank-value">{it.text ?? show(it.value)}</span>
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


/** One card per tool and account: the running 5-hour and weekly windows, then past weeks. */
/** `from`: start of the page's time range, in unix seconds; the weekly squares cover it. */
export function PlanLimits({ groups, metric, from, extra }: { groups: LimitGroup[]; metric: Metric; from: number; extra?: ReactNode }) {
  const tip = useTooltip();
  return (
    <>
      {groups.map((g, i) => {
        const seen = Math.max(g.session?.w.seen_at ?? 0, g.week?.w.seen_at ?? 0);
        return (
          <Card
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
            <div className="limit-weeks">
              <h3>Weekly limit</h3>
              <WeekCalendar rows={g.week ? [g.week, ...g.pastWeeks] : g.pastWeeks} from={from} metric={metric} />
            </div>
          </Card>
        );
      })}
      {tip.node}
    </>
  );
}
