import { fields } from "./fields";

/** The CLI's priorities by number: 0 none, 1 low, 2 medium, 3 high, 4 urgent. */
export const PRIORITIES = ["None", "Low", "Medium", "High", "Urgent"] as const;

export type Priority = 0 | 1 | 2 | 3 | 4;

export const isPriority = (value: unknown): value is Priority =>
  typeof value === "number" && Number.isInteger(value) && value >= 0 && value < PRIORITIES.length;

/**
 * One `TaskRecord` (`crates/memrynote-cli/src/tasks.rs` `record`), with the fields Show Tasks and
 * the task form read. `dueDate` is a local day, `YYYY-MM-DD`, and `dueTime` is `HH:MM`; a missing
 * one means the task has none. `repeating` is a task with a `repeatConfig`: completing it closes this
 * occurrence and creates the next.
 */
export type Task = {
  id: string;
  title: string;
  description: string;
  projectId: string;
  statusId?: string;
  priority: Priority;
  dueDate?: string;
  dueTime?: string;
  completedAt?: string;
  repeating: boolean;
  tags: string[];
};

/** Parses the `--json` output of `tasks today|overdue|upcoming|list`: `TaskRecord[]`. Unknown fields are ignored. */
export function parseTasks(output: unknown): Task[] {
  if (!Array.isArray(output)) throw new Error("MemryNote returned tasks that are not a list");
  return output.map(parseTask);
}

/** Parses one `TaskRecord`, the answer of `tasks get|create|update|done|reopen`. */
export function parseTask(output: unknown): Task {
  const field = fields(output);
  const text = (key: string) => {
    const value = field.get(key);
    return typeof value === "string" && value !== "" ? value : undefined;
  };
  const id = text("id");
  const title = field.get("title");
  const projectId = text("projectId");
  const priority = field.get("priority");
  const tags = field.get("tags");
  const repeat = field.get("repeatConfig");
  if (!id) throw new Error("MemryNote returned a task without an id");
  if (typeof title !== "string") throw new Error(`MemryNote returned task ${id} without a title`);
  if (!projectId) throw new Error(`MemryNote returned task ${id} without a project`);
  if (!isPriority(priority)) throw new Error(`MemryNote returned task ${id} with priority ${String(priority)}`);
  const optional = (key: "statusId" | "dueDate" | "dueTime" | "completedAt") => {
    const value = text(key);
    return value ? { [key]: value } : {};
  };
  return {
    id,
    title,
    description: text("description") ?? "",
    projectId,
    ...optional("statusId"),
    priority,
    ...optional("dueDate"),
    ...optional("dueTime"),
    ...optional("completedAt"),
    repeating: typeof repeat === "object" && repeat !== null,
    tags: Array.isArray(tags) ? tags.filter((tag): tag is string => typeof tag === "string") : [],
  };
}
