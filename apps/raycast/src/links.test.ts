import { describe, expect, it } from "vitest";
import { calendarEventLink, inboxItemLink, journalLink, noteLink, taskLink } from "./links";

describe("links", () => {
  it("builds the app's link formats with encoded ids", () => {
    expect(noteLink("note_1")).toBe("memry://note/note_1");
    expect(noteLink("a/b c?#")).toBe("memry://note/a%2Fb%20c%3F%23");
    expect(taskLink("t 1")).toBe("memry://task/t%201");
    expect(journalLink("2026-12-15")).toBe("memry://journal/2026-12-15");
    expect(calendarEventLink("ev/1", "2026-12-15")).toBe("memry://calendar/event/ev%2F1?date=2026-12-15");
    expect(inboxItemLink("inbox&1")).toBe("memry://open?item=inbox%261");
  });

  it("refuses a date that is not YYYY-MM-DD", () => {
    expect(() => journalLink("2026-12-15T00:00")).toThrow(/YYYY-MM-DD/);
    expect(() => calendarEventLink("e", "")).toThrow(/YYYY-MM-DD/);
  });
});
