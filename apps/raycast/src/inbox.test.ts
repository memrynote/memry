import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as runner from "./cli/run";
import { itemsInView, listInbox, SNOOZE_PRESETS } from "./inbox";
import type { InboxItem } from "./model/inbox-item";
import { parseInboxList } from "./model/inbox-item";
import { goldenOutputs } from "./model/test-support";

vi.mock("@raycast/api", () => ({ getPreferenceValues: vi.fn() }));

const at = (iso: string, rest: Partial<InboxItem> = {}): InboxItem => ({
  id: iso,
  type: "note",
  title: iso,
  content: "",
  createdAt: iso,
  tags: [],
  ...rest,
});

describe("itemsInView", () => {
  it("never shows an item the app filed, in any view", () => {
    const items = parseInboxList(goldenOutputs("expected/inbox-filing.json", "--json inbox list")[0]);
    expect(items.filter((item) => item.filedAt)).toHaveLength(6);
    expect(
      itemsInView(items, "inbox")
        .map((item) => item.title)
        .toSorted(),
    ).toEqual(["Becomes a task", "Some Great Article"]);
    const filed = { filedAt: "2026-12-15T10:00:00.000Z" };
    for (const view of ["inbox", "snoozed", "archived"] as const) {
      expect(
        itemsInView(
          [
            at("2026-12-15T09:00:00.000Z", filed),
            at("2026-12-15T09:01:00.000Z", { ...filed, archivedAt: "2026-12-15T11:00:00.000Z" }),
            at("2026-12-15T09:02:00.000Z", { ...filed, snoozedUntil: "2999-01-01T00:00:00.000Z" }),
          ],
          view,
        ),
      ).toEqual([]);
    }
  });

  it("splits the rest into Inbox, Snoozed and Archived, newest first", () => {
    const fresh = at("2026-12-15T09:00:00.000Z");
    const newer = at("2026-12-16T09:00:00.000Z");
    const snoozed = at("2026-12-14T09:00:00.000Z", { snoozedUntil: "2999-01-01T00:00:00.000Z" });
    const archived = at("2026-12-13T09:00:00.000Z", { archivedAt: "2026-12-15T00:00:00.000Z" });
    const both = at("2026-12-12T09:00:00.000Z", {
      archivedAt: "2026-12-15T00:00:00.000Z",
      snoozedUntil: "2999-01-01T00:00:00.000Z",
    });
    const all = [fresh, snoozed, archived, both, newer];
    expect(itemsInView(all, "inbox")).toEqual([newer, fresh]);
    expect(itemsInView(all, "snoozed")).toEqual([snoozed]);
    expect(itemsInView(all, "archived")).toEqual([archived, both]);
  });

  it("sorts Archived by archive time, most recently archived first", () => {
    const oldCapture = at("2026-12-01T09:00:00.000Z", { archivedAt: "2026-12-15T12:00:00.000Z" });
    const newCapture = at("2026-12-10T09:00:00.000Z", { archivedAt: "2026-12-14T12:00:00.000Z" });
    expect(itemsInView([newCapture, oldCapture], "archived")).toEqual([oldCapture, newCapture]);
  });
});

describe("SNOOZE_PRESETS", () => {
  const presets = () =>
    Object.fromEntries(SNOOZE_PRESETS.map(({ title, until }) => [title, until(new Date()).toISOString()]));

  beforeEach(() => {
    // America/New_York moves to daylight time on Sunday 8 March 2026 at 02:00.
    vi.stubEnv("TZ", "America/New_York");
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
  });

  it("is three hours on, 09:00 tomorrow and 09:00 next Monday, in local time", () => {
    vi.setSystemTime(new Date("2026-12-16T15:00:00.000Z")); // Wednesday 10:00 EST
    expect(presets()).toEqual({
      "Later Today": "2026-12-16T18:00:00.000Z",
      Tomorrow: "2026-12-17T14:00:00.000Z",
      "Next Week": "2026-12-21T14:00:00.000Z",
    });
  });

  it("goes past midnight for Later Today late in the evening", () => {
    vi.setSystemTime(new Date("2026-12-17T03:30:00.000Z")); // Wednesday 22:30 EST
    expect(presets()).toEqual({
      "Later Today": "2026-12-17T06:30:00.000Z", // Thursday 01:30
      Tomorrow: "2026-12-17T14:00:00.000Z", // Thursday 09:00
      "Next Week": "2026-12-21T14:00:00.000Z",
    });
  });

  it("keeps 09:00 on the wall clock across the daylight-saving change", () => {
    vi.setSystemTime(new Date("2026-03-08T01:00:00.000Z")); // Saturday 7 March 20:00 EST
    expect(presets()).toEqual({
      "Later Today": "2026-03-08T04:00:00.000Z",
      Tomorrow: "2026-03-08T13:00:00.000Z", // Sunday 09:00 EDT
      "Next Week": "2026-03-09T13:00:00.000Z", // Monday 09:00 EDT
    });
  });

  it("takes Next Week to the Monday after, on a Monday", () => {
    vi.setSystemTime(new Date("2026-12-21T15:00:00.000Z")); // Monday 10:00 EST
    expect(presets()["Next Week"]).toBe("2026-12-28T14:00:00.000Z");
  });

  it("dates a preset when it is picked, not when the menu rendered", () => {
    vi.setSystemTime(new Date("2026-12-16T15:00:00.000Z"));
    const menu = SNOOZE_PRESETS;
    vi.advanceTimersByTime(4 * 60 * 60 * 1000);
    const later = menu.find(({ title }) => title === "Later Today");
    expect(later?.until(new Date()).toISOString()).toBe("2026-12-16T22:00:00.000Z");
    expect(later?.until(new Date()).getTime()).toBeGreaterThan(Date.now());
  });
});

describe("listInbox view-scoped queries", () => {
  const cli = { file: "/fake/memrynote", prefix: [] };

  afterEach(() => vi.restoreAllMocks());

  it("queries active-only for inbox, snoozed-only for snoozed, and archived-only with pagination for archived", async () => {
    const spy = vi.spyOn(runner, "runMemry").mockImplementation(async (_cli, args) => {
      if (args.join(" ") === "inbox archived --limit 200") {
        return {
          items: [at("2026-12-15T10:00:00.000Z", { id: "a1", archivedAt: "2026-12-15T12:00:00.000Z" })],
          total: 201,
          hasMore: true,
        };
      }
      if (args.join(" ") === "inbox archived --limit 200 --offset 1") {
        return {
          items: [
            at("2026-12-15T10:00:00.000Z", { id: "a1", archivedAt: "2026-12-15T12:00:00.000Z" }),
            at("2026-12-14T10:00:00.000Z", { id: "a2", archivedAt: "2026-12-14T12:00:00.000Z" }),
          ],
          total: 201,
          hasMore: false,
        };
      }
      return { items: [], total: 0 };
    });

    await listInbox(cli, "inbox");
    expect(spy).toHaveBeenLastCalledWith(cli, ["inbox", "list"]);

    await listInbox(cli, "snoozed");
    expect(spy).toHaveBeenLastCalledWith(cli, ["inbox", "snoozed"]);

    const archived = await listInbox(cli, "archived");
    expect(archived.map((item) => item.id)).toEqual(["a1", "a2"]);
    expect(spy).toHaveBeenCalledWith(cli, ["inbox", "archived", "--limit", "200"]);
    expect(spy).toHaveBeenCalledWith(cli, ["inbox", "archived", "--limit", "200", "--offset", "1"]);
  });
});
