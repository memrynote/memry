import type { Cli } from "./cli/locate";
import { runMemry } from "./cli/run";
import { addDays, fromLocalDate, localDate, localTime, nextMonday } from "./dates";
import { parseProjects } from "./model/project";
import type { Project } from "./model/project";
import { parseCompletion, parseTask, parseTasks } from "./model/task";
import type { Completion, Priority, Task, TaskUndo } from "./model/task";

export const TASK_SECTIONS = ["overdue", "today", "upcoming"] as const;

export type TaskSection = (typeof TASK_SECTIONS)[number];

/** The open tasks of the three sections, and the local day they were read for. */
export type TaskList = { today: string; tasks: Task[] };

/** `tasks upcoming --from <tomorrow> --days 7` covers `[from, from + days]`: tomorrow through eight days ahead. */
const UPCOMING_DAYS = 7;

/**
 * The three reads for the local day of `now`. `tasks overdue` is before the date and `tasks today`
 * on it; Upcoming starts the day after, so no task is in two. The CLI's own default date is UTC.
 */
export function sectionArgs(now: Date): Record<TaskSection, string[]> {
  const today = localDate(now);
  return {
    overdue: ["tasks", "overdue", "--date", today],
    today: ["tasks", "today", "--date", today],
    upcoming: ["tasks", "upcoming", "--from", localDate(addDays(now, 1)), "--days", String(UPCOMING_DAYS)],
  };
}

/**
 * Fetches overdue, today, and upcoming (tomorrow through `UPCOMING_DAYS` days ahead) open tasks in
 * a single CLI invocation via `tasks list --due-after 0000-01-01 --due-before <until>`. The lower
 * bound excludes undated tasks (`"" < "0000-01-01"` in `crates/memrynote-cli/src/tasks.rs`).
 */
export async function listTasks(cli: Cli, now = new Date()): Promise<TaskList> {
  const today = localDate(now);
  const until = localDate(addDays(now, 1 + UPCOMING_DAYS));
  const output = await runMemry(cli, ["tasks", "list", "--due-after", "0000-01-01", "--due-before", until]);
  return { today, tasks: parseTasks(output) };
}

/** The section of an open task against the local day `today`; none for a done task or one without a due date. */
export function sectionOf(task: Task, today: string): TaskSection | undefined {
  if (task.completedAt || !task.dueDate) return undefined;
  if (task.dueDate < today) return "overdue";
  return task.dueDate === today ? "today" : "upcoming";
}

/** When a task is due, as its row shows it: "Today 17:00", or "Fri, Feb 27 17:00" in any other section. */
export function dueLabel(task: Task, section: TaskSection): string {
  const day =
    section === "today"
      ? "Today"
      : fromLocalDate(task.dueDate ?? "").toLocaleDateString(undefined, {
          weekday: "short",
          month: "short",
          day: "numeric",
        });
  return task.dueTime ? `${day} ${task.dueTime}` : day;
}

/** The sort key of a row: `~` sorts after every digit in code units, so an untimed task follows the timed ones of its day. */
const dueKey = (task: Task) => `${task.dueDate} ${task.dueTime ?? "~"}`;

/** The rows of each section, of `projectId` when given: earliest due first, a timed task before an untimed one that day. */
export function tasksBySection(list: TaskList, projectId?: string): Record<TaskSection, Task[]> {
  const sections: Record<TaskSection, Task[]> = { overdue: [], today: [], upcoming: [] };
  for (const task of list.tasks.toSorted((a, b) => (dueKey(a) < dueKey(b) ? -1 : dueKey(a) > dueKey(b) ? 1 : 0))) {
    const section = sectionOf(task, list.today);
    if (section && (!projectId || task.projectId === projectId)) sections[section].push(task);
  }
  return sections;
}

/** What the task form writes. `dueDate` is a local day `YYYY-MM-DD`, `dueTime` `HH:MM` on it. */
export type TaskFields = {
  title: string;
  description: string;
  projectId: string;
  priority: Priority;
  dueDate?: string;
  dueTime?: string;
};

/** The due fields of a picked date: the local day, and its time unless the user picked a whole day. */
export function dueFields(due: Date | null | undefined, fullDay: boolean): Pick<TaskFields, "dueDate" | "dueTime"> {
  if (!due) return {};
  return fullDay ? { dueDate: localDate(due) } : { dueDate: localDate(due), dueTime: localTime(due) };
}

/**
 * What an update writes: `null` clears the due date or time. `tasks update` reads `null` that way;
 * clearing the time clears its duration too, clearing the date keeps both (#7713).
 */
export type TaskChanges = Partial<Omit<TaskFields, "dueDate" | "dueTime">> & {
  dueDate?: string | null;
  dueTime?: string | null;
};

