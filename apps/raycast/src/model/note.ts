import { fields } from "./fields";
import type { SearchHit } from "./search-hit";

/** A note or journal day from `notes get` (`crates/memrynote-cli/src/note_record.rs` `record`). */
export type Note = { id: string; title: string; content: string; journalDate?: string };

/** Parses the `--json` output of `notes get`, `create`, `update`, `rename` and `move`; `get` prints `null` when the note is gone. */
export function parseNote(output: unknown): Note {
  if (output === null || output === undefined) throw new Error("This note no longer exists in MemryNote");
  const field = fields(output);
  const id = field.get("id");
  const title = field.get("title");
  const content = field.get("content");
  const journalDate = field.get("journalDate");
  if (typeof id !== "string" || id === "") throw new Error("MemryNote returned a note without an id");
  if (typeof title !== "string") throw new Error("MemryNote returned a note without a title");
  if (typeof content !== "string") throw new Error("MemryNote returned a note without content");
  return { id, title, content, ...(typeof journalDate === "string" ? { journalDate } : {}) };
}

/**
 * Parses the `--json` output of `notes list` (no journal days, last modified first) into the rows a
 * note search hit shows, with the record's plain-text `snippet` on one line.
 */
export function parseNoteList(output: unknown): SearchHit[] {
  if (!Array.isArray(output)) throw new Error("MemryNote returned notes that are not a list");
  return output.map((entry) => {
    const { id, title } = parseNote(entry);
    const snippet = fields(entry).get("snippet");
    const text = typeof snippet === "string" ? snippet.replace(/\s+/g, " ").trim() : "";
    return { kind: "note", id, title, ...(text ? { snippet: text } : {}) };
  });
}

/** Parses the `--json` output of `journal get`, which is `null` for a day with no entry. */
export function parseJournalEntry(output: unknown): Note | undefined {
  return output === null ? undefined : parseNote(output);
}
