/**
 * Dates and times in the user's OS formats (region, 12/24-hour, short date pattern). The app reads
 * them from the OS at start (`system_formats`); the browser preview uses the browser's defaults.
 * Every date or time the UI shows goes through these helpers, never `toLocale…(undefined, …)`.
 */

export interface SystemFormats {
  locale: string;
  hour12: boolean | null;
  /** Short numeric date pattern, ICU style: "dd/MM/y". */
  date: string;
}

let locale: string | undefined;
let hourCycle: "h12" | "h23" | undefined;
let datePattern = "";

export function setSystemFormats(f: SystemFormats | null) {
  if (!f) return;
  try {
    if (f.locale) {
      new Intl.DateTimeFormat(f.locale);
      locale = f.locale;
    }
  } catch {
    /* unknown tag: keep the default */
  }
  if (f.hour12 !== null) hourCycle = f.hour12 ? "h12" : "h23";
  if (/^[dMy'.\/\-\s,]+$/.test(f.date.replace(/'[^']*'/g, ""))) datePattern = f.date;
}

type Opts = Intl.DateTimeFormatOptions;
const withHour = (o: Opts): Opts => ("hour" in o && hourCycle ? { ...o, hourCycle } : o);

/** A date in words, e.g. "Fri, Dec 18" (order and names follow the region). */
export const dateText = (d: Date, o: Opts) => d.toLocaleDateString(locale, o);
/** A time, in the OS's 12- or 24-hour clock. */
export const timeText = (d: Date, o: Opts) => d.toLocaleTimeString(locale, withHour(o));
/** Date and time together. */
export const dateTimeText = (d: Date, o: Opts) => d.toLocaleString(locale, withHour(o));

/** The OS's short numeric date, e.g. "18/12/2026" (or "12/18/26" on a US Mac). */
export function numericDate(d: Date): string {
  if (!datePattern) return d.toLocaleDateString(locale);
  const pad = (n: number) => String(n).padStart(2, "0");
  return datePattern.replace(/'([^']*)'|d+|M+|y+/g, (t, quoted?: string) => {
    if (quoted !== undefined) return quoted;
    if (t[0] === "d") return t.length > 1 ? pad(d.getDate()) : String(d.getDate());
    if (t[0] === "M") {
      if (t.length >= 3) return d.toLocaleDateString(locale, { month: t.length > 3 ? "long" : "short" });
      return t.length > 1 ? pad(d.getMonth() + 1) : String(d.getMonth() + 1);
    }
    return t.length === 2 ? pad(d.getFullYear() % 100) : String(d.getFullYear());
  });
}
