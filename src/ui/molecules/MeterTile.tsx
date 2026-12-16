import type { MouseEvent, ReactNode } from "react";
import { Meter } from "../atoms/Meter";

/** A labelled percentage with its bar, as in Plan limits. */
export function MeterTile({ label, pct, sub, color, warn, onMouseMove, onMouseLeave }: {
  label: string;
  /** null when there is no reading. */
  pct: number | null;
  sub: ReactNode;
  color?: string;
  warn?: boolean;
  onMouseMove?: (e: MouseEvent) => void;
  onMouseLeave?: () => void;
}) {
  return (
    <div className="ui-meter-tile" onMouseMove={onMouseMove} onMouseLeave={onMouseLeave}>
      <div className="ui-meter-tile-top">
        <span>{label}</span>
        <b className={warn ? "warn" : ""}>{pct === null ? "–" : `${Math.round(pct)}%`}</b>
      </div>
      <Meter value={pct ?? 0} label={label} color={color} />
      <em>{sub}</em>
    </div>
  );
}
