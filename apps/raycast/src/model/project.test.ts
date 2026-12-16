import { describe, expect, it } from "vitest";
import { parseProjects } from "./project";
import { goldenOutputs } from "./test-support";

describe("parseProjects", () => {
  it("reads every `projects list` answer the CLI goldens record, archived projects marked", () => {
    const outputs = goldenOutputs("expected/projects.json", "--json projects list");
    expect(outputs).toHaveLength(3);
    expect(parseProjects(outputs[1])).toEqual([
      { id: "inbox", name: "Inbox", color: "#6366f1", isInbox: true, archived: false },
      { id: "<id1>", name: "Alpha Two", color: "#445566", isInbox: false, archived: false },
      { id: "<id2>", name: "Beta", color: "#6366f1", isInbox: false, archived: true },
    ]);
    for (const output of outputs) {
      expect(parseProjects(output).map((project) => project.id)).toEqual(
        (output as { id: string }[]).map((project) => project.id),
      );
    }
  });

  it("throws on output it cannot show", () => {
    expect(() => parseProjects({ projects: [] })).toThrow(/not a list/);
    expect(() => parseProjects([{ id: "", name: "x" }])).toThrow(/without an id/);
    expect(() => parseProjects([{ id: "p1" }])).toThrow(/p1 without a name/);
    expect(parseProjects([{ id: "p1", name: "P", color: null, extra: 1 }])).toEqual([
      { id: "p1", name: "P", isInbox: false, archived: false },
    ]);
  });
});
