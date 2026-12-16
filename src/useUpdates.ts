import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "./api";
import type { UpdateInfo } from "./types";

export type UpdateState =
  | { kind: "idle" }
  | { kind: "checking" }
  | { kind: "current"; checkedAt: number }
  | { kind: "available"; info: UpdateInfo }
  | { kind: "installing"; info: UpdateInfo; percent: number | null; step: "download" | "install" }
  | { kind: "error"; message: string; info?: UpdateInfo };

const DAY = 24 * 60 * 60_000;
const DISMISSED = "update-dismissed";

/**
 * New versions (ADR 0017): checks soon after start and once a day when `auto` is on, or when asked.
 * Automatic checks fail quietly (offline is normal); a check you ask for shows its error.
 */
export function useUpdates(auto: boolean) {
  const [state, setState] = useState<UpdateState>({ kind: "idle" });
  const [dismissed, setDismissed] = useState(() => localStorage.getItem(DISMISSED) ?? "");
  const busy = useRef(false);

  const check = useCallback(async (asked: boolean) => {
    if (busy.current || !api.inTauri) return;
    busy.current = true;
    if (asked) setState({ kind: "checking" });
    try {
      const info = await api.checkUpdate();
      setState(info ? { kind: "available", info } : { kind: "current", checkedAt: Date.now() });
    } catch (e) {
      if (asked) setState({ kind: "error", message: String(e) });
    } finally {
      busy.current = false;
    }
  }, []);

  useEffect(() => {
    if (!auto) return;
    const first = window.setTimeout(() => check(false), 5_000);
    const daily = window.setInterval(() => check(false), DAY);
    return () => { window.clearTimeout(first); window.clearInterval(daily); };
  }, [auto, check]);

  const install = useCallback(async () => {
    if (state.kind !== "available" && !(state.kind === "error" && state.info)) return;
    const info = state.info!;
    setState({ kind: "installing", info, percent: null, step: "download" });
    try {
      // Restarts the app when it works, so this only returns on failure.
      await api.installUpdate((p) =>
        setState(
          p.state === "downloading"
            ? { kind: "installing", info, step: "download", percent: p.total ? Math.min(100, Math.round((p.done / p.total) * 100)) : null }
            : { kind: "installing", info, step: "install", percent: 100 },
        ),
      );
    } catch (e) {
      setState({ kind: "error", message: String(e), info });
    }
  }, [state]);

  /** "Later": no banner for this version. Settings still shows it. */
  const dismiss = useCallback(() => {
    if (state.kind !== "available") return;
    localStorage.setItem(DISMISSED, state.info.version);
    setDismissed(state.info.version);
  }, [state]);

  const banner =
    (state.kind === "available" && state.info.version !== dismissed) || state.kind === "installing" || (state.kind === "error" && !!state.info);

  return { state, check: () => check(true), install, dismiss, banner };
}

export type Updates = ReturnType<typeof useUpdates>;
