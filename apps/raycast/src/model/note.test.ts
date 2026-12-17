import { describe, expect, it } from "vitest";
import { parseJournalEntry, parseNote, parseNoteList } from "./note";
import { goldenOutputs } from "./test-support";

const GOLDEN = "expected/notes-folders-write.json";

describe("parseNote", () => {
  it("keeps the id, the title, the body and the journal date, and ignores the rest", () => {
    expect(parseNote({ id: "n", title: "Day", content: "# Hi", journalDate: "2026-12-15", tags: [] })).toEqual({
      id: "n",
      title: "Day",
      content: "# Hi",
      journalDate: "2026-12-15",
    });
    expect(parseNote({ id: "p", title: "Plan", content: "", journalDate: null })).toEqual({
      id: "p",
      title: "Plan",
      content: "",
    });
  });

  it("reads every note record the CLI goldens print for create, append, rename and move", () => {
    const lines = [
      "--json notes update {a} --append more text",
      "--json notes rename {a} Gamma",
      "--json notes move {a} projects",
    ];
    for (const line of lines) {
      const [output] = goldenOutputs(GOLDEN, line);
      expect(parseNote(output)).toMatchObject({ id: "<id1>" });
    }
    expect(parseNote(goldenOutputs(GOLDEN, "--json notes rename {a} Gamma")[0])).toEqual({
      id: "<id1>",
      title: "Gamma",
      content: "new body\n",
    });
  });

  it("throws when the note is gone or a field is missing", () => {
    expect(() => parseNote(null)).toThrow(/no longer exists/);
    expect(() => parseNote({ title: "x", content: "" })).toThrow(/without an id/);
    expect(() => parseNote({ id: "n", content: "" })).toThrow(/without a title/);
    expect(() => parseNote({ id: "n", title: "x" })).toThrow(/without content/);
  });
});

describe("parseNoteList", () => {
  it("reads `notes list` as note rows with a one-line snippet, in the CLI's order", () => {
    const [output] = goldenOutputs(GOLDEN, "--json notes list");
    const rows = parseNoteList(output);
    expect(rows.map((row) => [row.kind, row.id, row.title])).toEqual(
      (output as { id: string; title: string }[]).map((note) => ["note", note.id, note.title]),
    );
    expect(rows[0]).toEqual({ kind: "note", id: "<id2>", title: "Beta", snippet: "Beta one item" });
  });

  it("drops an empty snippet and throws on output it cannot show", () => {
    expect(parseNoteList([{ id: "n", title: "T", content: "", snippet: " \n" }])).toEqual([
      { kind: "note", id: "n", title: "T" },
    ]);
    expect(() => parseNoteList({ notes: [] })).toThrow(/not a list/);
    expect(() => parseNoteList([{ title: "T", content: "" }])).toThrow(/without an id/);
  });
});

describe("parseJournalEntry", () => {
  it("reads the CLI's null for a day with no entry as no entry", () => {
    const outputs = goldenOutputs("expected/journal.json", "--json journal get 2025-01-02");
    expect(outputs).toEqual([null]);
    expect(parseJournalEntry(outputs[0])).toBeUndefined();
  });

  it("reads a day's record as a note, and throws on a record without its body", () => {
    expect(parseJournalEntry({ id: "j", title: "2026-12-15", content: "a\nb", journalDate: "2026-12-15" })).toEqual({
      id: "j",
      title: "2026-12-15",
      content: "a\nb",
      journalDate: "2026-12-15",
    });
    expect(() => parseJournalEntry({ id: "j", title: "2026-12-15" })).toThrow(/without content/);
  });
});
