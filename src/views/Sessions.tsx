import { useEffect, useMemo, useRef, useState } from "react";
import type { Session, Tool, UsageRecord } from "../types";
import { ALL, type Filters, type SessionRow, devicesOf, fmtModel, fmtTokens, mergeCopies, nameOf, toolName, topSessions } from "../stats";
import { useTooltip } from "../components/Charts";
import { SessionDialog } from "../components/Details";
import { AccountPicker, DevicePicker } from "../components/Filters";
import { ChevronDownIcon, ChevronLeftIcon, SearchIcon } from "../components/Icons";
import { Screen } from "../components/Screen";
import type { FilterOptions } from "../App";
import { numericDateTime } from "../locale";
import { Card, HeaderSelect, IconButton, PageNav, ToolTile, usePages } from "../ui";

const PER_PAGE = 25;
const NO_FOLDER = "(no folder)";
interface Sort {
  by: "started" | "tokens";
  /** Newest or most first. */
  down: boolean;
}

const projectOf = (s: SessionRow) => s.project || NO_FOLDER;
const modelOf = (s: SessionRow) => fmtModel(s.model) || "Unknown";

const started = (ts: number) => numericDateTime(new Date(ts * 1000));

/** What the search looks at: everything a row stands for, plus its branch. */
const searchText = (s: SessionRow) =>
  [nameOf(s), projectOf(s), modelOf(s), toolName(s.tool), s.account, s.profile, ...devicesOf(s), s.session?.git_branch ?? ""].join("\n").toLowerCase();

/** A column header that sorts: a click picks the column, another turns the order around. */
function SortHeader({ label, by, className, sort, onSort }: { label: string; by: Sort["by"]; className: string; sort: Sort; onSort: (s: Sort) => void }) {
  const on = sort.by === by;
  return (
    <th scope="col" className={className} aria-sort={on ? (sort.down ? "descending" : "ascending") : "none"}>
      <button type="button" className={`sort-header${on ? " on" : ""}${on && !sort.down ? " up" : ""}`} onClick={() => onSort({ by, down: on ? !sort.down : true })}>
        {label}
        <ChevronDownIcon />
      </button>
    </th>
  );
}

