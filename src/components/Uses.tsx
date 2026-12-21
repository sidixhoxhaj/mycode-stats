import type { ReactNode } from "react";
import { type FeatureUse, type ProjectCount, fmtCost, fmtTokens } from "../stats";
import type { Tool } from "../types";
import { PickHint, RankRows, useTooltip } from "./Charts";
import { Card, Pager, pressable, usePages } from "../ui";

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
  /** Rows open a details dialog of this kind. */
  pick?: "mcp" | "skills";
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
export function Uses({ uses, label, branches = true, columns = 2, projects = false, bare = false, onPick }: {
  uses: FeatureUse;
  /** Skills and MCP servers open their details. */
  onPick?: (kind: "mcp" | "skills", name: string) => void;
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
    { title: "Skills", sub: "Times run", unit: "runs", items: uses.skills, list: true, pick: "skills" },
    { title: "Subagents", sub: "Times started", unit: "starts", items: uses.agents },
    { title: "MCP servers", sub: "Tool calls", unit: "calls", items: uses.mcp, list: true, pick: "mcp" },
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
  if (bare) return <>{shown.map((c) => <UseCard key={c.title} card={c} projects={projects} onPick={onPick} />)}</>;
  return (
    <section aria-label={label} className={`grid-${columns}`}>
      {shown.map((c) => <UseCard key={c.title} card={c} projects={projects} onPick={onPick} />)}
    </section>
  );
}

function UseList({ items, unit, total, projects, hooks = false, onPick }: {
  onPick?: (name: string) => void;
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
          {...(onPick ? pressable(() => { tip.hide(); onPick(g.key); }, `${g.key}, ${g.tokens.toLocaleString()} ${unit ?? ""}: details`) : {})}
          onMouseMove={(e) => tip.show(e, onPick
            ? <PickHint name={g.key} amount={`${g.tokens.toLocaleString()} ${unit ?? ""}`.trim()} />
            : hooks
              ? <HookTip item={g} total={total} showProjects={projects} />
              : <FeatureTip item={g} unit={unit} total={total} showProjects={projects} />)}
        >
          {/* One line: source, projects and failures are in the tooltip. */}
          <span className="ui-row-text"><span>{g.key}</span></span>
          <b>{g.tokens.toLocaleString()}{hooks && <small> runs</small>}</b>
        </li>
      ))}
      {tip.node}
    </ul>
  );
}

function UseCard({ card, projects, onPick }: { card: CardSpec; projects: boolean; onPick?: (kind: "mcp" | "skills", name: string) => void }) {
  const { title, sub, unit, items } = card;
  const pages = usePages(items, 5);
  const total = items.reduce((a, g) => a + g.tokens, 0);
  if (card.list) {
    return (
      <Card title={title} sub={sub} actions={<Pager name={title.toLowerCase()} pages={pages} />}>
        <UseList items={pages.items} unit={unit} total={total} projects={projects} hooks={card.hooks} onPick={onPick && card.pick ? (name) => onPick(card.pick!, name) : undefined} />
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
          tip: card.plain ? undefined : <FeatureTip item={g} unit={unit} total={total} showProjects={projects} />,
        }))}
        total={total}
        metric={unit ? "count" : "tokens"}
      />
    </Card>
  );
}
