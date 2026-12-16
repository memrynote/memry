import type { Cli } from "./cli/locate";
import { runMemry } from "./cli/run";
import { addDays, fromLocalDate, localDate, localTime } from "./dates";
import { calendarEventLink, inboxItemLink, noteLink, taskLink } from "./links";
import { parseCalendarEvent, parseRange } from "./model/calendar";
import type { AgendaItem, CalendarEvent } from "./model/calendar";

/** Show Agenda covers today and the six days after it. */
export const AGENDA_DAYS = 7;

/** The items of the agenda, and the local day they were read for. */
export type Agenda = { today: string; items: AgendaItem[] };

/** Local midnight of the day of `now` to local midnight `AGENDA_DAYS` later: 167 or 169 hours across a clock change. */
export function agendaWindow(now: Date): { start: Date; end: Date } {
  return { start: addDays(now, 0), end: addDays(now, AGENDA_DAYS) };
}

/**
 * One `calendar range` read. The CLI projects in the system zone, the one Raycast runs in, and
 * returns what the app's calendar shows for selected sources. `--include-task-occurrences` (#7719)
 * adds the upcoming due dates of a repeating task, as the week view shows them; completed tasks
 * stay out, as they do in the app's default view.
 */
export async function listAgenda(cli: Cli, now = new Date()): Promise<Agenda> {
  const { start, end } = agendaWindow(now);
  const window = ["--start", start.toISOString(), "--end", end.toISOString()];
  const output = await runMemry(cli, ["calendar", "range", ...window, "--include-task-occurrences"]);
  return { today: localDate(now), items: parseRange(output) };
}

export type AgendaDay = { date: string; title: string; items: AgendaItem[] };

/** The local day an item starts on; an all-day item's start is local midnight of its day. */
export const startDay = (item: AgendaItem) => localDate(new Date(item.startAt));

/** All-day items first, then by start, then by title. */
function byStart(a: AgendaItem, b: AgendaItem): number {
  if (a.isAllDay !== b.isAllDay) return a.isAllDay ? -1 : 1;
  return Date.parse(a.startAt) - Date.parse(b.startAt) || a.title.localeCompare(b.title);
}

/**
 * The days that hold items, in order. An item is listed once, on its start day, or on Today
 * when it began before today and is still running (a multi-day event).
 */
export function agendaDays({ today, items }: Agenda): AgendaDay[] {
  const dates = Array.from({ length: AGENDA_DAYS }, (_, day) => localDate(addDays(fromLocalDate(today), day)));
  const byDay = new Map<string, AgendaItem[]>(dates.map((date) => [date, []]));
  for (const item of items) {
    const day = startDay(item);
    byDay.get(day < today ? today : day)?.push(item);
  }
  return dates
    .map((date) => ({ date, title: dayTitle(date, today), items: (byDay.get(date) ?? []).toSorted(byStart) }))
    .filter((day) => day.items.length > 0);
}

/** Today, Tomorrow, then the weekday and date: "Friday, Dec 18". */
export function dayTitle(date: string, today: string): string {
  if (date === today) return "Today";
  if (date === localDate(addDays(fromLocalDate(today), 1))) return "Tomorrow";
  return fromLocalDate(date).toLocaleDateString(undefined, { weekday: "long", month: "short", day: "numeric" });
}

/** "All day", "09:00–09:30", "09:00", or "22:00 – Dec 18 01:00" for a timed item that ends on a later day. */
export function timeLabel(item: AgendaItem): string {
  if (item.isAllDay) return "All day";
  const start = new Date(item.startAt);
  if (!item.endAt || item.endAt === item.startAt) return localTime(start);
  const end = new Date(item.endAt);
  if (localDate(end) === localDate(start)) return `${localTime(start)}–${localTime(end)}`;
  const day = end.toLocaleDateString(undefined, { month: "short", day: "numeric" });
  return `${localTime(start)} – ${day} ${localTime(end)}`;
}

/**
 * The link that opens an item in the app: events (and reminders and external events, which live on
 * the calendar) open the calendar on their local start day, tasks, notes and inbox items open
 * themselves (`src/links.ts`), and an upcoming occurrence opens its task. The app has no link to a
 * reminder (`MemryLinkKind`, `apps/desktop-tauri/src/renderer/src/lib/memry-links.ts`), so a
 * reminder, and a type a newer app adds, opens its day with nothing selected.
 */
export function itemLink(item: AgendaItem): string {
  const { sourceType, sourceId } = item;
  if (sourceType === "task") return taskLink(sourceId);
  if (sourceType === "note") return noteLink(sourceId);
  if (sourceType === "note_date") return noteLink(item.noteId ?? sourceId);
  if (sourceType === "inbox_snooze") return inboxItemLink(sourceId);
  return calendarEventLink(sourceId, startDay(item));
}

