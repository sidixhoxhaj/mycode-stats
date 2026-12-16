import type { ReactNode } from "react";
import { platform } from "../ui";
import { LaptopIcon, MenuIcon, OverviewIcon, ProjectsIcon, RefreshIcon, SettingsIcon, SidebarIcon, UsageIcon } from "./Icons";

export type ViewId = "overview" | "usage" | "projects" | "settings";

export const VIEWS: { id: ViewId; label: string; sub: string; icon: () => ReactNode }[] = [
  { id: "overview", label: "Overview", sub: "", icon: OverviewIcon },
  { id: "usage", label: "Activity", sub: "When and how", icon: UsageIcon },
  { id: "projects", label: "Projects", sub: "Tokens by project", icon: ProjectsIcon },
  { id: "settings", label: "Settings", sub: "Sources, devices, sync", icon: SettingsIcon },
];

export interface SidebarStatus {
  tone: "ok" | "warn" | "off";
  title: string;
  sub: string;
}

export function Sidebar({ view, onView, device, rangeLabel, status, loading, onRefresh, onToggle, mobile }: {
  view: ViewId;
  onView: (v: ViewId) => void;
  device: string;
  rangeLabel: string;
  status: SidebarStatus;
  loading: boolean;
  onRefresh: () => void;
  onToggle: () => void;
  mobile: boolean;
}) {
  const toggle = (
    <button type="button" className="sb-btn" onClick={onToggle} aria-label="Hide sidebar" title={platform === "macos" ? "Hide sidebar (⌃⌘S)" : "Hide sidebar"}>
      {platform === "windows" ? <MenuIcon /> : <SidebarIcon />}
    </button>
  );
  return (
    <nav className="sidebar" aria-label="Views" data-tauri-drag-region>
      {!mobile && (
        <>
          {/* macOS draws its window buttons here (overlay title bar), so the toggle sits right. */}
          <div className={`sb-top sb-top--${platform}`} data-tauri-drag-region>{toggle}</div>
          <div className="sb-identity" data-tauri-drag-region>
            <b>MyCode Stats</b>
            <span><LaptopIcon />{device}</span>
          </div>
        </>
      )}
      <div className="sb-nav">
        {VIEWS.map((v) => {
          const Icon = v.icon;
          const on = v.id === view;
          return (
            <button key={v.id} type="button" className="sb-item" aria-current={on ? "page" : undefined} onClick={() => onView(v.id)}>
              <span className="sb-icon"><Icon /></span>
              <span className="sb-text">
                <span>{v.label}</span>
                <span>{v.id === "overview" ? rangeLabel : v.sub}</span>
              </span>
            </button>
          );
        })}
      </div>
      {!mobile && (
        <div className="sb-status">
          <span className={`sb-dot sb-dot--${status.tone}`} aria-hidden="true" />
          <span className="sb-status-text">
            <span role="status">{status.title}</span>
            <span>{status.sub}</span>
          </span>
          <button type="button" className="sb-btn sb-refresh" onClick={onRefresh} disabled={loading} aria-label="Refresh" title={platform === "macos" ? "Refresh (⌘R)" : "Refresh (Ctrl+R)"}>
            <span className={loading ? "spin" : ""}><RefreshIcon /></span>
          </button>
        </div>
      )}
    </nav>
  );
}
