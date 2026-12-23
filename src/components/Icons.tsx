// Line icons in the style of SF Symbols. They inherit the text color.

const Svg = ({ children }: { children: React.ReactNode }) => (
  <svg className="icon" viewBox="0 0 20 20" aria-hidden="true">
    {children}
  </svg>
);

export const WarningIcon = () => (
  <Svg>
    <path d="M10 3.2 2.6 16h14.8z" />
    <path d="M10 8.2v3.6M10 14h.01" />
  </Svg>
);

export const SearchIcon = () => (
  <Svg>
    <circle cx="8.8" cy="8.8" r="5.2" />
    <path d="m12.7 12.7 4 4" />
  </Svg>
);

export const InfoIcon = () => (
  <Svg>
    <circle cx="10" cy="10" r="7" />
    <path d="M10 9.2v4.3M10 6.6h.01" />
  </Svg>
);

export const OpenIcon = () => (
  <Svg>
    <path d="M7 13 14 6" />
    <path d="M8 6h6v6" />
  </Svg>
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
/** The brand mark: a token (a coin) with three rising bars cut out. Same shape as the app icon
 * (scripts/make-icons.py). Takes the text color. */
export const TokenMark = () => (
  <svg className="mark" viewBox="0 0 64 64" aria-hidden="true">
    <path
      fillRule="evenodd"
      d="M32 6a26 26 0 1 1 0 52a26 26 0 1 1 0-52ZM22.25 34a3.5 3.5 0 0 0-3.5 3.5v3a3.5 3.5 0 0 0 7 0v-3a3.5 3.5 0 0 0-3.5-3.5ZM32 27a3.5 3.5 0 0 0-3.5 3.5v10a3.5 3.5 0 0 0 7 0v-10A3.5 3.5 0 0 0 32 27ZM41.75 20a3.5 3.5 0 0 0-3.5 3.5v17a3.5 3.5 0 0 0 7 0v-17a3.5 3.5 0 0 0-3.5-3.5Z"
      fill="currentColor"
    />
  </svg>
);

export const ChevronLeftIcon = () => (
  <Svg>
    <path d="M12.5 4.5 7 10l5.5 5.5" />
  </Svg>
);

export const InsightsIcon = () => (
  <Svg>
    <path d="M10 2.8a5 5 0 0 0-3 9c.6.5 1 1.2 1 2h4c0-.8.4-1.5 1-2a5 5 0 0 0-3-9Z" />
    <path d="M8.2 16.2h3.6M8.8 18h2.4" />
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

export const ChartIcon = () => (
  <Svg>
    <path d="M6 14V9.5M10 14V6M14 14v-3" />
    <path d="M4 16.5h12" />
  </Svg>
);

export const CostIcon = () => (
  <Svg>
    <circle cx="10" cy="10" r="6.5" />
    <path d="M12 7.6c-.4-.6-1.1-.9-2-.9-1.2 0-2 .6-2 1.5 0 2.1 4.2 1.1 4.2 3.4 0 .9-.9 1.6-2.2 1.6-1 0-1.8-.4-2.2-1M10 5.4v1.3M10 13.2v1.4" />
  </Svg>
);

export const GaugeIcon = () => (
  <Svg>
    <path d="M3.8 13.8a6.5 6.5 0 1 1 12.4 0" />
    <path d="m10 12 3-3.6" />
  </Svg>
);

export const FolderIcon = () => (
  <Svg>
    <path d="M3 6.2c0-.9.7-1.6 1.6-1.6h3.2l1.6 1.8h6c.9 0 1.6.7 1.6 1.6v6.2c0 .9-.7 1.6-1.6 1.6H4.6c-.9 0-1.6-.7-1.6-1.6V6.2Z" />
  </Svg>
);

export const PeopleIcon = () => (
  <Svg>
    <circle cx="7.5" cy="7.3" r="2.6" />
    <path d="M2.8 15.5c.5-2.4 2.4-3.8 4.7-3.8s4.2 1.4 4.7 3.8" />
    <path d="M12.8 4.9a2.5 2.5 0 0 1 0 4.8M14.4 11.9c1.5.5 2.5 1.8 2.8 3.6" />
  </Svg>
);

export const CloudIcon = () => (
  <Svg>
    <path d="M6 15.5h8.2a3.3 3.3 0 0 0 .4-6.6 4.8 4.8 0 0 0-9.2 1.2A2.7 2.7 0 0 0 6 15.5Z" />
  </Svg>
);

export const BoltIcon = () => (
  <Svg>
    <path d="M11 2.8 5 11h4.5L9 17.2l6-8.2h-4.5L11 2.8Z" />
  </Svg>
);

export const ShieldIcon = () => (
  <Svg>
    <path d="M10 2.8 4.2 5v4.6c0 3.6 2.4 6.4 5.8 7.6 3.4-1.2 5.8-4 5.8-7.6V5L10 2.8Z" />
    <path d="m7.4 10 1.8 1.8 3.5-3.6" />
  </Svg>
);

export const GlobeIcon = () => (
  <Svg>
    <circle cx="10" cy="10" r="6.8" />
    <path d="M3.2 10h13.6M10 3.2c1.8 1.9 2.7 4.2 2.7 6.8s-.9 4.9-2.7 6.8c-1.8-1.9-2.7-4.2-2.7-6.8s.9-4.9 2.7-6.8Z" />
  </Svg>
);

export const PowerIcon = () => (
  <Svg>
    <path d="M10 3v6.5" />
    <path d="M6.2 5.6a6 6 0 1 0 7.6 0" />
  </Svg>
);

export const CopyIcon = () => (
  <Svg>
    <rect x="7.4" y="7.4" width="8.6" height="8.6" rx="2" />
    <path d="M12.6 7.4V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v4.6a2 2 0 0 0 2 2h1.4" />
  </Svg>
);

export const CheckIcon = () => (
  <Svg>
    <path d="m5 10.4 3.2 3.1L15 6.6" />
  </Svg>
);

export const CloseIcon = () => (
  <Svg>
    <path d="m5.5 5.5 9 9M14.5 5.5l-9 9" />
  </Svg>
);
