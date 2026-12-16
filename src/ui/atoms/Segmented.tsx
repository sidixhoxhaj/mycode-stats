import type { ReactNode } from "react";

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
  return (
    <div className="ui-seg" role="group" aria-label={label}>
      {options.map((o) => (
        <button key={o.id} type="button" aria-pressed={o.id === value} onClick={() => onChange(o.id)}>
          {o.label}
        </button>
      ))}
    </div>
  );
}
