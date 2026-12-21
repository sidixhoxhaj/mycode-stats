import type { Dataset, LimitHook, Settings, SupabaseOverview, SupabaseProject, UpdateInfo, UpdateProgress } from "./types";
import type { TraySummary } from "./stats";
import type { SystemFormats } from "./locale";

const inTauri = typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

async function call<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  const { invoke } = await import("@tauri-apps/api/core");
  return invoke<T>(cmd, args);
}

const demoSettings: Settings = {
  auto_detect: true,
  claude_dirs: [],
  codex_dirs: [],
  machine_name: "demo-mac",
  sync_enabled: false,
  supabase: { url: "", key: "" },
  refresh_minutes: 10,
  profiles: { profiles: ["Personal", "Work"], default_profile: "Personal", rules: [] },
};

/**
 * Browser preview only: ?sync=off shows a signed-out device (its sync project still connected),
 * ?sync=none a device where sync was never set up, ?sync=paused sync turned off here while
 * still signed in.
 */
function previewSync(): "off" | "none" | "paused" | null {
  const v = new URLSearchParams(window.location.search).get("sync");
  return v === "off" || v === "none" || v === "paused" ? v : null;
}

/** Listens to an app event. Returns a function that stops listening. */
function on<T>(event: string, fn: (payload: T) => void): () => void {
  if (!inTauri) return () => {};
  let stop = () => {};
  let stopped = false;
  import("@tauri-apps/api/event").then(({ listen }) =>
    listen<T>(event, (e) => fn(e.payload)).then((un) => {
      if (stopped) un();
      else stop = un;
    }),
  );
  return () => { stopped = true; stop(); };
}

