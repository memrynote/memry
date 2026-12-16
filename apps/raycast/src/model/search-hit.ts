import { fields } from "./fields";

/**
 * The kinds the extension asks `search` for: the ones the CLI finds and the app opens. The CLI
 * also accepts `calendar` but never finds an event (`crates/memrynote-cli/src/search_text.rs`,
 * `tests/golden/deliberate-differences/search.json`), so the extension does not offer it.
 */
export const HIT_KINDS = ["note", "journal", "task", "inbox"] as const;

export type HitKind = (typeof HIT_KINDS)[number];

export const hitKind = (value: unknown): HitKind | undefined => HIT_KINDS.find((kind) => kind === value);

/** One `search --query` result (`search_text.rs` `record`), with the fields the list reads. */
export type SearchHit = { kind: HitKind; id: string; title: string; snippet?: string };

/** Parses the `--json` output of `search`. Unknown fields are ignored; a missing one throws. */
export function parseSearchHits(output: unknown): SearchHit[] {
  if (!Array.isArray(output)) throw new Error("MemryNote returned search results that are not a list");
  return output.map(parseHit);
}

function parseHit(entry: unknown): SearchHit {
  const field = fields(entry);
  const kind = hitKind(field.get("kind"));
  if (!kind) throw new Error(`MemryNote returned a search result of unknown kind ${String(field.get("kind"))}`);
  const id = field.get("id");
  const title = field.get("title");
  const snippet = field.get("snippet");
  if (typeof id !== "string" || id === "") throw new Error("MemryNote returned a search result without an id");
  if (typeof title !== "string") throw new Error("MemryNote returned a search result without a title");
  const text = typeof snippet === "string" ? plainSnippet(snippet) : "";
  return { kind, id, title, ...(text ? { snippet: text } : {}) };
}

/** The app marks each match as `<mark>…</mark>`; a list row shows plain text on one line. */
function plainSnippet(snippet: string): string {
  return snippet
    .replace(/<\/?mark>/g, "")
    .replace(/\s+/g, " ")
    .trim();
}
