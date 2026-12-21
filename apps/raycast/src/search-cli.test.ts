import { getPreferenceValues } from "@raycast/api";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { runMemry } from "./cli/run";
import { cliBinary, sandbox } from "./cli/test-support";
import { getNote, hitLink, MAX_QUERY_CHARS, queryTooLong, searchHits } from "./search";

vi.mock("@raycast/api", () => ({ getPreferenceValues: vi.fn() }));

/** The crate's test binary, which takes the CLI's arguments directly. */
const cliOf = () => ({ file: cliBinary(), prefix: [] });

/** Search through the real `memrynote-cli` binary and a sandbox vault holding one item of each kind. */
describe("search against the real CLI", () => {
  beforeAll(async () => {
    const { vault } = sandbox();
    vi.mocked(getPreferenceValues).mockReturnValue({ vault });
    const cli = cliOf();
    await runMemry(cli, ["notes", "create"], { positionals: ["2026 plan"], flags: { content: "plan body" } });
    await runMemry(cli, ["journal", "append"], { positionals: ["2026-12-15", "a quiet day"] });
    await runMemry(cli, ["tasks", "create"], { positionals: ["2026 task"] });
    await runMemry(cli, ["tasks", "create"], { positionals: ["stats review"] });
    await runMemry(cli, ["inbox", "capture"], { positionals: ["2026 capture"] });
    await runMemry(cli, ["calendar", "events", "create"], {
      positionals: ["2026 standup"],
      flags: { start: "2026-12-15T09:00:00.000Z" },
    });
    // The CLI finds a note it wrote once the index has it (`deliberate-differences/search.json`). A
    // journal day's title is its date, so the word every item shares is the year.
    await runMemry(cli, ["vault", "reindex"]);
  });

  it("finds one hit of each kind with the fields the list reads, and links each to its item", async () => {
    const cli = cliOf();
    const hits = await searchHits(cli, "2026", "all");
    expect(hits.map((hit) => hit.kind).toSorted()).toEqual(["inbox", "journal", "note", "task"]);
    for (const hit of hits) {
      expect(hit.id).not.toBe("");
      expect(typeof hit.title).toBe("string");
    }
    const byKind = Object.fromEntries(hits.map((hit) => [hit.kind, hit]));
    expect(byKind.note.title).toBe("2026 plan");
    expect(byKind.task.title).toBe("2026 task");
    const noteOf = (id: string) => getNote(cli, id);
    expect(await hitLink(byKind.journal, noteOf)).toBe("memry://journal/2026-12-15");
    expect(await hitLink(byKind.note, noteOf)).toBe(`memry://note/${encodeURIComponent(byKind.note.id)}`);
    expect(await hitLink(byKind.task, noteOf)).toBe(`memry://task/${encodeURIComponent(byKind.task.id)}`);
    expect(await hitLink(byKind.inbox, noteOf)).toBe(`memry://open?item=${encodeURIComponent(byKind.inbox.id)}`);
    expect((await getNote(cli, byKind.note.id)).content).toContain("plan body");
  });

  it("narrows to the kind the dropdown picks", async () => {
    const hits = await searchHits(cliOf(), "2026", "journal");
    expect(hits.map((hit) => hit.kind)).toEqual(["journal"]);
  });

  it("searches `stats` as text, not the index statistics", async () => {
    const hits = await searchHits(cliOf(), "stats", "all");
    expect(hits.map((hit) => [hit.kind, hit.title])).toEqual([["task", "stats review"]]);
  });

  it("searches text that starts with -- as text", async () => {
    for (const text of ["--vault /elsewhere", "--json", "--query stats", "true"]) {
      expect(await searchHits(cliOf(), text, "all")).toEqual([]);
    }
  });

  it("finds no calendar event, which is why the extension does not offer the kind", async () => {
    const output = await runMemry(cliOf(), ["search"], { flags: { query: "2026", type: "calendar" } });
    expect(output).toEqual([]);
  });

  it("matches the CLI's text limit: it takes the longest text the guard lets through and refuses one more", async () => {
    const longest = "😀".repeat(MAX_QUERY_CHARS);
    expect(queryTooLong(longest)).toBe(false);
    expect(await searchHits(cliOf(), longest, "all")).toEqual([]);
    const over = `${longest}a`;
    expect(queryTooLong(over)).toBe(true);
    await expect(searchHits(cliOf(), over, "all")).rejects.toThrow(/500 characters or fewer/);
  });

  it("stops the CLI when the search is aborted", async () => {
    const controller = new AbortController();
    const run = searchHits(cliOf(), "2026", "all", controller.signal);
    controller.abort();
    await expect(run).rejects.toMatchObject({ name: "AbortError" });
  });
});
