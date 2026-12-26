/**
 * Local calendar days. Every date the extension sends the CLI is the user's local day, `YYYY-MM-DD`:
 * the CLI's own default is the UTC date, which is a different day for hours around midnight.
 */

const pad = (value: number, width = 2) => String(value).padStart(width, "0");

/** The local day of `at`, `YYYY-MM-DD`. */
export function localDate(at: Date = new Date()): string {
  return `${pad(at.getFullYear(), 4)}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}`;
}

/** The local wall-clock time of `at`, `HH:MM`. */
export function localTime(at: Date): string {
  return `${pad(at.getHours())}:${pad(at.getMinutes())}`;
}

/** Local midnight `days` after the day of `at`. `Date`'s local constructor keeps the day across a daylight-saving change. */
export function addDays(at: Date, days: number): Date {
  return new Date(at.getFullYear(), at.getMonth(), at.getDate() + days);
}

/** Local midnight of the next Monday after the day of `at`; on a Monday, the Monday after. */
export function nextMonday(at: Date): Date {
  return addDays(at, (8 - at.getDay()) % 7 || 7);
}

/**
 * `YYYY-MM-DD` (and `HH:MM`) as a local instant. `new Date("2026-03-01")` reads the day as UTC
 * midnight, which is the day before west of UTC.
 */
export function fromLocalDate(date: string, time?: string): Date {
  const [year, month, day] = date.split("-").map(Number);
  const [hours, minutes] = time ? time.split(":").map(Number) : [0, 0];
  return new Date(year, month - 1, day, hours, minutes);
}
