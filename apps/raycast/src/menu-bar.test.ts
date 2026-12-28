import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { getPreferenceValues } from "@raycast/api";
import { afterEach, describe, expect, it, vi } from "vitest";
import { script, tempDir } from "./cli/test-support";
import { fromLocalDate } from "./dates";
import { eventTitle, loadToday, MENU_TASKS, menuTitle, nextEvent, taskDue, todayMenu } from "./menu-bar";
import type { AgendaItem } from "./model/calendar";
import type { Task } from "./model/task";
import { inZone } from "./zone-test-support";

vi.mock("@raycast/api", () => ({ getPreferenceValues: vi.fn(), getApplications: vi.fn(async () => []) }));

afterEach(() => vi.useRealTimers());

const task = (id: string, dueDate: string, rest: Partial<Task> = {}): Task => ({
  id,
  title: id,
  description: "",
  projectId: "inbox",
  priority: 0,
  dueDate,
  repeating: false,
  tags: [],
  ...rest,
});

const at = (date: string, time?: string) => fromLocalDate(date, time).toISOString();

const event = (title: string, startAt: string, rest: Partial<AgendaItem> = {}): AgendaItem => ({
  id: `event:${title}`,
  sourceType: "event",
  sourceId: title,
  title,
  startAt,
  isAllDay: false,
  canEdit: true,
  canDelete: true,
  ...rest,
});

const titles = (items: { title: string }[]) => items.map((item) => item.title);

describe("todayMenu", () => {
  it("counts two overdue and one due today as 3, overdue first", () => {
    const now = fromLocalDate("2026-03-02", "12:00");
    const menu = todayMenu(
      {
        overdue: [task("b", "2026-03-01"), task("a", "2026-02-27")],
        dueToday: [task("c", "2026-03-02", { dueTime: "18:00" })],
        items: [],
      },
      now,
    );
    expect(menu.count).toBe(3);
    expect(menuTitle(menu.count)).toBe("3");
    expect([titles(menu.overdue), titles(menu.today)]).toEqual([["a", "b"], ["c"]]);
    expect(menu.nextEvent).toBeUndefined();
  });

  it("shows the icon alone on an empty day", () => {
    const menu = todayMenu({ overdue: [], dueToday: [], items: [] }, fromLocalDate("2026-03-02", "12:00"));
    expect(menu).toEqual({ count: 0, overdue: [], today: [] });
    expect(menuTitle(menu.count)).toBeUndefined();
  });

  it("lists ten tasks, overdue first, and still counts every one", () => {
    const overdue = Array.from({ length: 7 }, (_, i) => task(`o${i}`, `2026-02-1${i}`));
    const dueToday = Array.from({ length: 6 }, (_, i) => task(`t${i}`, "2026-03-02", { dueTime: `0${i}:00` }));
    const menu = todayMenu({ overdue, dueToday, items: [] }, fromLocalDate("2026-03-02", "12:00"));
    expect(menu.count).toBe(13);
    expect(menu.overdue).toHaveLength(7);
    expect(titles(menu.today)).toEqual(["t0", "t1", "t2"]);
    expect(menu.overdue.length + menu.today.length).toBe(MENU_TASKS);
  });

  it("counts a task cached as due today as overdue after midnight, and drops a completed one", () => {
    const snapshot = {
      overdue: [],
      dueToday: [task("late", "2026-03-02"), task("done", "2026-03-02", { completedAt: "2026-03-02T10:00:00.000Z" })],
      items: [],
    };
    const menu = todayMenu(snapshot, fromLocalDate("2026-03-03", "00:05"));
    expect([menu.count, titles(menu.overdue), titles(menu.today)]).toEqual([1, ["late"], []]);
  });

  it("uses the local day in a zone ahead of UTC, at 00:30 when the UTC day is still yesterday", () => {
    inZone("Europe/Istanbul", () => {
      const now = new Date("2026-03-01T21:30:00.000Z");
      const menu = todayMenu(
        { overdue: [task("o", "2026-03-01")], dueToday: [task("t", "2026-03-02")], items: [] },
        now,
      );
      expect([titles(menu.overdue), titles(menu.today)]).toEqual([["o"], ["t"]]);
    });
  });
});

describe("taskDue", () => {
  it("names an overdue task's day, as Show Tasks does, so 17:00 three days ago is not read as today", () => {
    const now = fromLocalDate("2026-03-02", "12:00");
    const overdue = taskDue(task("o", "2026-02-27", { dueTime: "17:00" }), now);
    expect(overdue).toBe(
      `${fromLocalDate("2026-02-27").toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" })} 17:00`,
    );
    expect(overdue).not.toBe("17:00");
    expect(taskDue(task("t", "2026-03-02", { dueTime: "17:00" }), now)).toBe("Today 17:00");
    expect(taskDue(task("u", "2026-03-02"), now)).toBe("Today");
  });
});

