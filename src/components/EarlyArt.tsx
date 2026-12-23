/**
 * Artwork for a week that just started: the sun coming up at the start of its path over seven days.
 * Decorative; the text next to it says the same. Colors are tokens, so it follows light and dark.
 */
export function EarlyArt() {
  const days = Array.from({ length: 7 }, (_, i) => 60 + i * 40);
  return (
    <svg className="early-art" viewBox="0 0 360 150" aria-hidden="true">
      <defs>
        <clipPath id="early-sky"><rect x="0" y="0" width="360" height="124" /></clipPath>
      </defs>
      <g className="early-cloud">
        <rect x="196" y="58" width="58" height="12" rx="6" />
        <rect x="212" y="47" width="30" height="16" rx="8" />
        <rect x="150" y="92" width="40" height="10" rx="5" />
        <rect x="160" y="84" width="20" height="13" rx="6.5" />
      </g>
      <path className="early-path" d="M60 124 C 96 -8, 264 -8, 300 124" />
      <g className="early-sun" clipPath="url(#early-sky)">
        <circle cx="72" cy="106" r="58" opacity="0.07" />
        <circle cx="72" cy="106" r="43" opacity="0.12" />
        <circle cx="72" cy="106" r="30" opacity="0.2" />
        <circle cx="72" cy="106" r="19" />
      </g>
      <line className="early-horizon" x1="12" x2="348" y1="124" y2="124" />
      {days.map((x, i) => <rect key={x} className={i ? "early-day" : "early-day early-day--now"} x={x - 11} y="134" width="22" height="6" rx="3" />)}
    </svg>
  );
}
