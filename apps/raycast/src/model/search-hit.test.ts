import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { parseSearchHits } from "./search-hit";

const GOLDEN = resolve(__dirname, "../../../../crates/memrynote-cli/tests/golden");

type GoldenStep = { argv: string[]; exit: number; stdout: string };

/** Every successful `search` step of a CLI golden expected file whose output is a list of hits. */
function goldenHitLists(file: string): unknown[][] {
  const { steps } = JSON.parse(readFileSync(resolve(GOLDEN, file), "utf8")) as { steps: GoldenStep[] };
  return steps
    .filter((step) => step.argv.includes("search") && step.exit === 0 && step.stdout.startsWith("["))
    .map((step) => JSON.parse(step.stdout) as unknown[]);
}

describe("parseSearchHits", () => {
  it("reads every search result list the CLI goldens record", () => {
    for (const file of ["rust-only/expected/search-query.json", "expected/search-text.json"]) {
      const lists = goldenHitLists(file);
      expect(lists.some((list) => list.length > 0)).toBe(true);
      for (const list of lists) {
        expect(parseSearchHits(list)).toEqual(
          list.map((hit) => {
            const { kind, id, title } = hit as Record<string, string>;
            return { kind, id, title };
          }),
        );
      }
    }
  });

  it("keeps the fields a row shows, as plain one-line text, and ignores the rest", () => {
    expect(
      parseSearchHits([
        {
          kind: "note",
          id: "n1",
          title: "Plan",
          path: "Plan.md",
          snippet: "the <mark>plan</mark>\n  for\tQ1",
          extra: 1,
        },
        { kind: "journal", id: "j1", title: "", snippet: "<mark></mark> " },
      ]),
    ).toEqual([
      { kind: "note", id: "n1", title: "Plan", snippet: "the plan for Q1" },
      { kind: "journal", id: "j1", title: "" },
    ]);
  });

  it("throws on output it cannot show", () => {
    expect(() => parseSearchHits({ totalNotes: 0 })).toThrow(/not a list/);
    expect(() => parseSearchHits([{ kind: "calendar", id: "e1", title: "Standup" }])).toThrow(/unknown kind calendar/);
    expect(() => parseSearchHits([{ kind: "task", title: "x" }])).toThrow(/without an id/);
    expect(() => parseSearchHits([{ kind: "task", id: "t1" }])).toThrow(/without a title/);
  });
});
