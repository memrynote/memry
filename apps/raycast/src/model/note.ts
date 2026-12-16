import { fields } from "./fields";

/** A note or journal day from `notes get` (`crates/memrynote-cli/src/note_record.rs` `record`). */
export type Note = { title: string; content: string; journalDate?: string };

/** Parses the `--json` output of `notes get`, which is `null` when the note is gone. */
export function parseNote(output: unknown): Note {
  if (output === null || output === undefined) throw new Error("This note no longer exists in MemryNote");
  const field = fields(output);
  const title = field.get("title");
  const content = field.get("content");
  const journalDate = field.get("journalDate");
  if (typeof title !== "string") throw new Error("MemryNote returned a note without a title");
  if (typeof content !== "string") throw new Error("MemryNote returned a note without content");
  return { title, content, ...(typeof journalDate === "string" ? { journalDate } : {}) };
}

/** Parses the `--json` output of `journal get`, which is `null` for a day with no entry. */
export function parseJournalEntry(output: unknown): Note | undefined {
  return output === null ? undefined : parseNote(output);
}
