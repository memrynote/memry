import { describe, expect, it, vi } from "vitest";
import { parseNote } from "./model/note";
import { hitLink, LatestSearch, queryTooLong, refreshAfterWrite, searchRequest, writeThenRefresh } from "./search";
import type { Query } from "./search";

vi.mock("@raycast/api", () => ({ getPreferenceValues: vi.fn() }));

/** A promise the test settles by hand. */
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe("searchRequest", () => {
  it("sends the text, the kinds and the limit on stdin, and only `search` in argv", () => {
    expect(searchRequest("--vault /x stats", "all")).toEqual({
      args: ["search"],
      input: { flags: { query: "--vault /x stats", type: "note,journal,task,inbox", limit: "50" } },
    });
    expect(searchRequest("plan", "journal").input.flags?.type).toBe("journal");
  });
});

describe("queryTooLong", () => {
  it("refuses more than 500 code points, as the CLI counts them", () => {
    expect(queryTooLong("a".repeat(500))).toBe(false);
    expect(queryTooLong("a".repeat(501))).toBe(true);
    // 500 emoji are 1000 UTF-16 units and still 500 characters to the CLI.
    expect(queryTooLong("😀".repeat(500))).toBe(false);
    expect(queryTooLong("😀".repeat(501))).toBe(true);
  });
});

describe("hitLink", () => {
  const noDate = async () => parseNote({ id: "n1", title: "Plan", content: "" });
  it("links each kind; a journal day by the date its note carries", async () => {
    const day = vi.fn(async () => parseNote({ id: "j1", title: "Dec 15", content: "", journalDate: "2026-12-15" }));
    expect(await hitLink({ kind: "note", id: "note 1", title: "" }, noDate)).toBe("memry://note/note%201");
    expect(await hitLink({ kind: "task", id: "t1", title: "" }, noDate)).toBe("memry://task/t1");
    expect(await hitLink({ kind: "inbox", id: "i1", title: "" }, noDate)).toBe("memry://open?item=i1");
    expect(await hitLink({ kind: "journal", id: "j1", title: "" }, day)).toBe("memry://journal/2026-12-15");
    expect(day).toHaveBeenCalledWith("j1");
  });

  it("refuses a journal day without a date", async () => {
    await expect(hitLink({ kind: "journal", id: "j1", title: "Day" }, noDate)).rejects.toThrow(/no journal date/);
  });
});

describe("LatestSearch", () => {
  it("never delivers an older answer after a newer one, whatever order they settle in", async () => {
    const latest = new LatestSearch();
    const first = deferred<string>();
    const second = deferred<string>();
    const signals: AbortSignal[] = [];
    const older = latest.run((signal) => (signals.push(signal), first.promise));
    const newer = latest.run((signal) => (signals.push(signal), second.promise));
    expect(signals.map((signal) => signal.aborted)).toEqual([true, false]);
    second.resolve("newer");
    first.resolve("older");
    expect(await newer).toEqual({ stale: false, value: "newer" });
    expect(await older).toEqual({ stale: true });
  });

  it("drops an older failure and reports the newest one", async () => {
    const latest = new LatestSearch();
    const first = deferred<string>();
    const older = latest.run(() => first.promise);
    const newer = latest.run(() => Promise.reject(new Error("index unreadable")));
    first.reject(new Error("aborted"));
    expect(await older).toEqual({ stale: true });
    await expect(newer).rejects.toThrow("index unreadable");
  });

  it("makes the run in flight stale on cancel", async () => {
    const latest = new LatestSearch();
    const only = deferred<string>();
    let signal: AbortSignal | undefined;
    const run = latest.run((s) => ((signal = s), only.promise));
    latest.cancel();
    expect(signal?.aborted).toBe(true);
    only.resolve("late");
    expect(await run).toEqual({ stale: true });
  });
});

describe("refreshAfterWrite", () => {
  const reload = () => ({ recent: vi.fn(), search: vi.fn() });

  it("reloads Recent Notes after every action, and the hits too when there is a query", () => {
    const blank = reload();
    refreshAfterWrite({ text: " ", type: "all" }, blank);
    expect(blank.recent).toHaveBeenCalledOnce();
    expect(blank.search).not.toHaveBeenCalled();

    const typed = reload();
    refreshAfterWrite({ text: "plan", type: "note" }, typed);
    expect(typed.recent).toHaveBeenCalledOnce();
    expect(typed.search).toHaveBeenCalledWith({ text: "plan", type: "note" });
  });
});

describe("writeThenRefresh", () => {
  it("searches the query typed while the write ran, not the one the row was drawn with", async () => {
    const write = deferred<string>();
    let current: Query = { text: "old", type: "all" };
    const reload = { recent: vi.fn(), search: vi.fn() };
    const run = writeThenRefresh(write.promise, () => current, reload);
    current = { text: "new", type: "all" };
    write.resolve("deleted");
    expect(await run).toBe("deleted");
    expect(reload.search).toHaveBeenCalledExactlyOnceWith({ text: "new", type: "all" });
    expect(reload.recent).toHaveBeenCalledOnce();
  });

  it("refreshes after a failed write too, and rethrows", async () => {
    const reload = { recent: vi.fn(), search: vi.fn() };
    const run = writeThenRefresh(Promise.reject(new Error("gone")), () => ({ text: "x", type: "all" }), reload);
    await expect(run).rejects.toThrow("gone");
    expect(reload.recent).toHaveBeenCalledOnce();
    expect(reload.search).toHaveBeenCalledOnce();
  });
});
