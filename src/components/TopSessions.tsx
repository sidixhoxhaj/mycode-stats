import { type MutableRefObject, useLayoutEffect, useMemo, useRef } from "react";
import { type SessionRow, fmtTokens } from "../stats";
import { Card, Pager, pressable, usePages } from "../ui";
import { PickHint, useTooltip } from "./Charts";
import { ChevronRightIcon } from "./Icons";

/** This many sessions, then a "View all" row. Together they fill two pages of five. */
const TOP_SESSIONS = 9;

/** Card with the biggest sessions and a way to all of them (Activity, and each project). */
export function TopSessions({ rows, title, sub, nameRow, scrolled, onPick, onAll }: {
  /** Every session, most tokens first. */
  rows: SessionRow[];
  title: string;
  sub: string;
  nameRow: (row: SessionRow) => string;
  /** Where the page was when "View all" was clicked; coming back returns there. */
  scrolled: MutableRefObject<number>;
  onPick: (row: SessionRow) => void;
  /** Opens the list of all sessions; without it the card pages through them itself. */
  onAll?: () => void;
}) {
  // null is the "View all" row, only there when the card doesn't already show every session.
  const top = useMemo<(SessionRow | null)[]>(
    () => (onAll && rows.length > TOP_SESSIONS ? [...rows.slice(0, TOP_SESSIONS), null] : rows),
    [rows, onAll],
  );
  const pages = usePages(top, 5);
  const tip = useTooltip(true);
  const list = useRef<HTMLUListElement>(null);
  useLayoutEffect(() => {
    if (scrolled.current) list.current?.closest(".scroll")?.scrollTo(0, scrolled.current);
    scrolled.current = 0;
  }, [scrolled]);

  return (
    <Card title={title} sub={sub} actions={<Pager name={title.toLowerCase()} pages={pages} />}>
      <ul className="sessions-list use-list" ref={list} onMouseLeave={tip.hide}>
        {pages.items.map((s) => s === null ? (
          <li key="all" className="view-all" onMouseMove={tip.hide}>
            <button
              type="button"
              onClick={() => {
                scrolled.current = list.current?.closest(".scroll")?.scrollTop ?? 0;
                onAll?.();
              }}
            >
              <span>View all {rows.length.toLocaleString()} sessions</span>
              <ChevronRightIcon />
            </button>
          </li>
        ) : (
          <li
            key={s.key}
            {...pressable(() => { tip.hide(); onPick(s); }, `${nameRow(s)}, ${fmtTokens(s.tokens)} tokens: details`)}
            onMouseMove={(e) => tip.show(e, <PickHint name={nameRow(s)} amount={`${fmtTokens(s.tokens)} tokens`} />)}
          >
            {/* One line: date, length and device are in the details. */}
            <span className="ui-row-text"><span>{nameRow(s)}</span></span>
            <b>{fmtTokens(s.tokens)}</b>
          </li>
        ))}
        {!top.length && <p className="ui-empty">No sessions yet</p>}
        {tip.node}
      </ul>
    </Card>
  );
}
