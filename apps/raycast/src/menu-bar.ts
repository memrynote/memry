import type { Cli } from "./cli/locate";
import { readiness } from "./cli/readiness";
import type { Readiness } from "./cli/readiness";
import { runMemry } from "./cli/run";
import { addDays, localDate, localTime } from "./dates";
import { parseRange } from "./model/calendar";
import type { AgendaItem } from "./model/calendar";
import { parseTasks } from "./model/task";
import type { Task } from "./model/task";
import { dueLabel, sectionArgs, sectionOf, tasksBySection } from "./tasks";

/** The menu lists at most this many tasks; Show All Tasks opens the rest. */
export const MENU_TASKS = 10;

/**
 * What one refresh read, as `useCachedPromise` keeps it (plain JSON): the three CLI answers with
 * the CLI that gave them, or the readiness state that stopped the refresh.
 */
export type TodaySnapshot =
  | { state: "ready"; cli: Cli; overdue: Task[]; dueToday: Task[]; items: AgendaItem[] }
  | Exclude<Readiness, { state: "ready" }>;

/**
 * One refresh: readiness, then `tasks overdue`, `tasks today` and `calendar range` for the local
 * day of `now`, in parallel. A failed call rejects, so the hook keeps the last menu it cached.
 */
export async function loadToday(now = new Date()): Promise<TodaySnapshot> {
  const ready = await readiness();
  if (ready.state !== "ready") return ready;
  const { cli } = ready;
  const tasks = sectionArgs(now);
  const day = ["--start", addDays(now, 0).toISOString(), "--end", addDays(now, 1).toISOString()];
  const [overdue, dueToday, range] = await Promise.all([
    runMemry(cli, tasks.overdue),
    runMemry(cli, tasks.today),
    runMemry(cli, ["calendar", "range", ...day]),
  ]);
  return {
    state: "ready",
    cli,
    overdue: parseTasks(overdue),
    dueToday: parseTasks(dueToday),
    items: parseRange(range),
  };
}

export type TodayMenu = {
  /** Open tasks that are overdue or due today: the menu bar title. */
  count: number;
  nextEvent?: AgendaItem;
  /** At most `MENU_TASKS` between them, overdue first. */
  overdue: Task[];
  today: Task[];
};

/** Your own events and the ones from calendars you subscribed to; tasks, reminders and notes are not events. */
const EVENT_TYPES: ReadonlySet<AgendaItem["sourceType"]> = new Set(["event", "external_event"]);

/**
 * The menu for the local day of `now`. The tasks are sectioned again against `now`, so a menu
 * cached before midnight counts yesterday's due tasks as overdue.
 */
export function todayMenu(snapshot: { overdue: Task[]; dueToday: Task[]; items: AgendaItem[] }, now: Date): TodayMenu {
  const sections = tasksBySection({ today: localDate(now), tasks: [...snapshot.overdue, ...snapshot.dueToday] });
  const overdue = sections.overdue.slice(0, MENU_TASKS);
  return {
    count: sections.overdue.length + sections.today.length,
    nextEvent: nextEvent(snapshot.items, now),
    overdue,
    today: sections.today.slice(0, MENU_TASKS - overdue.length),
  };
}

/**
 * The earliest timed event that starts before the local day of `now` ends and has not ended: one
 * still running from yesterday counts, as Show Agenda lists it under Today. One without an end
 * ends as it starts.
 */
export function nextEvent(items: AgendaItem[], now: Date): AgendaItem | undefined {
  const tomorrow = addDays(now, 1).getTime();
  return items
    .filter(
      (item) =>
        EVENT_TYPES.has(item.sourceType) &&
        !item.isAllDay &&
        Date.parse(item.startAt) < tomorrow &&
        Date.parse(item.endAt ?? item.startAt) > now.getTime(),
    )
    .toSorted((a, b) => Date.parse(a.startAt) - Date.parse(b.startAt) || a.title.localeCompare(b.title))[0];
}

/** A task row's subtitle, as Show Tasks shows it: an overdue task names its day, "Fri, Feb 27 17:00". */
export const taskDue = (task: Task, now: Date) => dueLabel(task, sectionOf(task, localDate(now)) ?? "today");

/** "09:30 Standup". */
export const eventTitle = (item: AgendaItem) => `${localTime(new Date(item.startAt))} ${item.title || "Untitled"}`;

/** The menu bar shows the count, or the icon alone when nothing is due. */
export const menuTitle = (count: number) => (count > 0 ? String(count) : undefined);
