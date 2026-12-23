import type { ReactNode } from "react";

/** One figure with a label above and context below. `hero` is a big, wide one for the main figures. */
export function Stat({ label, value, sub, hero }: { label: string; value: ReactNode; sub?: ReactNode; hero?: boolean }) {
  return (
    <div className={`ui-stat${hero ? " ui-stat--hero" : ""}`}>
      <span>{label}</span>
      <b>{value}</b>
      {sub !== undefined && <em>{sub}</em>}
    </div>
  );
}
