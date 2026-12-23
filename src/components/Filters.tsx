import type { ChangeEvent } from "react";
import type { AccountId, Range } from "../stats";
import { ALL, type Filters, toolName } from "../stats";
import type { Tool } from "../types";
import { HeaderSelect, Segmented, Select } from "../ui";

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

/**
 * One pop-up for both profiles and accounts, as both narrow the same data. An account is a login in
 * one tool: the same email in Claude Code and Codex is two, each with its own plan and limits.
 */
export function AccountPicker({ f, set, profiles, accounts, header = false }: {
  f: Filters;
  set: (p: Partial<Filters>) => void;
  profiles: string[];
  accounts: AccountId[];
  /** As a table column header instead of a menu. */
  header?: boolean;
}) {
  if (accounts.length < 2 && profiles.length < 2) return header ? <>Account</> : null;
  const value = f.profile !== ALL ? `p:${f.profile}` : f.account !== ALL ? `a:${f.tool}|${f.account}` : "";
  const manyTools = new Set(accounts.map((a) => a.tool)).size > 1;
  const onChange = (e: ChangeEvent<HTMLSelectElement>) => {
    const v = e.target.value;
    const cut = v.indexOf("|");
    set(v.startsWith("a:")
      ? { profile: ALL, tool: v.slice(2, cut) as Tool, account: v.slice(cut + 1) }
      : { profile: v.startsWith("p:") ? v.slice(2) : ALL, tool: "all", account: ALL });
  };
  const choices = (
    <>
      <option value="">All accounts</option>
      {profiles.length > 1 && (
        <optgroup label="Profiles">
          {profiles.map((p) => <option key={p} value={`p:${p}`}>{p}</option>)}
        </optgroup>
      )}
      <optgroup label="Accounts">
        {accounts.map((a) => (
          <option key={`${a.tool}|${a.account}`} value={`a:${a.tool}|${a.account}`}>
            {manyTools ? `${toolName(a.tool)} · ` : ""}{a.account || "Unknown account"}
          </option>
        ))}
      </optgroup>
    </>
  );
  if (!header) return <Select aria-label="Account" value={value} onChange={onChange}>{choices}</Select>;
  const chosen = f.profile !== ALL ? f.profile : f.account !== ALL ? f.account || "Unknown account" : "";
  return <HeaderSelect label="Account" chosen={chosen} value={value} onChange={onChange}>{choices}</HeaderSelect>;
}

/** Which device's usage to show. Starts on this device; hidden with only one device. */
export function DevicePicker({ f, set, machines, local, header = false }: {
  f: Filters;
  set: (p: Partial<Filters>) => void;
  machines: string[];
  /** This device's name. */
  local: string;
  /** As a table column header instead of a menu. */
  header?: boolean;
}) {
  if (machines.length < 2) return header ? <>Device</> : null;
  const onChange = (e: ChangeEvent<HTMLSelectElement>) => set({ machine: e.target.value });
  const choices = (
    <>
      <option value={ALL}>All devices</option>
      {machines.map((m) => <option key={m} value={m}>{m === local ? `${m} (this device)` : m}</option>)}
    </>
  );
  if (!header) return <Select aria-label="Device" value={f.machine} onChange={onChange}>{choices}</Select>;
  return <HeaderSelect label="Device" chosen={f.machine === ALL ? "" : f.machine} value={f.machine} onChange={onChange}>{choices}</HeaderSelect>;
}
