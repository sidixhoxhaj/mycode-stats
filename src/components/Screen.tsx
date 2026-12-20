import { createContext, useContext, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { platform } from "../ui";
import { SidebarIcon, MenuIcon } from "./Icons";

/** What every screen shares from the app shell. */
export interface ShellState {
  /** Errors and empty-state messages shown above a data screen's content. */
  notices: ReactNode;
  collapsed: boolean;
  onShowSidebar: () => void;
}

export const ShellContext = createContext<ShellState>({ notices: null, collapsed: false, onShowSidebar: () => {} });

/** A page: a translucent header with the title and controls, and the scrolling content under it. */
export function Screen({ title, sub, leading, controls, children, notices = true, narrow }: {
  title: ReactNode;
  sub?: ReactNode;
  /** Before the title, e.g. a back button. */
  leading?: ReactNode;
  controls?: ReactNode;
  children: ReactNode;
  /** Show the shell's error and empty-data banners. */
  notices?: boolean;
  narrow?: boolean;
}) {
  const shell = useContext(ShellContext);
  // A classic scrollbar narrows the page but not the header above it: measure it so both line up.
  const scroll = useRef<HTMLDivElement>(null);
  const [bar, setBar] = useState(0);
  useLayoutEffect(() => {
    const el = scroll.current;
    if (!el) return;
    const measure = () => setBar(el.offsetWidth - el.clientWidth);
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    if (el.firstElementChild) ro.observe(el.firstElementChild);
    return () => ro.disconnect();
  }, []);
  return (
    <>
      <header className="page-head" data-tauri-drag-region style={{ ["--scrollbar" as string]: `${bar}px` }}>
        {shell.collapsed && (
          <button type="button" className="sb-btn" onClick={shell.onShowSidebar} aria-label="Show sidebar" title="Show sidebar">
            {platform === "windows" ? <MenuIcon /> : <SidebarIcon />}
          </button>
        )}
        {leading}
        <div className="page-title" data-tauri-drag-region>
          <h1>{title}</h1>
          {sub && <span>{sub}</span>}
        </div>
        {controls && <div className="page-controls">{controls}</div>}
      </header>
      <div className="scroll" ref={scroll}>
        <div className={`page${narrow ? " page--narrow" : ""}`}>
          {notices && shell.notices}
          {children}
        </div>
      </div>
    </>
  );
}
