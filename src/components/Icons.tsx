// Line icons in the style of SF Symbols. They inherit the text color.

const Svg = ({ children }: { children: React.ReactNode }) => (
  <svg className="icon" viewBox="0 0 20 20" aria-hidden="true">
    {children}
  </svg>
);

export const RefreshIcon = () => (
  <Svg>
    <path d="M15.5 10a5.5 5.5 0 1 1-1.6-3.9" />
    <path d="M14.4 2.8v3.6h-3.6" />
  </Svg>
);

export const SidebarIcon = () => (
  <Svg>
    <rect x="2.5" y="3.5" width="15" height="13" rx="2.5" />
    <path d="M7.5 3.5v13M4.6 6.5h1M4.6 8.7h1M4.6 10.9h1" />
  </Svg>
);

export const OverviewIcon = () => (
  <Svg>
    <rect x="3" y="3" width="6" height="6" rx="1.6" />
    <rect x="11" y="3" width="6" height="6" rx="1.6" />
    <rect x="3" y="11" width="6" height="6" rx="1.6" />
    <rect x="11" y="11" width="6" height="6" rx="1.6" />
  </Svg>
);

export const ProjectsIcon = () => (
  <Svg>
    <path d="M2.8 6.2c0-1 .8-1.7 1.7-1.7h3.2l1.6 1.8h6.2c1 0 1.7.8 1.7 1.7v6.3c0 1-.8 1.7-1.7 1.7H4.5c-1 0-1.7-.8-1.7-1.7Z" />
  </Svg>
);

export const DevicesIcon = () => (
  <Svg>
    <rect x="4" y="4.5" width="12" height="8.5" rx="1.4" />
    <path d="M2.5 15.5h15" />
  </Svg>
);

export const UsageIcon = () => (
  <Svg>
    <path d="M5 15.5V10M10 15.5V5M15 15.5V8" />
  </Svg>
);

export const SettingsIcon = () => (
  <Svg>
    <circle cx="10" cy="10" r="2.4" />
    <path d="M10 2.6v2M10 15.4v2M17.4 10h-2M4.6 10h-2M15.2 4.8l-1.4 1.4M6.2 13.8l-1.4 1.4M15.2 15.2l-1.4-1.4M6.2 6.2 4.8 4.8" />
    <circle cx="10" cy="10" r="5" />
  </Svg>
);

export const SyncIcon = () => (
  <Svg>
    <path d="M4.2 8.5a6 6 0 0 1 10.6-2.2M15.8 11.5a6 6 0 0 1-10.6 2.2" />
    <path d="M15.2 3.4v3.2H12M4.8 16.6v-3.2H8" />
  </Svg>
);

/** The app's mark: three bars, as in the menu bar icon. */
export const BarsMark = () => (
  <svg className="mark" viewBox="0 0 36 36" aria-hidden="true">
    <rect x="6" y="18" width="6.5" height="12" rx="2" />
    <rect x="14.75" y="11" width="6.5" height="19" rx="2" />
    <rect x="23.5" y="5" width="6.5" height="25" rx="2" />
  </svg>
);

export const ChevronLeftIcon = () => (
  <Svg>
    <path d="M12.5 4.5 7 10l5.5 5.5" />
  </Svg>
);

export const ChevronRightIcon = () => (
  <Svg>
    <path d="M7.5 4.5 13 10l-5.5 5.5" />
  </Svg>
);

export const ChevronDownIcon = () => (
  <svg className="chev" width="9" height="6" viewBox="0 0 9 6" aria-hidden="true">
    <path d="M1 1.2 4.5 4.8 8 1.2" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);

export const MenuIcon = () => (
  <Svg>
    <path d="M3.5 5.5h13M3.5 10h13M3.5 14.5h13" />
  </Svg>
);

export const LaptopIcon = () => (
  <Svg>
    <rect x="4.5" y="4.5" width="11" height="8" rx="1.2" />
    <path d="M2.5 15.5h15" />
  </Svg>
);

export const DesktopIcon = () => (
  <Svg>
    <rect x="2.5" y="3.5" width="15" height="10" rx="1.4" />
    <path d="M10 13.5v3M7 16.5h6" />
  </Svg>
);
