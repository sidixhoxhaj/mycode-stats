import type { ReactNode } from "react";
import type { Session, Tokens, UsageRecord } from "../types";
import {
  type DetailRow, type SessionRow, featureDetail, fmtCost, fmtDuration, fmtSpan, fmtTokens, devicesOf, modelDetail, nameOf, resumeSession, sessionDetail, splitSquares,
  toolName,
} from "../stats";
import { dateText, dateTimeText } from "../locale";
import { Button, CopyCommand, Dialog, FitSquares, SquareRow } from "../ui";

// Dialogs behind a session, a model or an MCP server / skill on the Activity page.
// Layout: a row of key numbers, the token mix as one row of squares, then short lists in two columns.

const day = (ts: number) => dateText(new Date(ts * 1000), { day: "numeric", month: "short", year: "numeric" });
const when = (ts: number) => dateTimeText(new Date(ts * 1000), { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
const span = (a: number, b: number) => (a ? `${day(a)} – ${day(b)}` : "Not used");

function Stats({ items }: { items: [string, ReactNode][] }) {
  return (
    <dl className="detail-stats">
      {items.map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}
    </dl>
  );
}

/** Input, output, cache reads and writes, reasoning: one row of squares and a legend. */
function TokenMix({ parts }: { parts: Tokens }) {
  const rows = [
    { key: "Cache reads", value: parts.cache_read },
    { key: "Cache writes", value: parts.cache_write_5m + parts.cache_write_1h },
    { key: "Output", value: parts.output },
    { key: "Input", value: parts.input },
    { key: "Reasoning", value: parts.reasoning },
  ].filter((r) => r.value > 0);
  const total = rows.reduce((a, r) => a + r.value, 0);
  if (!total) return null;
  return (
    <section className="detail-mix" aria-label="Tokens by kind">
      <FitSquares max={16}>
        {(count) => <SquareRow colors={splitSquares(rows.map((r) => r.value), count).flatMap((n, i) => Array<string>(n).fill(`var(--mix-${i + 1})`))} />}
      </FitSquares>
      <ul>
        {rows.map((r, i) => (
          <li key={r.key}>
            <span className="detail-swatch" style={{ background: `var(--mix-${i + 1})` }} aria-hidden="true" />
            {r.key} <b>{fmtTokens(r.value)}</b>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** One kind of thing as a row: label on the left, items as chips with their amount. Hidden when empty. */
function Facet({ title, rows, unit = "count", max = 8 }: { title: string; rows: DetailRow[]; unit?: "tokens" | "count"; max?: number }) {
  if (!rows.length) return null;
  const rest = rows.slice(max);
  const amount = (v: number) => (unit === "tokens" ? fmtTokens(v) : v.toLocaleString());
  return (
    <div className="detail-facet">
      <dt>{title}</dt>
      <dd>
        {rows.slice(0, max).map((r) => (
          <span key={r.key} className="detail-chip">{r.key}<b>{amount(r.value)}</b></span>
        ))}
        {rest.length > 0 && (
          <span className="detail-chip detail-chip--more" title={rest.map((r) => `${r.key} ${amount(r.value)}`).join("\n")}>
            +{rest.length} more
          </span>
        )}
      </dd>
    </div>
  );
}

function Facets({ children }: { children: ReactNode }) {
  return <dl className="detail-facets">{children}</dl>;
}

function Sheet({ title, sub, meta = [], onClose, children }: {
  title: string;
  sub: string;
  /** Short facts under the subtitle: account, branch, device. */
  meta?: string[];
  onClose: () => void;
  children: ReactNode;
}) {
  return (
    <Dialog open wide onClose={onClose} title={title} body={sub} actions={<Button onClick={onClose}>Done</Button>}>
      {meta.length > 0 && <p className="detail-meta">{meta.map((m) => <span key={m}>{m}</span>)}</p>}
      {children}
    </Dialog>
  );
}

export function SessionDialog({ row, records, multiMachine, local, onClose }: {
  row: SessionRow;
  records: UsageRecord[];
  multiMachine: boolean;
  /** This device's name. */
  local: string;
  onClose: () => void;
}) {
  const d = sessionDetail(row, records);
  const calls = d.toolCalls.reduce((a, r) => a + r.value, 0);
  const meta = [
    nameOf(row) ? row.project : "",
    [row.profile, row.account].filter(Boolean).join(" · "),
    row.session?.git_branch ? `Branch ${row.session.git_branch}` : "",
    ...(multiMachine ? devicesOf(row, local) : []),
  ].filter(Boolean);
  const resume = resumeSession(row, local);
  return (
    <Sheet title={nameOf(row) || row.project || "(no folder)"} sub={`${toolName(row.tool)} · ${fmtSpan(row.start, row.end, "session")}`} meta={meta} onClose={onClose}>
      <Stats
        items={[
          ["Tokens", fmtTokens(row.tokens)],
          ["Cost", fmtCost(row.cost)],
          ["Duration", fmtDuration(row.end - row.start)],
          ["Requests", d.usage.requests.toLocaleString()],
        ]}
      />
      {resume && (
        <section className="detail-resume">
          <h3>Resume this session</h3>
          <p>{resume.note}</p>
          {resume.command && <CopyCommand text={resume.command} />}
        </section>
      )}
      <TokenMix parts={d.usage.parts} />
      <Facets>
        <Facet title="Models" rows={d.usage.models} unit="tokens" />
        <Facet title={`Tool calls (${calls.toLocaleString()})`} rows={d.toolCalls} />
        <Facet title="MCP servers" rows={d.mcp} />
        <Facet title="Skills" rows={d.skills} />
        <Facet title={`Subagents (${Math.round(row.subagentShare * 100)}% of tokens)`} rows={d.agents} />
        <Facet title="Commands" rows={d.commands} />
      </Facets>
    </Sheet>
  );
}

export function ModelDialog({ name, records, onClose }: { name: string; records: UsageRecord[]; onClose: () => void }) {
  const d = modelDetail(name, records);
  return (
    <Sheet title={name} sub={span(d.first, d.last)} onClose={onClose}>
      <Stats
        items={[
          ["Tokens", fmtTokens(d.tokens)],
          ["Cost", fmtCost(d.cost)],
          ["Requests", d.requests.toLocaleString()],
          ["Sessions", d.sessions.toLocaleString()],
        ]}
      />
      <TokenMix parts={d.parts} />
      <Facets>
        <Facet title="Projects" rows={d.projects} unit="tokens" />
        <Facet title="Accounts" rows={d.accounts} unit="tokens" />
        {d.devices.length > 1 && <Facet title="Devices" rows={d.devices} unit="tokens" />}
      </Facets>
    </Sheet>
  );
}

export function FeatureDialog({ kind, name, records, sessions, onClose }: {
  kind: "mcp" | "skills";
  name: string;
  records: UsageRecord[];
  sessions: Session[];
  onClose: () => void;
}) {
  const d = featureDetail(kind, name, records, sessions);
  return (
    <Sheet title={name} sub={`${kind === "mcp" ? "MCP server" : "Skill"}  ·  ${span(d.first, d.last)}`} onClose={onClose}>
      <Stats
        items={[
          [kind === "mcp" ? "Tool calls" : "Runs", d.count.toLocaleString()],
          ["Sessions", d.sessions.toLocaleString()],
          ["Per session", d.sessions ? (d.count / d.sessions).toFixed(1) : "—"],
          ["Projects", d.projects.length.toLocaleString()],
        ]}
      />
      <Facets>
        <Facet title="Projects" rows={d.projects} />
        <Facet title="Accounts" rows={d.accounts} />
        {d.devices.length > 1 && <Facet title="Devices" rows={d.devices} />}
      </Facets>
      {d.top.length > 0 && (
        <section className="detail-top">
          <h3>Sessions that used it most</h3>
          <ul>
            {d.top.slice(0, 5).map((t) => (
              <li key={t.key}>
                <span className="detail-name">{t.project}</span>
                <span className="detail-when">{when(t.start)}</span>
                <span className="detail-value">{t.count.toLocaleString()}</span>
              </li>
            ))}
          </ul>
        </section>
      )}
    </Sheet>
  );
}
