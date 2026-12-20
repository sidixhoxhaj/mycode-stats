import type { ReactNode } from "react";
import { type FeatureUse, type ProjectCount, fmtCost, fmtTokens } from "../stats";
import type { Tool } from "../types";
import { RankRows, toolColor, useTooltip } from "./Charts";
import { Card, Pager, Swatch, usePages } from "../ui";

/** One row of a card: a count (in `tokens`), with what the tooltip shows about it. */
interface Item {
  key: string;
  tokens: number;
  cost?: number;
  failed?: number;
  where?: string[];
  projects?: ProjectCount[];
  /** The tool it was used with; undefined when both. */
  tool?: Tool;
}

interface CardSpec {
  title: string;
  sub: string;
  /** Word after the count: "runs", "calls"… Branches show tokens and cost instead. */
  unit?: string;
  items: Item[];
  /** Rows like Top sessions instead of bars. */
  list?: boolean;
  /** Hook rows: runs and failures, and a tooltip about them instead of where they come from. */
  hooks?: boolean;
  /** The plain chart tooltip (total and share) instead of the detailed one. */
  plain?: boolean;
}

const MAX_PROJECTS = 5;

/** A "From" label as a tag and a text: `Plugin · x` → [Plugin] x. */
function source(label: string): { tag: string; kind: string; text: string } {
  if (label === "AI Connector") return { tag: "AI Connector", kind: "account", text: "claude.ai account" };
  if (label === "Built-in") return { tag: "Built-in", kind: "builtin", text: "Claude Code" };
  if (label === "Not found on this device") return { tag: "Missing", kind: "missing", text: "Not on this device" };
  if (label.startsWith("Plugin · ")) return { tag: "Plugin", kind: "plugin", text: label.slice(9) };
  if (label.startsWith("~/")) return { tag: "User", kind: "user", text: label };
  return { tag: "Project", kind: "project", text: label };
}

function FeatureTip({ item, unit, total, showProjects }: {
  item: Item;
  unit?: string;
  total: number;
  showProjects: boolean;
}) {
  const share = total ? Math.round((item.tokens / total) * 100) : 0;
  const amount = unit
    ? `${item.tokens.toLocaleString()} ${unit}`
    : `${fmtTokens(item.tokens)} tokens · ${fmtCost(item.cost ?? 0)}`;
  const projects = showProjects ? item.projects ?? [] : [];
  const top = projects[0]?.n ?? 0;
  const sections: ReactNode[] = [];
  if (projects.length) {
    sections.push(
      <section key="p">
        <h6>{projects.length === 1 ? "Project" : `Projects · ${projects.length}`}</h6>
        <ul>
          {projects.slice(0, MAX_PROJECTS).map((p) => (
            <li key={p.name} className="ftip-proj">
              <span className="ftip-name" title={p.name}>{p.name}</span>
              <span className="ftip-bar" aria-hidden="true"><span style={{ width: `${top ? (p.n / top) * 100 : 0}%` }} /></span>
              <span className="ftip-num">{p.n.toLocaleString()}</span>
            </li>
          ))}
        </ul>
        {projects.length > MAX_PROJECTS && <p className="ftip-more">+{projects.length - MAX_PROJECTS} more</p>}
      </section>,
    );
  }
  if (item.where?.length) {
    sections.push(
      <section key="w">
        <h6>From</h6>
        <ul>
          {item.where.map((w) => {
            const s = source(w);
            return (
              <li key={w} className="ftip-src">
                <span className={`ftip-tag ${s.kind}`}>{s.tag}</span>
                <span className="ftip-name">{s.text}</span>
              </li>
            );
          })}
        </ul>
      </section>,
    );
  }
  return (
    <article className="ftip">
      <header>
        <b>{item.key}</b>
        <span>{share}%</span>
      </header>
      <p className="ftip-amount">
        {amount}
        {item.failed ? <span className="ftip-bad"> · {item.failed.toLocaleString()} failed</span> : null}
      </p>
      {sections}
    </article>
  );
}

const pct = (part: number, whole: number) => (whole ? `${Math.round((part / whole) * 100)}%` : "0%");

/** Runs and failures of one hook event, overall and per project. */
function HookTip({ item, total, showProjects }: { item: Item; total: number; showProjects: boolean }) {
  const runs = item.tokens;
  const failed = item.failed ?? 0;
  const projects = showProjects ? item.projects ?? [] : [];
  const top = projects[0]?.n ?? 0;
  return (
    <article className="ftip">
      <header>
        <b>{item.key}</b>
        <span>{pct(runs, total)} of hook runs</span>
      </header>
      <dl className="ftip-stats">
        <div><dt>Runs</dt><dd>{runs.toLocaleString()}</dd></div>
        <div><dt>Succeeded</dt><dd>{(runs - failed).toLocaleString()}</dd></div>
        <div><dt>Failed</dt><dd className={failed ? "ftip-bad" : undefined}>{failed.toLocaleString()}</dd></div>
        <div><dt>Failure rate</dt><dd className={failed ? "ftip-bad" : undefined}>{pct(failed, runs)}</dd></div>
      </dl>
      {projects.length > 0 && (
        <section>
          <h6>{projects.length === 1 ? "Project" : `Projects · ${projects.length}`}</h6>
          <ul>
            {projects.slice(0, MAX_PROJECTS).map((p) => (
              <li key={p.name} className="ftip-proj ftip-proj--hooks">
                <span className="ftip-name" title={p.name}>{p.name}</span>
                <span className="ftip-bar" aria-hidden="true"><span style={{ width: `${top ? (p.n / top) * 100 : 0}%` }} /></span>
                <span className="ftip-num">{p.n.toLocaleString()}</span>
                <span className={`ftip-num${p.failed ? " ftip-bad" : ""}`}>{p.failed ? `${p.failed.toLocaleString()} failed` : "–"}</span>
              </li>
            ))}
          </ul>
          {projects.length > MAX_PROJECTS && <p className="ftip-more">+{projects.length - MAX_PROJECTS} more</p>}
        </section>
      )}
    </article>
  );
}