/** The fields `edited` changes on `task`; a due date or time the edit removed becomes `null`. */
export function taskChanges(task: Task, edited: TaskFields): TaskChanges {
  const changes: TaskChanges = {};
  if (edited.title !== task.title) changes.title = edited.title;
  if (edited.description !== task.description) changes.description = edited.description;
  if (edited.projectId !== task.projectId) changes.projectId = edited.projectId;
  if (edited.priority !== task.priority) changes.priority = edited.priority;
  if (edited.dueDate !== task.dueDate) changes.dueDate = edited.dueDate ?? null;
  if (edited.dueTime !== task.dueTime) changes.dueTime = edited.dueTime ?? null;
  return changes;
}

/** Every value, title included, travels in `--stdin-json`: a title may start with `--`. */
function flagsOf(changes: TaskChanges): Record<string, string> {
  const { title, description, projectId, priority, dueDate, dueTime } = changes;
  const flags = {
    title,
    description,
    project: projectId,
    priority: priority?.toString(),
    due: dueDate === null ? "null" : dueDate,
    "due-time": dueTime === null ? "null" : dueTime,
  };
  return Object.fromEntries(Object.entries(flags).filter((entry): entry is [string, string] => entry[1] !== undefined));
}

export async function createTask(cli: Cli, { title, description, ...rest }: TaskFields): Promise<Task> {
  const flags = flagsOf({ ...rest, ...(description ? { description } : {}) });
  return parseTask(await runMemry(cli, ["tasks", "create"], { positionals: [title], flags }));
}

/** Writes only the `changes` given; the CLI leaves every other field alone. */
export async function updateTask(cli: Cli, id: string, changes: TaskChanges): Promise<Task> {
  return parseTask(await runMemry(cli, ["tasks", "update"], { positionals: [id], flags: flagsOf(changes) }));
}

/**
 * Complete Task. A repeating task's completion closes this occurrence and creates the next under a
 * new id (`crates/memry-core/src/domain/tasks/lifecycle.rs`); the answer names it and carries the
 * `undo` that reverts both.
 */
export async function completeTask(cli: Cli, id: string): Promise<Completion> {
  return parseCompletion(await runMemry(cli, ["tasks", "done"], { positionals: [id] }));
}

/** A completion that rolled a series: it changed the task's `repeatConfig` or created the next occurrence. */
const rolled = ({ flags }: TaskUndo) => flags !== undefined && ("repeat" in flags || "next" in flags);

/**
 * Undoes Complete Task with the `undo` it printed. After a roll, `tasks undo-done` reopens the task
 * with its series and deletes the next occurrence in one write, the end of a series included. It
 * refuses (exit 1, `refused: ...`) once that occurrence was edited or referenced, and the error
 * carries the CLI's reason.
 *
 * A task that does not repeat gets its status back with `tasks update --status`, since `reopen`
 * moves a task out of a custom open status ("In Progress") into the project's default; that clears
 * `completedAt` as `reopen` does (`crates/memry-core/src/domain/tasks/update.rs`). `reopen` when the
 * task has no status, or moved to another project since (its old status is not a column there, and a
 * `reopen` after that write would leave the open task in it), or when the status write left it
 * completed (the status was deleted since). `undo-done` refuses those last two cases instead.
 */
export async function undoComplete(cli: Cli, task: Task, undo: TaskUndo): Promise<Task> {
  if (rolled(undo)) return parseTask(await runMemry(cli, ["tasks", "undo-done"], undo));
  const now = await runMemry(cli, ["tasks", "get"], { positionals: [task.id] });
  if (now === null) throw new Error("The task no longer exists");
  const restored =
    task.statusId && parseTask(now).projectId === task.projectId
      ? parseTask(
          await runMemry(cli, ["tasks", "update"], { positionals: [task.id], flags: { status: task.statusId } }),
        )
      : undefined;
  const reopened =
    restored && !restored.completedAt
      ? restored
      : parseTask(await runMemry(cli, ["tasks", "reopen"], { positionals: [task.id] }));
  if (reopened.completedAt) throw new Error("MemryNote kept the task completed. Reopen it in MemryNote.");
  return reopened;
}

/** Deletes for good, with its subtasks; run it only through `listWrite` with a confirmation. */
export async function deleteTask(cli: Cli, id: string): Promise<void> {
  await runMemry(cli, ["tasks", "delete", "--yes"], { positionals: [id] });
}

/** Every project, archived ones included. */
export async function listProjects(cli: Cli): Promise<Project[]> {
  return parseProjects(await runMemry(cli, ["projects", "list"]));
}

/** A due-date preset; `date` dates it at the moment the user picks it. */
export type DuePreset = { title: string; date: (now: Date) => Date };

/** Local days: Next Week is the next Monday after today. */
export const DUE_PRESETS: DuePreset[] = [
  { title: "Today", date: (now) => now },
  { title: "Tomorrow", date: (now) => addDays(now, 1) },
  { title: "Next Week", date: nextMonday },
];
