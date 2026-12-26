import { fields } from "./fields";

/**
 * One capture of `inbox list` (`crates/memrynote-cli/src/inbox.rs` `record`), with the fields the
 * Triage Inbox list reads. A date is an ISO string; a missing one means the item is not filed,
 * archived or snoozed.
 */
export type InboxItem = {
  id: string;
  type: string;
  title: string;
  content: string;
  createdAt: string;
  tags: string[];
  sourceUrl?: string;
  snoozedUntil?: string;
  archivedAt?: string;
  filedAt?: string;
};

/** Parses the `--json` output of `inbox list`: `{ items, total }`. Unknown fields are ignored. */
export function parseInboxList(output: unknown): InboxItem[] {
  const items = fields(output).get("items");
  if (!Array.isArray(items)) throw new Error("MemryNote returned an inbox without items");
  return items.map(parseItem);
}

function parseItem(entry: unknown): InboxItem {
  const field = fields(entry);
  const text = (key: string) => {
    const value = field.get(key);
    return typeof value === "string" && value !== "" ? value : undefined;
  };
  const id = text("id");
  const type = text("type");
  const title = field.get("title");
  const createdAt = text("createdAt");
  const tags = field.get("tags");
  if (!id) throw new Error("MemryNote returned an inbox item without an id");
  if (!type) throw new Error(`MemryNote returned inbox item ${id} without a type`);
  if (typeof title !== "string") throw new Error(`MemryNote returned inbox item ${id} without a title`);
  if (!createdAt) throw new Error(`MemryNote returned inbox item ${id} without a capture time`);
  const optional = (key: "sourceUrl" | "snoozedUntil" | "archivedAt" | "filedAt") => {
    const value = text(key);
    return value ? { [key]: value } : {};
  };
  return {
    id,
    type,
    title,
    content: text("content") ?? "",
    createdAt,
    tags: Array.isArray(tags) ? tags.filter((tag): tag is string => typeof tag === "string") : [],
    ...optional("sourceUrl"),
    ...optional("snoozedUntil"),
    ...optional("archivedAt"),
    ...optional("filedAt"),
  };
}
