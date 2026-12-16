import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { api } from "../api";
import { type TraySummary, fmtAgo } from "../stats";
import { ToolTile, platform } from "../ui";

/** Sample numbers for the browser preview (?tray). */
const PREVIEW: TraySummary = {
  today: "18.4M",
  updated: Date.now() / 1000 - 120,
  accounts: [
    { tool: "claude-code", profile: "Personal", account: "", email: "me@personal.dev", today: "9.1M", week: "61M", session: 39, limits: [] },
    { tool: "codex", profile: "Personal", account: "", email: "me@personal.dev", today: "2.2M", week: "12M", session: 12, limits: [] },
    { tool: "claude-code", profile: "Work", account: "", email: "me@work.example", today: "7.1M", week: "40M", session: null, limits: [] },
  ],
};

/** A small battery-style meter with the percentage on it. */
function LimitMeter({ value }: { value: number }) {
  const v = Math.max(0, Math.min(100, value));
  return (
    <span className="tray-meter" role="meter" aria-valuenow={v} aria-valuemin={0} aria-valuemax={100} aria-label={`5-hour limit ${v}% used`}>
      <i style={{ width: `${v}%` }} />
      <b>{v}%</b>
    </span>
  );
}

/** The menu bar / tray popover: today's tokens, each account's 5-hour limit, and the app's actions. */
export function TrayPopover() {
  const [s, setS] = useState<TraySummary | null>(api.inTauri ? null : PREVIEW);
  const [, tick] = useState(0);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    api.getTraySummary().then((x) => x && setS(x)).catch(() => {});
    const stopSummary = api.onTraySummary(setS);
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

  const hasLimits = !!s?.accounts.some((a) => a.session !== null);
  const quit = platform === "windows" ? "Exit" : "Quit MyCode Stats";

  return (
    <div className="tray" ref={ref}>
      <header className="tray-head">
        <span className="ui-row-text">
          <span>MyCode Stats</span>
          <span>{s ? `Updated ${fmtAgo(s.updated)}` : "Reading usage…"}</span>
        </span>
        {s && <b title="Tokens today, all devices">{s.today}</b>}
      </header>

      {!!s?.accounts.length && (
        <section className="tray-accounts" aria-label="Accounts">
          <div className="tray-section-head"><b>Accounts</b><span>{hasLimits ? "5-hour limit" : "Today"}</span></div>
          {s.accounts.map((a) => (
            <div key={`${a.tool}|${a.email}`} className="tray-account">
              <ToolTile tool={a.tool} />
              <span className="ui-row-text"><span>{a.profile || a.email}</span><span>{a.email}</span></span>
              {a.session !== null ? <LimitMeter value={a.session} /> : <span className="tray-today">{a.today}</span>}
            </div>
          ))}
        </section>
      )}

      <nav className="tray-actions">
        <button type="button" onClick={() => api.trayAction("open")}>Open MyCode Stats</button>
        <button type="button" onClick={() => api.trayAction("settings")}>Settings</button>
        <button type="button" onClick={() => api.trayAction("quit")}>{quit}</button>
      </nav>
    </div>
  );
}
