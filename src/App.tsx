import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api } from "./api";
import type { Dataset, LimitHook } from "./types";
import { ALL, type AccountId, type Filters, applyFilters, fmtAgo, traySummary } from "./stats";
import { weeklyPace } from "./insights";
import { platform } from "./ui";
import { Sidebar, VIEWS, type SidebarStatus, type ViewId } from "./components/Sidebar";
import { ShellContext } from "./components/Screen";
import { rangeLabel } from "./components/Filters";
import { Overview } from "./views/Overview";
import { Projects } from "./views/Projects";
import { Usage } from "./views/Usage";
import { Insights } from "./views/Insights";
import { SettingsView } from "./views/Settings";
import { Onboarding, needsOnboarding } from "./views/Onboarding";
import { UpdateBanner } from "./components/UpdateBanner";
import { useUpdates } from "./useUpdates";

const stored = <T extends string>(key: string, fallback: T, allowed: readonly string[]): T => {
  const v = localStorage.getItem(key);
  return v && allowed.includes(v) ? (v as T) : fallback;
};

export interface FilterOptions {
  accounts: AccountId[];
  machines: string[];
  profiles: string[];
  /** This device's name. */
  local: string;
  /** Any Codex usage or folder at all. Without it, Codex isn't mentioned. */
  hasCodex: boolean;
}

