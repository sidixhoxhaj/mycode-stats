import { Fragment, useEffect, useLayoutEffect, useRef, useState, type FocusEvent, type KeyboardEvent, type ReactNode } from "react";
import type { Metric, Tool } from "../types";
import { type DayPoint, type HourHabit, type LimitGroup, type LimitRow, fmt, fmtTokens, fmtAgo, fmtIn, fmtWhen, toolName } from "../stats";
import { Card, FitSquares, Squares, ToolTile, pressable } from "../ui";
import { dateText, hourLabel, hourText, weekdayNames } from "../locale";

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
  const show = (e: { clientX: number; clientY: number }, content: ReactNode) =>
    setTip({ x: e.clientX, y: e.clientY, content });
  const hide = () => setTip(null);
  const node = tip ? <TooltipBox x={tip.x} y={tip.y} wide={wide}>{tip.content}</TooltipBox> : null;
  return { show, hide, node };
}

/**
 * Arrow keys for a chart made of cells: moves over them and shows each one's tooltip, as the pointer does.
 * `side` and `down` say how many cells one step to the right and one step down are.
 */
export function cellKeys(label: string, side: number, down: number, hide: () => void) {
  const cells = (el: Element) => [...el.querySelectorAll("[data-cell]")];
  const clear = (el: Element) => { el.querySelector("[data-on]")?.removeAttribute("data-on"); hide(); };
  return {
    tabIndex: 0,
    role: "group",
    "aria-label": `${label}. Use the arrow keys to read the values.`,
    onBlur: (e: FocusEvent<Element>) => clear(e.currentTarget),
    onKeyDown: (e: KeyboardEvent<Element>) => {
      const steps: Record<string, number> = { ArrowRight: side, ArrowLeft: -side, ArrowDown: down, ArrowUp: -down };
      const step = steps[e.key];
      const el = e.currentTarget;
      if (e.key === "Escape") return clear(el);
      if (!step) return;
      e.preventDefault();
      const all = cells(el);
      const at = all.findIndex((c) => c.hasAttribute("data-on"));
      // The first key press starts at the newest cell.
      const next = at < 0 ? all.length - 1 : at + step;
      if (next < 0 || next >= all.length) return;
      all[at]?.removeAttribute("data-on");
      all[next].setAttribute("data-on", "");
      const r = all[next].getBoundingClientRect();
      all[next].dispatchEvent(new MouseEvent("mousemove", { bubbles: true, clientX: r.right, clientY: r.top + r.height / 2 }));
    },
  };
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
      <svg width={width} height={h} {...cellKeys("Tokens per day", 1, 1, () => { tip.hide(); setHover(null); })}>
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
                data-cell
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

/** How regularly you use each hour of the week (colour), with its typical and all-time tokens (tooltip). */
export function WeekHourHeatmap({ habits }: { habits: { grid: HourHabit[][]; weeks: number } }) {
  const tip = useTooltip();
  const { grid, weeks } = habits;
  const DAYS = weekdayNames();
  const max = Math.max(0, ...grid.flat().map((c) => c.share));
  const pct = (x: number) => (x > 0 && x < 0.01 ? "<1%" : `${Math.round(x * 100)}%`);
  return (
    <div className="heat" onMouseLeave={tip.hide}>
      <div className="heat-grid" {...cellKeys("How often you work at each hour of the week", 1, 24, tip.hide)}>
        <span />
        {Array.from({ length: 24 }, (_, h) => (
          <span key={h} className="axis hour"><span>{hourLabel(h)}</span></span>
        ))}
        {grid.map((row, d) => (
          <Row key={d}>
            <span className="axis day">{DAYS[d]}</span>
            {row.map((c, h) => (
              <i
                key={h}
                data-cell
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
  const best = shown.find((c) => c.v === max);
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
      <div className="cal-main">
          <div className="cal-months" style={cols}>
            {months.map((m) => (
              <span key={m.label} className="axis" style={{ gridColumn: m.col + 1 }}>{m.label}</span>
            ))}
          </div>
          <div className="cal-grid" style={cols} {...cellKeys(`Tokens per day in ${year}`, 7, 1, tip.hide)}>
            {cells.map((c) => (
              <i
                key={c.key}
                data-cell={c.inYear && c.date <= today ? "" : undefined}
                className={c.inYear && c.date > today ? "upcoming" : undefined}
                style={!c.inYear ? { background: "transparent" } : c.date > today ? undefined : { background: seqColor(c.v, max) }}
                onMouseMove={c.inYear && c.date <= today ? (e) =>
                  tip.show(e, <>
                    <b>{dateText(c.date, { weekday: "short", month: "short", day: "numeric", year: "numeric" })}</b>
                    <div>Total <span>{fmt(c.v, metric)}</span></div>
                  </>)
                  : tip.hide}
              />
            ))}
          </div>
      </div>
      <div className="cal-foot">
        <span>{fmt(total, metric)} in {year}{best && best.v > 0 && ` · busiest ${dateText(best.date, { month: "short", day: "numeric" })}, ${fmt(best.v, metric)}`}</span>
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
export function WeekCalendar({ rows, year, from, metric, strip = false }: {
  rows: LimitRow[];
  year?: number;
  from?: number;
  metric: Metric;
  /** Only the squares and one line under them, for a narrow column (Overview). */
  strip?: boolean;
}) {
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
  const labeled = year === undefined && count <= (strip ? 6 : LABELED_WEEKS);
  return (
    <div className="calendar" onMouseLeave={tip.hide}>
      <div className="cal-main">
          {!strip && <div className="cal-months" style={cols}>
            {months.map((m) => <span key={m.label} className="axis" style={{ gridColumn: m.col + 1 }}>{m.label}</span>)}
          </div>}
          <div className={`cal-grid week-grid${year === undefined ? " week-grid--range" : ""}`} style={cols} {...cellKeys("Weekly limit used", 1, 1, tip.hide)}>
            {slots.map((parts, i) => {
              const from = new Date(start.getTime() + i * WEEK);
              const to = new Date(from.getTime() + WEEK);
              const upcoming = from.getTime() > now && !parts.length;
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
                    <b>Week</b>
                    <div>Start <span>{fmtWhen(from.getTime() / 1000)}</span></div>
                    <div>End <span>{fmtWhen(to.getTime() / 1000)}</span></div>
                    <div className="tot">No limit reading</div>
                  </>
                );
              return (
                <i
                  key={i}
                  data-cell={upcoming ? undefined : ""}
                  className={upcoming ? "upcoming" : undefined}
                  style={upcoming ? undefined : { background: pctColor(peakOf(parts)), color: pctText(peakOf(parts)) }}
                  aria-label={parts.length ? `${day(from)}: ${Math.round(peakOf(parts))}%` : undefined}
                  onMouseMove={upcoming ? tip.hide : (e) => tip.show(e, content)}
                >
                  {/* A short time range has few, wide columns: room for the percentage in the middle. */}
                  {labeled && parts.length > 0 && <span>{Math.round(peakOf(parts))}%</span>}
                </i>
              );
            })}
          </div>
      </div>
      {strip ? <em className="limit-sub">{read.length ? `Average ${avg}%${near ? ` · ${near} near the limit` : ""}` : "No readings yet"}</em> : <div className="cal-foot">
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
      </div>}
      {tip.node}
    </div>
  );
}

// ---- ranked rows (models, tool calls): name, share, value ----

export interface RankItem {
  key: string;
  value: number;
  /** Shown instead of the key. */
  label?: string;
  /** Shown instead of the formatted value. */
  text?: string;
  /** The value with its unit, for the hover hint of a row that opens details. */
  amount?: string;
  /** Replaces the whole tooltip. */
  tip?: ReactNode;
}

/** Share from 0 to 1 as "21%", "<1%" for a sliver. */
function pctLabel(share: number): string {
  if (share > 0 && share < 0.01) return "<1%";
  return `${Math.round(share * 100)}%`;
}

/**
 * A share as a row of filled squares, like Daily tokens: each is 10%, and a bigger share is also a
 * stronger shade. The exact share is written after them.
 */
function ShareSquares({ share }: { share: number }) {
  // From the whole percentage that's shown, so 45% and 46% fill the same squares.
  const pct = share > 0 ? Math.max(1, Math.round(share * 100)) : 0;
  return (
    <div className="rank-share" aria-hidden="true">
      <Squares value={pct} color={seqColor(share, 1)} />
      <span className="rank-pct">{pctLabel(share)}</span>
    </div>
  );
}

/** One share as a full-width row of squares, with its text under it. */
export function ShareRow({ share, label, color }: { share: number; label: string; color?: string }) {
  return (
    <div className="share-row">
      <FitSquares>{(count) => <Squares value={share * 100} count={count} color={color} />}</FitSquares>
      <span>{label}</span>
    </div>
  );
}

/** One share across a row's full width: squares, then the percentage. */
export function ShareLine({ share }: { share: number }) {
  return (
    <div className="share-line" aria-hidden="true">
      <FitSquares max={16}>{(count) => <Squares value={share * 100} count={count} color={seqColor(share, 1)} />}</FitSquares>
      <span className="rank-pct">{pctLabel(share)}</span>
    </div>
  );
}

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

/** A name that keeps its last word when cut, so "GPT-5.1 Codex Max" and "… Mini" stay apart. */
function RankName({ text }: { text: string }) {
  const cut = text.lastIndexOf(" ");
  if (cut < 0 || text.length - cut > 8) return <span className="rank-name">{text}</span>;
  return <span className="rank-name rank-name--split"><span>{text.slice(0, cut)}</span><span>{text.slice(cut)}</span></span>;
}

/** Ranked rows. The filled squares are the row's share of `total`, the same number the tooltip shows. */
export function RankRows({ items, total, metric, wideTip = false, onPick }: {
  items: RankItem[];
  total: number;
  metric: Metric | "count";
  wideTip?: boolean;
  /** Makes each row open its details. */
  onPick?: (key: string) => void;
}) {
  const tip = useTooltip(wideTip);
  if (!items.length) return <p className="ui-empty">Nothing in this range</p>;
  const show = (v: number) => (metric === "count" ? v.toLocaleString() : fmt(v, metric));
  const shareOf = (it: RankItem) => (total ? it.value / total : 0);
  return (
    <ul className="rank" onMouseLeave={tip.hide}>
      {items.map((it) => (
        <li
          key={it.key}
          {...(onPick ? pressable(() => { tip.hide(); onPick(it.key); }, `${it.key}, ${it.text ?? show(it.value)}: details`) : {})}
          onMouseMove={(e) => tip.show(e, onPick
            ? <PickHint name={it.key} amount={it.amount || (it.text ?? show(it.value))} />
            : it.tip ?? <><b>{it.key}</b><div>Total <span>{it.text ?? show(it.value)}</span></div><div>Share <span>{total ? Math.round((it.value / total) * 100) : 0}%</span></div></>)}
        >
          <RankName text={it.label ?? it.key} />
          <ShareSquares share={shareOf(it)} />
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

/** One running window: its label and percentage, the squares, and when it resets. */
function LimitMeter({ label, row, metric, tip }: {
  label: string;
  row: LimitRow | null;
  metric: Metric;
  tip: ReturnType<typeof useTooltip>;
}) {
  const pct = row ? Math.round(row.w.used_percent) : null;
  return (
    <div className="limit-cell" onMouseMove={row ? (e) => tip.show(e, limitTip(row, metric, label)) : undefined} onMouseLeave={tip.hide}>
      <div className="limit-top">
        <h3>{label}</h3>
        <b className={pct === null ? "none" : pct >= 90 ? "warn" : ""}>{pct === null ? "–" : `${pct}%`}</b>
      </div>
      <div role="meter" aria-label={label} aria-valuenow={pct ?? 0} aria-valuemin={0} aria-valuemax={100} aria-valuetext={pct === null ? "No reading" : undefined}>
        <Squares value={pct ?? 0} color={pctColor(pct ?? 0)} />
      </div>
      <em className="limit-sub" title={row ? `Resets ${fmtWhen(row.w.resets_at)}` : undefined}>{row ? `Resets ${fmtIn(row.w.resets_at)}` : "No reading since the reset"}</em>
    </div>
  );
}

const NEAR_LIMIT = 80;

/**
 * Every account's limits in one card, a row each: the running 5-hour and weekly windows, then its weeks.
 * `from`: start of the page's time range, in unix seconds; the weekly squares cover it.
 */
export function PlanLimits({ groups, metric, from, extra }: { groups: LimitGroup[]; metric: Metric; from: number; extra?: ReactNode }) {
  const tip = useTooltip();
  return (
    <Card title="Plan limits" sub="How much of each account's limits is used">
      {extra}
      <ul className="limit-rows">
        {groups.map((g) => {
          const seen = Math.max(g.session?.w.seen_at ?? 0, g.week?.w.seen_at ?? 0);
          return (
            <li key={`${g.tool}|${g.account}`}>
              <div className="limit-who">
                <ToolTile tool={g.tool} />
                <div>
                  <b title={g.account}>{g.account || "Unknown account"}</b>
                  <span>{toolName(g.tool)}{seen ? ` · read ${fmtAgo(seen)}` : ""}</span>
                </div>
              </div>
              <LimitMeter label="5-hour session" row={g.session} metric={metric} tip={tip} />
              <LimitMeter label="This week" row={g.week} metric={metric} tip={tip} />
              <div className="limit-cell limit-cell--weeks">
                <div className="limit-top"><h3>Week by week</h3></div>
                <WeekCalendar strip rows={g.week ? [g.week, ...g.pastWeeks] : g.pastWeeks} from={from} metric={metric} />
              </div>
            </li>
          );
        })}
      </ul>
      {tip.node}
    </Card>
  );
}
