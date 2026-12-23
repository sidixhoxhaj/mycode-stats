import { type KeyboardEvent, useEffect, useLayoutEffect, useRef, useState } from "react";
import { api } from "../api";
import { type TrayAccount, type TraySummary, fmtAgo, fmtResets, fmtResetAt, toolName } from "../stats";
import { Squares, ToolTile } from "../ui";
import { platform } from "../ui/platform";
import { OpenIcon, PowerIcon, RefreshIcon } from "../components/Icons";
import type { Tool } from "../types";

/** Sample numbers for the browser preview (?tray). */
const now = Date.now() / 1000;
const PREVIEW: TraySummary = {
  today: "18.4M",
  updated: now - 120,
  accounts: [
    { tool: "claude-code", profile: "Personal", account: "", email: "me@personal.dev", today: "9.1M", week: "61M", session: 39, session_resets: now + 8040, week_used: 71, week_resets: now + 3 * 86400, has_limits: true, limits: [] },
    { tool: "codex", profile: "Personal", account: "", email: "me@personal.dev", today: "2.2M", week: "12M", session: 12, session_resets: now + 2400, week_used: 20, week_resets: now + 5 * 86400, has_limits: true, limits: [] },
    { tool: "claude-code", profile: "Work", account: "", email: "me@work.example", today: "7.1M", week: "40M", session: null, limits: [] },
  ],
};

/** Fill colour of a limit meter: the tool's colour, darker than the chart one so it shows on the track. */
const meterColor = (t: Tool) => (t === "claude-code" ? "var(--meter-claude)" : "var(--meter-codex)");

/**
 * One limit on one row: name, squares (10% each) in the tool's colour, then "39% · 1:35 PM" (when it resets).
 * A screen reader hears one meter ("5-hour limit, 39% used, resets in 2 h 14 min"), not the row's
 * parts; without a reading it hears the row's text ("5-hour, No data").
 */
function Meter({ label, name, used, resets, tool, idle }: {
  label: string;
  name: string;
  used: number | null;
  resets?: number | null;
  tool: Tool;
  idle: string;
}) {
  const v = used === null ? 0 : Math.max(0, Math.min(100, Math.round(used)));
  const known = used !== null && !!resets;
  const meta = !known ? idle : `${v}% · ${fmtResetAt(resets)}`;
  const spoken = known ? `${v}% used, ${fmtResets(resets)}` : idle;
  return (
    <div className="tray-meter" title={`${name}: ${spoken}`}>
      <span className="tray-meter-label" aria-hidden={known || undefined}>{label}</span>
      {known ? (
        <span className="tray-meter-track" role="meter" aria-label={name} aria-valuenow={v} aria-valuemin={0} aria-valuemax={100} aria-valuetext={spoken}>
          <Squares value={v} color={meterColor(tool)} />
        </span>
      ) : (
        <span className="tray-meter-track" aria-hidden="true"><Squares value={0} /></span>
      )}
      <span className={`tray-meter-meta${known ? "" : " idle"}`} aria-hidden={known || undefined}>{meta}</span>
    </div>
  );
}

function Account({ a }: { a: TrayAccount }) {
  // Readings exist, but the 5-hour window has ended: it's "Not in use" rather than unknown.
  const known = !!a.has_limits;
  const shown = a.email || a.profile || "Account";
  // Spoken: "Claude Code, Personal, me@personal.dev", so two "Personal" accounts differ.
  const spoken = [toolName(a.tool), a.email ? a.profile : "", shown].filter(Boolean).join(", ");
  return (
    <section className="tray-account" aria-label={spoken}>
      <div className="tray-account-head">
        <span aria-hidden="true"><ToolTile tool={a.tool} /></span>
        <h2 className="tray-account-name" title={a.email || undefined}>
          <span className="sr-only">{toolName(a.tool)}, {a.email && a.profile ? `${a.profile}, ` : ""}</span>
          {shown}
        </h2>
        {a.email && a.profile && <span className="tray-profile" aria-hidden="true">{a.profile}</span>}
      </div>
      <Meter label="5-hour" name="5-hour limit" used={a.session} resets={a.session_resets} tool={a.tool} idle={known ? "Not in use" : "No data"} />
      <Meter label="Week" name="Weekly limit" used={a.week_used ?? null} resets={a.week_resets} tool={a.tool} idle="No data" />
    </section>
  );
}

/** The menu bar / tray popover: each account's 5-hour and weekly limits, open and quit. */
export function TrayPopover() {
  const [s, setS] = useState<TraySummary | null>(api.inTauri ? null : PREVIEW);
  const [, tick] = useState(0);
  // Refreshing: from the button press until new numbers arrive (or 20 s, if the read fails).
  const [busy, setBusy] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    api.getTraySummary().then((x) => x && setS(x)).catch(() => {});
    const stopSummary = api.onTraySummary((x) => { setS(x); setBusy(false); });
    // "Updated 2 min ago" and the reset times are relative: refresh them each time the popover opens.
    // Focus moves into the popover, so the keys below work and Tab starts at the first button.
    const stopOpened = api.onTrayOpened(() => { tick((n) => n + 1); ref.current?.focus(); });
    ref.current?.focus();
    return () => { stopSummary(); stopOpened(); };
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
    if (busy) return;
    setBusy(true);
    api.trayAction("refresh").catch(() => setBusy(false));
  };

  // Escape closes; ⌘R / Ctrl+R refreshes; ⌘Q / Ctrl+Q quits.
  const onKeyDown = (e: KeyboardEvent) => {
    const mod = e.metaKey || e.ctrlKey;
    if (e.key === "Escape") api.trayAction("hide").catch(() => {});
    else if (mod && e.key.toLowerCase() === "r") { e.preventDefault(); refresh(); }
    else if (mod && e.key.toLowerCase() === "q") { e.preventDefault(); api.trayAction("quit").catch(() => {}); }
  };
  const mac = navigator.platform.toLowerCase().includes("mac");
  const key = (k: string) => (mac ? `⌘${k}` : `Ctrl+${k}`);
  const quitWord = platform === "windows" ? "Exit" : "Quit";

  return (
    <div className="tray" ref={ref} tabIndex={-1} onKeyDown={onKeyDown} aria-labelledby="tray-title">
      <header className="tray-head">
        <h1 className="tray-title" id="tray-title">Token Usage</h1>
        <span className="tray-updated" role="status">{busy ? "Refreshing…" : s ? `Updated ${fmtAgo(s.updated)}` : "Reading usage…"}</span>
        <button type="button" className="tray-icon-btn" onClick={refresh} aria-disabled={busy || undefined} aria-label="Refresh" aria-keyshortcuts={mac ? "Meta+R" : "Control+R"} title={`Refresh (${key("R")})`}>
          <span className={busy ? "spin" : ""}><RefreshIcon /></span>
        </button>
      </header>

      <div className="tray-list">
        {s && !s.accounts.length && <p className="tray-empty">No usage this week yet.</p>}
        {s?.accounts.map((a) => <Account key={`${a.tool}|${a.email}`} a={a} />)}
      </div>

      <footer className="tray-foot">
        <button type="button" className="tray-action" onClick={() => api.trayAction("open")}>
          <OpenIcon />Open Token Usage
        </button>
        {/* "Exit" is the Windows word for it, "Quit" the macOS one. */}
        <button type="button" className="tray-action" onClick={() => api.trayAction("quit")} aria-keyshortcuts={mac ? "Meta+Q" : "Control+Q"} title={`${quitWord} (${key("Q")})`}>
          <PowerIcon />{quitWord}
        </button>
      </footer>
    </div>
  );
}
