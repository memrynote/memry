import { fields } from "./fields";

/** One `ProjectRecord` of `projects list` (`crates/memrynote-cli/src/projects.rs` `project`), with the fields the task views read. */
export type Project = { id: string; name: string; color?: string; isInbox: boolean; archived: boolean };

/** Parses the `--json` output of `projects list`, archived projects included. Unknown fields are ignored. */
export function parseProjects(output: unknown): Project[] {
  if (!Array.isArray(output)) throw new Error("MemryNote returned projects that are not a list");
  return output.map((entry) => {
    const field = fields(entry);
    const id = field.get("id");
    const name = field.get("name");
    const color = field.get("color");
    const archivedAt = field.get("archivedAt");
    if (typeof id !== "string" || id === "") throw new Error("MemryNote returned a project without an id");
    if (typeof name !== "string") throw new Error(`MemryNote returned project ${id} without a name`);
    return {
      id,
      name,
      ...(typeof color === "string" && color !== "" ? { color } : {}),
      isInbox: field.get("isInbox") === true,
      archived: typeof archivedAt === "string" && archivedAt !== "",
    };
  });
}
