import { describe, expect, it, vi } from "vitest";
import { listWrite } from "./list-write";

describe("listWrite", () => {
  it("runs nothing when the confirmation is cancelled", async () => {
    const run = vi.fn(async () => undefined);
    const apply = vi.fn((update: Promise<undefined>) => update);
    expect(await listWrite(run, apply, async () => false)).toEqual({ ran: false });
    expect(run).not.toHaveBeenCalled();
    expect(apply).not.toHaveBeenCalled();
  });

  it("runs through apply after a confirmation, and without one", async () => {
    const apply = vi.fn((update: Promise<string>) => update);
    expect(
      await listWrite(
        async () => "done",
        apply,
        async () => true,
      ),
    ).toEqual({ ran: true, value: "done" });
    expect(await listWrite(async () => "again", apply)).toEqual({ ran: true, value: "again" });
    expect(apply).toHaveBeenCalledTimes(2);
  });
});
