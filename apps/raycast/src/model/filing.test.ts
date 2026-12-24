import { describe, expect, it } from "vitest";
import { parseFiled, parseFolders, parseFolderSuggestions } from "./filing";
import { goldenOutputs } from "./test-support";

describe("parseFolders", () => {
  it("reads every `folders list` answer the CLI goldens record", () => {
    expect(parseFolders(goldenOutputs("expected/notes-folders-read.json", "--json folders list")[0])).toEqual([
      "beta",
      "projects",
      "projects/sub",
      "projects/sub/deeper",
      "zeta",
    ]);
    expect(parseFolders(goldenOutputs("expected/folders-config.json", "--json folders list")[0])).toHaveLength(3);
  });

  it("throws on output it cannot show", () => {
    expect(() => parseFolders({ path: "a" })).toThrow(/not a list/);
    expect(() => parseFolders([{ path: "" }])).toThrow(/without a path/);
  });
});

describe("parseFolderSuggestions", () => {
  it("reads the golden's empty answer", () => {
    const [empty] = goldenOutputs("expected/inbox.json", "--json inbox suggestions {a}");
    expect(parseFolderSuggestions(empty)).toEqual([]);
  });

  it("keeps the folder suggestions in order and drops note and action ones", () => {
    expect(
      parseFolderSuggestions({
        suggestions: [
          {
            destination: { type: "folder", path: "Projects" },
            confidence: 0.9,
            reason: "Like 3 items",
            suggestedTags: [],
          },
          { destination: { type: "note", noteId: "n1", noteTitle: "Plan" }, confidence: 0.8, reason: "Similar" },
          { destination: { type: "folder", path: "Areas/Home" }, confidence: 0.5 },
          { destination: { type: "folder", path: "" }, confidence: 0.4, reason: "x" },
        ],
      }),
    ).toEqual([
      { path: "Projects", reason: "Like 3 items" },
      { path: "Areas/Home", reason: "" },
    ]);
  });

  it("throws when the answer is not a suggestion list", () => {
    expect(() => parseFolderSuggestions([])).toThrow(/not a list/);
  });
});

describe("parseFiled", () => {
  it("reads the created note or task of the goldens' filings and conversions", () => {
    const file = "expected/inbox-filing.json";
    expect(parseFiled(goldenOutputs(file, "--json inbox file {a} --folder Projects --tag filed")[0])).toEqual({
      noteId: "<id11>",
    });
    expect(parseFiled(goldenOutputs(file, "--json inbox convert-note {b}")[0])).toEqual({ noteId: "<id12>" });
    expect(parseFiled(goldenOutputs(file, "--json inbox convert-task {c}")[0])).toEqual({ taskId: "<id13>" });
  });

  it("throws the CLI's error for a refusal that exits 0", () => {
    const file = "expected/inbox-filing.json";
    const [, refusedNote] = goldenOutputs(file, "--json inbox convert-note {b}");
    const [, refusedTask] = goldenOutputs(file, "--json inbox convert-task {c}");
    expect(() => parseFiled(refusedNote)).toThrow(/^Item has already been filed$/);
    expect(() => parseFiled(refusedTask)).toThrow(/^Item has already been filed$/);
    expect(() => parseFiled({ success: false })).toThrow(/did not file/);
    expect(() => parseFiled(undefined)).toThrow(/did not file/);
  });
});
