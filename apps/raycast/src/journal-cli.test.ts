import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { getPreferenceValues } from "@raycast/api";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { cliBinary, sandbox } from "./cli/test-support";
import { appendToEntry, appendToToday, entryMarkdown, getEntry } from "./journal";
import { inZone } from "./zone-test-support";

vi.mock("@raycast/api", () => ({ getPreferenceValues: vi.fn() }));

/** The crate's test binary, which takes the CLI's arguments directly. */
const cli = { file: cliBinary(), prefix: [] };

/** Journal days through the real `memrynote-cli` binary and a sandbox vault. */
describe("journal against the real CLI", () => {
  let vault: string;

  beforeAll(() => {
    ({ vault } = sandbox());
    vi.mocked(getPreferenceValues).mockReturnValue({ vault });
  });

  afterEach(() => vi.useRealTimers());

  it("creates a missing day on the first append, and a second append adds a paragraph after it", async () => {
    expect((await getEntry(cli, "2026-01-10")).entry).toBeUndefined();
    const created = await appendToEntry(cli, vault, "2026-01-10", "first");
    expect(created).toMatchObject({ content: "first\n", journalDate: "2026-01-10" });
    await appendToEntry(cli, vault, "2026-01-10", "second\n");
    expect((await getEntry(cli, "2026-01-10")).entry?.content).toBe("first\n\nsecond\n");
  });

  it("stores text the argv grammar would read as a flag, a boolean or several lines as written", async () => {
    await appendToEntry(cli, vault, "2026-01-11", "--yes");
    await appendToEntry(cli, vault, "2026-01-11", "true");
    await appendToEntry(cli, vault, "2026-01-11", "  - one\n  - two");
    expect((await getEntry(cli, "2026-01-11")).entry?.content).toBe("--yes\n\ntrue\n\n  - one\n  - two\n");
  });

  it("says a day with no entry has none", async () => {
    expect(entryMarkdown("2026-01-12", (await getEntry(cli, "2026-01-12")).entry)).toBe("## No entry for 2026-01-12");
  });

  it("adds to the local day's entry at 00:30 in a zone ahead of UTC", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    // 00:30 on 2 March in Istanbul (UTC+3), still 1 March in UTC, the CLI's own default day.
    vi.setSystemTime(new Date("2026-03-01T21:30:00.000Z"));
    // `appendToToday` dates the entry before its first `await`, inside the zone.
    await inZone("Europe/Istanbul", () => appendToToday(cli, "after midnight"));
    expect((await getEntry(cli, "2026-03-02")).entry?.content).toBe("after midnight\n");
    expect((await getEntry(cli, "2026-03-01")).entry).toBeUndefined();
  });

  it("writes the day as a file in the vault the app ingests", async () => {
    await appendToEntry(cli, vault, "2026-01-13", "on disk");
    const files = readdirSync(vault, { recursive: true, encoding: "utf8" }).filter((path) =>
      path.includes("2026-01-13"),
    );
    expect(files).toHaveLength(1);
    expect(readFileSync(join(vault, files[0]), "utf8")).toContain("on disk");
  });
});
