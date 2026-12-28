import { getPreferenceValues } from "@raycast/api";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { runMemry } from "./cli/run";
import { cliBinary, sandbox } from "./cli/test-support";
import { convert, deleteItem, fileToFolder, folderChoices, itemsInView, listInbox, setState, snooze } from "./inbox";
import type { InboxView } from "./inbox";
import { listWrite } from "./list-write";

vi.mock("@raycast/api", () => ({ getPreferenceValues: vi.fn() }));

/** The crate's test binary, which takes the CLI's arguments directly. */
const cli = { file: cliBinary(), prefix: [] };

async function capture(text: string): Promise<string> {
  const { id } = (await runMemry(cli, ["inbox", "capture"], { positionals: [text] })) as { id: string };
  return id;
}

async function viewOf(id: string): Promise<InboxView | "none"> {
  const items = await listInbox(cli);
  for (const view of ["inbox", "snoozed", "archived"] as const) {
    if (itemsInView(items, view).some((item) => item.id === id)) return view;
  }
  return "none";
}

const notesIn = async (folder: string) =>
  (await runMemry(cli, ["notes", "list"], { flags: { folder } })) as { id: string; title: string }[];

/** Triage through the real `memrynote-cli` binary and a sandbox vault. */
describe("triage against the real CLI", () => {
  beforeAll(async () => {
    const { vault } = sandbox();
    vi.mocked(getPreferenceValues).mockReturnValue({ vault });
    for (const folder of ["Projects", "--json"]) await runMemry(cli, ["folders", "create"], { positionals: [folder] });
  });

  it("files an item to the folder the picker offers, and the note is in that folder", async () => {
    const id = await capture("Quarterly plan");
    expect(await viewOf(id)).toBe("inbox");
    const { folders } = await folderChoices(cli, id);
    expect(folders).toEqual(expect.arrayContaining(["Projects", "--json"]));
    const { noteId } = await fileToFolder(cli, id, "Projects");
    expect((await notesIn("Projects")).map((note) => [note.id, note.title])).toEqual([[noteId, "Quarterly plan"]]);
    expect(await viewOf(id)).toBe("none");
  });

  it("suggests the folders the user filed similar items to", async () => {
    const id = await capture("Quarterly plan review");
    const { suggestions } = await folderChoices(cli, id);
    expect(suggestions.map((suggestion) => suggestion.path)).toContain("Projects");
  });

  it("files to a folder whose name starts with --, as text", async () => {
    const id = await capture("odd folder");
    const { noteId } = await fileToFolder(cli, id, "--json");
    expect((await notesIn("--json")).map((note) => note.id)).toEqual([noteId]);
  });

  it("converts an item to a task, and the task exists", async () => {
    const id = await capture("Call the bank");
    const { taskId } = await convert(cli, id, "task");
    expect(taskId).toBeTruthy();
    expect(await runMemry(cli, ["tasks", "get"], { positionals: [taskId ?? ""] })).toMatchObject({
      title: "Call the bank",
    });
    expect(await viewOf(id)).toBe("none");
  });

  it("converts an item to a note", async () => {
    const id = await capture("Becomes a note");
    const { noteId } = await convert(cli, id, "note");
    expect(await runMemry(cli, ["notes", "get"], { positionals: [noteId ?? ""] })).toMatchObject({
      title: "Becomes a note",
    });
  });

  it("surfaces a refused conversion that exits 0 as its error", async () => {
    const id = await capture("Twice");
    await convert(cli, id, "task");
    await expect(convert(cli, id, "task")).rejects.toThrow(/^Item has already been filed$/);
    await expect(convert(cli, id, "note")).rejects.toThrow(/^Item has already been filed$/);
    await expect(fileToFolder(cli, id, "Projects")).rejects.toThrow(/already been filed/);
  });

  it("snoozes and unsnoozes, and refuses a date in the past", async () => {
    const id = await capture("Later");
    await expect(snooze(cli, id, new Date(Date.now() - 60_000))).rejects.toThrow(/^Snooze date must be in the future$/);
    expect(await viewOf(id)).toBe("inbox");
    await snooze(cli, id, new Date(Date.now() + 3 * 60 * 60 * 1000));
    expect(await viewOf(id)).toBe("snoozed");
    await setState(cli, id, "unsnooze");
    expect(await viewOf(id)).toBe("inbox");
  });

  it("archives and unarchives", async () => {
    const id = await capture("Old idea");
    await setState(cli, id, "archive");
    expect(await viewOf(id)).toBe("archived");
    await setState(cli, id, "unarchive");
    expect(await viewOf(id)).toBe("inbox");
  });

  it("deletes only after the confirmation", async () => {
    const id = await capture("Throwaway");
    const apply = <T>(update: Promise<T>) => update;
    expect(
      await listWrite(
        () => deleteItem(cli, id),
        apply,
        async () => false,
      ),
    ).toEqual({ ran: false });
    expect(await viewOf(id)).toBe("inbox");
    expect(
      await listWrite(
        () => deleteItem(cli, id),
        apply,
        async () => true,
      ),
    ).toEqual({ ran: true, value: undefined });
    expect((await listInbox(cli)).some((item) => item.id === id)).toBe(false);
  });

  it("fetches only the requested view via view-scoped CLI commands, matching itemsInView", async () => {
    const activeId = await capture("View-scoped active");
    const snoozedId = await capture("View-scoped snoozed");
    await snooze(cli, snoozedId, new Date(Date.now() + 3 * 60 * 60 * 1000));
    const archivedId = await capture("View-scoped archived");
    await setState(cli, archivedId, "archive");

    const all = await listInbox(cli);
    const activeOnly = await listInbox(cli, "inbox");
    const snoozedOnly = await listInbox(cli, "snoozed");
    const archivedOnly = await listInbox(cli, "archived");

    expect(activeOnly.some((item) => item.id === activeId)).toBe(true);
    expect(activeOnly.some((item) => item.id === snoozedId || item.id === archivedId)).toBe(false);
    expect(itemsInView(activeOnly, "inbox")).toEqual(itemsInView(all, "inbox"));

    expect(snoozedOnly.map((item) => item.id)).toContain(snoozedId);
    expect(snoozedOnly.some((item) => item.id === activeId || item.id === archivedId)).toBe(false);
    expect(itemsInView(snoozedOnly, "snoozed")).toEqual(itemsInView(all, "snoozed"));

    expect(archivedOnly.map((item) => item.id)).toContain(archivedId);
    expect(archivedOnly.some((item) => item.id === activeId || item.id === snoozedId)).toBe(false);
    expect(itemsInView(archivedOnly, "archived")).toEqual(itemsInView(all, "archived"));
  });
});
