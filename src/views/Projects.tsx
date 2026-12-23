import { type MutableRefObject, useMemo, useRef, useState } from "react";
import type { Session, UsageRecord } from "../types";
import { ALL, type Filters, type SessionRow, accountTotals, applyFilters, breakdown, byDay, daily, featureUse, fmtAgo, fmtModel, fmtTokens, mergeCopies, nameOf, rangeStart, toolName, topSessions, usageYears } from "../stats";
import { Calendar, RankRows, ShareLine, ShareRow, toolColor } from "../components/Charts";
import { SessionDialog } from "../components/Details";
import { TopSessions } from "../components/TopSessions";
import { Uses } from "../components/Uses";
import { Screen } from "../components/Screen";
import { ChevronLeftIcon, ChevronRightIcon } from "../components/Icons";
import { AccountRows, ACCOUNTS_PER_PAGE } from "../components/Accounts";
import { AccountPicker, DevicePicker } from "../components/Filters";
import type { FilterOptions } from "../App";
import { numericDateTime } from "../locale";
import { Sessions } from "./Sessions";
import { Card, IconButton, PageNav, Pager, Select, Stat, ToolTile, usePages } from "../ui";

const NO_FOLDER = "(no folder)";
const projectOf = (r: { project: string }) => r.project || NO_FOLDER;

/** Rows of one project need more than its name: the title, or when it started if this device has none. */
const sessionName = (s: SessionRow) => nameOf(s) || numericDateTime(new Date(s.start * 1000));

/** Projects: all time, so a project's total is its whole history. */
export function Projects({ records, sessions, f, set, options }: {
  records: UsageRecord[];
  sessions: Session[];
  f: Filters;
  set: (p: Partial<Filters>) => void;
  options: FilterOptions;
}) {
  const [open, setOpen] = useState<string | null>(null);
  /** All sessions of the open project. */
  const [showAll, setShowAll] = useState(false);
  const scrolled = useRef(0);
  // All time; device, account and profile filters still apply. The open project is this screen's own selection.
  const pf: Filters = useMemo(() => ({ ...f, range: "all", project: ALL }), [f]);
  const view = useMemo(() => applyFilters(records, pf), [records, pf]);
  const rows = useMemo(() => breakdown(view, projectOf), [view]);
  const all = rows.reduce((a, r) => a + r.tokens, 0);
  const pages = usePages(rows, 18);
  const detail = open ? rows.find((r) => r.key === open) : undefined;

  // The open project has no menus: say when only one account or profile is counted.
  const only = f.account !== ALL && f.tool !== "all" ? `${toolName(f.tool)} · ${f.account}` : f.profile !== ALL ? f.profile : "";

  if (open && showAll) {
    return <Sessions records={records} sessions={sessions} f={f} set={set} options={options} area="projects" from={open} only={open} onBack={() => setShowAll(false)} />;
  }

  if (open) {
    return (
      <Screen
        area="projects"
        depth={1}
        title={open}
        sub={`${detail ? `Last used ${fmtAgo(detail.last + 3600)} · all time` : "All time"}${only ? ` · only ${only}` : ""}`}
        leading={<IconButton label="Back to Projects" onClick={() => setOpen(null)}><ChevronLeftIcon /></IconButton>}
      >
        <ProjectDetail name={open} records={records} sessions={sessions} view={view} f={pf} options={options} scrolled={scrolled} onAllSessions={() => setShowAll(true)} total={all} />
      </Screen>
    );
  }

  return (
    <Screen
      area="projects"
      title="Projects"
      sub={`${rows.length} project${rows.length === 1 ? "" : "s"} · all time`}
      controls={
        <>
          <DevicePicker f={f} set={set} machines={options.machines} local={options.local} />
          <AccountPicker f={f} set={set} profiles={options.profiles} accounts={options.accounts} />
          <PageNav name="Project" pages={pages} />
        </>
      }
    >
      <section aria-label="Projects">
        <div className="tiles">
          {pages.items.map((r) => (
            <button key={r.key} type="button" className="tile" onClick={() => setOpen(r.key)}>
              <span className="tile-top">
                <span className="tile-name" title={r.key}>{r.key}</span>
                <span className="tile-arrow" aria-hidden="true"><ChevronRightIcon /></span>
              </span>
              <span className="tile-sub">{r.sessions.toLocaleString()} session{r.sessions === 1 ? "" : "s"} · last used {fmtAgo(r.last + 3600)}</span>
              <span className="tile-use">
                <b>{fmtTokens(r.tokens)}</b>
                <span className="tile-share"><ShareLine share={all ? r.tokens / all : 0} /></span>
              </span>
            </button>
          ))}
        </div>
        {!rows.length && <p className="ui-empty">No projects yet</p>}
      </section>
    </Screen>
  );
}

