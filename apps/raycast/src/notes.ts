import type { Cli } from "./cli/locate";
import { runMemry } from "./cli/run";
import type { CliInput } from "./cli/run";
import { fields } from "./model/fields";
import { parseFolders } from "./model/filing";
import { parseNote, parseNoteList } from "./model/note";
import type { Note } from "./model/note";
import type { SearchHit } from "./model/search-hit";

/** How many notes Recent Notes shows. */
export const RECENT_LIMIT = 30;

/**
 * The Folder choice that sends no `--folder`: the app's default note folder (Settings > General),
 * the vault root unless the user changed it, as the app's own New Note does.
 */
export const DEFAULT_FOLDER = "";

/** The vault root as a `notes move` target (`crates/memrynote-cli/src/notes_write.rs` `move`). */
export const VAULT_ROOT = "";

export type NoteFormValues = { title: string; folder: string; tags: string; content: string };

/** Comma-separated tags; a leading `#` is dropped, as is an empty tag. */
export function tagList(text: string): string[] {
  return text
    .split(",")
    .map((tag) => tag.trim().replace(/^#+/, "").trim())
    .filter((tag) => tag !== "");
}

/** `notes create` with every value, title included, in `--stdin-json`: a title may start with `--`. */
export function createRequest({ title, folder, tags, content }: NoteFormValues): CliInput {
  const tag = tagList(tags);
  return {
    positionals: [title.trim()],
    flags: {
      ...(content ? { content } : {}),
      ...(folder !== DEFAULT_FOLDER ? { folder } : {}),
      ...(tag.length > 0 ? { tag } : {}),
    },
  };
}

export async function createNote(cli: Cli, values: NoteFormValues): Promise<Note> {
  return parseNote(await runMemry(cli, ["notes", "create"], createRequest(values)));
}

/** The most recently modified notes, newest first; `notes list` leaves out journal days. */
export async function recentNotes(cli: Cli): Promise<SearchHit[]> {
  return parseNoteList(await runMemry(cli, ["notes", "list", "--limit", String(RECENT_LIMIT)]));
}

/**
 * Adds `text` to the end of the body. The CLI joins it with one newline and trims the whole body's
 * outer white space. The extension never sends `--content` to `notes update`: with no compare-and-swap
 * a replaced body would overwrite edits the app made meanwhile.
 */
export async function appendToNote(cli: Cli, id: string, text: string): Promise<Note> {
  return parseNote(await runMemry(cli, ["notes", "update"], { positionals: [id], flags: { append: text } }));
}

/** Renames the note's file in its folder; the id stays. */
export async function renameNote(cli: Cli, id: string, title: string): Promise<Note> {
  return parseNote(await runMemry(cli, ["notes", "rename"], { positionals: [id, title.trim()] }));
}

/** Moves the note to `folder`, `VAULT_ROOT` for the vault root; the id stays. */
export async function moveNote(cli: Cli, id: string, folder: string): Promise<Note> {
  return parseNote(await runMemry(cli, ["notes", "move"], { positionals: [id, folder] }));
}

/** Deletes the note; run it only through `listWrite` with a destructive confirmation. */
export async function deleteNote(cli: Cli, id: string): Promise<void> {
  const output = await runMemry(cli, ["notes", "delete", "--yes"], { positionals: [id] });
  // `{ success: false }` with exit 0: no note had that id.
  if (fields(output).get("success") !== true) throw new Error("This note no longer exists in MemryNote");
}

export async function listFolders(cli: Cli): Promise<string[]> {
  return parseFolders(await runMemry(cli, ["folders", "list"]));
}
