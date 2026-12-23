import type { MouseEvent, ReactNode } from "react";
import { FitSquares, Squares } from "../atoms/Squares";

/** A labelled percentage with its squares, as in Plan limits. */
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
        <b className={pct === null ? "none" : warn ? "warn" : ""}>{pct === null ? "–" : `${Math.round(pct)}%`}</b>
      </div>
      <div className="ui-meter-squares" role="meter" aria-label={label} aria-valuenow={pct === null ? 0 : Math.round(pct)} aria-valuemin={0} aria-valuemax={100} aria-valuetext={pct === null ? "No reading" : undefined}>
        <FitSquares>{(count) => <Squares value={pct ?? 0} count={count} color={color} />}</FitSquares>
      </div>
      <em>{sub}</em>
    </div>
  );
}
