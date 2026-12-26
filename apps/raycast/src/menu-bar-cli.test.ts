import { getPreferenceValues } from "@raycast/api";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { createEvent, itemLink } from "./agenda";
import type { EventFields } from "./agenda";
import { runMemry } from "./cli/run";
import { cliBinary, sandbox } from "./cli/test-support";
import { addDays, fromLocalDate, localDate } from "./dates";
import { calendarEventLink } from "./links";
import { eventTitle, loadToday, menuTitle, todayMenu } from "./menu-bar";
import type { TodaySnapshot } from "./menu-bar";

vi.mock("@raycast/api", () => ({ getPreferenceValues: vi.fn(), getApplications: vi.fn(async () => []) }));

/** The crate's test binary, which takes the CLI's arguments directly. */
const cli = { file: cliBinary(), prefix: [] };

const day = (days: number) => localDate(addDays(new Date(), days));

/** Noon of today: the events below are before, around and after it whenever the test runs. */
const noon = () => fromLocalDate(day(0), "12:00");

const event = (title: string, start: Date, rest: Partial<EventFields> = {}): EventFields => ({
  title,
  description: "",
  location: "",
  start,
  allDay: false,
  ...rest,
});

async function createTask(title: string, flags: Record<string, string> = {}): Promise<string> {
  return ((await runMemry(cli, ["tasks", "create"], { positionals: [title], flags })) as { id: string }).id;
}

async function menu() {
  const snapshot: TodaySnapshot = await loadToday(noon());
  if (snapshot.state !== "ready") throw new Error(`not ready: ${snapshot.state}`);
  return todayMenu(snapshot, noon());
}

/** One refresh through the real `memrynote-cli` binary, readiness included, against a sandbox vault. */
describe("the menu bar against the real CLI", () => {
  let stale = "";
  let review = "";
  let vault = "";

  beforeAll(async () => {
    ({ vault } = sandbox());
    vi.mocked(getPreferenceValues).mockReturnValue({ vault, cliPath: cli.file });
    stale = await createTask("File taxes", { due: day(-3) });
    await createTask("Call the bank", { due: day(-1) });
    await createTask("Buy milk", { due: day(0), "due-time": "17:00" });
    const done = await createTask("Already done", { due: day(0) });
    await runMemry(cli, ["tasks", "done"], { positionals: [done] });
    await createTask("Next week", { due: day(2) });
    await createTask("Someday");
    await createEvent(cli, event("Holiday", fromLocalDate(day(0)), { allDay: true }));
    await createEvent(cli, event("Standup", fromLocalDate(day(0), "08:00"), { end: fromLocalDate(day(0), "09:00") }));
    review = (
      await createEvent(
        cli,
        event("Design review", fromLocalDate(day(0), "13:00"), { end: fromLocalDate(day(0), "14:00") }),
      )
    ).id;
    await createEvent(cli, event("Retro", fromLocalDate(day(0), "15:00")));
  });

  it("counts two overdue and one due today as 3, overdue first", async () => {
    const { count, overdue, today } = await menu();
    expect(menuTitle(count)).toBe("3");
    expect(overdue.map((task) => task.title)).toEqual(["File taxes", "Call the bank"]);
    expect(today.map((task) => task.title)).toEqual(["Buy milk"]);
  });

  it("shows the next timed event of today, skipping the all-day and the ended one, and links it", async () => {
    const { nextEvent } = await menu();
    expect(nextEvent && eventTitle(nextEvent)).toBe("13:00 Design review");
    expect(itemLink(nextEvent!)).toBe(calendarEventLink(review, day(0)));
  });

  it("drops to 2 after a task is completed", async () => {
    await runMemry(cli, ["tasks", "done"], { positionals: [stale] });
    expect(menuTitle((await menu()).count)).toBe("2");
  });

  it("returns the not-installed state when the CLI Path runs nothing", async () => {
    vi.mocked(getPreferenceValues).mockReturnValue({ vault, cliPath: `${cli.file}-missing` });
    expect(await loadToday(noon())).toMatchObject({ state: "not-installed" });
    vi.mocked(getPreferenceValues).mockReturnValue({ vault, cliPath: cli.file });
  });
});
