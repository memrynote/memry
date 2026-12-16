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

    const task = (await listTasks(cli)).tasks.find((open) => open.id === id);
    expect(task).toBeDefined();
    await setCompleted(cli, id, true);
    expect((await record(id)).completedAt).toEqual(expect.any(String));
    expect((await listTasks(cli)).tasks.some((open) => open.id === id)).toBe(false);
    if (task) await undoComplete(cli, task);
    expect(await record(id)).toEqual({ ...before, modifiedAt: expect.any(String) });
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

  // No Due Date: the CLI has no way to clear a due date (Departures in the PR). When this fails,
  // the CLI learned it, and the action and the form can offer it.
  it("cannot clear a due date: the CLI refuses every value but a real date", async () => {
    const { id } = await createTask(cli, fields("Dated", { dueDate: day(0) }));
    for (const due of ["", "null"]) {
      await expect(runMemry(cli, ["tasks", "update"], { positionals: [id], flags: { due } })).rejects.toThrow(
        /dueDate must be a real calendar date/,
      );
    }
    expect((await record(id)).dueDate).toBe(day(0));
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