export const api = {
  inTauri,
  async appVersion(): Promise<string> {
    if (!inTauri) return "dev";
    return (await call<{ version: string }>("app_info")).version;
  },
  /** A newer release, or null. Asks GitHub for the latest version; sends nothing else. */
  async checkUpdate(): Promise<UpdateInfo | null> {
    if (!inTauri) return null;
    return call<UpdateInfo | null>("check_update");
  },
  /** Downloads, checks the signature, installs and restarts the app. */
  async installUpdate(onProgress: (p: UpdateProgress) => void): Promise<void> {
    const { Channel } = await import("@tauri-apps/api/core");
    const progress = new Channel<UpdateProgress>();
    progress.onmessage = onProgress;
    await call<void>("install_update", { progress });
  },
  async loadData(sync: boolean): Promise<Dataset> {
    if (inTauri) return call<Dataset>("load_data", { sync });
    // Browser preview (npm run dev): load sample data if present.
    const r = await fetch("/demo.json");
    if (!r.ok) throw new Error("Run inside the app, or add public/demo.json for a browser preview.");
    const d: Dataset = await r.json();
    if (!previewSync()) return d;
    // ?sync=…: what the app shows without sync here, only this device's usage.
    const mine = <T extends { machine: string }>(rows: T[]) => rows.filter((x) => x.machine === d.machine);
    return {
      ...d,
      records: mine(d.records),
      sessions: mine(d.sessions),
      machines: d.machines.filter((m) => m.local),
      sync: { ...d.sync, enabled: false, signed_in_as: previewSync() === "paused" ? d.sync.signed_in_as : null, last_push: 0 },
    };
  },
  async getSettings(): Promise<Settings> {
    if (inTauri) return call<Settings>("get_settings");
    // Browser preview: signed in to sync when the sample data is (make-demo-logs.py --add-sync).
    const d = await fetch("/demo.json").then((r) => (r.ok ? r.json() : null)).catch(() => null);
    const mode = previewSync();
    if (!d?.sync?.enabled || mode === "none") return demoSettings;
    const supabase = { url: "https://demo.supabase.co", key: "demo" };
    return { ...demoSettings, machine_name: d.machine, sync_enabled: !mode, supabase };
  },
  async saveSettings(settings: Settings): Promise<void> {
    if (inTauri) await call("save_settings", { settings });
  },
  async signIn(email: string, password: string): Promise<string> {
    if (!inTauri) throw new Error("Only available in the app.");
    return call<string>("sign_in", { email, password });
  },
  // ---- setting up a Supabase project with an access token (never stored) ----
  async supabaseOverview(token: string): Promise<SupabaseOverview> {
    if (!inTauri) throw new Error("Only available in the app.");
    return call<SupabaseOverview>("supabase_overview", { token });
  },
  /** One project from its URL or reference, for a token scoped to projects. */
  async supabaseProject(token: string, project: string): Promise<SupabaseProject> {
    return call<SupabaseProject>("supabase_project", { token, project });
  },
  async supabaseCreateProject(token: string, org: string, name: string, region: string): Promise<string> {
    return call<string>("supabase_create_project", { token, org, name, region });
  },
  async supabaseWaitReady(token: string, reference: string): Promise<void> {
    await call("supabase_wait_ready", { token, reference });
  },
  async supabaseAddTables(token: string, reference: string): Promise<void> {
    await call("supabase_add_tables", { token, reference });
  },
  /** Keys, sign-ups and the sync account; saves the project, turns sync on and signs in. */
  async supabaseFinish(token: string, reference: string, createdHere: boolean, email: string, password: string): Promise<string> {
    return call<string>("supabase_finish", { token, reference, createdHere, email, password });
  },
  async signOut(): Promise<void> {
    if (inTauri) await call("sign_out");
  },
  async deleteMachineData(): Promise<void> {
    if (inTauri) await call("delete_machine_data");
  },
  /** Removes another device and its synced usage from the sync project. */
  async removeDevice(name: string): Promise<void> {
    if (inTauri) await call("remove_device", { name });
  },
  /** Deletes this device's saved usage history; what's still in the logs comes back. */
  async clearHistory(): Promise<void> {
    if (inTauri) await call("clear_history");
  },
  /** Whether each Claude Code folder saves its plan limits for the app. */
  async claudeLimitHooks(): Promise<LimitHook[]> {
    return inTauri ? call<LimitHook[]>("claude_limit_hooks") : [];
  },
  async setClaudeLimitHooks(on: boolean): Promise<LimitHook[]> {
    if (!inTauri) throw new Error("Only available in the app.");
    return call<LimitHook[]>("set_claude_limit_hooks", { on });
  },
  /** Updates the menu bar menu (desktop app only). */
  async setTraySummary(summary: TraySummary): Promise<void> {
    if (inTauri) await call("set_tray_summary", { summary });
  },
  async pickFolder(): Promise<string | null> {
    if (!inTauri) return null;
    const { open } = await import("@tauri-apps/plugin-dialog");
    const r = await open({ directory: true, multiple: false });
    return typeof r === "string" ? r : null;
  },
  async autostart(): Promise<boolean> {
    return inTauri ? call<boolean>("autostart") : false;
  },
  async setAutostart(on: boolean): Promise<void> {
    if (inTauri) await call("set_autostart", { on });
  },
  /** Runs `fn` when the tray popover asks for fresh numbers. Returns a function that stops listening. */
  onRefresh(fn: () => void): () => void {
    return on<null>("refresh", fn);
  },
  // ---- the menu bar / tray popover (its own window, labelled "tray") ----
  async getTraySummary(): Promise<TraySummary | null> {
    return inTauri ? call<TraySummary | null>("get_tray_summary") : null;
  },
  onTraySummary(fn: (s: TraySummary) => void): () => void {
    return on<TraySummary>("tray-summary", fn);
  },
  onTrayOpened(fn: () => void): () => void {
    return on<null>("tray-opened", fn);
  },
  async trayAction(action: "open" | "hide" | "refresh" | "quit"): Promise<void> {
    if (inTauri) await call("tray_action", { action });
  },
  async trayResize(height: number): Promise<void> {
    if (inTauri) await call("tray_resize", { height });
  },
  async confirm(message: string): Promise<boolean> {
    if (!inTauri) return window.confirm(message);
    const { ask } = await import("@tauri-apps/plugin-dialog");
    return ask(message, { title: "Token Usage", kind: "warning" });
  },
};

/** The OS date and time formats; null in the browser preview (it uses the browser's). */
export async function systemFormats(): Promise<SystemFormats | null> {
  if (!inTauri) return null;
  try {
    return await call<SystemFormats>("system_formats");
  } catch {
    return null;
  }
}
