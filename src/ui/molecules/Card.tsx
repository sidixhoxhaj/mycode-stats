import { type FormEventHandler, type HTMLAttributes, type ReactNode, createContext, useContext } from "react";

/** Cards inside a CardGroup have one heading level less than the group. */
const InGroup = createContext(false);

/** A heading over the cards that belong together, on a long page. */
export function CardGroup({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="card-group" aria-label={title}>
      <h2>{title}</h2>
      <InGroup.Provider value={true}>{children}</InGroup.Provider>
    </section>
  );
}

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
  const Title = useContext(InGroup) ? "h3" : "h2";
  return (
    <Tag className={`ui-card${plain ? " ui-card--plain" : ""} ${className}`.trim()} aria-label={label} {...(rest as HTMLAttributes<HTMLElement>)}>
      {(title || actions) && (
        <div className="ui-card-head">
          <div>
            {title && <Title>{title}</Title>}
            {sub !== undefined && <span className="sub">{sub}</span>}
          </div>
          {actions && <div className="ui-card-actions">{actions}</div>}
        </div>
      )}
      {children}
    </Tag>
  );
}
