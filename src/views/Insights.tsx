import { useMemo, useState } from "react";
import type { Dataset, Insight, UsageRecord } from "../types";
import { fmtTokens } from "../stats";
import {
  GROUPS, type GroupId, type PaceView, type UnusualDay, caseText, fmtShare, groupOf, groupShares, textFor, unusualDay, weeklyPace,
} from "../insights";
import { Screen } from "../components/Screen";
import { useTooltip } from "../components/Charts";
import { ChevronRightIcon } from "../components/Icons";
import { Button, Card, Dialog, Pager, usePages } from "../ui";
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
  const pace = useMemo(() => weeklyPace(data?.limits ?? [], records), [data?.limits, records]);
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

      <div className="grid-2">
        <WeeklyCard pace={pace} />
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

function WeeklyCard({ pace }: { pace: PaceView | null }) {
  const tip = useTooltip();
  if (!pace) {
    return (
      <Card plain title="Weekly limit" sub="5-hour sessions and weekly limits">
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
  return (
    <Card plain title={pace.title} sub={pace.sub}>
      {pace.line.length > 0 && (
        <div
          className="ins-pace"
          onMouseMove={(e) => {
            const r = e.currentTarget.getBoundingClientRect();
            const f = (e.clientX - r.left) / r.width;
            tip.show(e, f <= pace.now
              ? <><b>So far</b><div>Used <span>{Math.round(pace.used)}%</span></div></>
              : <><b>At this pace</b><div>When it resets <span>{Math.round(pace.pace)}%</span></div></>);
          }}
          onMouseLeave={tip.hide}
        >
          <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" role="img" aria-label={`${Math.round(pace.used)}% used, on pace for ${Math.round(pace.pace)}%`}>
            <line x1={0} x2={W} y1={y(100)} y2={y(100)} className="ins-limit" vectorEffect="non-scaling-stroke" />
            <path d={solid} className="ins-used" vectorEffect="non-scaling-stroke" />
            <line x1={x(pace.now)} y1={y(pace.used)} x2={W} y2={y(pace.pace)} className={`ins-proj${over ? " ins-proj--over" : ""}`} vectorEffect="non-scaling-stroke" />
          </svg>
          <div className="ins-pace-legend" aria-hidden="true">
            <span><i className="ins-key ins-key--used" />Used</span>
            <span><i className="ins-key ins-key--proj" />At this pace</span>
            <span><i className="ins-key ins-key--limit" />Limit</span>
          </div>
        </div>
      )}
      {tip.node}
    </Card>
  );
}

// ---- unusual day ----

function UnusualCard({ u }: { u: UnusualDay }) {
  const [hover, setHover] = useState<number | null>(null);
  const tip = useTooltip();
  const max = Math.max(...u.bars.map((b) => b.tokens), 1);
  const label = (ts: number) => dateText(new Date(ts * 1000), { weekday: "short", month: "short", day: "numeric" });
  const sub = hover !== null ? `${label(u.bars[hover].day)} · ${fmtTokens(u.bars[hover].tokens)} tokens` : u.sub;
  return (
    <Card plain title={u.title ?? "Unusual days"} sub={sub}>
      <div className="ins-days" onMouseLeave={() => { setHover(null); tip.hide(); }}>
        {u.bars.map((b, k) => (
          <div
            key={b.day}
            className={`ins-day${k === u.peak ? " ins-day--peak" : ""}`}
            aria-label={`${label(b.day)}: ${fmtTokens(b.tokens)} tokens${k === u.peak ? `, ${u.ratio.toFixed(1)}× a normal day` : ""}`}
            onMouseMove={(e) => {
              setHover(k);
              tip.show(e, <><b>{label(b.day)}</b><div>Tokens <span>{fmtTokens(b.tokens)}</span></div>{u.normal > 0 && <div>Normal day <span>{fmtTokens(u.normal)}</span></div>}</>);
            }}
          >
            <i style={{ height: `${Math.max(b.tokens ? 2 : 0, (b.tokens / max) * 100)}%` }} />
            {k === u.peak && <span className="ins-day-mark">{u.ratio.toFixed(1)}×</span>}
          </div>
        ))}
      </div>
      <div className="weeks-x" aria-hidden="true">
        <span>{dateText(new Date(u.bars[0].day * 1000), { month: "short", day: "numeric" })}</span>
        <span>Today</span>
      </div>
      {tip.node}
    </Card>
  );
}
