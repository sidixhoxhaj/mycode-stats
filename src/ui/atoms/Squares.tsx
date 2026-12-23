import { type ReactNode, type RefObject, useLayoutEffect, useRef, useState } from "react";

/** How many of `count` squares a percentage fills. Above zero fills at least one; the last only fills at 100. */
function filled(value: number, count: number): number {
  if (value <= 0) return 0;
  if (value >= 100) return count;
  return Math.min(count - 1, Math.max(1, Math.round((value * count) / 100)));
}

/**
 * A percentage (0–100) as a row of squares, filled from the left. Decorative: the caller writes the
 * number next to it and gives it to screen readers.
 */
export function Squares({ value, count = 10, color }: { value: number; count?: number; color?: string }) {
  const n = filled(value, count);
  return <SquareRow colors={Array.from({ length: count }, (_, i) => (i < n ? color ?? "var(--bar)" : null))} />;
}

/** One square per entry, in its colour; null is an empty one. */
export function SquareRow({ colors }: { colors: (string | null)[] }) {
  return (
    <span className="ui-squares" aria-hidden="true">
      {colors.map((c, i) => <i key={i} className={c ? "on" : undefined} style={c ? { background: c } : undefined} />)}
    </span>
  );
}

const COUNTS = [20, 25, 40, 50, 100];

/** For a full-width row: a wider one gets more squares, so they stay `max` pixels or smaller. */
function useSquareCount(max: number): [RefObject<HTMLDivElement | null>, number] {
  const ref = useRef<HTMLDivElement>(null);
  const [count, setCount] = useState(COUNTS[0]);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const fit = () => setCount(COUNTS.find((n) => el.clientWidth / n <= max) ?? COUNTS[COUNTS.length - 1]);
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(el);
    return () => ro.disconnect();
  }, [max]);
  return [ref, count];
}

/** Fills its container's width with small squares; `children` draws them for the count that fits. */
export function FitSquares({ max = 24, children }: { max?: number; children: (count: number) => ReactNode }) {
  const [ref, count] = useSquareCount(max);
  return <div ref={ref}>{children(count)}</div>;
}