function ProjectDetail({ name, records, sessions, view, f, options, scrolled, onAllSessions, total }: {
  name: string;
  records: UsageRecord[];
  sessions: Session[];
  view: UsageRecord[];
  f: Filters;
  options: FilterOptions;
  scrolled: MutableRefObject<number>;
  onAllSessions: () => void;
  total: number;
}) {
  const mine = useMemo(() => view.filter((r) => projectOf(r) === name), [view, name]);
  const start = useMemo(() => rangeStart(f.range, records), [f.range, records]);
  const days = useMemo(() => daily(mine, start, "tokens"), [mine, start]);
  const row = useMemo(() => breakdown(mine, () => name)[0], [mine, name]);
  const models = useMemo(() => breakdown(mine, (r) => fmtModel(r.model) || "Unknown"), [mine]);
  const accounts = useMemo(() => accountTotals(mine), [mine]);
  // By the session's own project, like the page with all of them, so both list the same ones.
  const projectSessions = useMemo(
    () => mergeCopies(topSessions(view, sessions, "tokens", Infinity)).filter((s) => projectOf(s) === name),
    [view, sessions, name],
  );
  const [session, setSession] = useState<SessionRow | null>(null);
  const modP = usePages(models, 5);
  const accP = usePages(accounts, ACCOUNTS_PER_PAGE);
  const uses = useMemo(() => featureUse(mine, sessions), [mine, sessions]);
  // Same as Activity's "Tokens per day": a year of days, for this project.
  const perDay = useMemo(() => byDay(mine, "tokens"), [mine]);
  const years = useMemo(() => usageYears(mine), [mine]);
  const [year, setYear] = useState(() => new Date().getFullYear());
  if (!row) return <p className="ui-empty">No usage for this project yet.</p>;

  const dayCount = days.length;
  const facts = [
    { label: "Sessions", value: row.sessions.toLocaleString() },
    { label: "Tokens per session", value: fmtTokens(row.tokens / Math.max(1, row.sessions)) },
    { label: "Active days", value: `${row.activeDays} of ${dayCount}` },
    { label: "Main model", value: fmtModel(row.model) },
  ];

  const share = total ? Math.round((row.tokens / total) * 100) : 0;
  // The account with the most tokens here.
  const mainAccount = accounts[0];
  const tools = (["claude-code", "codex"] as const).filter((tool) => (tool === "claude-code" ? row.claude : row.codex) > 0);
  return (
    <>
      {tools.length === 1 ? (
        // One tool: one card, split 1/3 + 2/3. Left: label with the tool beside it, then the account. Right: the total.
        <div className="ui-stat ui-stat--hero detail-single">
          <div className="detail-single-who">
            <span className="detail-tool-name">
              Total tokens
              <span className="detail-tool-tag"><ToolTile tool={tools[0]} />{toolName(tools[0])}</span>
            </span>
            {mainAccount && (
              <span className="detail-who-account">
                <span>{mainAccount.profile}</span> · {mainAccount.account}{accounts.length > 1 ? ` +${accounts.length - 1}` : ""}
              </span>
            )}
          </div>
          {/* One line, centred: the total, then its share as squares. */}
          <div className="detail-total detail-total--inline">
            <b>{fmtTokens(row.tokens)}</b>
            <div><ShareRow share={share / 100} label={`${share}% of all projects`} /></div>
          </div>
        </div>
      ) : (
        // Both tools: the total, then one figure per tool. Each card: label and number on one line, the squares under it.
        <div className="grid-1-2">
          <div className="ui-stat ui-stat--hero detail-total detail-compact">
            <div className="detail-compact-head"><span>Total tokens</span><b>{fmtTokens(row.tokens)}</b></div>
            <ShareRow share={share / 100} label={`${share}% of all projects`} />
          </div>
          <div className="detail-tools">
            {tools.map((tool) => {
              const t = tool === "claude-code" ? row.claude : row.codex;
              const pct = row.tokens ? Math.round((t / row.tokens) * 100) : 0;
              return (
                <div key={tool} className="ui-stat ui-stat--hero detail-total detail-compact">
                  <div className="detail-compact-head">
                    <span className="detail-tool-name"><ToolTile tool={tool} />{toolName(tool)}</span>
                    <b>{fmtTokens(t)}</b>
                  </div>
                  <ShareRow share={pct / 100} label={`${pct}% of this project`} color={toolColor(tool)} />
                </div>
              );
            })}
          </div>
        </div>
      )}

      <Card
        title="Tokens per day"
        sub="Point at a day to see its tokens"
        actions={
          <Select aria-label="Year" value={year} onChange={(e) => setYear(Number(e.target.value))}>
            {years.map((y) => <option key={y} value={y}>{y}</option>)}
          </Select>
        }
      >
        <Calendar values={perDay} year={year} metric="tokens" />
      </Card>

      <div className="facts">
        {facts.map((x) => <Stat key={x.label} label={x.label} value={x.value} />)}
      </div>

      <section aria-label="Models, accounts, sessions and what this project uses" className="grid-3">
        <Card title="Models" sub="Tokens per model" actions={<Pager name="models" pages={modP} />}>
          <RankRows items={modP.items.map((d) => ({ key: d.key, value: d.tokens }))} total={row.tokens} metric="tokens" />
        </Card>
        <Card title="Accounts" sub="Tokens and share of the project" actions={<Pager name="accounts" pages={accP} />}>
          <AccountRows items={accP.items} total={row.tokens} />
        </Card>
        <TopSessions
          rows={projectSessions}
          title="Sessions"
          sub="Most tokens in one session"
          nameRow={sessionName}
          scrolled={scrolled}
          onPick={setSession}
          onAll={onAllSessions}
        />
        <Uses uses={uses} label="What this project uses" hooks={false} bare />
      </section>
      {session && (
        <SessionDialog row={session} records={view} multiMachine={options.machines.length > 1 && f.machine === ALL} local={options.local} onClose={() => setSession(null)} />
      )}
    </>
  );
}
