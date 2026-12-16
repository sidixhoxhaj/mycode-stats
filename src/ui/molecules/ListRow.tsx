import type { ReactNode } from "react";

/** A row with something on the left, a title and a line under it, and a value on the right. */
export function ListRow({ leading, title, sub, trailing, onClick, label }: {
  leading?: ReactNode;
  title: ReactNode;
  sub?: ReactNode;
  trailing?: ReactNode;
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
    </>
  );
  return onClick ? (
    <button type="button" className="ui-row" onClick={onClick} aria-label={label}>{body}</button>
  ) : (
    <div className="ui-row" role="group" aria-label={label}>{body}</div>
  );
}
