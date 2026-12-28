import type { Cli } from "./cli/locate";
import { runMemry } from "./cli/run";
import { fields } from "./model/fields";
import { parseFiled, parseFolders, parseFolderSuggestions } from "./model/filing";
import type { Filed, FolderSuggestion } from "./model/filing";
import { parseInboxList } from "./model/inbox-item";
import type { InboxItem } from "./model/inbox-item";

export const INBOX_VIEWS = ["inbox", "snoozed", "archived"] as const;

export type InboxView = (typeof INBOX_VIEWS)[number];

export const inboxView = (value: unknown): InboxView | undefined => INBOX_VIEWS.find((view) => view === value);

/** Maximum page size `inbox archived --limit` accepts (`crates/memrynote-cli/src/inbox_reads.rs`). */
const ARCHIVED_PAGE_SIZE = 200;
/** Cap concurrent `inbox archived` page spawns on very large archives. */
const ARCHIVED_CONCURRENCY = 4;

/**
 * Reads captures for `view` without transferring rows belonging to other views:
 * - `"inbox"`: active captures only (`inbox list`, excluding archived and snoozed).
 * - `"snoozed"`: snoozed captures only (`inbox snoozed`).
 * - `"archived"`: archived captures only (`inbox archived`, paginated past 200).
 * - omitted: every capture across all views (`inbox list --archived --include-snoozed`).
 */
export async function listInbox(cli: Cli, view?: InboxView): Promise<InboxItem[]> {
  if (view === "inbox") return parseInboxList(await runMemry(cli, ["inbox", "list"]));
  if (view === "snoozed") return parseInboxList(await runMemry(cli, ["inbox", "snoozed"]));
  if (view === "archived") return listArchived(cli);
  return parseInboxList(await runMemry(cli, ["inbox", "list", "--archived", "--include-snoozed"]));
}

async function listArchived(cli: Cli): Promise<InboxItem[]> {
  const first = await runMemry(cli, ["inbox", "archived", "--limit", String(ARCHIVED_PAGE_SIZE)]);
  const items = parseInboxList(first);
  const meta = fields(first);
  const total = meta.get("total");
  if (meta.get("hasMore") !== true || typeof total !== "number" || !Number.isFinite(total) || total <= items.length) {
    return items;
  }
  const offsets: number[] = [];
  for (let offset = items.length; offset < total; offset += ARCHIVED_PAGE_SIZE) offsets.push(offset);
  const seen = new Set(items.map((entry) => entry.id));
  const combined = [...items];
  for (let start = 0; start < offsets.length; start += ARCHIVED_CONCURRENCY) {
    const batch = offsets.slice(start, start + ARCHIVED_CONCURRENCY);
    const pages = await Promise.all(
      batch.map((offset) =>
        runMemry(cli, ["inbox", "archived", "--limit", String(ARCHIVED_PAGE_SIZE), "--offset", String(offset)]),
      ),
    );
    for (const entry of pages.flatMap(parseInboxList)) {
      if (seen.has(entry.id)) continue;
      seen.add(entry.id);
      combined.push(entry);
    }
  }
  return combined;
}

/**
 * The items of a view, newest first ([`sortKey`]). A filed item is in none: the app files a capture by setting
 * `filedAt` and keeps the row. Inbox matches the app's own list (`crates/memry-core/src/domain/inbox/queries.rs`
 * `list_active`), Snoozed matches `inbox snoozed`, Archived every archived capture.
 */
export function itemsInView(items: InboxItem[], view: InboxView): InboxItem[] {
  return items
    .filter((item) => !item.filedAt && IN_VIEW[view](item))
    .toSorted((a, b) => Date.parse(sortKey(b, view)) - Date.parse(sortKey(a, view)));
}

const IN_VIEW: Record<InboxView, (item: InboxItem) => boolean> = {
  inbox: (item) => !item.archivedAt && !item.snoozedUntil,
  snoozed: (item) => !item.archivedAt && Boolean(item.snoozedUntil),
  archived: (item) => Boolean(item.archivedAt),
};

/** The item id travels on stdin with every write, as every value the extension did not write itself. */
const item = (id: string, flags?: Record<string, string>) => ({ positionals: [id], ...(flags ? { flags } : {}) });

export async function folderChoices(
  cli: Cli,
  id: string,
): Promise<{ suggestions: FolderSuggestion[]; folders: string[] }> {
  const [suggestions, folders] = await Promise.all([
    runMemry(cli, ["inbox", "suggestions"], item(id)),
    runMemry(cli, ["folders", "list"]),
  ]);
  return { suggestions: parseFolderSuggestions(suggestions), folders: parseFolders(folders) };
}

export async function fileToFolder(cli: Cli, id: string, folder: string): Promise<Filed> {
  return parseFiled(await runMemry(cli, ["inbox", "file"], item(id, { folder })));
}

export async function convert(cli: Cli, id: string, to: "note" | "task"): Promise<Filed> {
  return parseFiled(await runMemry(cli, ["inbox", `convert-${to}`], item(id)));
}

/** Snoozes until `until`, an instant; the CLI refuses one in the past. */
export async function snooze(cli: Cli, id: string, until: Date): Promise<void> {
  await runMemry(cli, ["inbox", "snooze"], item(id, { until: until.toISOString() }));
}

export async function setState(cli: Cli, id: string, change: "unsnooze" | "archive" | "unarchive"): Promise<void> {
  await runMemry(cli, ["inbox", change], item(id));
}

/** Deletes for good; run it only through `listWrite` with a confirmation. */
export async function deleteItem(cli: Cli, id: string): Promise<void> {
  await runMemry(cli, ["inbox", "delete", "--yes"], item(id));
}

/** Archived is newest archive first, as the app and `inbox archived` sort it; the rest newest capture first. */
const sortKey = (entry: InboxItem, view: InboxView) => (view === "archived" && entry.archivedAt) || entry.createdAt;

/** A snooze preset; `until` dates it at the moment the user picks it. */
export type SnoozePreset = { title: string; until: (now: Date) => Date };

const at9 = (now: Date, daysAhead: number) => new Date(now.getFullYear(), now.getMonth(), now.getDate() + daysAhead, 9);

/**
 * In local time: Later Today is three hours on (past midnight when it is late), Tomorrow is 09:00
 * tomorrow, Next Week is 09:00 on the next Monday after today. `Date`'s local constructor keeps
 * 09:00 on the wall clock across a daylight-saving change.
 */
export const SNOOZE_PRESETS: SnoozePreset[] = [
  { title: "Later Today", until: (now) => new Date(now.getTime() + 3 * 60 * 60 * 1000) },
  { title: "Tomorrow", until: (now) => at9(now, 1) },
  { title: "Next Week", until: (now) => at9(now, (8 - now.getDay()) % 7 || 7) },
];
