import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { getPreferenceValues } from "@raycast/api";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  agendaDays,
  canDeleteEvent,
  canEditEvent,
  createEvent,
  deleteEvent,
  eventChanges,
  getEvent,
  itemLink,
  listAgenda,
  startDay,
  systemZone,
  timeLabel,
  updateEvent,
} from "./agenda";
import type { EventFields } from "./agenda";
import { runMemry } from "./cli/run";
import { cliBinary, sandbox } from "./cli/test-support";
import { addDays, fromLocalDate, localDate } from "./dates";
import { taskLink } from "./links";
import { listWrite } from "./list-write";

vi.mock("@raycast/api", () => ({ getPreferenceValues: vi.fn() }));

/** The crate's test binary, which takes the CLI's arguments directly. */
const cli = { file: cliBinary(), prefix: [] };

const day = (days: number) => localDate(addDays(new Date(), days));

const fields = (title: string, start: Date, rest: Partial<EventFields> = {}): EventFields => ({
  title,
  description: "",
  location: "",
  start,
  allDay: false,
  ...rest,
});

/** The agenda row of event `id`, and the day section it is listed under. */
async function listed(sourceId: string) {
  for (const section of agendaDays(await listAgenda(cli))) {
    const item = section.items.find((row) => row.sourceId === sourceId);
    if (item) return { section: section.title, date: section.date, item };
  }
  return undefined;
}

/** A weekly ICS feed with one series that started two weeks ago, served on loopback. */
function serveFeed() {
  const stamp = (date: Date) => `${localDate(date).replaceAll("-", "")}T090000Z`;
  const feed = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//raycast-test//EN",
    "BEGIN:VEVENT",
    "UID:weekly@raycast-test",
    "DTSTAMP:20260101T000000Z",
    `DTSTART:${stamp(addDays(new Date(), -14))}`,
    "RRULE:FREQ=WEEKLY",
    "SUMMARY:Team sync",
    "END:VEVENT",
    "END:VCALENDAR",
    "",
  ].join("\r\n");
  const server = createServer((_, response) => response.writeHead(200, { "Content-Type": "text/calendar" }).end(feed));
  return new Promise<typeof server>((resolve) => server.listen(0, "127.0.0.1", () => resolve(server)));
}

/** Calendar events and the agenda through the real `memrynote-cli` binary and a sandbox vault. */
describe("the agenda against the real CLI", () => {
  let feed: Awaited<ReturnType<typeof serveFeed>>;

  beforeAll(async () => {
    const { vault } = sandbox();
    vi.mocked(getPreferenceValues).mockReturnValue({ vault });
    // The feed is on loopback; a proxy from the environment would answer for it instead.
    process.env.NO_PROXY = process.env.no_proxy = "127.0.0.1,localhost";
    feed = await serveFeed();
  });

  afterAll(() => feed?.close());

  it("finds a timed and an all-day event under their local days, in the system zone", async () => {
    const timed = await createEvent(
      cli,
      fields("--Standup", fromLocalDate(day(1), "10:00"), {
        end: fromLocalDate(day(1), "11:00"),
        description: "Agenda\nand notes",
        location: "Room 1",
      }),
    );
    const allDay = await createEvent(cli, fields("Holiday", fromLocalDate(day(2), "15:00"), { allDay: true }));
    expect(await getEvent(cli, timed.id)).toMatchObject({
      title: "--Standup",
      description: "Agenda\nand notes",
      location: "Room 1",
      timezone: systemZone(),
      isAllDay: false,
    });
    expect(await listed(timed.id)).toMatchObject({ section: "Tomorrow", date: day(1) });
    expect(timeLabel((await listed(timed.id))!.item)).toBe("10:00–11:00");
    const holiday = await listed(allDay.id);
    expect(holiday).toMatchObject({ date: day(2), item: { isAllDay: true } });
    expect(timeLabel(holiday!.item)).toBe("All day");
    expect(canEditEvent(holiday!.item) && canDeleteEvent(holiday!.item)).toBe(true);
  });

  it("lists an event at 23:30 local time under that local day", async () => {
    const late = await createEvent(cli, fields("Late call", fromLocalDate(day(0), "23:30")));
    const row = await listed(late.id);
    expect(row).toMatchObject({ section: "Today", date: day(0) });
    expect(startDay(row!.item)).toBe(day(0));
    expect(timeLabel(row!.item)).toBe("23:30");
  });

  it("moves an event to a new time", async () => {
    const event = await createEvent(cli, fields("Review", fromLocalDate(day(3), "09:00")));
    const changes = eventChanges(event, fields("Review", fromLocalDate(day(4), "14:30")));
    expect(Object.keys(changes).toSorted()).toEqual(["start", "timezone"]);
    await updateEvent(cli, event.id, changes);
    const row = await listed(event.id);
    expect(row?.date).toBe(day(4));
    expect(timeLabel(row!.item)).toBe("14:30");
  });

  it("deletes only after the confirmation, and a cancelled one runs nothing", async () => {
    const event = await createEvent(cli, fields("Dentist", fromLocalDate(day(2), "08:00")));
    const apply = <T>(update: Promise<T>) => update;
    expect(
      await listWrite(
        () => deleteEvent(cli, event.id),
        apply,
        async () => false,
      ),
    ).toEqual({ ran: false });
    expect(await getEvent(cli, event.id)).toBeDefined();
    expect(
      await listWrite(
        () => deleteEvent(cli, event.id),
        apply,
        async () => true,
      ),
    ).toMatchObject({ ran: true });
    expect(await getEvent(cli, event.id)).toBeUndefined();
    expect(await listed(event.id)).toBeUndefined();
  });

  it("lists a task with a due date as a read-only task", async () => {
    const { id } = (await runMemry(cli, ["tasks", "create"], {
      positionals: ["Pay rent"],
      flags: { due: day(2) },
    })) as { id: string };
    const row = await listed(id);
    expect(row).toMatchObject({ date: day(2), item: { sourceType: "task", isAllDay: true } });
    expect([canEditEvent(row!.item), canDeleteEvent(row!.item)]).toEqual([false, false]);
  });

  it("lists the next occurrence of a weekly task read-only, opening the task", async () => {
    const weekly =
      '{"frequency":"weekly","interval":1,"endType":"never","completedCount":0,"createdAt":"2026-01-01T00:00:00.000Z"}';
    const { id } = (await runMemry(cli, ["tasks", "create"], {
      positionals: ["Water plants"],
      flags: { due: day(-2), repeat: weekly },
    })) as { id: string };
    const rows = (await listAgenda(cli)).items.filter((item) => item.sourceId === id);
    expect(rows.map((row) => [startDay(row), row.isOccurrence])).toEqual([[day(5), true]]);
    expect([canEditEvent(rows[0]), canDeleteEvent(rows[0])]).toEqual([false, false]);
    expect(itemLink(rows[0])).toBe(taskLink(id));
  });

  it("lists a subscribed calendar's weekly series read-only, one row per week", async () => {
    const { port } = feed.address() as AddressInfo;
    await runMemry(cli, ["calendar", "ics", "subscribe"], {
      positionals: [`http://127.0.0.1:${port}/team.ics`],
      flags: { name: "Team" },
    });
    const rows = (await listAgenda(cli)).items.filter((item) => item.title === "Team sync");
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ sourceType: "external_event", sourceTitle: "Team" });
    expect([canEditEvent(rows[0]), canDeleteEvent(rows[0])]).toEqual([false, false]);
  });
});
