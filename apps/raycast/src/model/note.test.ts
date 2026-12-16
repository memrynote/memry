import { describe, expect, it } from "vitest";
import { parseNote } from "./note";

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
