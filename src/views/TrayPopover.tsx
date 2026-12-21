import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { api } from "../api";
import { type TraySummary, fmtAgo } from "../stats";
import { ToolTile } from "../ui";
import { OpenIcon, RefreshIcon, WarningIcon } from "../components/Icons";
import { ShareBar, toolColor, toolTextColor } from "../components/Charts";
import type { Tool } from "../types";

/** Sample numbers for the browser preview (?tray). */
const PREVIEW: TraySummary = {
  today: "18.4M",
  updated: Date.now() / 1000 - 120,
  pace: "You could hit your weekly limit on Wed",
  accounts: [
    { tool: "claude-code", profile: "Personal", account: "", email: "me@personal.dev", today: "9.1M", week: "61M", session: 39, limits: [] },
    { tool: "codex", profile: "Personal", account: "", email: "me@personal.dev", today: "2.2M", week: "12M", session: 12, limits: [] },
    { tool: "claude-code", profile: "Work", account: "", email: "me@work.example", today: "7.1M", week: "40M", session: null, limits: [] },
  ],
};

/** The 5-hour limit as a bar in the tool's colour, the percentage on it. */
function LimitMeter({ value, tool }: { value: number; tool: Tool }) {
  const v = Math.max(0, Math.min(100, Math.round(value)));
  return (
    <span className="tray-limit" role="meter" aria-valuenow={v} aria-valuemin={0} aria-valuemax={100} aria-label={`5-hour limit ${v}% used`}>
      <ShareBar share={v / 100} label={`${v}%`} color={toolColor(tool)} textColor={toolTextColor(tool)} />
    </span>
  );
}

/** The menu bar / tray popover: today's tokens, a weekly-limit warning and each account's 5-hour limit. The arrow opens the app. */
export function TrayPopover() {
  const [s, setS] = useState<TraySummary | null>(api.inTauri ? null : PREVIEW);
  const [, tick] = useState(0);
  // Refreshing: from the button press until new numbers arrive (or 20 s, if the read fails).
  const [busy, setBusy] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    api.getTraySummary().then((x) => x && setS(x)).catch(() => {});
    const stopSummary = api.onTraySummary((x) => { setS(x); setBusy(false); });
    // "Updated 2 min ago" is relative: refresh it each time the popover opens.
    const stopOpened = api.onTrayOpened(() => tick((n) => n + 1));
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") api.trayAction("hide").catch(() => {}); };
    window.addEventListener("keydown", onKey);
    return () => { stopSummary(); stopOpened(); window.removeEventListener("keydown", onKey); };
  }, []);

  // Size the window to the content.
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const fit = () => api.trayResize(Math.ceil(el.getBoundingClientRect().height)).catch(() => {});
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    if (!busy) return;
    const id = setTimeout(() => setBusy(false), 20_000);
    return () => clearTimeout(id);
  }, [busy]);
  const refresh = () => {
    setBusy(true);
    api.trayAction("refresh").catch(() => setBusy(false));
  };


  return (
    <div className="tray" ref={ref}>
      <header className="tray-head">
        <span className="ui-row-text">
          <span className="tray-title">
            MyCode Stats
            <button type="button" className="tray-open" onClick={() => api.trayAction("open")} aria-label="Open MyCode Stats" title="Open MyCode Stats">
              Open app<OpenIcon />
            </button>
          </span>
          <span>{busy ? "Refreshing…" : s ? `Updated ${fmtAgo(s.updated)}` : "Reading usage…"}</span>
        </span>
        {s && <b title="Tokens today, all devices">{s.today}</b>}
        <button type="button" className="tray-refresh" onClick={refresh} disabled={busy} aria-label="Refresh" title="Refresh">
          <span className={busy ? "spin" : ""}><RefreshIcon /></span>
        </button>
      </header>

      {s?.pace && (
        <p className="tray-pace" role="status"><WarningIcon />{s.pace}</p>
      )}

      {!!s?.accounts.length && (
        <section className="tray-accounts" aria-label="Accounts">
          <div className="tray-section-head"><b>Accounts</b><span>5-hour limit</span></div>
          {s.accounts.map((a) => (
            <div key={`${a.tool}|${a.email}`} className="tray-account">
              <ToolTile tool={a.tool} />
              <span className="ui-row-text"><span>{a.profile || a.email}</span><span>{a.email}</span></span>
              {a.session !== null ? <LimitMeter value={a.session} tool={a.tool} /> : <span className="tray-limit" title="No 5-hour limit reading for this account yet">
                  <span className="rank-track tray-nodata"><span>No data</span></span>
                </span>}
            </div>
          ))}
        </section>
      )}

    </div>
  );
}
