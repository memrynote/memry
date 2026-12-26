import type { Cli } from "./cli/locate";
import { runMemry } from "./cli/run";
import type { CliInput } from "./cli/run";
import { inboxItemLink, journalLink, noteLink, taskLink } from "./links";
import { parseNote } from "./model/note";
import type { Note } from "./model/note";
import { HIT_KINDS, parseSearchHits } from "./model/search-hit";
import type { HitKind, SearchHit } from "./model/search-hit";

/** The most results one query shows. Without `--limit` the CLI returns every hit. */
export const SEARCH_LIMIT = 50;

/** The longest search text the CLI takes, counted in code points (`crates/memry-desktop/src/search/mod.rs` `MAX_TEXT_CHARS`). */
export const MAX_QUERY_CHARS = 500;

/** Text the CLI refuses, so the extension does not run it. */
export const queryTooLong = (text: string) => Array.from(text).length > MAX_QUERY_CHARS;

/** The type dropdown: every kind, or one. */
export type SearchType = "all" | HitKind;

/** What the search bar and the type dropdown hold. */
export type Query = { text: string; type: SearchType };

/** What a note action reloads: Recent Notes, and the hits of a query. */
export type Reload = { recent: () => void; search: (query: Query) => void };

/**
 * After a note action: Recent Notes always, since the user may clear the query next, and the hits
 * of `current`, the query typed now, when there is one.
 */
export function refreshAfterWrite(current: Query, reload: Reload): void {
  reload.recent();
  if (current.text.trim() !== "") reload.search(current);
}

/**
 * Awaits `write`, then refreshes whether it succeeded or failed. `current` is read once the write
 * settled, so text typed meanwhile is what gets searched, not the query the row was drawn with.
 */
export async function writeThenRefresh<T>(write: Promise<T>, current: () => Query, reload: Reload): Promise<T> {
  try {
    return await write;
  } finally {
    refreshAfterWrite(current(), reload);
  }
}

/**
 * `search` with the text in `--stdin-json`. With `--query` on stdin the CLI refuses flags in argv
 * (#4862), so `type` and `limit` travel on stdin too.
 */
export function searchRequest(text: string, type: SearchType): { args: string[]; input: CliInput } {
  const kinds = type === "all" ? HIT_KINDS.join(",") : type;
  return { args: ["search"], input: { flags: { query: text, type: kinds, limit: String(SEARCH_LIMIT) } } };
}

export async function searchHits(cli: Cli, text: string, type: SearchType, signal?: AbortSignal) {
  const { args, input } = searchRequest(text, type);
  return parseSearchHits(await runMemry(cli, args, input, signal));
}

export async function getNote(cli: Cli, id: string): Promise<Note> {
  return parseNote(await runMemry(cli, ["notes", "get"], { positionals: [id] }));
}

/** The `memry://` link of a hit. A journal day is opened by its date, which `notes get` gives. */
export async function hitLink(hit: SearchHit, noteOf: (id: string) => Promise<Note>): Promise<string> {
  if (hit.kind === "journal") {
    const { journalDate } = await noteOf(hit.id);
    if (!journalDate) throw new Error(`${hit.title} has no journal date`);
    return journalLink(journalDate);
  }
  return { note: noteLink, task: taskLink, inbox: inboxItemLink }[hit.kind](hit.id);
}

/** What `LatestSearch.run` resolves to: the task's value, or `stale` when a newer run replaced it. */
export type Latest<T> = { stale: false; value: T } | { stale: true };

/**
 * One search in flight at a time. A new run aborts the one before, and a run that a newer run
 * replaced resolves `stale` whatever its task does, so an older answer never replaces a newer one.
 */
export class LatestSearch {
  private current?: AbortController;

  async run<T>(task: (signal: AbortSignal) => Promise<T>): Promise<Latest<T>> {
    this.current?.abort();
    const mine = new AbortController();
    this.current = mine;
    try {
      const value = await task(mine.signal);
      return this.current === mine ? { stale: false, value } : { stale: true };
    } catch (error) {
      if (this.current !== mine) return { stale: true };
      throw error;
    }
  }

  /** Aborts the run in flight; it resolves `stale`. */
  cancel(): void {
    this.current?.abort();
    this.current = undefined;
  }
}
