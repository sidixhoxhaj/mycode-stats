import type { ReactNode } from "react";

/** White panel with a title, an optional line under it, and actions on the right. */
export function Card({ title, sub, actions, children, className = "", label }: {
  title?: ReactNode;
  sub?: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
  className?: string;
  /** Accessible name when the card has no visible title. */
  label?: string;
}) {
  return (
    <section className={`ui-card ${className}`} aria-label={label}>
      {(title || actions) && (
        <div className="ui-card-head">
          <div>
            {title && <h2>{title}</h2>}
            {sub !== undefined && <span className="sub">{sub}</span>}
          </div>
          {actions && <div className="ui-card-actions">{actions}</div>}
        </div>
      )}
      {children}
    </section>
  );
}
