import { Swatch } from "../atoms/Swatch";

export function Legend({ items }: { items: { label: string; color: string }[] }) {
  return (
    <div className="ui-legend">
      {items.map((i) => (
        <span key={i.label}>
          <Swatch color={i.color} />
          {i.label}
        </span>
      ))}
    </div>
  );
}
