import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { parseCalendarEvent, parseRange } from "./calendar";
import { goldenOutputs } from "./test-support";

/**
 * `calendar range` has no CLI golden; its items are the projection's, which the contract vectors
 * pin (`packages/contracts/test-vectors/calendar.json` `projection.queries[].expected`).
 */
type Vector = { name: string; expected: Record<string, unknown>[] };
const VECTORS: Vector[] = JSON.parse(
  readFileSync(resolve(__dirname, "../../../../packages/contracts/test-vectors/calendar.json"), "utf8"),
).projection.queries;

/** The golden masks every instant as `<iso>`; any real one stands in for it. */
const unmask = (output: unknown): unknown =>
  JSON.parse(JSON.stringify(output).replaceAll('"<iso>"', '"2026-03-02T09:00:00.000Z"'));

describe("parseRange", () => {
  it("reads every item the projection vectors expect, of every source type", () => {
    const items = VECTORS.flatMap((vector) => vector.expected);
    expect(new Set(items.map((item) => item.sourceType))).toEqual(
      new Set(["event", "task", "reminder", "inbox_snooze", "external_event", "note", "note_date"]),
    );
    for (const vector of VECTORS) {
      const parsed = parseRange({ items: vector.expected });
      expect(
        parsed.map(({ id, sourceType, sourceId, title, startAt, isAllDay }) => ({
          projectionId: id,
          sourceType,
          sourceId,
          title,
          startAt,
          isAllDay,
        })),
      ).toEqual(
        vector.expected.map(({ projectionId, sourceType, sourceId, title, startAt, isAllDay }) => ({
          projectionId,
          sourceType,
          sourceId,
          title,
          startAt,
          isAllDay,
        })),
      );
    }
  });

  it("keeps the fields the agenda reads and ignores the rest", () => {
    const items = parseRange({ items: VECTORS.flatMap((vector) => vector.expected) });
    expect(items.find((item) => item.id === "event:evt-span")).toEqual({
      id: "event:evt-span",
      sourceType: "event",
      sourceId: "evt-span",
      title: "Offsite",
      startAt: "2026-10-30T04:00:00.000Z",
      endAt: "2026-11-03T05:00:00.000Z",
      isAllDay: true,
      canEdit: true,
      canDelete: true,
      sourceTitle: "memrynote",
    });
    const external = items.find((item) => item.sourceType === "external_event");
    expect(external).toMatchObject({ canEdit: false, canDelete: false });
    expect(items.find((item) => item.sourceType === "note_date")?.noteId).toBeTruthy();
  });

  it("shows a source type a newer app adds as read-only `other`", () => {
    const [item] = parseRange({
      items: [
        {
          projectionId: "x:1",
          sourceType: "habit",
          sourceId: "1",
          title: "Run",
          startAt: "2026-03-02T09:00:00Z",
          isAllDay: false,
        },
      ],
    });
    expect(item).toMatchObject({ sourceType: "other", canEdit: false, canDelete: false });
  });

  it("throws on output it cannot show", () => {
    const item = {
      projectionId: "event:e",
      sourceType: "event",
      sourceId: "e",
      title: "t",
      startAt: "2026-03-02T09:00:00Z",
      isAllDay: false,
    };
    expect(() => parseRange([item])).toThrow(/without items/);
    expect(() => parseRange({ items: [{ ...item, projectionId: "" }] })).toThrow(/without an id/);
    expect(() => parseRange({ items: [{ ...item, sourceId: null }] })).toThrow(/event:e without a source/);
    expect(() => parseRange({ items: [{ ...item, title: 3 }] })).toThrow(/event:e without a title/);
    expect(() => parseRange({ items: [{ ...item, startAt: "soon" }] })).toThrow(/event:e without a start/);
    expect(() => parseRange({ items: [{ ...item, isAllDay: "no" }] })).toThrow(/event:e without isAllDay/);
  });
});

describe("parseCalendarEvent", () => {
  const FILE = "expected/calendar.json";
  const STANDUP =
    "--json calendar events create Standup --start 2026-03-02T09:00:00.000Z --end 2026-03-02T09:30:00.000Z --location Room 1 --description Daily";

  it("reads the records of events create, get and update", () => {
    const outputs = [
      ...goldenOutputs(FILE, STANDUP),
      ...goldenOutputs(FILE, "--json calendar events get {standup}"),
      ...goldenOutputs(
        FILE,
        "--json calendar events update {standup} --title Sync --description  --location Room 2 --all-day false",
      ),
    ];
    expect(outputs).toHaveLength(3);
    const [created, got, updated] = outputs.map((output) => parseCalendarEvent(unmask(output)));
    expect(created).toEqual({
      id: "<id1>",
      title: "Standup",
      description: "Daily",
      location: "Room 1",
      startAt: "2026-03-02T09:00:00.000Z",
      endAt: "2026-03-02T09:00:00.000Z",
      timezone: "UTC",
      isAllDay: false,
    });
    expect(got).toEqual(created);
    expect(updated).toMatchObject({ title: "Sync", description: "", location: "Room 2" });
  });

  it("throws on a record it cannot edit", () => {
    const event = { id: "e1", title: "t", startAt: "2026-03-02T09:00:00Z", isAllDay: false };
    expect(() => parseCalendarEvent(null)).toThrow(/without an id/);
    expect(() => parseCalendarEvent({ ...event, title: null })).toThrow(/e1 without a title/);
    expect(() => parseCalendarEvent({ ...event, startAt: null })).toThrow(/e1 without a start/);
    expect(() => parseCalendarEvent({ ...event, isAllDay: 1 })).toThrow(/e1 without isAllDay/);
  });
});