describe("nextEvent", () => {
  const now = fromLocalDate("2026-03-02", "12:00");
  const day = "2026-03-02";

  it("skips all-day, ended, other-day and non-event items, and keeps one still running", () => {
    const items = [
      event("All day", at(day), { isAllDay: true, endAt: at("2026-03-03") }),
      event("Ended", at(day, "09:00"), { endAt: at(day, "10:00") }),
      event("No end, past", at(day, "11:00")),
      event("Tomorrow", at("2026-03-03", "08:00")),
      event("Task", at(day, "12:30"), { sourceType: "task" }),
      event("Reminder", at(day, "12:15"), { sourceType: "reminder" }),
      event("Later", at(day, "15:00"), { endAt: at(day, "16:00") }),
      event("Running", at(day, "11:30"), { endAt: at(day, "12:30") }),
    ];
    expect(nextEvent(items, now)?.title).toBe("Running");
    expect(nextEvent(items.slice(0, 7), now)?.title).toBe("Later");
    expect(nextEvent(items.slice(0, 6), now)).toBeUndefined();
  });

  it("takes an event running since yesterday over a later one, and drops one that ended", () => {
    const night = event("Night shift", at("2026-03-01", "23:00"), { endAt: at(day, "13:00") });
    const early = event("Early shift", at("2026-03-01", "22:00"), { endAt: at(day, "11:00") });
    const later = event("Later", at(day, "15:00"));
    expect(nextEvent([later, early, night], now)).toBe(night);
    expect(nextEvent([later, early], now)).toBe(later);
  });

  it("takes a subscribed calendar's event, and shows it as '<HH:MM> <title>'", () => {
    const external = event("Team sync", at(day, "13:05"), { sourceType: "external_event", canEdit: false });
    expect(nextEvent([event("Later", at(day, "14:00")), external], now)).toBe(external);
    expect(eventTitle(external)).toBe("13:05 Team sync");
    expect(eventTitle({ ...external, title: "" })).toBe("13:05 Untitled");
  });

  it("finds the event on the local day across a clock change, and in a zone ahead of UTC", () => {
    inZone("America/New_York", () => {
      // Clocks go forward at 02:00 on 2026-03-08.
      const sunday = fromLocalDate("2026-03-08", "01:30");
      const items = [event("Brunch", at("2026-03-08", "11:00"), { endAt: at("2026-03-08", "12:00") })];
      expect(nextEvent(items, sunday)?.title).toBe("Brunch");
      expect(eventTitle(items[0])).toBe("11:00 Brunch");
    });
    inZone("Asia/Tokyo", () => {
      const items = [event("Late call", at("2026-03-02", "23:30"))];
      expect(nextEvent(items, fromLocalDate("2026-03-02", "08:00"))?.title).toBe("Late call");
      expect(nextEvent(items, fromLocalDate("2026-03-03", "00:10"))).toBeUndefined();
    });
  });
});

describe("loadToday", () => {
  /** A CLI that logs each argv and answers `version`, `tasks` and `calendar range`; `fail` exits 1 with an error. */
  function fakeCli(fail?: "version" | "tasks today") {
    const failing = "echo 'database is locked' >&2; exit 1";
    const dir = tempDir();
    const bin = script(
      join(dir, "memrynote"),
      [
        `echo "$@" >> ${dir}/argv`,
        'case "$*" in',
        `  *version*) ${fail === "version" ? failing : `echo '{"version":"0.0.0"}'`} ;;`,
        `  *"tasks today"*) ${fail === "tasks today" ? failing : "echo '[]'"} ;;`,
        `  *calendar*) echo '{"items":[]}' ;;`,
        "  *) echo '[]' ;;",
        "esac",
      ].join("\n"),
    );
    const vault = join(dir, "vault");
    mkdirSync(join(vault, ".memry"), { recursive: true });
    vi.mocked(getPreferenceValues).mockReturnValue({ cliPath: bin, vault });
    return { dir, bin, vault };
  }

  it("spawns readiness's version, then exactly three reads for the local day", async () => {
    const { dir, bin, vault } = fakeCli();
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-03-01T21:30:00.000Z"));
    const zone = process.env.TZ;
    process.env.TZ = "Europe/Istanbul";
    try {
      expect(await loadToday()).toEqual({
        state: "ready",
        cli: { file: bin, prefix: [] },
        overdue: [],
        dueToday: [],
        items: [],
      });
    } finally {
      process.env.TZ = zone;
      if (zone === undefined) delete process.env.TZ;
    }
    const argv = readFileSync(join(dir, "argv"), "utf8").trim().split("\n").toSorted();
    expect(argv).toEqual([
      "--json version",
      `--vault ${vault} --json calendar range --start 2026-03-01T21:00:00.000Z --end 2026-03-02T21:00:00.000Z`,
      `--vault ${vault} --json tasks overdue --date 2026-03-02`,
      `--vault ${vault} --json tasks today --date 2026-03-02`,
    ]);
  });

  it("rejects when a read fails, so the menu it cached stays", async () => {
    fakeCli("tasks today");
    await expect(loadToday()).rejects.toThrow(/database is locked/);
  });

  it("rejects when `version` fails with an error, instead of swapping the menu for Update MemryNote", async () => {
    fakeCli("version");
    await expect(loadToday()).rejects.toThrow(/database is locked/);
  });

  it("returns the readiness state, not an error, when MemryNote is not installed", async () => {
    vi.mocked(getPreferenceValues).mockReturnValue({ cliPath: join(tempDir(), "missing") });
    expect(await loadToday()).toMatchObject({ state: "not-installed" });
  });

  it("skips readiness's version spawn on a warm refresh with the same CLI and vault", async () => {
    const { dir, vault } = fakeCli();
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-03-01T21:30:00.000Z"));
    const zone = process.env.TZ;
    process.env.TZ = "Europe/Istanbul";
    try {
      await loadToday();
      const firstCount = readFileSync(join(dir, "argv"), "utf8").trim().split("\n").length;
      expect(firstCount).toBe(4);
      await loadToday();
      const allLines = readFileSync(join(dir, "argv"), "utf8").trim().split("\n");
      const secondRun = allLines.slice(firstCount).toSorted();
      expect(secondRun).toEqual([
        `--vault ${vault} --json calendar range --start 2026-03-01T21:00:00.000Z --end 2026-03-02T21:00:00.000Z`,
        `--vault ${vault} --json tasks overdue --date 2026-03-02`,
        `--vault ${vault} --json tasks today --date 2026-03-02`,
      ]);
    } finally {
      process.env.TZ = zone;
      if (zone === undefined) delete process.env.TZ;
    }
  });
});
