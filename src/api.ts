import type { Dataset, LimitHook, Settings } from "./types";
import type { TraySummary } from "./stats";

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

export const api = {
  inTauri,
  /** True in the iPhone app (view-only). In a browser preview, add ?mobile=1 to the URL. */
  async isMobile(): Promise<boolean> {
    if (!inTauri) return new URLSearchParams(window.location.search).has("mobile");
    return (await call<{ mobile: boolean }>("app_info")).mobile;
  },
  async loadData(sync: boolean): Promise<Dataset> {
    if (inTauri) return call<Dataset>("load_data", { sync });
    // Browser preview (npm run dev): load sample data if present.
    const r = await fetch("/demo.json");
    if (!r.ok) throw new Error("Run inside the app, or add public/demo.json for a browser preview.");
    return r.json();
  },
  async getSettings(): Promise<Settings> {
    return inTauri ? call<Settings>("get_settings") : demoSettings;
  },
  async saveSettings(settings: Settings): Promise<void> {
    if (inTauri) await call("save_settings", { settings });
  },
  async signIn(email: string, password: string): Promise<string> {
    if (!inTauri) throw new Error("Only available in the app.");
    return call<string>("sign_in", { email, password });
  },
  async signOut(): Promise<void> {
    if (inTauri) await call("sign_out");
  },
  async deleteMachineData(): Promise<void> {
    if (inTauri) await call("delete_machine_data");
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
    if (!inTauri) return false;
    const { isEnabled } = await import("@tauri-apps/plugin-autostart");
    return isEnabled();
  },
  async setAutostart(on: boolean): Promise<void> {
    if (!inTauri) return;
    const m = await import("@tauri-apps/plugin-autostart");
    await (on ? m.enable() : m.disable());
  },
  /** Runs `fn` when the tray menu asks to show a view. Returns a function that stops listening. */
  onNavigate(fn: (view: string) => void): () => void {
    if (!inTauri) return () => {};
    let stop = () => {};
    let stopped = false;
    import("@tauri-apps/api/event").then(({ listen }) =>
      listen<string>("navigate", (e) => fn(e.payload)).then((un) => {
        if (stopped) un();
        else stop = un;
      }),
    );
    return () => { stopped = true; stop(); };
  },
  async confirm(message: string): Promise<boolean> {
    if (!inTauri) return window.confirm(message);
    const { ask } = await import("@tauri-apps/plugin-dialog");
    return ask(message, { title: "MyCode Stats", kind: "warning" });
  },
};
