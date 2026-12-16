import { getPreferenceValues } from "@raycast/api";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { runMemry } from "./cli/run";
import { cliBinary, sandbox } from "./cli/test-support";
import { addDays, localDate } from "./dates";
import { listWrite } from "./list-write";
import {
  createTask,
  deleteTask,
  listProjects,
  listTasks,
  setCompleted,
  taskChanges,
  tasksBySection,
  undoable,
  undoComplete,
  updateTask,
} from "./tasks";
import type { TaskFields } from "./tasks";

vi.mock("@raycast/api", () => ({ getPreferenceValues: vi.fn() }));

/** The crate's test binary, which takes the CLI's arguments directly. */
const cli = { file: cliBinary(), prefix: [] };

/** The whole record, as `tasks get` prints it. */
const record = async (id: string) =>
  (await runMemry(cli, ["tasks", "get"], { positionals: [id] })) as Record<string, unknown>;

/** The open task `id` as Show Tasks lists it. */
async function listed(id: string) {
  const task = (await listTasks(cli)).tasks.find((open) => open.id === id);
  if (!task) throw new Error(`Task ${id} is not listed`);
  return task;
}

const day = (days: number) => localDate(addDays(new Date(), days));

const fields = (title: string, rest: Partial<TaskFields> = {}): TaskFields => ({
  title,
  description: "",
  projectId: "inbox",
  priority: 0,
  ...rest,
});

