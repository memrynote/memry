import { statSync } from "node:fs";
import { join } from "node:path";
import type { Cli } from "./cli/locate";
import { readDefaultVaultFromRegistry } from "./cli/readiness-cache";
import { execMemry, preferences, runMemry } from "./cli/run";
import { addDays, fromLocalDate, localDate } from "./dates";
import { parseJournalEntry, parseNote } from "./model/note";
import type { Note } from "./model/note";

/**
 * Journal days through the CLI. Bodies are edited in the app, so the extension only reads and
 * appends: it never runs `journal write` or `journal delete`, which would replace or drop edits
 * the app made meanwhile. Every date is a local day built by `src/dates.ts`.
 */

export const NOTHING_TO_ADD = "Nothing to add. Type text or select some first.";

/** The local day `days` after the local day `date`, both `YYYY-MM-DD`. */
export const shiftDay = (date: string, days: number) => localDate(addDays(fromLocalDate(date), days));

export async function activeVault(cli: Cli): Promise<string> {
  const selected = preferences().vault;
  const vault = selected ?? readDefaultVaultFromRegistry() ?? (await currentVault(cli));
  if (preferences().vault !== selected) throw new Error("The active vault changed. Reopen Journal.");
  if (!statSync(join(vault, ".memry"), { throwIfNoEntry: false })?.isDirectory()) {
    throw new Error("The journal vault is unavailable. Check the Vault preference.");
  }
  return vault;
}

/** Even an empty day belongs to the vault that answered the read. */
export async function getEntry(cli: Cli, date: string) {
  const selected = preferences().vault;
  const vault = await activeVault(cli);
  const output = selected
    ? await execMemry(cli, ["journal", "get", date], { vault })
    : await runMemry(cli, ["--vault", vault, "journal", "get", date]);
  if ((await activeVault(cli)) !== vault) throw new Error("The active vault changed. Reopen Journal.");
  return { vault, entry: parseJournalEntry(output) };
}

async function currentVault(cli: Cli): Promise<string> {
  const result = await runMemry(cli, ["vault", "current"]);
  if (!result || typeof result !== "object" || !("path" in result) || typeof result.path !== "string" || !result.path) {
    throw new Error("Could not determine the active vault.");
  }
  return result.path;
}

/**
 * Puts `text` after the day's body as a paragraph of its own (`first\n\nsecond\n`), and creates the
 * day when it has none (`crates/memrynote-cli/src/journal.rs` `write`, pinned by
 * `tests/journal.rs`). The CLI trims the end of the joined body of a day that exists but stores a new
 * day's text as given, so the text's own trailing whitespace goes here: a selection ending in a
 * newline would otherwise leave an extra blank line before the next append. The text travels in
 * `--stdin-json`, so `--x` and `true` stay text.
 */
export async function appendToEntry(cli: Cli, vault: string, date: string, text: string): Promise<Note> {
  const input = { positionals: [text.trimEnd()] };
  return parseNote(await execMemry(cli, ["journal", "append", date], { vault, input }));
}

/** Appends to the entry of the local day of `now`; the CLI's own default day is the UTC one. */
export async function appendToToday(cli: Cli, text: string, now = new Date()): Promise<Note> {
  const date = localDate(now);
  return appendToEntry(cli, await activeVault(cli), date, text);
}

/** What Open Journal shows for `date`: the body, or why there is none. */
export function entryMarkdown(date: string, entry: Note | undefined): string {
  if (!entry) return `## No entry for ${date}`;
  return entry.content.trim() ? entry.content : `## The entry for ${date} is empty`;
}
