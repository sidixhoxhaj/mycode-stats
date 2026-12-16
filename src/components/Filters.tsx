import type { Range } from "../stats";
import { ALL, type Filters } from "../stats";
import { Segmented, Select } from "../ui";

const RANGES: { id: Range; label: string }[] = [
  { id: "7d", label: "7 days" },
  { id: "30d", label: "30 days" },
  { id: "90d", label: "90 days" },
];

export const RANGE_DAYS: Partial<Record<Range, number>> = { "7d": 7, "30d": 30, "90d": 90, "1y": 365 };

export function rangeLabel(r: Range): string {
  return r === "all" ? "All time" : `Last ${RANGE_DAYS[r]} days`;
}

export function RangePicker({ f, set }: { f: Filters; set: (p: Partial<Filters>) => void }) {
  return <Segmented label="Time range" options={RANGES} value={f.range} onChange={(range) => set({ range })} />;
}

/** One pop-up for both profiles and accounts, as both narrow the same data. */
export function AccountPicker({ f, set, profiles, accounts }: {
  f: Filters;
  set: (p: Partial<Filters>) => void;
  profiles: string[];
  accounts: string[];
}) {
  if (accounts.length < 2 && profiles.length < 2) return null;
  const value = f.profile !== ALL ? `p:${f.profile}` : f.account !== ALL ? `a:${f.account}` : "";
  return (
    <Select
      prefix="Account:"
      value={value}
      onChange={(e) => {
        const v = e.target.value;
        set({ profile: v.startsWith("p:") ? v.slice(2) : ALL, account: v.startsWith("a:") ? v.slice(2) : ALL });
      }}
    >
      <option value="">All accounts</option>
      {profiles.length > 1 && (
        <optgroup label="Profiles">
          {profiles.map((p) => <option key={p} value={`p:${p}`}>{p}</option>)}
        </optgroup>
      )}
      <optgroup label="Accounts">
        {accounts.map((a) => <option key={a} value={`a:${a}`}>{a}</option>)}
      </optgroup>
    </Select>
  );
}

/** Which device's usage to show. Starts on this device; hidden with only one device. */
export function DevicePicker({ f, set, machines, local }: {
  f: Filters;
  set: (p: Partial<Filters>) => void;
  machines: string[];
  /** This device's name; empty in the phone app. */
  local: string;
}) {
  if (machines.length < 2) return null;
  return (
    <Select prefix="Device:" value={f.machine} onChange={(e) => set({ machine: e.target.value })}>
      <option value={ALL}>All devices</option>
      {machines.map((m) => <option key={m} value={m}>{m === local ? `${m} (this device)` : m}</option>)}
    </Select>
  );
}