export default function App() {
  const [data, setData] = useState<Dataset | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [autoUpdates, setAutoUpdates] = useState(false);
  const [version, setVersion] = useState("");
  const [hooks, setHooks] = useState<LimitHook[]>([]);
  const [hookError, setHookError] = useState<string | null>(null);
  const [view, setView] = useState<ViewId>(() => stored("view", "overview", VIEWS.map((v) => v.id)));
  const [onboarding, setOnboarding] = useState(needsOnboarding);
  const [collapsed, setCollapsed] = useState(() => localStorage.getItem("sidebar") === "collapsed");
  const [f, setF] = useState<Filters>({ range: "30d", tool: "all", account: ALL, machine: ALL, project: ALL, profile: ALL });

  // Start on this device's usage, and follow it when the device is renamed (setup or Settings).
  const deviceName = useRef("");
  useEffect(() => {
    const now = data?.machine;
    const before = deviceName.current;
    if (!now || now === before) return;
    deviceName.current = now;
    setF((f) => (!before || f.machine === before ? { ...f, machine: now } : f));
  }, [data]);

  const load = useCallback(async (sync = true) => {
    setLoading(true);
    try {
      setData(await api.loadData(sync));
      setError(null);
    } catch (e) {
      setError(String(e));
    } finally {
      setLoading(false);
    }
  }, []);

  const reloadSettings = useCallback(() => {
    api.getSettings().then((s) => {
      setAutoUpdates(s.check_updates ?? true);
    });
    api.claudeLimitHooks().then(setHooks).catch(() => {});
  }, []);

  useEffect(() => {
    load(true);
    reloadSettings();
    api.appVersion().then(setVersion).catch(() => {});
  }, [load, reloadSettings]);

  const updates = useUpdates(autoUpdates);

  // Keep the menu bar / tray menu up to date (all synced devices, local time).
  useEffect(() => {
    if (!data) return;
    const p = weeklyPace(data.limits ?? [], data.records);
    const pace = p && p.pace >= 90 ? p.title : null;
    api.setTraySummary({ ...traySummary(data.records, data.limits ?? [], data.generated_at), pace }).catch(() => {});
  }, [data]);
  // The app's refresh timer (src-tauri, so it also runs with the window closed) and the tray
  // popover's refresh button.
  useEffect(() => api.onRefresh(() => load(true)), [load]);

  const go = (v: ViewId) => {
    setView(v);
    localStorage.setItem("view", v);
  };

  const toggleSidebar = useCallback(() => {
    setCollapsed((c) => {
      localStorage.setItem("sidebar", c ? "open" : "collapsed");
      return !c;
    });
  }, []);

  // Shortcuts: ⌘ on macOS, Ctrl elsewhere. Sidebar (⌃⌘S on macOS), refresh (R), settings (,).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const mod = platform === "macos" ? e.metaKey : e.ctrlKey;
      if (!mod) return;
      const k = e.key.toLowerCase();
      if (k === "s" && platform === "macos" && e.ctrlKey) toggleSidebar();
      else if (k === "r" && !(platform === "macos" && e.ctrlKey)) load(true);
      else if (k === ",") go("settings");
      else return;
      e.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [toggleSidebar, load]);

  const trackClaudeLimits = async () => {
    try {
      setHooks(await api.setClaudeLimitHooks(true));
      setHookError(null);
    } catch (e) {
      setHookError(String(e));
    }
  };

  const records = data?.records ?? [];
  const sessions = data?.sessions ?? [];
  const options: FilterOptions = useMemo(() => {
    // Accounts and profiles follow the device picked: only those with usage on it.
    const here = f.machine === ALL ? records : records.filter((r) => r.machine === f.machine);
    const accounts = [...new Map(here.map((r) => [`${r.tool}|${r.account}`, { tool: r.tool, account: r.account }])).values()]
      .sort((a, b) => a.account.localeCompare(b.account) || a.tool.localeCompare(b.tool));
    const seen = new Set(here.map((r) => r.profile));
    // Settings order first, then any profile only found in synced data.
    const profiles = [...(data?.profiles ?? []).filter((p) => seen.has(p)), ...[...seen].filter((p) => !data?.profiles.includes(p)).sort()];
    const machines = [...new Set([...records.map((r) => r.machine), ...(data?.machines ?? []).map((m) => m.name)])]
      .filter(Boolean)
      .sort((a, b) => Number(b === data?.machine) - Number(a === data?.machine) || a.localeCompare(b));
    const hasCodex = records.some((r) => r.tool === "codex") || !!data?.sources.some((s) => s.tool === "codex");
    return { accounts, machines, profiles, local: data?.machine ?? "", hasCodex };
  }, [records, f.machine, data?.profiles, data?.machines, data?.machine, data?.sources]);
  // An account or profile that isn't on the device picked no longer applies.
  useEffect(() => {
    if (!records.length) return;
    const lost: Partial<Filters> = {};
    if (f.account !== ALL && !options.accounts.some((a) => a.tool === f.tool && a.account === f.account)) Object.assign(lost, { tool: "all", account: ALL });
    if (f.profile !== ALL && !options.profiles.includes(f.profile)) lost.profile = ALL;
    if (Object.keys(lost).length) setF((cur) => ({ ...cur, ...lost }));
  }, [options, f.tool, f.account, f.profile, records.length]);
  const filtered = useMemo(() => applyFilters(records, f), [records, f]);
  // The device is the first filter: picking another one starts again from all its accounts.
  const set = (p: Partial<Filters>) =>
    setF((cur) => ({
      ...cur,
      ...(p.machine !== undefined && p.machine !== cur.machine ? { tool: "all" as const, account: ALL, profile: ALL } : {}),
      ...p,
    }));
  const syncProblem = !!(data?.sync.enabled && data.sync.error);
  const device = data?.machine ?? "";

  const status: SidebarStatus = useMemo(() => {
    const devices = data?.machines.length ?? 0;
    const accounts = new Set(records.map((r) => `${r.tool}|${r.account}`)).size;
    const sub = `${devices} device${devices === 1 ? "" : "s"} · ${accounts} account${accounts === 1 ? "" : "s"}`;
    if (error) return { tone: "warn", title: "Couldn't read usage", sub };
    if (syncProblem) return { tone: "warn", title: "Sync has a problem", sub };
    if (data?.sync.enabled && data.sync.last_push) return { tone: "ok", title: `Synced ${fmtAgo(data.sync.last_push)}`, sub };
    if (data) return { tone: "off", title: `Updated ${fmtAgo(data.generated_at)}`, sub };
    return { tone: "off", title: loading ? "Reading usage…" : "Not read yet", sub: "" };
  }, [data, records, error, syncProblem, loading]);

  const hasData = records.length > 0;
  const notices = (
    <>
      <UpdateBanner updates={updates} />
      {error && <div className="banner bad">{error}</div>}
      {syncProblem && <div className="banner bad">Sync: {data?.sync.error}</div>}
      {!error && data && !hasData && (
        <div className="banner">
          No Claude Code or Codex usage found on this device yet. Check the folders in Settings.
        </div>
      )}
    </>
  );

  if (onboarding) {
    return <Onboarding data={data} loading={loading} onLoad={() => load(true)} onDone={() => { setOnboarding(false); reloadSettings(); }} />;
  }

  return (
    <ShellContext.Provider value={{ notices, collapsed, onShowSidebar: toggleSidebar }}>
      <div className={`shell${collapsed ? " collapsed" : ""}`}>
        <Sidebar
          view={view}
          onView={go}
          device={device}
          rangeLabel={rangeLabel(f.range)}
          status={status}
          loading={loading}
          onRefresh={() => load(true)}
          onToggle={toggleSidebar}
        />
        <main className="content">
          {view === "overview" && (
            <Overview
              data={data}
              records={records}
              view={filtered}
              f={f}
              set={set}
              options={options}
              hooks={hooks}
              hookError={hookError}
              onTrackClaude={trackClaudeLimits}
            />
          )}
          {view === "usage" && <Usage data={data} records={records} sessions={sessions} f={f} set={set} options={options} />}
          {view === "projects" && <Projects records={records} sessions={sessions} f={f} set={set} options={options} />}
          {view === "insights" && <Insights data={data} records={records} />}
          {view === "settings" && (
            <SettingsView
              data={data}
              updates={updates}
              version={version}
              onSaved={(sync) => { reloadSettings(); load(sync); }}
              onSyncNow={() => load(true)}
              loading={loading}
            />
          )}
        </main>
      </div>
    </ShellContext.Provider>
  );
}
