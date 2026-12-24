import { fields } from "./fields";

/** Parses the `--json` output of `folders list` (`crates/memrynote-cli/src/folders.rs`): `[{ path }]`. */
export function parseFolders(output: unknown): string[] {
  if (!Array.isArray(output)) throw new Error("MemryNote returned folders that are not a list");
  return output.map((entry) => {
    const path = fields(entry).get("path");
    if (typeof path !== "string" || path === "") throw new Error("MemryNote returned a folder without a path");
    return path;
  });
}

/** A folder `inbox suggestions` proposes, from the user's filing history. */
export type FolderSuggestion = { path: string; reason: string };

/**
 * Parses the `--json` output of `inbox suggestions`: `{ suggestions: [{ destination, confidence,
 * reason }] }` (`crates/memry-desktop/src/services/inbox_items/suggest.rs`). A destination may be a
 * note or a pattern's action; the folder picker keeps the folders.
 */
export function parseFolderSuggestions(output: unknown): FolderSuggestion[] {
  const suggestions = fields(output).get("suggestions");
  if (!Array.isArray(suggestions)) throw new Error("MemryNote returned suggestions that are not a list");
  return suggestions.flatMap((entry) => {
    const field = fields(entry);
    const destination = fields(field.get("destination"));
    const path = destination.get("path");
    const reason = field.get("reason");
    if (destination.get("type") !== "folder" || typeof path !== "string" || path === "") return [];
    return [{ path, reason: typeof reason === "string" ? reason : "" }];
  });
}

/** What a filing or conversion made: a note (`File to Folder`, `Convert to Note`) or a task. */
export type Filed = { noteId?: string; taskId?: string };

/**
 * Parses the `--json` output of `inbox file`, `convert-note` and `convert-task`. The conversions
 * exit 0 with `{ success: false, error }` when they refuse, so that answer throws its `error`.
 */
export function parseFiled(output: unknown): Filed {
  const field = fields(output);
  const success = field.get("success");
  if (success !== true) {
    const error = field.get("error");
    throw new Error(typeof error === "string" && error !== "" ? error : "MemryNote did not file the item");
  }
  const id = (key: string) => {
    const value = field.get(key);
    return typeof value === "string" && value !== "" ? { [key]: value } : {};
  };
  return { ...id("noteId"), ...id("taskId") };
}