/** Every session, opened from Activity's Top sessions or a project's Sessions card. Only the rows of one page are drawn. */
export function Sessions({ records, sessions, f, set, options, area, from, only, onBack }: {
  /** All of them: a row lists every device that has the session, whichever is picked. */
  records: UsageRecord[];
  sessions: Session[];
  f: Filters;
  set: (p: Partial<Filters>) => void;
  options: FilterOptions;
  /** The area it was opened in, for the way it slides in and out. */
  area: string;
  /** The page the back button returns to. */
  from: string;
  /** Only this project's sessions, without the Project column. */
  only?: string;
  onBack: () => void;
}) {
  const [sort, setSort] = useState<Sort>({ by: "started", down: true });
  const [project, setProject] = useState(ALL);
  const [model, setModel] = useState(ALL);
  const [tool, setTool] = useState<Tool | typeof ALL>(ALL);
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState<SessionRow | null>(null);
  const tip = useTooltip();
  const every = useMemo(() => mergeCopies(topSessions(records, sessions, "tokens", Infinity)), [records, sessions]);
  // Device and account are the app's own filters, shared with the other pages.
  const rows = useMemo(
    () => every.filter((r) =>
      (f.machine === ALL || devicesOf(r).includes(f.machine)) &&
      (f.tool === "all" || r.tool === f.tool) &&
      (f.account === ALL || r.account === f.account) &&
      (f.profile === ALL || r.profile === f.profile)),
    [every, f.machine, f.tool, f.account, f.profile],
  );
  const names = (of: (r: SessionRow) => string) => [...new Set(rows.map(of))].sort((a, b) => a.localeCompare(b));
  const projects = useMemo(() => names(projectOf), [rows]);
  const models = useMemo(() => names(modelOf), [rows]);
  // A project or model that isn't on the device or account picked no longer applies.
  const inProject = only ?? (projects.includes(project) ? project : ALL);
  // The Tool column is only there when both tools were used at all, so it doesn't come and go with a filter.
  const bothTools = useMemo(() => new Set(every.map((r) => r.tool)).size > 1, [every]);
  const withModel = models.includes(model) ? model : ALL;
  const shown = useMemo(() => {
    const words = query.toLowerCase().split(/\s+/).filter(Boolean);
    const mine = rows.filter((r) => {
      if (inProject !== ALL && projectOf(r) !== inProject) return false;
      if (tool !== ALL && r.tool !== tool) return false;
      if (withModel !== ALL && modelOf(r) !== withModel) return false;
      if (!words.length) return true;
      const text = searchText(r);
      return words.every((w) => text.includes(w));
    });
    const of = (r: SessionRow) => (sort.by === "tokens" ? r.tokens : r.start);
    return mine.sort((a, b) => (sort.down ? of(b) - of(a) : of(a) - of(b)));
  }, [rows, inProject, withModel, tool, sort, query]);
  const pages = usePages(shown, PER_PAGE);

  // Another list starts at its first page, and every page at its top.
  const goFirst = useRef(pages.go);
  goFirst.current = pages.go;
  useEffect(() => { goFirst.current(0); }, [inProject, withModel, tool, sort, query, f.machine, f.account, f.tool, f.profile]);
  const list = useRef<HTMLTableElement>(null);
  useEffect(() => { list.current?.closest(".sessions-card")?.scrollTo({ top: 0 }); }, [pages.page, inProject, withModel, tool, sort, query, f.machine, f.account, f.tool, f.profile]);

  return (
    <Screen
      area={area}
      depth={2}
      title="Sessions"
      sub={`${only ? `${only} · ` : ""}${shown.length.toLocaleString()} session${shown.length === 1 ? "" : "s"} · all time`}
      leading={<IconButton label={`Back to ${from}`} onClick={onBack}><ChevronLeftIcon /></IconButton>}
      controls={
        <>
          <label className="search-field">
            <SearchIcon />
            <input
              type="search"
              aria-label="Search sessions"
              placeholder="Search"
              title="Name, project, model, tool, branch, account or device"
              spellCheck={false}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </label>
        </>
      }
    >
      <Card label="All sessions" className="sessions-card">
        <table className="sessions-table" ref={list}>
          <thead>
            <tr>
              <th scope="col" className="col-name">Session</th>
              {bothTools && (
                <th scope="col" className="col-tool">
                  <HeaderSelect label="Tool" chosen={tool === ALL ? "" : toolName(tool)} value={tool} onChange={(e) => setTool(e.target.value as Tool | typeof ALL)}>
                    <option value={ALL}>All tools</option>
                    <option value="claude-code">{toolName("claude-code")}</option>
                    <option value="codex">{toolName("codex")}</option>
                  </HeaderSelect>
                </th>
              )}
              {!only && (
                <th scope="col" className="col-project">
                  <HeaderSelect label="Project" chosen={inProject === ALL ? "" : inProject} value={inProject} onChange={(e) => setProject(e.target.value)}>
                    <option value={ALL}>All projects</option>
                    {projects.map((p) => <option key={p} value={p}>{p}</option>)}
                  </HeaderSelect>
                </th>
              )}
              <th scope="col" className="col-account"><AccountPicker header f={f} set={set} profiles={options.profiles} accounts={options.accounts} /></th>
              <th scope="col" className="col-model">
                <HeaderSelect label="Model" chosen={withModel === ALL ? "" : withModel} value={withModel} onChange={(e) => setModel(e.target.value)}>
                  <option value={ALL}>All models</option>
                  {models.map((m) => <option key={m} value={m}>{m}</option>)}
                </HeaderSelect>
              </th>
              <SortHeader label="Started" by="started" className="col-started" sort={sort} onSort={setSort} />
              <SortHeader label="Tokens" by="tokens" className="col-tokens num" sort={sort} onSort={setSort} />
              <th scope="col" className="col-device"><DevicePicker header f={f} set={set} machines={options.machines} local={options.local} /></th>
            </tr>
          </thead>
          <tbody>
            {pages.items.map((s) => {
              const devices = devicesOf(s, f.machine === ALL ? options.local : f.machine);
              return (
                <tr key={s.key} onClick={() => { tip.hide(); setOpen(s); }}>
                  <td>
                    {/* The row is for the mouse; the name is the button for the keyboard. */}
                    <button type="button" aria-haspopup="dialog" title={nameOf(s) || undefined} aria-label={`${nameOf(s) || "Untitled"}, ${projectOf(s)}: details`}>
                      <span className={nameOf(s) ? undefined : "untitled"}>{nameOf(s) || "Untitled"}</span>
                    </button>
                  </td>
                  {bothTools && <td><ToolTile tool={s.tool} /></td>}
                  {!only && <td title={projectOf(s)}>{projectOf(s)}</td>}
                  <td title={s.account}>{s.account || "Unknown"}</td>
                  <td title={modelOf(s)}>{modelOf(s)}</td>
                  <td>{started(s.start)}</td>
                  <td className="num strong">{fmtTokens(s.tokens)}</td>
                  <td
                    aria-label={devices.join(", ")}
                    onMouseMove={devices.length > 1 ? (e) => tip.show(e, <><b>On {devices.length} devices</b>{devices.map((d) => <div key={d}>{d}</div>)}</>) : undefined}
                    onMouseLeave={tip.hide}
                  >
                    {devices[0]}{devices.length > 1 && <span className="more-devices">+{devices.length - 1}</span>}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        {!shown.length && <p className="ui-empty">{rows.length ? "No sessions match" : "No sessions yet"}</p>}
        {tip.node}
      </Card>
      <div className="all-sessions-nav"><PageNav name="Session" pages={pages} /></div>
      {open && <SessionDialog row={open} records={records} multiMachine={options.machines.length > 1} local={options.local} onClose={() => setOpen(null)} />}
    </Screen>
  );
}