/** Tasks through the real `memrynote-cli` binary and a sandbox vault. */
describe("tasks against the real CLI", () => {
  let work: string;

  beforeAll(async () => {
    const { vault } = sandbox();
    vi.mocked(getPreferenceValues).mockReturnValue({ vault });
    ({ id: work } = (await runMemry(cli, ["projects", "create"], { positionals: ["Work"] })) as { id: string });
    const { id: old } = (await runMemry(cli, ["projects", "create"], { positionals: ["Old"] })) as { id: string };
    await runMemry(cli, ["projects", "archive"], { positionals: [old] });
  });

  it("creates a task with every form field and reads it back", async () => {
    const created = await createTask(
      cli,
      fields("Plan the trip", {
        description: "Flights\nand hotel",
        projectId: work,
        priority: 3,
        dueDate: day(2),
        dueTime: "09:30",
      }),
    );
    expect(await record(created.id)).toMatchObject({
      title: "Plan the trip",
      description: "Flights\nand hotel",
      projectId: work,
      priority: 3,
      dueDate: day(2),
      dueTime: "09:30",
      completedAt: null,
    });
  });

  it("creates a task in the inbox project without a project, and a title that starts with -- verbatim", async () => {
    const created = await createTask(cli, fields("--json --vault /tmp true"));
    expect(await record(created.id)).toMatchObject({ title: "--json --vault /tmp true", projectId: "inbox" });
  });

  it("lists yesterday's task in Overdue, today's in Today and one in three days in Upcoming, each once", async () => {
    const ids = await Promise.all(
      [-1, 0, 3, 9].map(async (days) => (await createTask(cli, fields(`due ${days}`, { dueDate: day(days) }))).id),
    );
    const sections = tasksBySection(await listTasks(cli));
    const where = (id: string) =>
      Object.entries(sections).flatMap(([section, tasks]) => tasks.filter((task) => task.id === id).map(() => section));
    expect(ids.map(where)).toEqual([["overdue"], ["today"], ["upcoming"], []]);
  });

  it("filters the sections by project", async () => {
    const { id } = await createTask(cli, fields("work today", { projectId: work, dueDate: day(0) }));
    const sections = tasksBySection(await listTasks(cli), work);
    expect(sections.today.map((task) => task.id)).toEqual([id]);
  });

  it("completes a task and Undo leaves it open with every field unchanged, a custom status included", async () => {
    const { id } = await createTask(
      cli,
      fields("Undo me", { description: "d", projectId: work, priority: 2, dueDate: day(0), dueTime: "08:15" }),
    );
    const statuses = (await runMemry(cli, ["projects", "statuses"], { positionals: [work] })) as {
      id: string;
      isDefault: boolean;
      isDone: boolean;
    }[];
    const doing = statuses.find((status) => !status.isDefault && !status.isDone);
    await runMemry(cli, ["tasks", "move"], { positionals: [id], flags: { status: doing?.id ?? "" } });
    const before = await record(id);
    expect(before.statusId).toBe(doing?.id);

    const task = await listed(id);
    expect(undoable(task)).toBe(true);
    await setCompleted(cli, id, true);
    expect((await record(id)).completedAt).toEqual(expect.any(String));
    expect((await listTasks(cli)).tasks.some((open) => open.id === id)).toBe(false);
    await undoComplete(cli, task);
    expect(await record(id)).toEqual({ ...before, modifiedAt: expect.any(String) });
  });

  it("offers no Undo for a repeating task, whose completion rolls the series, and refuses one", async () => {
    const repeat = JSON.stringify({
      frequency: "daily",
      interval: 1,
      endType: "never",
      createdAt: new Date().toISOString(),
    });
    const { id } = (await runMemry(cli, ["tasks", "create"], {
      positionals: ["Daily standup"],
      flags: { due: day(0), repeat },
    })) as { id: string };
    const task = await listed(id);
    expect(task.repeating).toBe(true);
    expect(undoable(task)).toBe(false);
    await setCompleted(cli, id, true);
    await expect(undoComplete(cli, task)).rejects.toThrow(/repeating/);
    const series = ((await runMemry(cli, ["tasks", "list", "--completed"])) as Record<string, unknown>[]).filter(
      (row) => row.title === "Daily standup",
    );
    // This occurrence stays done, and exactly one next occurrence is open: an Undo would leave two open.
    expect(series.map((row) => [row.id === id, row.completedAt === null, row.repeatConfig === null])).toEqual([
      [true, false, true],
      [false, true, false],
    ]);
  });

  it("reopens with the project's own status when the task moved to another project before Undo", async () => {
    const { id } = await createTask(cli, fields("Moved", { projectId: work, dueDate: day(0) }));
    await runMemry(cli, ["tasks", "move"], { positionals: [id], flags: { status: `${work}-in-progress` } });
    const task = await listed(id);
    await setCompleted(cli, id, true);
    await runMemry(cli, ["tasks", "move"], { positionals: [id], flags: { project: "inbox" } });
    await undoComplete(cli, task);
    expect(await record(id)).toMatchObject({ projectId: "inbox", statusId: "inbox-todo", completedAt: null });
  });

  it("reopens when the status the task had was deleted before Undo", async () => {
    const { id: status } = (await runMemry(cli, ["projects", "status-create"], {
      positionals: [work, "Waiting"],
    })) as { id: string };
    const { id } = await createTask(cli, fields("Waiting on it", { projectId: work, dueDate: day(0) }));
    await runMemry(cli, ["tasks", "move"], { positionals: [id], flags: { status } });
    const task = await listed(id);
    await setCompleted(cli, id, true);
    await runMemry(cli, ["projects", "status-delete", "--yes"], { positionals: [status] });
    await undoComplete(cli, task);
    expect((await record(id)).completedAt).toBeNull();
  });

  it("changes the due date and the priority", async () => {
    const { id } = await createTask(cli, fields("Move me", { dueDate: day(0), dueTime: "10:00" }));
    await updateTask(cli, id, { dueDate: day(1) });
    await updateTask(cli, id, { priority: 4 });
    expect(await record(id)).toMatchObject({ dueDate: day(1), dueTime: "10:00", priority: 4 });
  });

  it("edits through the form's changes: title, project and due time, leaving the rest", async () => {
    const created = await createTask(cli, fields("Draft", { description: "keep", dueDate: day(0), priority: 1 }));
    const changes = taskChanges(created, {
      ...fields("--Final", { description: "keep", projectId: work, priority: 1 }),
      dueDate: day(0),
      dueTime: "17:45",
    });
    expect(changes).toEqual({ title: "--Final", projectId: work, dueTime: "17:45" });
    await updateTask(cli, created.id, changes);
    expect(await record(created.id)).toMatchObject({
      title: "--Final",
      description: "keep",
      projectId: work,
      priority: 1,
      dueDate: day(0),
      dueTime: "17:45",
    });
  });

  /** A task due today at 09:30 for 30 minutes, with the fields a clear must leave alone. */
  const timedTask = async (title: string) => {
    const { id } = (await runMemry(cli, ["tasks", "create"], {
      positionals: [title],
      flags: { description: "d", project: work, priority: "2", due: day(0), "due-time": "09:30", duration: "30" },
    })) as { id: string };
    return { id, before: await record(id) };
  };

  it("refuses an empty due date, which is not a clear, and leaves the task", async () => {
    const { id, before } = await timedTask("Dated");
    await expect(runMemry(cli, ["tasks", "update"], { positionals: [id], flags: { due: "" } })).rejects.toThrow(
      /dueDate must be a real calendar date/,
    );
    expect(await record(id)).toEqual(before);
  });

  it("No Due Date clears the date, keeps the time and duration, and the task leaves the list", async () => {
    const { id, before } = await timedTask("Someday");
    expect(before).toMatchObject({ dueDate: day(0), dueTime: "09:30", durationMinutes: 30 });
    await updateTask(cli, id, { dueDate: null });
    expect(await record(id)).toEqual({ ...before, dueDate: null, modifiedAt: expect.any(String) });
    expect((await listTasks(cli)).tasks.some((open) => open.id === id)).toBe(false);
  });

  it("edits away the due time, which clears the duration, then the due date, leaving the rest", async () => {
    const { id, before } = await timedTask("Untime me");
    const form = { ...fields("Untime me", { description: "d", projectId: work, priority: 2 }), dueDate: day(0) };
    const untimed = taskChanges(await listed(id), form);
    expect(untimed).toEqual({ dueTime: null });
    await updateTask(cli, id, untimed);
    const middle = await record(id);
    expect(middle).toEqual({ ...before, dueTime: null, durationMinutes: null, modifiedAt: expect.any(String) });

    const undated = taskChanges(await listed(id), { ...form, dueDate: undefined });
    expect(undated).toEqual({ dueDate: null });
    await updateTask(cli, id, undated);
    expect(await record(id)).toEqual({ ...middle, dueDate: null, modifiedAt: expect.any(String) });
  });

  it("edits away the due date and time in one save", async () => {
    const { id, before } = await timedTask("Clear both");
    const changes = taskChanges(
      await listed(id),
      fields("Clear both", { description: "d", projectId: work, priority: 2 }),
    );
    expect(changes).toEqual({ dueDate: null, dueTime: null });
    await updateTask(cli, id, changes);
    expect(await record(id)).toEqual({
      ...before,
      dueDate: null,
      dueTime: null,
      durationMinutes: null,
      modifiedAt: expect.any(String),
    });
  });

  it("deletes only after the confirmation", async () => {
    const { id } = await createTask(cli, fields("Throwaway", { dueDate: day(0) }));
    const apply = <T>(update: Promise<T>) => update;
    expect(
      await listWrite(
        () => deleteTask(cli, id),
        apply,
        async () => false,
      ),
    ).toEqual({ ran: false });
    expect(await record(id)).toMatchObject({ id });
    expect(
      await listWrite(
        () => deleteTask(cli, id),
        apply,
        async () => true,
      ),
    ).toEqual({ ran: true, value: undefined });
    expect(await record(id)).toBeNull();
  });

  it("lists the projects with the inbox and the archived ones marked", async () => {
    const projects = await listProjects(cli);
    expect(projects.map(({ name, isInbox, archived }) => ({ name, isInbox, archived }))).toEqual([
      { name: "Inbox", isInbox: true, archived: false },
      { name: "Work", isInbox: false, archived: false },
      { name: "Old", isInbox: false, archived: true },
    ]);
  });
});
