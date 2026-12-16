import { fields } from "./fields";

/** Parses the `--json` output of `folders list` (`crates/memrynote-cli/src/folders.rs`): vault-relative folder paths. */
export function parseFolders(output: unknown): string[] {
  if (!Array.isArray(output)) throw new Error("MemryNote returned folders that are not a list");
  return output.map((entry) => {
    const path = fields(entry).get("path");
    if (typeof path !== "string" || path === "") throw new Error("MemryNote returned a folder without a path");
    return path;
  });
}
