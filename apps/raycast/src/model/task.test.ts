import { describe, expect, it } from "vitest";
import { goldenOutputs } from "./test-support";
import { parseCompletion, parseTask, parseTasks, PRIORITIES } from "./task";

const DAYS = "expected/tasks-days-bulk.json";

describe("parseTasks", () => {
  it("reads every day-view and list answer the CLI goldens record", () => {
    const outputs = [
      ...goldenOutputs(DAYS, "--json tasks today --date 2026-03-01"),
      ...goldenOutputs(DAYS, "--json tasks overdue --date 2026-03-01"),
      ...goldenOutputs(DAYS, "--json tasks upcoming --from 2026-02-28"),
      ...goldenOutputs(DAYS, "--json tasks upcoming --from 2026-03-01 --days 3"),
      ...goldenOutputs("expected/tasks.json", "--json tasks list"),
    ];
    expect(outputs.length).toBeGreaterThan(5);
    for (const output of outputs) {
      const records = output as { id: string; title: string; dueDate: string | null }[];
      const parsed = parseTasks(output);
      expect(parsed.map(({ id, title, dueDate }) => ({ id, title, dueDate }))).toEqual(
        records.map(({ id, title, dueDate }) => ({ id, title, dueDate: dueDate ?? undefined })),
      );
    }
  });

  it("keeps the fields the views read, turns nulls into absent fields and ignores the rest", () => {
    const [today] = goldenOutputs(DAYS, "--json tasks today --date 2026-03-01");
    expect(parseTasks(today)).toEqual([
      {
        id: "<id1>",
        title: "Alpha",
        description: "",
        projectId: "inbox",
        statusId: "inbox-todo",
        priority: 0,
        dueDate: "2026-03-01",
        repeating: false,
        tags: [],
      },
    ]);
    const created = goldenOutputs("expected/tasks.json", "--json tasks list").at(-1) as unknown[];
    const report = parseTasks(created).find((task) => task.title === "Write report");
    expect(report).toMatchObject({ description: "Quarterly numbers", priority: 2, tags: ["home", "work"] });
    const call = parseTasks(created).find((task) => task.title === "Call back");
    expect(call).toMatchObject({ dueDate: "2026-02-01", dueTime: "09:30" });
    expect(
      parseTask({ id: "r", title: "r", projectId: "p", priority: 0, repeatConfig: { frequency: "daily" } }),
    ).toMatchObject({
      repeating: true,
    });
  });

  it("throws on output it cannot show", () => {
    const task = { id: "t1", title: "t", projectId: "inbox", priority: 0 };
    expect(() => parseTasks({ tasks: [task] })).toThrow(/not a list/);
    expect(() => parseTask({ ...task, id: "" })).toThrow(/without an id/);
    expect(() => parseTask({ ...task, title: null })).toThrow(/t1 without a title/);
    expect(() => parseTask({ ...task, projectId: undefined })).toThrow(/t1 without a project/);
    for (const priority of [5, -1, 1.5, "2", null]) {
      expect(() => parseTask({ ...task, priority })).toThrow(/t1 with priority/);
    }
  });
});

describe("parseCompletion", () => {
  const task = { id: "t1", title: "t", projectId: "inbox", priority: 0 };

  it("keeps the undo verbatim, keys it does not know included, and the next occurrence's id", () => {
    const undo = {
      positionals: ["t1"],
      flags: { status: "s", repeat: '{"frequency":"weekly"}', next: "t2", later: "x" },
      version: 2,
    };
    const completion = parseCompletion({ ...task, nextOccurrence: { ...task, id: "t2" }, undo });
    expect(completion).toMatchObject({ task: { id: "t1" }, nextId: "t2" });
    expect(completion.undo).toBe(undo);
  });

  it("has no undo or next occurrence when the CLI printed none, or an undo it cannot send back", () => {
    for (const undo of [null, undefined, "t1", {}, { positionals: [1] }, { positionals: ["t1"], flags: { next: 2 } }]) {
      const completion = parseCompletion({ ...task, nextOccurrence: null, undo });
      expect(completion).toEqual({ task: parseTask(task) });
    }
  });
});

describe("PRIORITIES", () => {
  it("names the CLI's priorities 0 to 4", () => {
    expect(PRIORITIES.map((title, value) => `${value} ${title}`)).toEqual([
      "0 None",
      "1 Low",
      "2 Medium",
      "3 High",
      "4 Urgent",
    ]);
    expect(parseTask({ id: "t", title: "t", projectId: "p", priority: 4 }).priority).toBe(4);
  });
});
