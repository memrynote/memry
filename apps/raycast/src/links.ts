/**
 * `memry://` links the app opens (`apps/desktop/src/renderer/src/lib/memry-links.ts` `buildMemryHref`).
 * Ids go through `encodeURIComponent`; a date is the local calendar day, `YYYY-MM-DD`.
 */

const DATE = /^\d{4}-\d{2}-\d{2}$/;

function day(date: string): string {
  if (!DATE.test(date)) throw new Error(`Not a YYYY-MM-DD date: ${date}`);
  return date;
}

export const noteLink = (id: string) => `memry://note/${encodeURIComponent(id)}`;

export const taskLink = (id: string) => `memry://task/${encodeURIComponent(id)}`;

export const journalLink = (date: string) => `memry://journal/${day(date)}`;

/** The date is required: without it the app has no day to focus. */
export const calendarEventLink = (id: string, date: string) =>
  `memry://calendar/event/${encodeURIComponent(id)}?date=${day(date)}`;

export const inboxItemLink = (id: string) => `memry://open?item=${encodeURIComponent(id)}`;
