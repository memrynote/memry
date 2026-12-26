import { readFileSync } from "node:fs";
import { join } from "node:path";
import { getPreferenceValues } from "@raycast/api";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { runMemry } from "./cli/run";
import { cliBinary, sandbox } from "./cli/test-support";
import { listWrite } from "./list-write";
import {
  appendToNote,
  createNote,
  DEFAULT_FOLDER,
  deleteNote,
  listFolders,
  moveNote,
  recentNotes,
  RECENT_LIMIT,
  renameNote,
  VAULT_ROOT,
} from "./notes";
import { getNote } from "./search";

vi.mock("@raycast/api", () => ({ getPreferenceValues: vi.fn() }));

/** The crate's test binary, which takes the CLI's arguments directly. */
const cliOf = () => ({ file: cliBinary(), prefix: [] });

/** The vault-relative path of a note, from `notes get`. */
async function pathOf(id: string): Promise<string> {
  const record = (await runMemry(cliOf(), ["notes", "get"], { positionals: [id] })) as { path: string };
  return record.path;
}

/** Note writes through the real `memrynote-cli` binary against a sandbox vault. */
describe("notes against the real CLI", () => {
  let vault = "";
  beforeAll(async () => {
    vault = sandbox().vault;
    vi.mocked(getPreferenceValues).mockReturnValue({ vault });
    await runMemry(cliOf(), ["folders", "create"], { positionals: ["projects/sub"] });
  });

  it("creates a note titled --draft with a 100 KB body verbatim, in a folder, with tags", async () => {
    const line = "--yes --content é 漢字 `code` [[link]]\n";
    const body = line.repeat(Math.ceil(100_000 / Buffer.byteLength(line)));
    expect(Buffer.byteLength(body)).toBeGreaterThan(100_000);
    const created = await createNote(cliOf(), {
      title: "--draft",
      folder: "projects/sub",
      tags: "work, #ideas",
      content: body,
    });
    expect(created.title).toBe("--draft");
    expect((await getNote(cliOf(), created.id)).content).toBe(body);
    expect(await pathOf(created.id)).toBe("projects/sub/--draft.md");
    const file = readFileSync(join(vault, "projects/sub/--draft.md"), "utf8");
    expect(file.endsWith(body)).toBe(true);
    const record = (await runMemry(cliOf(), ["notes", "get"], { positionals: [created.id] })) as { tags: string[] };
    expect(record.tags).toEqual(["work", "ideas"]);
  });

  it("creates in the default folder, which is the vault root of a new vault", async () => {
    const created = await createNote(cliOf(), { title: "Root note", folder: DEFAULT_FOLDER, tags: "", content: "" });
    expect(await pathOf(created.id)).toBe("Root note.md");
  });

  it("appends twice; each text joins the body with one newline after the one the stored body ends with", async () => {
    const { id } = await createNote(cliOf(), { title: "Log", folder: DEFAULT_FOLDER, tags: "", content: "first" });
    await appendToNote(cliOf(), id, "--second");
    const after = await appendToNote(cliOf(), id, "third");
    expect(after.content).toBe("first\n\n--second\n\nthird\n");
    expect((await getNote(cliOf(), id)).content).toBe(after.content);
  });

  it("renames in place and keeps the id and the content", async () => {
    const { id } = await createNote(cliOf(), { title: "Old", folder: "projects", tags: "", content: "kept" });
    const renamed = await renameNote(cliOf(), id, "--new name");
    expect(renamed).toEqual({ id, title: "--new name", content: "kept\n" });
    expect(await pathOf(id)).toBe("projects/--new name.md");
  });

  it("moves to a folder and back to the vault root, keeping the id and the content", async () => {
    const { id } = await createNote(cliOf(), { title: "Mover", folder: DEFAULT_FOLDER, tags: "", content: "body" });
    expect(await listFolders(cliOf())).toEqual(expect.arrayContaining(["projects", "projects/sub"]));
    expect(await moveNote(cliOf(), id, "projects/sub")).toEqual({ id, title: "Mover", content: "body\n" });
    expect(await pathOf(id)).toBe("projects/sub/Mover.md");
    expect(await moveNote(cliOf(), id, VAULT_ROOT)).toEqual({ id, title: "Mover", content: "body\n" });
    expect(await pathOf(id)).toBe("Mover.md");
  });

  it("deletes only after the confirmation; Cancel runs nothing", async () => {
    const { id } = await createNote(cliOf(), { title: "Doomed", folder: DEFAULT_FOLDER, tags: "", content: "" });
    const apply = <T>(update: Promise<T>) => update;
    expect(
      await listWrite(
        () => deleteNote(cliOf(), id),
        apply,
        async () => false,
      ),
    ).toEqual({ ran: false });
    expect((await getNote(cliOf(), id)).title).toBe("Doomed");
    expect(
      await listWrite(
        () => deleteNote(cliOf(), id),
        apply,
        async () => true,
      ),
    ).toEqual({
      ran: true,
      value: undefined,
    });
    await expect(getNote(cliOf(), id)).rejects.toThrow(/no longer exists/);
    await expect(deleteNote(cliOf(), id)).rejects.toThrow(/no longer exists/);
  });

  it("lists recent notes newest first; a note written later moves to the top", async () => {
    const first = await createNote(cliOf(), { title: "Older", folder: DEFAULT_FOLDER, tags: "", content: "a" });
    await createNote(cliOf(), { title: "Newer", folder: DEFAULT_FOLDER, tags: "", content: "b" });
    expect((await recentNotes(cliOf()))[0].title).toBe("Newer");
    await appendToNote(cliOf(), first.id, "edited");
    const rows = await recentNotes(cliOf());
    expect(rows[0]).toEqual({ kind: "note", id: first.id, title: "Older", snippet: "a edited" });
    expect(rows.length).toBeLessThanOrEqual(RECENT_LIMIT);
  });

  it("leaves journal days out of recent notes", async () => {
    const before = await recentNotes(cliOf());
    await runMemry(cliOf(), ["journal", "append"], { positionals: ["2026-12-15", "a day"] });
    expect(await recentNotes(cliOf())).toEqual(before);
  });
});