/** Cards for skills, subagents, MCP servers, commands, hooks, effort and (optionally) branches. */
export function Uses({ uses, label, branches = true, columns = 2, projects = false, bare = false }: {
  uses: FeatureUse;
  label: string;
  branches?: boolean;
  columns?: 2 | 3;
  /** Only the cards, for a grid the caller owns. */
  bare?: boolean;
  /** Name the projects each item was used in, on hover. */
  projects?: boolean;
}) {
  const hooks: Item[] = uses.hooks.map((h) => ({ key: h.key, tokens: h.runs, failed: h.failed, where: h.where, projects: h.projects }));
  const cards: CardSpec[] = [
    { title: "Skills", sub: "Times run", unit: "runs", items: uses.skills, list: true },
    { title: "Subagents", sub: "Times started", unit: "starts", items: uses.agents },
    { title: "MCP servers", sub: "Tool calls", unit: "calls", items: uses.mcp, list: true },
    { title: "Commands", sub: "Slash commands you typed", unit: "times", items: uses.commands },
    { title: "Hooks", sub: "Runs that left a trace in the log", unit: "runs", items: hooks, list: true, hooks: true },
    {
      title: "Effort", sub: "Requests per effort level", unit: "requests", plain: true,
      items: [...uses.effort, ...uses.speed.map((g) => ({ ...g, key: `${g.key} mode` }))],
    },
    { title: "Branches", sub: "Tokens per git branch", items: branches ? uses.branches : [] },
  ];
  const shown = cards.filter((c) => c.items.length);
  if (!shown.length) return null;
  if (bare) return <>{shown.map((c) => <UseCard key={c.title} card={c} projects={projects} />)}</>;
  return (
    <section aria-label={label} className={`grid-${columns}`}>
      {shown.map((c) => <UseCard key={c.title} card={c} projects={projects} />)}
    </section>
  );
}

/** "~/.claude/skills · 7 projects": where it comes from, then how widely it's used. */
function rowSub(g: Item, projects: boolean): string {
  const from = g.where?.length
    ? `${source(g.where[0]).text}${g.where.length > 1 ? ` +${g.where.length - 1}` : ""}`
    : "";
  const n = g.projects?.length ?? 0;
  const used = projects && n ? `${n} project${n === 1 ? "" : "s"}` : "";
  return [from, used].filter(Boolean).join(" · ");
}

/** "16 failed · 7 projects", the failures in red; "No failures" when there were none. */
function HookSub({ item, projects }: { item: Item; projects: boolean }) {
  const failed = item.failed ?? 0;
  const n = item.projects?.length ?? 0;
  return (
    <span>
      {failed ? <span className="ftip-bad">{failed.toLocaleString()} failed</span> : "No failures"}
      {projects && n ? ` · ${n} project${n === 1 ? "" : "s"}` : ""}
    </span>
  );
}

function UseList({ items, unit, total, projects, hooks = false }: {
  items: Item[];
  unit?: string;
  total: number;
  projects: boolean;
  hooks?: boolean;
}) {
  const tip = useTooltip(true);
  if (!items.length) return <p className="ui-empty">Nothing in this range</p>;
  return (
    <ul className="sessions-list use-list" onMouseLeave={tip.hide}>
      {items.map((g) => (
        <li
          key={g.key}
          onMouseMove={(e) => tip.show(e, hooks
            ? <HookTip item={g} total={total} showProjects={projects} />
            : <FeatureTip item={g} unit={unit} total={total} showProjects={projects} />)}
        >
          {/* Like Top sessions: the tool's color. Used with both tools: Claude Code's. */}
          <Swatch color={toolColor(g.tool ?? "claude-code")} />
          <span className="ui-row-text">
            <span>{g.key}</span>
            {hooks ? <HookSub item={g} projects={projects} /> : <span>{rowSub(g, projects) || "\u00a0"}</span>}
          </span>
          <b>{g.tokens.toLocaleString()}{hooks && <small> runs</small>}</b>
        </li>
      ))}
      {tip.node}
    </ul>
  );
}

function UseCard({ card, projects }: { card: CardSpec; projects: boolean }) {
  const { title, sub, unit, items } = card;
  const pages = usePages(items, 5);
  const total = items.reduce((a, g) => a + g.tokens, 0);
  if (card.list) {
    return (
      <Card title={title} sub={sub} actions={<Pager name={title.toLowerCase()} pages={pages} />}>
        <UseList items={pages.items} unit={unit} total={total} projects={projects} hooks={card.hooks} />
      </Card>
    );
  }
  return (
    <Card title={title} sub={sub} actions={<Pager name={title.toLowerCase()} pages={pages} />}>
      <RankRows
        wideTip={!card.plain}
        items={pages.items.map((g) => ({
          key: g.key,
          value: g.tokens,
          text: unit ? undefined : `${fmtTokens(g.tokens)} · ${fmtCost(g.cost ?? 0)}`,
          tip: card.plain ? undefined : <FeatureTip item={g} unit={unit} total={total} showProjects={projects} />,
        }))}
        total={total}
        metric={unit ? "count" : "tokens"}
      />
    </Card>
  );
}
