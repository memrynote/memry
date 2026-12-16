import { describe, expect, it } from "vitest";
import { parseJournalEntry, parseNote } from "./note";
import { goldenOutputs } from "./test-support";

describe("parseNote", () => {
  it("keeps the title, the body and the journal date, and ignores the rest", () => {
    expect(parseNote({ id: "n", title: "Day", content: "# Hi", journalDate: "2026-12-15", tags: [] })).toEqual({
      title: "Day",
      content: "# Hi",
      journalDate: "2026-12-15",
    });
    expect(parseNote({ title: "Plan", content: "", journalDate: null })).toEqual({ title: "Plan", content: "" });
  });

  it("throws when the note is gone or a field is missing", () => {
    expect(() => parseNote(null)).toThrow(/no longer exists/);
    expect(() => parseNote({ content: "" })).toThrow(/without a title/);
    expect(() => parseNote({ title: "x" })).toThrow(/without content/);
  });
});

describe("parseJournalEntry", () => {
  it("reads the CLI's null for a day with no entry as no entry", () => {
    const outputs = goldenOutputs("expected/journal.json", "--json journal get 2025-01-02");
    expect(outputs).toEqual([null]);
    expect(parseJournalEntry(outputs[0])).toBeUndefined();
  });

  it("reads a day's record as a note, and throws on a record without its body", () => {
    expect(parseJournalEntry({ title: "2026-12-15", content: "a\nb", journalDate: "2026-12-15" })).toEqual({
      title: "2026-12-15",
      content: "a\nb",
      journalDate: "2026-12-15",
    });
    expect(() => parseJournalEntry({ title: "2026-12-15" })).toThrow(/without content/);
  });
});
