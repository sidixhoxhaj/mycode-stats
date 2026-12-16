import { useEffect, useRef, useState, type ReactNode } from "react";
import type { Metric, Tool } from "../types";
import { type DayPoint, type LimitGroup, type LimitRow, fmt, fmtAgo, fmtIn, fmtSpan, fmtWhen } from "../stats";
import { Card, MeterTile } from "../ui";

// ---- shared hover tooltip ----

type Tip = { x: number; y: number; content: ReactNode } | null;

export function useTooltip() {
  const [tip, setTip] = useState<Tip>(null);
  const show = (e: React.MouseEvent, content: ReactNode) =>
    setTip({ x: e.clientX, y: e.clientY, content });
  const hide = () => setTip(null);
  const node = tip ? (
    <div
      className="tooltip"
      style={{
        left: Math.min(tip.x + 14, window.innerWidth - 230),
        top: tip.y + 14 > window.innerHeight - 120 ? tip.y - 90 : tip.y + 14,
      }}
    >
      {tip.content}
    </div>
  ) : null;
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
                      <b>{new Date(d.day * 1000).toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" })}</b>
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
                  {new Date(d.day * 1000).toLocaleDateString(undefined, { month: "short", day: "numeric" })}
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
    months.push({ col, label: d.toLocaleDateString(undefined, { month: "short" }) });
  }
  const cols = { gridTemplateColumns: `repeat(${weeks}, minmax(0, 1fr))` };
  return (
    <div className="calendar" onMouseLeave={tip.hide}>
      <div className="cal-body">
        <div className="cal-days axis" aria-hidden="true"><span /><span>Mon</span><span /><span>Wed</span><span /><span>Fri</span><span /></div>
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
                style={{ background: !c.inYear || c.date > today ? "transparent" : seqColor(c.v, max) }}
                onMouseMove={c.inYear ? (e) =>
                  tip.show(e, <><b>{c.date.toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric", year: "numeric" })}</b><div>Total <span>{fmt(c.v, metric)}</span></div></>)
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

// ---- ranked rows (models, tool calls): name, value, bar ----

export interface RankItem {
  key: string;
  value: number;
  /** Shown instead of the formatted value. */
  text?: string;
}

export function RankRows({ items, max, total, metric, color = "var(--bar)" }: {
  items: RankItem[];
  max: number;
  total: number;
  metric: Metric | "count";
  color?: string;
}) {
  const tip = useTooltip();
  if (!items.length) return <p className="ui-empty">Nothing in this range</p>;
  const show = (v: number) => (metric === "count" ? v.toLocaleString() : fmt(v, metric));
  return (
    <ul className="rank" onMouseLeave={tip.hide}>
      {items.map((it) => (
        <li
          key={it.key}
          onMouseMove={(e) => tip.show(e, <><b>{it.key}</b><div>Total <span>{it.text ?? show(it.value)}</span></div><div>Share <span>{total ? Math.round((it.value / total) * 100) : 0}%</span></div></>)}
        >
          <div className="rank-top"><span>{it.key}</span><span>{it.text ?? show(it.value)}</span></div>
          <div className="rank-track"><i style={{ width: `${max ? (it.value / max) * 100 : 0}%`, background: color }} /></div>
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
      <div>{fmtSpan(r.start, r.w.resets_at, r.w.kind)}</div>
      <div className="tot">Peak use <span>{Math.round(r.w.used_percent)}%</span></div>
      <div>{metric === "cost" ? "Cost" : "Tokens"} in window <span>{fmt(metric === "cost" ? r.cost : r.tokens, metric)}</span></div>
      <div>Last reading <span>{fmtAgo(r.w.seen_at)}</span></div>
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
        <span>{new Date(weeks[0].start * 1000).toLocaleDateString(undefined, { month: "short", day: "numeric" })}</span>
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
