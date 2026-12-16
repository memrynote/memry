import { readFileSync } from "node:fs";
import { join } from "node:path";
import { getPreferenceValues } from "@raycast/api";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  agendaDays,
  agendaWindow,
  allDayDate,
  canDeleteEvent,
  canEditEvent,
  dayTitle,
  eventChanges,
  eventProblems,
  itemLink,
  listAgenda,
  storedInstant,
  timeLabel,
} from "./agenda";
import type { EventFields } from "./agenda";
import { script, tempDir } from "./cli/test-support";
import { fromLocalDate } from "./dates";
import type { AgendaItem, CalendarEvent } from "./model/calendar";
import { inZone } from "./zone-test-support";

vi.mock("@raycast/api", () => ({ getPreferenceValues: vi.fn() }));

const item = (over: Partial<AgendaItem>): AgendaItem => ({
  id: "event:e",
  sourceType: "event",
  sourceId: "e",
  title: "Item",
  startAt: "2026-03-02T09:00:00.000Z",
  isAllDay: false,
  canEdit: true,
  canDelete: true,
  ...over,
});

const at = (date: string, time?: string) => fromLocalDate(date, time).toISOString();

afterEach(() => vi.useRealTimers());

describe("agendaWindow", () => {
  it("runs from local midnight at 00:30 in a zone ahead of UTC, where the UTC day is still yesterday", () => {
    inZone("Europe/Istanbul", () => {
      const { start, end } = agendaWindow(new Date("2026-03-01T21:30:00.000Z"));
      expect([start.toISOString(), end.toISOString()]).toEqual([
        "2026-03-01T21:00:00.000Z",
        "2026-03-08T21:00:00.000Z",
      ]);
    });
  });

  it("spans seven local days across a daylight-saving change", () => {
    inZone("America/New_York", () => {
      // Clocks go forward on 2026-03-08: the week is an hour short.
      const { start, end } = agendaWindow(fromLocalDate("2026-03-05", "10:00"));
      expect([start.toISOString(), end.toISOString()]).toEqual([
        "2026-03-05T05:00:00.000Z",
        "2026-03-12T04:00:00.000Z",
      ]);
    });
  });

  it("asks the CLI for that window at the time on the clock", async () => {
    const dir = tempDir();
    const cli = { file: script(join(dir, "memrynote"), `echo "$@" > ${dir}/argv\necho '{"items":[]}'`), prefix: [] };
    vi.mocked(getPreferenceValues).mockReturnValue({});
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-03-01T21:30:00.000Z"));
    const zone = process.env.TZ;
    process.env.TZ = "Europe/Istanbul";
    try {
      expect(await listAgenda(cli)).toEqual({ today: "2026-03-02", items: [] });
    } finally {
      process.env.TZ = zone;
      if (zone === undefined) delete process.env.TZ;
    }
    expect(readFileSync(join(dir, "argv"), "utf8").trim()).toBe(
      "--json calendar range --start 2026-03-01T21:00:00.000Z --end 2026-03-08T21:00:00.000Z --include-task-occurrences",
    );
  });
});

describe("agendaDays", () => {
  it("names Today, Tomorrow, then the weekday and date, across a daylight-saving change", () => {
    inZone("America/New_York", () => {
      expect(dayTitle("2026-03-07", "2026-03-07")).toBe("Today");
      expect(dayTitle("2026-03-08", "2026-03-07")).toBe("Tomorrow");
      expect(dayTitle("2026-03-09", "2026-03-07")).toBe(
        fromLocalDate("2026-03-09").toLocaleDateString(undefined, { weekday: "long", month: "short", day: "numeric" }),
      );
      expect(dayTitle("2026-03-09", "2026-03-07")).toMatch(/Monday/);
    });
  });

  it("lists each item once under its local day, all-day items first, then by start", () => {
    inZone("Europe/Istanbul", () => {
      const days = agendaDays({
        today: "2026-03-02",
        items: [
          item({ id: "late", title: "Late", startAt: at("2026-03-02", "23:30"), endAt: at("2026-03-03", "00:15") }),
          item({ id: "early", title: "Early", startAt: at("2026-03-02", "08:00"), endAt: at("2026-03-02", "09:00") }),
          item({ id: "allday", title: "Holiday", startAt: at("2026-03-02"), isAllDay: true }),
          item({ id: "running", title: "Offsite", startAt: at("2026-02-27"), endAt: at("2026-03-04"), isAllDay: true }),
          item({ id: "task", sourceType: "task", title: "Due", startAt: at("2026-03-04"), isAllDay: true }),
        ],
      });
      expect(days.map((day) => [day.date, day.title, day.items.map(({ id }) => id)])).toEqual([
        ["2026-03-02", "Today", ["running", "allday", "early", "late"]],
        ["2026-03-04", dayTitle("2026-03-04", "2026-03-02"), ["task"]],
      ]);
      const [today] = days;
      expect(today.items.map(timeLabel)).toEqual([
        "All day",
        "All day",
        "08:00–09:00",
        expect.stringMatching(/^23:30 – .*00:15$/),
      ]);
    });
  });

  it("has no days for an empty week", () => {
    expect(agendaDays({ today: "2026-03-02", items: [] })).toEqual([]);
  });
});

