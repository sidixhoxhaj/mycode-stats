import type { ReactNode, SelectHTMLAttributes } from "react";
import { ChevronDownIcon } from "../../components/Icons";

/** Pop-up button: a native select dressed as a toolbar pill. Give it an aria-label: only the choice is shown. */
export function Select({ children, ...rest }: SelectHTMLAttributes<HTMLSelectElement> & { children: ReactNode }) {
  return (
    <label className="ui-select">
      <select {...rest}>{children}</select>
      <ChevronDownIcon />
    </label>
  );
}

/** A table column header that filters the column: shows its name, or the choice once one is made. */
export function HeaderSelect({ label, chosen, children, ...rest }: SelectHTMLAttributes<HTMLSelectElement> & {
  label: string;
  /** Text of the choice; empty when nothing is filtered. */
  chosen: string;
  children: ReactNode;
}) {
  return (
    <label className={`ui-header-select${chosen ? " on" : ""}`} title={chosen || undefined}>
      <span>{chosen || label}</span>
      <ChevronDownIcon />
      <select {...rest} aria-label={`Filter by ${label.toLowerCase()}`}>{children}</select>
    </label>
  );
}
