import { describe, expect, it, vi } from "vitest";
import { entryMarkdown, shiftDay } from "./journal";
import { inZone } from "./zone-test-support";

vi.mock("@raycast/api", () => ({}));

describe("journal days", () => {
  it("moves by whole local days across a month end and a daylight-saving change", () => {
    inZone("America/New_York", () => {
      expect(shiftDay("2026-03-01", -1)).toBe("2026-02-28");
      expect(shiftDay("2026-03-07", 1)).toBe("2026-03-08");
      expect(shiftDay("2026-03-08", 1)).toBe("2026-03-09");
      expect(shiftDay("2026-12-31", 1)).toBe("2027-01-01");
    });
  });

  it("shows the body, or says the day has no entry or an empty one", () => {
    expect(entryMarkdown("2026-12-15", { id: "j", title: "t", content: "# Hi\nthere" })).toBe("# Hi\nthere");
    expect(entryMarkdown("2026-12-15", undefined)).toBe("## No entry for 2026-12-15");
    expect(entryMarkdown("2026-12-15", { id: "j", title: "t", content: " \n" })).toBe(
      "## The entry for 2026-12-15 is empty",
    );
  });
});
