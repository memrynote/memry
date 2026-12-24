import { describe, expect, it } from "vitest";
import { addDays, fromLocalDate, localDate, localTime, nextMonday } from "./dates";
import { inZone } from "./zone-test-support";

describe("local dates", () => {
  it("dates an instant by the local day, not the UTC one", () => {
    const instant = new Date("2026-03-01T21:30:00.000Z");
    inZone("Europe/Istanbul", () => {
      expect(localDate(instant)).toBe("2026-03-02");
      expect(localTime(instant)).toBe("00:30");
    });
    inZone("America/New_York", () => expect(localDate(new Date("2026-03-02T04:30:00.000Z"))).toBe("2026-03-01"));
  });

  it("adds whole local days across a daylight-saving change and a month end", () => {
    inZone("America/New_York", () => {
      // Clocks go forward on 2026-03-08.
      expect(localDate(addDays(fromLocalDate("2026-03-07", "23:30"), 1))).toBe("2026-03-08");
      expect(localDate(addDays(fromLocalDate("2026-03-08"), 1))).toBe("2026-03-09");
      expect(localDate(addDays(fromLocalDate("2026-02-28"), 1))).toBe("2026-03-01");
    });
  });

  it("finds the next Monday after the day, a week on from a Monday", () => {
    expect(localDate(nextMonday(fromLocalDate("2026-12-16")))).toBe("2026-12-21");
    expect(localDate(nextMonday(fromLocalDate("2026-12-20")))).toBe("2026-12-21");
    expect(localDate(nextMonday(fromLocalDate("2026-12-21")))).toBe("2026-12-28");
  });

  it("reads a day and time as local wall-clock time", () => {
    inZone("America/Los_Angeles", () => {
      const at = fromLocalDate("2026-03-01", "09:30");
      expect([localDate(at), localTime(at)]).toEqual(["2026-03-01", "09:30"]);
      expect(localDate(fromLocalDate("2026-03-01"))).toBe("2026-03-01");
    });
  });
});
