/** Text formatting for the sprint board. Pure, and safe on bad input. */

export interface FormatOptions {
  /** BCP 47 locale for dates and numbers. Default: the runtime's. */
  locale?: string;
  /** IANA time zone for the "as of" time. Default: the runtime's. */
  timeZone?: string;
}

function formatter(
  locale: string | undefined,
  options: Intl.DateTimeFormatOptions,
): Intl.DateTimeFormat {
  try {
    return new Intl.DateTimeFormat(locale, options);
  } catch {
    // An unknown locale or time zone from a host must not break the board.
    const { timeZone: _timeZone, ...rest } = options;
    return new Intl.DateTimeFormat(undefined, rest);
  }
}

/** `2026-12-14` as a day in the reader's locale. Anything else comes back as it is. */
export function formatDay(day: string, { locale }: FormatOptions = {}): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return day;
  const date = new Date(`${day}T00:00:00Z`);
  if (Number.isNaN(date.getTime())) return day;
  return formatter(locale, {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    timeZone: 'UTC',
  }).format(date);
}

/** An ISO timestamp as a date and time with its time zone. */
export function formatTimestamp(iso: string, { locale, timeZone }: FormatOptions = {}): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return formatter(locale, {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    timeZoneName: 'short',
    timeZone,
  }).format(date);
}

export function formatCount(count: number, { locale }: FormatOptions = {}): string {
  try {
    return new Intl.NumberFormat(locale).format(count);
  } catch {
    return String(count);
  }
}

/** `1 task`, `12 tasks`. */
export function taskCount(count: number, options: FormatOptions = {}): string {
  return `${formatCount(count, options)} ${count === 1 ? 'task' : 'tasks'}`;
}

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** How long ago, in words: `less than a minute ago`, `12 minutes ago`, `3 hours ago`, `2 days ago`. */
export function formatAge(ms: number): string {
  if (ms < MINUTE) return 'less than a minute ago';
  const [value, unit] =
    ms < HOUR
      ? [Math.floor(ms / MINUTE), 'minute']
      : ms < DAY
        ? [Math.floor(ms / HOUR), 'hour']
        : [Math.floor(ms / DAY), 'day'];
  return `${value} ${unit}${value === 1 ? '' : 's'} ago`;
}

/** Only web links are rendered as links. */
export function safeUrl(url: string | null): string | null {
  if (!url) return null;
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:' ? parsed.href : null;
  } catch {
    return null;
  }
}