/** Only the user's own events are written from the agenda, and only as far as `editability` allows. */
export const canEditEvent = (item: AgendaItem) => item.sourceType === "event" && item.canEdit;
export const canDeleteEvent = (item: AgendaItem) => item.sourceType === "event" && item.canDelete;

/**
 * The day of a stored all-day value, as the core reads it (`all_day_date`,
 * `crates/memry-core/src/domain/calendar_items/zone.rs`): a bare date or a UTC midnight is that
 * date, anything else is the local day of the instant.
 */
export function allDayDate(value: string): string {
  if (value.length === 10 || /T00:00:00(\.0+)?Z$/.test(value)) return value.slice(0, 10);
  return localDate(new Date(value));
}

/** What the event form writes. `end` is optional; on an all-day event only the days of `start` and `end` count. */
export type EventFields = {
  title: string;
  description: string;
  location: string;
  start: Date;
  end?: Date;
  allDay: boolean;
};

/** The instant the app stores for a picked time: local midnight of its day on an all-day event (`localInputToIso`). */
export const storedInstant = (at: Date, allDay: boolean) => (allDay ? fromLocalDate(localDate(at)) : at).toISOString();

/** The zone the event's times are entered in; the CLI's own default is UTC. */
export const systemZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";

/** The form before it is complete: Starts may still be empty. */
export type EventDraft = Omit<EventFields, "start"> & { start?: Date };

type EventProblems = Partial<Record<"title" | "start" | "end", string>>;

/** Why `draft` cannot be saved, by field; empty when it can. Ends must come after Starts (on or after its day, all-day). */
export function eventProblems(draft: EventDraft, before?: CalendarEvent): EventProblems {
  const { title, start, end, allDay } = draft;
  const problems: EventProblems = {};
  if (!title.trim()) problems.title = "Enter a title";
  if (!start) problems.start = "Pick when the event starts";
  if (start && end && !(allDay ? localDate(end) >= localDate(start) : end.getTime() > start.getTime())) {
    problems.end = "Ends must be after Starts";
  }
  // `events update --end` has no value that removes an end (`crates/memrynote-cli/src/calendar.rs`).
  if (before?.endAt && !end) problems.end = "Pick an end: MemryNote removes an event's end only in the app";
  return problems;
}

/** The `--stdin-json` flags of a whole event, as Create Event writes it. */
function createFlags({ description, location, start, end, allDay }: EventFields): Record<string, string> {
  return {
    start: storedInstant(start, allDay),
    ...(end ? { end: storedInstant(end, allDay) } : {}),
    timezone: systemZone(),
    "all-day": String(allDay),
    ...(description ? { description } : {}),
    ...(location ? { location } : {}),
  };
}

/**
 * The flags of the fields `edited` changes on `event`. A time that moves also writes the system
 * zone, as the app does. `""` clears a description or location.
 */
export function eventChanges(event: CalendarEvent, edited: EventFields): Record<string, string> {
  const changes: Record<string, string> = {};
  if (edited.title !== event.title) changes.title = edited.title;
  if (edited.description !== event.description) changes.description = edited.description;
  if (edited.location !== event.location) changes.location = edited.location;
  const moved = (at: Date, stored: string | undefined) =>
    !stored ||
    (edited.allDay && event.isAllDay
      ? localDate(at) !== allDayDate(stored)
      : Date.parse(storedInstant(at, edited.allDay)) !== Date.parse(stored));
  if (edited.allDay !== event.isAllDay) changes["all-day"] = String(edited.allDay);
  if (changes["all-day"] || moved(edited.start, event.startAt))
    changes.start = storedInstant(edited.start, edited.allDay);
  if (edited.end && (changes["all-day"] || moved(edited.end, event.endAt)))
    changes.end = storedInstant(edited.end, edited.allDay);
  if (changes.start || changes.end) changes.timezone = systemZone();
  return changes;
}

export async function getEvent(cli: Cli, id: string): Promise<CalendarEvent | undefined> {
  const output = await runMemry(cli, ["calendar", "events", "get"], { positionals: [id] });
  return output === null ? undefined : parseCalendarEvent(output);
}

/** The title travels in `--stdin-json` with every other field: it may start with `--`. */
export async function createEvent(cli: Cli, fields: EventFields): Promise<CalendarEvent> {
  const input = { positionals: [fields.title], flags: createFlags(fields) };
  return parseCalendarEvent(await runMemry(cli, ["calendar", "events", "create"], input));
}

/** Writes only `changes` (`eventChanges`); the CLI leaves every other field alone. */
export async function updateEvent(cli: Cli, id: string, changes: Record<string, string>): Promise<CalendarEvent> {
  const output = await runMemry(cli, ["calendar", "events", "update"], { positionals: [id], flags: changes });
  return parseCalendarEvent(output);
}

/** Deletes for good; run it only through `listWrite` with a confirmation. */
export async function deleteEvent(cli: Cli, id: string): Promise<void> {
  await runMemry(cli, ["calendar", "events", "delete", "--yes"], { positionals: [id] });
}
