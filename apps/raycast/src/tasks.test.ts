import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as runner from "./cli/run";
import { fromLocalDate, localDate } from "./dates";
import type { Task } from "./model/task";
import { DUE_PRESETS, dueFields, listTasks, sectionArgs, sectionOf, taskChanges, tasksBySection } from "./tasks";
import { inZone } from "./zone-test-support";

vi.mock("@raycast/api", () => ({ getPreferenceValues: vi.fn() }));

const task = (id: string, rest: Partial<Task> = {}): Task => ({
  id,
  title: id,
  description: "",
  projectId: "inbox",
  priority: 0,
  repeating: false,
  tags: [],
  ...rest,
});

describe("sectionArgs", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("sends the local day at 00:30 in UTC+3, where the UTC day is still yesterday", () => {
    inZone("Europe/Istanbul", () => {
      vi.setSystemTime(new Date("2026-03-01T21:30:00.000Z"));
      expect(sectionArgs(new Date())).toEqual({
        overdue: ["tasks", "overdue", "--date", "2026-03-02"],
        today: ["tasks", "today", "--date", "2026-03-02"],
        upcoming: ["tasks", "upcoming", "--from", "2026-03-03", "--days", "7"],
      });
      // A task due on the local day is in Today, not Upcoming.
      const list = { today: localDate(), tasks: [task("due", { dueDate: "2026-03-02" })] };
      expect(tasksBySection(list).today.map(({ id }) => id)).toEqual(["due"]);
    });
  });

  it("sends the local day in a zone behind UTC, at 00:30 and at 23:30 when the UTC day is tomorrow", () => {
    inZone("America/New_York", () => {
      vi.setSystemTime(new Date("2026-03-02T05:30:00.000Z"));
      expect(sectionArgs(new Date()).today).toEqual(["tasks", "today", "--date", "2026-03-02"]);
      vi.setSystemTime(new Date("2026-03-03T04:30:00.000Z"));
      expect(sectionArgs(new Date())).toEqual({
        overdue: ["tasks", "overdue", "--date", "2026-03-02"],
        today: ["tasks", "today", "--date", "2026-03-02"],
        upcoming: ["tasks", "upcoming", "--from", "2026-03-03", "--days", "7"],
      });
    });
  });
});

describe("tasksBySection", () => {
  const list = {
    today: "2026-03-02",
    tasks: [
      task("later", { dueDate: "2026-03-05" }),
      task("untimed", { dueDate: "2026-03-02" }),
      task("timed", { dueDate: "2026-03-02", dueTime: "09:00", projectId: "work" }),
      task("old", { dueDate: "2026-02-01" }),
      task("yesterday", { dueDate: "2026-03-01" }),
      task("done", { dueDate: "2026-03-02", completedAt: "2026-03-02T08:00:00.000Z" }),
      task("undated"),
    ],
  };

  it("puts each open dated task in one section, earliest first and a timed task first on its day", () => {
    const ids = (tasks: Task[]) => tasks.map(({ id }) => id);
    const sections = tasksBySection(list);
    expect({
      overdue: ids(sections.overdue),
      today: ids(sections.today),
      upcoming: ids(sections.upcoming),
    }).toEqual({ overdue: ["old", "yesterday"], today: ["timed", "untimed"], upcoming: ["later"] });
    expect(sectionOf(task("x"), list.today)).toBeUndefined();
  });

  it("keeps the tasks of one project", () => {
    const sections = tasksBySection(list, "work");
    expect([...sections.overdue, ...sections.today, ...sections.upcoming].map(({ id }) => id)).toEqual(["timed"]);
  });
});

describe("the task form", () => {
  it("takes the day of a picked date, and its time unless a whole day was picked", () => {
    const at = fromLocalDate("2026-03-02", "14:05");
    expect(dueFields(at, false)).toEqual({ dueDate: "2026-03-02", dueTime: "14:05" });
    expect(dueFields(at, true)).toEqual({ dueDate: "2026-03-02" });
    expect(dueFields(null, false)).toEqual({});
  });

  it("writes only the fields an edit changed", () => {
    const before = task("t", { title: "Old", dueDate: "2026-03-02", priority: 1, statusId: "s" });
    const same = { title: "Old", description: "", projectId: "inbox", priority: 1 as const, dueDate: "2026-03-02" };
    expect(taskChanges(before, same)).toEqual({});
    expect(
      taskChanges(before, {
        ...same,
        title: "--New",
        priority: 4,
        projectId: "work",
        dueDate: "2026-03-09",
        dueTime: "08:00",
      }),
    ).toEqual({ title: "--New", priority: 4, projectId: "work", dueDate: "2026-03-09", dueTime: "08:00" });
  });

  it("clears with null the due date or time an edit removed", () => {
    const fields = { title: "t", description: "", projectId: "inbox", priority: 0 as const };
    expect(taskChanges(task("t", { dueDate: "2026-03-02" }), fields)).toEqual({ dueDate: null });
    expect(taskChanges(task("t", { dueDate: "2026-03-02", dueTime: "09:00" }), fields)).toEqual({
      dueDate: null,
      dueTime: null,
    });
    expect(
      taskChanges(task("t", { dueDate: "2026-03-02", dueTime: "09:00" }), { ...fields, dueDate: "2026-03-02" }),
    ).toEqual({ dueTime: null });
    expect(taskChanges(task("t"), { ...fields, dueDate: "2026-03-02" })).toEqual({ dueDate: "2026-03-02" });
  });
});

describe("DUE_PRESETS", () => {
  it("dates Today, Tomorrow and Next Week from the local day the user picks them on", () => {
    inZone("Europe/Istanbul", () => {
      const now = new Date("2026-12-19T21:30:00.000Z"); // Sunday 00:30 local
      expect(DUE_PRESETS.map(({ title, date }) => `${title} ${localDate(date(now))}`)).toEqual([
        "Today 2026-12-20",
        "Tomorrow 2026-12-21",
        "Next Week 2026-12-21",
      ]);
    });
  });
});

describe("listTasks", () => {
  afterEach(() => vi.restoreAllMocks());

  it("spawns one tasks list command bounded to dated tasks through upcoming", async () => {
    const cli = { file: "/fake/memrynote", prefix: [] };
    const spy = vi.spyOn(runner, "runMemry").mockResolvedValue([]);
    await inZone("Europe/Istanbul", async () => {
      const result = await listTasks(cli, new Date("2026-03-01T21:30:00.000Z"));
      expect(result).toEqual({ today: "2026-03-02", tasks: [] });
    });
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy).toHaveBeenCalledWith(cli, ["tasks", "list", "--due-after", "0000-01-01", "--due-before", "2026-03-10"]);
  });
});
