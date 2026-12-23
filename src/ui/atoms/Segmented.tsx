import { useLayoutEffect, useRef, type ReactNode } from "react";

export interface SegmentOption<T extends string> {
  id: T;
  label: ReactNode;
}

/** A row of mutually exclusive choices, like a time range. */
export function Segmented<T extends string>({ label, options, value, onChange }: {
  label: string;
  options: SegmentOption<T>[];
  value: T;
  onChange: (v: T) => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  // The thumb goes where the chosen button is. A CSS transition starts from where it is now, so a quick
  // second choice turns it around midway. The first placement doesn't move.
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const place = () => {
      const on = el.querySelector<HTMLElement>('[aria-pressed="true"]');
      el.style.setProperty("--x", `${on?.offsetLeft ?? 0}px`);
      el.style.setProperty("--w", `${on?.offsetWidth ?? 0}px`);
    };
    place();
    const ro = new ResizeObserver(place);
    ro.observe(el);
    const raf = requestAnimationFrame(() => el.classList.add("placed"));
    return () => { ro.disconnect(); cancelAnimationFrame(raf); };
  }, [value, options.length]);
  return (
    <div className="ui-seg" role="group" aria-label={label} ref={ref}>
      <i aria-hidden="true" />
      {options.map((o) => (
        <button key={o.id} type="button" aria-pressed={o.id === value} onClick={() => onChange(o.id)}>
          {o.label}
        </button>
      ))}
    </div>
  );
}
