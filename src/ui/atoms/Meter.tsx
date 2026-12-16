/** Horizontal bar showing a share, 0–100. */
export function Meter({ value, label, color, small }: { value: number; label: string; color?: string; small?: boolean }) {
  const v = Math.max(0, Math.min(100, value));
  return (
    <div className={`ui-meter${small ? " ui-meter--small" : ""}`} role="progressbar" aria-label={label} aria-valuenow={Math.round(v)} aria-valuemin={0} aria-valuemax={100}>
      <i style={{ width: `${v}%`, background: color }} />
    </div>
  );
}
