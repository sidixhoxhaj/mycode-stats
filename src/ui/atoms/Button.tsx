import type { ButtonHTMLAttributes, ReactNode } from "react";

/** `danger`: red text, for a dialog's destructive choice. `destructive`: filled red, for a danger zone. */
type Variant = "primary" | "secondary" | "tinted" | "danger" | "destructive" | "plain";

/** Push button. Primary is the one main action on a screen. */
export function Button({ variant = "secondary", className = "", ...rest }: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: Variant }) {
  return <button type="button" className={`ui-btn ui-btn--${variant} ${className}`} {...rest} />;
}

/** Small round button with only an icon. `label` is read out by screen readers. */
export function IconButton({ label, children, ...rest }: ButtonHTMLAttributes<HTMLButtonElement> & { label: string; children: ReactNode }) {
  return (
    <button type="button" className="ui-icon-btn" aria-label={label} title={label} {...rest}>
      {children}
    </button>
  );
}
