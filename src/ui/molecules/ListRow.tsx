import type { ReactNode } from "react";

/** A row with something on the left, a title and a line under it, and a value on the right. `below` spans the row under them. */
export function ListRow({ leading, title, sub, trailing, below, onClick, label }: {
  leading?: ReactNode;
  title: ReactNode;
  sub?: ReactNode;
  trailing?: ReactNode;
  below?: ReactNode;
  onClick?: () => void;
  label?: string;
}) {
  const body = (
    <>
      {leading}
      <span className="ui-row-text">
        <span>{title}</span>
        {sub !== undefined && <span>{sub}</span>}
      </span>
      {trailing !== undefined && <span className="ui-row-trail">{trailing}</span>}
      {below !== undefined && <span className="ui-row-below">{below}</span>}
    </>
  );
  return onClick ? (
    <button type="button" className="ui-row" onClick={onClick} aria-label={label}>{body}</button>
  ) : (
    <div className="ui-row" role="group" aria-label={label}>{body}</div>
  );
}
