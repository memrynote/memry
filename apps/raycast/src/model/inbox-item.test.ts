import { describe, expect, it } from "vitest";
import { goldenOutputs } from "./test-support";
import { parseInboxList } from "./inbox-item";

describe("parseInboxList", () => {
  it("reads every `inbox list` answer the CLI goldens record", () => {
    const outputs = [
      ...goldenOutputs("expected/inbox.json", "--json inbox list"),
      ...goldenOutputs("expected/inbox.json", "--json inbox list --archived --include-snoozed"),
      ...goldenOutputs("expected/inbox-filing.json", "--json inbox list"),
    ];
    expect(outputs.length).toBeGreaterThan(3);
    for (const output of outputs) {
      const { items } = output as { items: { id: string; title: string; filedAt: string | null }[] };
      const parsed = parseInboxList(output);
      expect(parsed.map(({ id, title }) => ({ id, title }))).toEqual(items.map(({ id, title }) => ({ id, title })));
      expect(parsed.map((item) => item.filedAt)).toEqual(items.map((item) => item.filedAt ?? undefined));
    }
  });

  it("keeps the fields a row reads, turns nulls into absent fields and ignores the rest", () => {
    const [filed, pending] = parseInboxList(goldenOutputs("expected/inbox-filing.json", "--json inbox list")[0]);
    expect(filed).toEqual({
      id: "<id2>",
      type: "note",
      title: "Filed thought",
      content: "Filed thought",
      createdAt: "<iso>",
      filedAt: "<iso>",
      tags: ["work"],
    });
    const link = parseInboxList(goldenOutputs("expected/inbox-filing.json", "--json inbox list")[0]).at(-1);
    expect(link).toMatchObject({ type: "link", content: "", sourceUrl: "https://example.com/blog/some-great-article" });
    expect(pending.snoozedUntil).toBeUndefined();
  });

  it("throws on output it cannot show", () => {
    const item = { id: "i1", type: "note", title: "t", createdAt: "2026-12-15T09:00:00.000Z" };
    expect(() => parseInboxList([item])).toThrow(/without items/);
    expect(() => parseInboxList({ items: [{ ...item, id: "" }] })).toThrow(/without an id/);
    expect(() => parseInboxList({ items: [{ ...item, type: null }] })).toThrow(/i1 without a type/);
    expect(() => parseInboxList({ items: [{ ...item, title: null }] })).toThrow(/i1 without a title/);
    expect(() => parseInboxList({ items: [{ ...item, createdAt: undefined }] })).toThrow(/i1 without a capture time/);
  });
});
