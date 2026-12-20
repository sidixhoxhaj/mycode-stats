import type { FormEventHandler, HTMLAttributes, ReactNode } from "react";

/**
 * White panel with a title, an optional line under it, and actions on the right. Every card in the
 * app is this component; `as` picks the element when a card is a form, a list or a radio group.
 */
export function Card({ title, sub, actions, children, className = "", label, as: Tag = "section", plain = false, ...rest }: {
  title?: ReactNode;
  sub?: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
  className?: string;
  /** Accessible name when the card has no visible title. */
  label?: string;
  as?: "section" | "div" | "ul" | "form";
  /** Title without the header band: for big charts and summaries that lead a page. */
  plain?: boolean;
  onSubmit?: FormEventHandler<HTMLFormElement>;
} & Omit<HTMLAttributes<HTMLElement>, "title" | "className" | "children" | "onSubmit">) {
  return (
    <Tag className={`ui-card${plain ? " ui-card--plain" : ""} ${className}`.trim()} aria-label={label} {...(rest as HTMLAttributes<HTMLElement>)}>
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
    </Tag>
  );
}
