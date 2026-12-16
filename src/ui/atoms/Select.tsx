import type { ReactNode, SelectHTMLAttributes } from "react";
import { ChevronDownIcon } from "../../components/Icons";

/** Pop-up button: a native select dressed as a toolbar pill, with an optional "Label:" prefix. */
export function Select({ prefix, children, ...rest }: SelectHTMLAttributes<HTMLSelectElement> & { prefix?: string; children: ReactNode }) {
  return (
    <label className="ui-select">
      {prefix && <span>{prefix}</span>}
      <select {...rest}>{children}</select>
      <ChevronDownIcon />
    </label>
  );
}
