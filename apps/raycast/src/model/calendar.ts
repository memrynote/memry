import { fields } from "./fields";

/** The `sourceType`s `calendar range` returns today (`CalendarProjectionSourceType`, `crates/memry-desktop/src/calendar/views.rs`). */
export const SOURCE_TYPES = [
  "event",
  "task",
  "reminder",
  "inbox_snooze",
  "external_event",
  "note",
  "note_date",
] as const;

/** `other` is a type a newer app added: the agenda shows it read-only. */
export type SourceType = (typeof SOURCE_TYPES)[number] | "other";

/**
 * One item of `calendar range` (`CalendarProjectionItemView`), with the fields Show Agenda reads.
 * `startAt` and `endAt` are instants; an all-day item's are local midnights in the system zone,
 * which the CLI projects in. `canEdit` and `canDelete` are its `editability`.
 */
export type AgendaItem = {
  id: string;
  sourceType: SourceType;
  sourceId: string;
  title: string;
  startAt: string;
  endAt?: string;
  isAllDay: boolean;
  canEdit: boolean;
  canDelete: boolean;
  /** The calendar or source name: "Work", "memrynote Tasks". */
  sourceTitle?: string;
  /** The note a `note_date` item belongs to. */
  noteId?: string;
  /** An upcoming due date of a repeating task (`--include-task-occurrences`): read-only, `sourceId` is the task. */
  isOccurrence?: true;
};

const isSourceType = (value: string): value is SourceType => (SOURCE_TYPES as readonly string[]).includes(value);

const isInstant = (value: unknown): value is string => typeof value === "string" && !Number.isNaN(Date.parse(value));

const text = (field: Map<string, unknown>, key: string) => {
  const value = field.get(key);
  return typeof value === "string" && value !== "" ? value : undefined;
};

/** Parses the `--json` output of `calendar range`: `{ items }`. Unknown fields are ignored. */
export function parseRange(output: unknown): AgendaItem[] {
  const items = fields(output).get("items");
  if (!Array.isArray(items)) throw new Error("MemryNote returned a calendar range without items");
  return items.map(parseAgendaItem);
}

function parseAgendaItem(output: unknown): AgendaItem {
  const field = fields(output);
  const id = text(field, "projectionId");
  if (!id) throw new Error("MemryNote returned a calendar item without an id");
  const sourceType = text(field, "sourceType") ?? "";
  const sourceId = text(field, "sourceId");
  const title = field.get("title");
  const startAt = field.get("startAt");
  const endAt = field.get("endAt");
  const isAllDay = field.get("isAllDay");
  const editability = fields(field.get("editability"));
  if (!sourceId) throw new Error(`MemryNote returned calendar item ${id} without a source`);
  if (typeof title !== "string") throw new Error(`MemryNote returned calendar item ${id} without a title`);
  if (!isInstant(startAt)) throw new Error(`MemryNote returned calendar item ${id} without a start`);
  if (typeof isAllDay !== "boolean") throw new Error(`MemryNote returned calendar item ${id} without isAllDay`);
  const source = fields(field.get("source"));
  const sourceTitle = text(source, "title");
  const noteId = text(field, "noteId");
  const isOccurrence = field.get("isOccurrence") === true;
  return {
    id,
    sourceType: isSourceType(sourceType) ? sourceType : "other",
    sourceId,
    title,
    startAt,
    ...(isInstant(endAt) ? { endAt } : {}),
    isAllDay,
    canEdit: editability.get("canEditText") === true,
    canDelete: editability.get("canDelete") === true,
    ...(sourceTitle ? { sourceTitle } : {}),
    ...(noteId ? { noteId } : {}),
    ...(isOccurrence ? { isOccurrence } : {}),
  };
}

/**
 * One event record (`toEvent`, `crates/memrynote-cli/src/calendar.rs` `event_json`), the answer of
 * `calendar events get|create|update`. An all-day `startAt` is a local midnight, a UTC midnight or
 * a bare date (`allDayDate` reads each).
 */
export type CalendarEvent = {
  id: string;
  title: string;
  description: string;
  location: string;
  startAt: string;
  endAt?: string;
  timezone: string;
  isAllDay: boolean;
};

export function parseCalendarEvent(output: unknown): CalendarEvent {
  const field = fields(output);
  const id = text(field, "id");
  const title = field.get("title");
  const startAt = field.get("startAt");
  const endAt = field.get("endAt");
  const isAllDay = field.get("isAllDay");
  if (!id) throw new Error("MemryNote returned an event without an id");
  if (typeof title !== "string") throw new Error(`MemryNote returned event ${id} without a title`);
  if (!isInstant(startAt)) throw new Error(`MemryNote returned event ${id} without a start`);
  if (typeof isAllDay !== "boolean") throw new Error(`MemryNote returned event ${id} without isAllDay`);
  return {
    id,
    title,
    description: text(field, "description") ?? "",
    location: text(field, "location") ?? "",
    startAt,
    ...(isInstant(endAt) ? { endAt } : {}),
    timezone: text(field, "timezone") ?? "UTC",
    isAllDay,
  };
}