describe("itemLink", () => {
  it("opens events on their local day and every other kind as itself", () => {
    inZone("Europe/Istanbul", () => {
      // 22:30 UTC on the 1st is 01:30 on the 2nd in Istanbul.
      const evening = "2026-03-01T22:30:00.000Z";
      expect(itemLink(item({ sourceId: "ev 1", startAt: evening }))).toBe(
        "memry://calendar/event/ev%201?date=2026-03-02",
      );
      expect(itemLink(item({ sourceType: "external_event", sourceId: "x1", startAt: evening }))).toBe(
        "memry://calendar/event/x1?date=2026-03-02",
      );
      expect(itemLink(item({ sourceType: "task", sourceId: "t1" }))).toBe("memry://task/t1");
      expect(itemLink(item({ sourceType: "note", sourceId: "n1" }))).toBe("memry://note/n1");
      expect(itemLink(item({ sourceType: "note_date", sourceId: "d1", noteId: "n2" }))).toBe("memry://note/n2");
      expect(itemLink(item({ sourceType: "inbox_snooze", sourceId: "i1" }))).toBe("memry://open?item=i1");
    });
  });

  it("offers Edit and Delete only on the user's own events, as far as editability allows", () => {
    expect([canEditEvent(item({})), canDeleteEvent(item({}))]).toEqual([true, true]);
    for (const sourceType of ["task", "external_event", "reminder", "note", "other"] as const) {
      expect([canEditEvent(item({ sourceType })), canDeleteEvent(item({ sourceType }))]).toEqual([false, false]);
    }
    expect(canEditEvent(item({ canEdit: false }))).toBe(false);
    expect(canDeleteEvent(item({ canDelete: false }))).toBe(false);
  });
});

describe("event fields", () => {
  const fields = (over: Partial<EventFields>): EventFields => ({
    title: "Standup",
    description: "",
    location: "",
    start: fromLocalDate("2026-03-02", "09:00"),
    allDay: false,
    ...over,
  });

  it("stores an all-day day as its local midnight, as the app does", () => {
    inZone("Europe/Istanbul", () => {
      expect(storedInstant(fromLocalDate("2026-03-02", "15:45"), true)).toBe("2026-03-01T21:00:00.000Z");
      expect(storedInstant(fromLocalDate("2026-03-02", "15:45"), false)).toBe("2026-03-02T12:45:00.000Z");
      expect(allDayDate("2026-03-01T21:00:00.000Z")).toBe("2026-03-02");
      expect(allDayDate("2026-03-02T00:00:00.000Z")).toBe("2026-03-02");
      expect(allDayDate("2026-03-02")).toBe("2026-03-02");
    });
  });

  it("asks for a title and a start, and an end after the start", () => {
    expect(eventProblems({ ...fields({ title: "  " }), start: undefined })).toEqual({
      title: "Enter a title",
      start: "Pick when the event starts",
    });
    const start = fromLocalDate("2026-03-02", "09:00");
    expect(eventProblems(fields({ end: start }))).toEqual({ end: "Ends must be after Starts" });
    expect(eventProblems(fields({ end: fromLocalDate("2026-03-02", "08:00") }))).toEqual({
      end: "Ends must be after Starts",
    });
    expect(eventProblems(fields({ end: fromLocalDate("2026-03-02", "09:30") }))).toEqual({});
    expect(eventProblems(fields({ allDay: true, end: fromLocalDate("2026-03-02") }))).toEqual({});
    expect(eventProblems(fields({ allDay: true, end: fromLocalDate("2026-03-01") }))).toEqual({
      end: "Ends must be after Starts",
    });
  });

  it("keeps an end an event has, since the CLI cannot remove one", () => {
    const event: CalendarEvent = {
      id: "e",
      title: "Standup",
      description: "",
      location: "",
      startAt: "2026-03-02T09:00:00.000Z",
      endAt: "2026-03-02T09:30:00.000Z",
      timezone: "UTC",
      isAllDay: false,
    };
    expect(eventProblems(fields({}), event).end).toMatch(/only in the app/);
  });

  it("writes only what an edit changed, with the system zone when a time moved", () => {
    inZone("Europe/Istanbul", () => {
      const event: CalendarEvent = {
        id: "e",
        title: "Standup",
        description: "Daily",
        location: "Room 1",
        startAt: storedInstant(fromLocalDate("2026-03-02", "09:00"), false),
        endAt: storedInstant(fromLocalDate("2026-03-02", "09:30"), false),
        timezone: "Europe/Istanbul",
        isAllDay: false,
      };
      const same = fields({
        description: "Daily",
        location: "Room 1",
        end: fromLocalDate("2026-03-02", "09:30"),
      });
      expect(eventChanges(event, same)).toEqual({});
      expect(eventChanges(event, { ...same, title: "Sync", location: "" })).toEqual({ title: "Sync", location: "" });
      expect(eventChanges(event, { ...same, start: fromLocalDate("2026-03-02", "10:00") })).toEqual({
        start: "2026-03-02T07:00:00.000Z",
        timezone: "Europe/Istanbul",
      });
      expect(eventChanges(event, { ...same, allDay: true })).toEqual({
        "all-day": "true",
        start: "2026-03-01T21:00:00.000Z",
        end: "2026-03-01T21:00:00.000Z",
        timezone: "Europe/Istanbul",
      });
      // An all-day event stored at UTC midnight keeps its day untouched.
      const allDay = { ...event, startAt: "2026-03-02T00:00:00.000Z", endAt: undefined, isAllDay: true };
      expect(eventChanges(allDay, { ...same, end: undefined, allDay: true })).toEqual({});
    });
  });
});
