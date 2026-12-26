import { z } from 'zod'
import { FieldClocksSchema, VectorClockSchema } from './sync-api'
import { ViewConfigSchema } from './folder-view-api'
import { PdfHighlightSyncPayloadSchema, type PdfHighlightSyncPayload } from './pdf-highlights-api'
import { TemplatePropertySchema } from './templates-api'

export { PdfHighlightSyncPayloadSchema, type PdfHighlightSyncPayload }

/**
 * A sync timestamp, accepted in either shape a shipped client has ever sent.
 *
 * Mobile writes `Date.now()` — a NUMBER — while this schema declared
 * `z.string()`. Every note a phone edited therefore failed `safeParse` on the
 * desktop, and `ItemApplier` skips a failed item and advances the cursor
 * without ever retrying it: the edit was accepted by the server, counted as
 * synced by the phone, and silently never applied anywhere else. Six notes in
 * one staging vault were in that state before it was noticed.
 *
 * Fixing the phone alone is not enough. Those payloads are already on the
 * server, so a client that only accepts strings keeps rejecting them forever,
 * on every device that ever syncs the vault. Widening here is what heals them,
 * and it is strictly a widening — a string still parses to itself.
 */
const SyncTimestampSchema = z
  .union([z.string(), z.number()])
  .transform((value) => (typeof value === 'string' ? value : new Date(value).toISOString()))

/**
 * A versioned value, merged by its own `t` (`@memry/shared/versioned`, chapter
 * 06 §6.11) rather than by the document clock. Opaque on purpose: a record of
 * unknown keeps every key a newer build adds, inside array elements included,
 * where a declared shape would strip them. A non-object reads as absent rather
 * than failing the whole item (the `cover` precedent), and `null` carries no
 * information: clearing travels as a versioned value, never as `null`.
 */
const VersionedValueSyncSchema = z
  .record(z.string(), z.unknown())
  .nullable()
  .optional()
  .catch(undefined)

export const TaskSyncPayloadSchema = z.object({
  title: z.string().optional(),
  description: z.string().nullable().optional(),
  projectId: z.string().optional(),
  statusId: z.string().nullable().optional(),
  parentId: z.string().nullable().optional(),
  priority: z.number().optional(),
  position: z.number().optional(),
  dueDate: z.string().nullable().optional(),
  dueTime: z.string().nullable().optional(),
  durationMinutes: z.number().nullable().optional(),
  startDate: z.string().nullable().optional(),
  repeatConfig: z.unknown().nullable().optional(),
  repeatFrom: z.string().nullable().optional(),
  sourceNoteId: z.string().nullable().optional(),
  completedAt: z.string().nullable().optional(),
  archivedAt: z.string().nullable().optional(),
  tags: z.array(z.string()).optional(),
  linkedNoteIds: z.array(z.string()).optional(),
  linkedCanvasIds: z.array(z.string()).optional(),
  // Chapter 13 §13.7.3.1.
  fields: VersionedValueSyncSchema,
  clock: VectorClockSchema.optional(),
  fieldClocks: FieldClocksSchema.optional(),
  createdAt: z.string().optional(),
  modifiedAt: z.string().optional()
})

export const InboxSyncPayloadSchema = z.object({
  title: z.string().optional(),
  content: z.string().nullable().optional(),
  type: z.string().optional(),
  metadata: z.unknown().nullable().optional(),
  filedAt: z.string().nullable().optional(),
  filedTo: z.string().nullable().optional(),
  filedAction: z.string().nullable().optional(),
  snoozedUntil: z.string().nullable().optional(),
  snoozeReason: z.string().nullable().optional(),
  archivedAt: z.string().nullable().optional(),
  sourceUrl: z.string().nullable().optional(),
  sourceTitle: z.string().nullable().optional(),
  captureSource: z.string().nullable().optional(),
  /**
   * The uploaded file's attachment id (§14.7), the manifest id of the bytes at
   * the capture's `attachmentPath`. Absent or `null` never clears a known id
   * (§13.7.15): an older sender does not know the key, and a capture's file
   * never changes once uploaded.
   */
  attachmentId: z.string().nullable().optional(),
  clock: VectorClockSchema.optional(),
  createdAt: z.string().optional(),
  modifiedAt: z.string().optional()
})

export const FilterSyncPayloadSchema = z.object({
  name: z.string().optional(),
  config: z.unknown().optional(),
  /**
   * Advanced rules, beside `config` so builds that rebuild `config` keep them
   * (§13.7.14). Opaque: stored and pushed back verbatim. Absent means the
   * writer did not know the key, so the stored value stays; `null` clears it.
   */
  expression: z.unknown().optional(),
  position: z.number().optional(),
  clock: VectorClockSchema.optional(),
  createdAt: z.string().optional()
})

/**
 * Append-only task audit row. Immutable, so there are no `fieldClocks` and no
 * `modifiedAt` — a row is written once and only ever inserted on a peer.
 *
 * `oldValue`/`newValue` are JSON-encoded scalars, and are always null for the
 * `description` field: the body is BlockNote markdown and can be note-sized, so
 * it is never duplicated into the encrypted payload.
 */
export const TaskActivitySyncPayloadSchema = z.object({
  taskId: z.string().optional(),
  action: z.string().optional(),
  field: z.string().nullable().optional(),
  oldValue: z.string().nullable().optional(),
  newValue: z.string().nullable().optional(),
  actor: z.string().optional(),
  deviceId: z.string().nullable().optional(),
  clock: VectorClockSchema.optional(),
  createdAt: z.string().optional()
})

export const TemplateSyncPayloadSchema = z.object({
  name: z.string().optional(),
  description: z.string().nullable().optional(),
  icon: z.string().nullable().optional(),
  tags: z.array(z.string()).optional(),
  // Must stay an array: applyTemplate iterates this, so a non-array from a
  // differently-versioned peer would be stored verbatim and then throw
  // "not iterable" at note-creation time. Matches the IPC-side
  // TemplateCreateSchema/TemplateUpdateSchema, which already validate it.
  properties: z.array(TemplatePropertySchema).optional(),
  content: z.string().optional(),
  clock: VectorClockSchema.optional(),
  createdAt: z.string().optional(),
  modifiedAt: z.string().optional()
})

export const BookmarkSyncPayloadSchema = z.object({
  itemType: z.string().optional(),
  itemId: z.string().optional(),
  position: z.number().optional(),
  clock: VectorClockSchema.optional(),
  createdAt: z.string().optional()
})

/**
 * Reminder sync payload.
 *
 * `triggeredAt` is deliberately ABSENT: each device shows its own OS
 * notification, so a synced value would suppress the notification on a device
 * that never displayed it. Dismiss/snooze state DOES sync, so silencing a
 * reminder on one device silences it everywhere.
 */
export const ReminderSyncPayloadSchema = z.object({
  targetType: z.string().optional(),
  targetId: z.string().optional(),
  remindAt: z.string().optional(),
  anchorId: z.string().nullable().optional(),
  highlightText: z.string().nullable().optional(),
  highlightStart: z.number().nullable().optional(),
  highlightEnd: z.number().nullable().optional(),
  title: z.string().nullable().optional(),
  note: z.string().nullable().optional(),
  status: z.string().optional(),
  dismissedAt: z.string().nullable().optional(),
  snoozedUntil: z.string().nullable().optional(),
  clock: VectorClockSchema.optional(),
  createdAt: z.string().optional(),
  modifiedAt: z.string().optional()
})

/**
 * Spatial-canvas sync payload. Every field is optional on purpose (repo
 * forward-tolerance convention): a payload written by a newer client must
 * still parse on an older one, so a missing/renamed field degrades to `skip`
 * rather than a whole-page parse failure that advances the cursor past good
 * data. Presence of `scene` (the serialized Excalidraw snapshot) is therefore
 * validated at the apply/push USE site, never here. `deletedAt` is
 * push-metadata only — tombstones are routed to the delete path by the pull
 * coordinator (`dec.deletedAt ? 'delete'`), not by this field.
 */
export const CanvasSyncPayloadSchema = z.object({
  id: z.string().optional(),
  vaultId: z.string().optional(),
  title: z.string().nullable().optional(),
  scene: z.string().optional(),
  /**
   * Placement: path relative to `canvases/`, forward-slashed (`Work/Q3`).
   * Null/absent is the canvases root — which is what every payload written
   * before folders existed means, so an old payload degrades correctly.
   */
  folder: z.string().nullable().optional(),
  icon: z.string().nullable().optional(),
  iconColor: z.string().nullable().optional(),
  /**
   * The note that owns this canvas (`CanvasSummary.ownerNoteId`). Absent means
   * "not stated" — an older client's payload — and the apply side keeps what it
   * already holds; null means free-standing.
   */
  ownerNoteId: z.string().nullable().optional(),
  clock: VectorClockSchema.optional(),
  deletedAt: z.number().nullable().optional()
})

/**
 * Canvas folder sync payload. All-optional for the same forward-tolerance
 * reason as every other payload here: a newer client's row must still parse on
 * an older one. `path` is validated at the apply site, never here.
 *
 * Carries only the folder's icon and its existence — placement lives on the
 * canvas row — so a canvas whose folder row has not arrived yet still lands in
 * the right place.
 */
export const CanvasFolderSyncPayloadSchema = z.object({
  id: z.string().optional(),
  vaultId: z.string().optional(),
  path: z.string().optional(),
  icon: z.string().nullable().optional(),
  iconColor: z.string().nullable().optional(),
  clock: VectorClockSchema.optional(),
  deletedAt: z.number().nullable().optional()
})

export const StatusSyncSchema = z.object({
  id: z.string(),
  name: z.string(),
  color: z.string(),
  position: z.number(),
  isDefault: z.boolean().optional(),
  isDone: z.boolean().optional(),
  createdAt: z.string().optional()
})

export const ProjectLinkSyncSchema = z.object({
  id: z.string(),
  projectId: z.string().optional(),
  itemType: z.string(),
  itemId: z.string(),
  position: z.number(),
  // Optional so payloads written by clients that predate the project hub still
  // parse. `reconcileLinks` falls back to the local value when it is absent.
  pinned: z.number().optional(),
  createdAt: z.string().optional()
})

export const ProjectSyncPayloadSchema = z.object({
  name: z.string().optional(),
  description: z.string().nullable().optional(),
  color: z.string().optional(),
  icon: z.string().nullable().optional(),
  position: z.number().optional(),
  isInbox: z.boolean().optional(),
  archivedAt: z.string().nullable().optional(),
  clock: VectorClockSchema.optional(),
  fieldClocks: FieldClocksSchema.optional(),
  createdAt: z.string().optional(),
  modifiedAt: z.string().optional(),
  statuses: z.array(StatusSyncSchema).optional(),
  homeNoteId: z.string().nullable().optional(),
  links: z.array(ProjectLinkSyncSchema).optional()
})

/**
 * A note's cover, the frontmatter keys `cover`, `coverFocus`, `coverFocusX`,
 * `coverZoom`, `coverHeight`, `coverCredit` and `coverCreditUrl` carried across
 * devices (`@memry/shared/cover-image`).
 *
 * `focusX`, `zoom` and `height` came after the rest. A build that knows them
 * sends all three with every image cover, so a payload that omits them came from
 * an older build, and a receiver keeps its own framing for the same `ref`. Each
 * one is read on its own (`.catch(undefined)`), so a value outside this build's
 * range drops that field instead of the whole cover.
 *
 * `ref` is the `cover` value as written: a note-relative or
 * `attachments/<noteId>/<file>` vault path, `wash:<id>`, or an http(s) URL. A
 * vault image's bytes travel as the owning note's `attachmentReferences`, and
 * every client writes an attachment to `attachments/<noteId>/<manifest filename>`,
 * so the path alone names the same file on each device.
 */
export const NoteCoverSyncSchema = z.object({
  ref: z.string().min(1),
  focus: z.number().min(0).max(100).optional(),
  focusX: z.number().min(0).max(100).optional().catch(undefined),
  zoom: z.number().min(1).max(3).optional().catch(undefined),
  height: z.number().min(120).max(480).optional().catch(undefined),
  credit: z.string().optional(),
  creditUrl: z.string().optional()
})

export type NoteCoverSync = z.infer<typeof NoteCoverSyncSchema>

/**
 * A Home board's cover: the note cover's shape plus `attachmentId`.
 *
 * `ref` is `wash:<id>`, an http(s) URL, or the vault path
 * `.memry/home-covers/<boardId>/<file>`. A vault image's bytes travel as the
 * encrypted attachment `attachmentId` names, and every client downloads it to
 * exactly `ref`, so the path names the same file on each device. The id is
 * absent while the first upload is still pending; a receiver then keeps
 * showing the wash fallback until a later push carries it.
 */
export const HomePageCoverSyncSchema = NoteCoverSyncSchema.extend({
  attachmentId: z
    .string()
    .regex(/^[0-9a-f]{32}$/)
    .optional()
    .catch(undefined)
})

export type HomePageCoverSync = z.infer<typeof HomePageCoverSyncSchema>

/**
 * Home board sync payload. Field names are Drizzle property names because the
 * push payload is `JSON.stringify(row)`.
 *
 * `widgets` travels as an OPAQUE JSON string, exactly as stored — the same call
 * `canvas.scene` makes. A typed `z.array(WidgetInstanceSchema)` here would both
 * zod-strip unknown widget keys written by a newer build and reject the legacy
 * `{size:'S'|'M'|'L'}` blobs still on disk; `apply-item.ts` turns either into a
 * silent `'skipped'` that still advances the cursor, so the board would land on
 * zero peers forever with no user-visible error. Shape is validated at the
 * apply site instead.
 *
 * `icon` is `.nullable().optional()`: `null` is an explicit clear, absent means
 * the sender does not know the field and the local value is kept.
 */
export const HomePageSyncPayloadSchema = z.object({
  name: z.string().optional(),
  icon: z.string().nullable().optional(),
  position: z.number().optional(),
  widgets: z.string().optional(),
  // Absent means the sender does not know the field (an older build) and the
  // receiver keeps its own cover; `null` removes it. A value this build cannot
  // read is treated as absent rather than failing the whole board.
  cover: HomePageCoverSyncSchema.nullable().optional().catch(undefined),
  clock: VectorClockSchema.optional(),
  createdAt: z.string().optional(),
  updatedAt: z.string().optional()
})

export const NoteSyncPayloadSchema = z.object({
  title: z.string().optional(),
  content: z.string().nullable().optional(),
  tags: z.array(z.string()).optional(),
  pinnedTags: z.array(z.string()).optional(),
  emoji: z.string().nullable().optional(),
  iconColor: z.string().nullable().optional(),
  properties: z.record(z.string(), z.unknown()).nullable().optional(),
  aliases: z.array(z.string()).nullable().optional(),
  fileType: z.enum(['markdown', 'pdf', 'image', 'audio', 'video']).optional(),
  mimeType: z.string().nullable().optional(),
  attachmentId: z.string().nullable().optional(),
  attachmentReferences: z.array(z.string()).nullable().optional(),
  // A journal day's `note j<date>` record only: the ids a Rust core device
  // removed from the day (chapter 14 §14.7.4). Desktop never sends it.
  removedAttachmentReferences: z.array(z.string()).optional(),
  folderPath: z.string().nullable().optional(),
  // Absent means "this sender does not know" and leaves the receiver's cover
  // alone; `null` removes it. A value this build cannot read is treated as
  // absent rather than failing the whole note.
  cover: NoteCoverSyncSchema.nullable().optional().catch(undefined),
  clock: VectorClockSchema.optional(),
  createdAt: SyncTimestampSchema.optional(),
  modifiedAt: SyncTimestampSchema.optional(),
  // Delete tombstones only: base64 Yjs v1 state vector of the deleter's body
  // (chapter 05 §5.8, #3037).
  bodyStateVector: z.string().optional()
})

export const JournalSyncPayloadSchema = z.object({
  // Optional ONLY so a delete tombstone can leave it out — a create/update
  // without a date is still rejected, by an explicit guard in
  // journal-handler.applyUpsert rather than by this schema. Deletes never reach
  // any parser: ItemApplier short-circuits `operation === 'delete'` before it
  // decodes the body, and SyncItemHandler.applyDelete has no data parameter, so
  // shipping the journalled day inside a tombstone only widened what every
  // delete encrypts and uploads. See journal-sync.buildDeletePayload.
  date: z.string().optional(),
  content: z.string().nullable().optional(),
  tags: z.array(z.string()).optional(),
  properties: z.record(z.string(), z.unknown()).nullable().optional(),
  // As on notes: absent or `null` keeps the receiver's list, `[]` clears it.
  aliases: z.array(z.string()).nullable().optional(),
  clock: VectorClockSchema.optional(),
  // Chapter 06 §6.12 (#5508): one clock per `tags.<tagKey>` and
  // `properties.<key>` unit, trusted only while `fieldClocksAt` equals `clock`.
  // An older build keeps both keys but ticks `clock` past the stamp.
  fieldClocks: FieldClocksSchema.optional(),
  fieldClocksAt: VectorClockSchema.optional(),
  // §6.12.1 (#5572): every unit `fieldClocks` does not name is superseded at or
  // before this clock. Trusted with the stamp, so an older build's copy is not.
  fieldClocksFloor: VectorClockSchema.optional(),
  // §6.12.1 (#5508): a unit's own floor where it differs from
  // `fieldClocksFloor`, keyed as `fieldClocks` is. Additive: an older build
  // keeps or drops it and ticks `clock` past the stamp, so it reads untrusted.
  fieldFloors: FieldClocksSchema.optional(),
  createdAt: SyncTimestampSchema.optional(),
  modifiedAt: SyncTimestampSchema.optional(),
  // Delete tombstones only, as on notes (chapter 05 §5.8, #3037).
  bodyStateVector: z.string().optional()
})

export const TagDefinitionSyncPayloadSchema = z.object({
  name: z.string(),
  color: z.string(),
  // Did a human pick `color`, or did the palette hand it out? Only a sender that
  // knows this field can say `false`; absent means "cannot tell" and the receiver
  // honours the colour. See tag-definition-handler.ts.
  colorAuthored: z.boolean().optional(),
  icon: z.string().nullable().optional(),
  categoryId: z.string().nullable().optional(),
  sortOrder: z.number().int().optional(),
  // `undefined` (key absent) means the sender predates saved views and must not
  // clobber the local value; `null` is an explicit clear. See tag-definition-handler.ts.
  views: z.array(ViewConfigSchema).nullable().optional(),
  // Chapter 13 §13.7.7.1.
  schema: VersionedValueSyncSchema,
  clock: VectorClockSchema.optional(),
  createdAt: z.string().optional()
})

/**
 * A vault-wide property definition: what type `status` is, and which options
 * `area` offers with which colours.
 *
 * Until this type existed the definitions lived only in `.memry/properties.md`
 * and were never sent anywhere, so a second desktop — and every phone — showed
 * a select property as bare text and lost its option colours entirely. The note
 * payload carries only the VALUE (`area: Work`); nothing in it says `Work` is
 * indigo.
 *
 * `options` stays opaque JSON TEXT, exactly as the row stores it. Re-declaring
 * the option shape here would make a newer client's per-option field (an icon,
 * say) get parsed away on a round-trip through an older one, and the option
 * shape already has a schema of its own in `property-types.ts`.
 */
export const PropertyDefinitionSyncPayloadSchema = z.object({
  name: z.string(),
  type: z.string(),
  options: z.string().nullable().optional(),
  defaultValue: z.string().nullable().optional(),
  color: z.string().nullable().optional(),
  clock: VectorClockSchema.optional(),
  createdAt: z.string().optional()
})

export const TagCategorySyncPayloadSchema = z.object({
  name: z.string(),
  sortOrder: z.number().int(),
  clock: VectorClockSchema.optional(),
  createdAt: z.string().optional(),
  updatedAt: z.string().optional(),
  deletedAt: z.string().nullable().optional()
})

export const FolderConfigSyncPayloadSchema = z.object({
  icon: z.string().nullable(),
  iconColor: z.string().nullable().optional(),
  clock: VectorClockSchema.optional(),
  createdAt: z.string().optional(),
  modifiedAt: z.string().optional()
})

/**
 * A custom folder/note icon: its label plus the image bytes themselves.
 *
 * The bytes ride inside the record payload rather than the attachment pipeline
 * because a normalized icon is a few KB — small enough that carrying it here
 * keeps every device's `.memry/icons` directory self-healing from the DB row.
 */
export const CustomIconSyncPayloadSchema = z.object({
  name: z.string().optional(),
  ext: z.string().optional(),
  /** Base64-encoded image bytes. */
  data: z.string().optional(),
  clock: VectorClockSchema.optional(),
  createdAt: z.string().optional(),
  updatedAt: z.string().optional()
})

/**
 * A read-only lock on a note (`targetKind: 'note'`, `target` = note id) or a
 * folder (`targetKind: 'folder'`, `target` = vault-relative path). Unlocking
 * sets `locked: false` on the same record rather than deleting it, so a later
 * lock never has to re-create an id the server holds a tombstone for.
 *
 * `targetKind` stays a free-form string, as `ext` does on custom icons: a
 * strict enum would fail the parse of a kind a newer build adds and drop the
 * record with nothing visible. The apply site skips a kind it does not know.
 */
export const VaultLockSyncPayloadSchema = z.object({
  targetKind: z.string().optional(),
  target: z.string().optional(),
  locked: z.boolean().optional(),
  clock: VectorClockSchema.optional(),
  createdAt: z.string().optional(),
  updatedAt: z.string().optional()
})

/**
 * Unsent sticky text (`kind`: where it goes when sent: `note`, `task` or
 * `journal`). Sending or discarding it deletes the record. One clock covers
 * the whole record, so a concurrent edit on two devices keeps the later one.
 *
 * `kind` stays a free-form string for the reason `targetKind` does above; a
 * reader treats a kind it does not know as `note`.
 */
export const StickyDraftSyncPayloadSchema = z.object({
  content: z.string().optional(),
  kind: z.string().optional(),
  clock: VectorClockSchema.optional(),
  createdAt: z.string().optional(),
  modifiedAt: z.string().optional()
})

export const CalendarEventSyncPayloadSchema = z.object({
  title: z.string().optional(),
  description: z.string().nullable().optional(),
  location: z.string().nullable().optional(),
  startAt: z.string().optional(),
  endAt: z.string().nullable().optional(),
  timezone: z.string().optional(),
  isAllDay: z.boolean().optional(),
  recurrenceRule: z.record(z.string(), z.unknown()).nullable().optional(),
  recurrenceExceptions: z.array(z.string()).nullable().optional(),
  attendees: z.array(z.record(z.string(), z.unknown())).nullable().optional(),
  reminders: z.record(z.string(), z.unknown()).nullable().optional(),
  visibility: z.enum(['default', 'public', 'private', 'confidential']).nullable().optional(),
  colorId: z.string().nullable().optional(),
  conferenceData: z.record(z.string(), z.unknown()).nullable().optional(),
  // Recurrence-exception identity. Written locally by the Google writeback
  // (calendar/google/sync-service.ts applyGoogleCalendarWriteback) and read back
  // out by mapCalendarEventToGoogleInput to set recurringEventId/originalStartTime
  // on the next push. Without these keys zod stripped them on arrival, so a peer
  // re-pushed an exception as a brand new standalone event.
  parentEventId: z.string().nullable().optional(),
  originalStartTime: z.string().nullable().optional(),
  // Which remote calendar this event is pinned to. Consumed by
  // calendar/google/account-routing.ts and sync-service.ts to route the push, and
  // set by promote-external-event.ts. Zod used to strip it on arrival, so the
  // receiving device silently fell back to the memry-managed calendar.
  //
  // All three are `.optional()` on purpose: a payload from an older build simply
  // omits the key, and an absent key must mean "sender predates this field, keep
  // the local value" — never a clear. Receiving handlers must gate on
  // `Object.prototype.hasOwnProperty.call(data, key)`, not on `?? existing`.
  targetCalendarId: z.string().nullable().optional(),
  archivedAt: z.string().nullable().optional(),
  clock: VectorClockSchema.optional(),
  fieldClocks: FieldClocksSchema.nullable().optional(),
  createdAt: z.string().optional(),
  modifiedAt: z.string().optional()
})

export const CalendarSourceSyncPayloadSchema = z.object({
  provider: z.string().optional(),
  kind: z.enum(['account', 'calendar']).optional(),
  accountId: z.string().nullable().optional(),
  remoteId: z.string().optional(),
  title: z.string().optional(),
  timezone: z.string().nullable().optional(),
  color: z.string().nullable().optional(),
  isPrimary: z.boolean().optional(),
  isSelected: z.boolean().optional(),
  isMemryManaged: z.boolean().optional(),
  syncCursor: z.string().nullable().optional(),
  syncStatus: z.enum(['idle', 'ok', 'error', 'pending']).optional(),
  lastSyncedAt: z.string().nullable().optional(),
  metadata: z.record(z.string(), z.unknown()).nullable().optional(),
  archivedAt: z.string().nullable().optional(),
  clock: VectorClockSchema.optional(),
  createdAt: z.string().optional(),
  modifiedAt: z.string().optional()
})

export const CalendarBindingSyncPayloadSchema = z.object({
  sourceType: z.enum(['event', 'task', 'reminder', 'inbox_snooze']).optional(),
  sourceId: z.string().optional(),
  provider: z.string().optional(),
  remoteCalendarId: z.string().optional(),
  remoteEventId: z.string().optional(),
  ownershipMode: z.enum(['memry_managed', 'provider_managed']).optional(),
  writebackMode: z.enum(['schedule_only', 'time_and_text', 'broad']).optional(),
  remoteVersion: z.string().nullable().optional(),
  lastLocalSnapshot: z.record(z.string(), z.unknown()).nullable().optional(),
  archivedAt: z.string().nullable().optional(),
  clock: VectorClockSchema.optional(),
  createdAt: z.string().optional(),
  modifiedAt: z.string().optional()
})

export const CalendarExternalEventSyncPayloadSchema = z.object({
  sourceId: z.string().optional(),
  remoteEventId: z.string().optional(),
  remoteEtag: z.string().nullable().optional(),
  remoteUpdatedAt: z.string().nullable().optional(),
  title: z.string().optional(),
  description: z.string().nullable().optional(),
  location: z.string().nullable().optional(),
  startAt: z.string().optional(),
  endAt: z.string().nullable().optional(),
  timezone: z.string().nullable().optional(),
  isAllDay: z.boolean().optional(),
  status: z.enum(['confirmed', 'tentative', 'cancelled']).optional(),
  recurrenceRule: z.record(z.string(), z.unknown()).nullable().optional(),
  attendees: z.array(z.record(z.string(), z.unknown())).nullable().optional(),
  reminders: z.record(z.string(), z.unknown()).nullable().optional(),
  visibility: z.enum(['default', 'public', 'private', 'confidential']).nullable().optional(),
  colorId: z.string().nullable().optional(),
  conferenceData: z.record(z.string(), z.unknown()).nullable().optional(),
  rawPayload: z.record(z.string(), z.unknown()).nullable().optional(),
  archivedAt: z.string().nullable().optional(),
  clock: VectorClockSchema.optional(),
  createdAt: z.string().optional(),
  modifiedAt: z.string().optional()
})

const AgentMessageContentSchema = z.discriminatedUnion('role', [
  z.object({ role: z.literal('user'), data: z.object({ text: z.string() }) }),
  z.object({ role: z.literal('assistant'), data: z.object({ text: z.string() }) }),
  z.object({
    role: z.literal('tool_call'),
    data: z.object({
      tool: z.string(),
      args: z.record(z.string(), z.unknown()),
      status: z.enum([
        'pending',
        'approved',
        'denied',
        'completed',
        'failed',
        'input-streaming',
        'approval-requested',
        'approval-responded',
        'input-available',
        'output-available',
        'output-error',
        'output-denied'
      ]),
      approvedArgs: z.record(z.string(), z.unknown()).optional(),
      output: z.unknown().optional(),
      error: z.object({ code: z.string(), message: z.string() }).optional()
    })
  }),
  z.object({
    role: z.literal('tool_result'),
    data: z.object({
      ok: z.boolean(),
      data: z.unknown().optional(),
      error: z.object({ code: z.string(), message: z.string() }).optional()
    })
  }),
  z.object({
    role: z.literal('system'),
    data: z.object({
      kind: z.enum(['context_attached', 'compacted', 'backend_changed']),
      payload: z.record(z.string(), z.unknown())
    })
  })
])

const AgentAttachmentSnapshotSchema = z.discriminatedUnion('mode', [
  z.object({
    mode: z.literal('inline_note'),
    title: z.string(),
    contentMarkdown: z.string(),
    truncated: z.boolean()
  }),
  z.object({
    mode: z.literal('inline_journal'),
    date: z.string(),
    contentMarkdown: z.string(),
    truncated: z.boolean()
  }),
  z.object({
    mode: z.literal('inline_task'),
    title: z.string(),
    status: z.string(),
    due: z.string().optional(),
    project: z.string().optional(),
    notes: z.string().optional()
  }),
  z.object({
    mode: z.literal('inline_project'),
    name: z.string(),
    status: z.string().optional(),
    taskCount: z.number().optional()
  }),
  z.object({
    mode: z.literal('reference_only'),
    path: z.string().optional(),
    id: z.string().optional()
  })
])

const AgentMessageAttachmentSchema = z.object({
  kind: z.enum([
    'note',
    'folder',
    'task',
    'project',
    'journal',
    'current_note',
    'inbox',
    'calendar_event'
  ]),
  refId: z.string(),
  label: z.string(),
  snapshotAt: z.number(),
  snapshot: AgentAttachmentSnapshotSchema
})

export const AgentConversationSyncPayloadSchema = z.object({
  vaultId: z.string(),
  title: z.string(),
  backend: z.string(),
  backendModel: z.string().nullable(),
  trustList: z.array(z.string()),
  pinned: z.boolean(),
  clock: VectorClockSchema.optional(),
  fieldClocks: FieldClocksSchema,
  createdAt: z.number().int().min(0),
  updatedAt: z.number().int().min(0),
  deletedAt: z.number().int().min(0).nullable().optional()
})

export const AgentMessageSyncPayloadSchema = z.object({
  conversationId: z.string(),
  role: z.enum(['user', 'assistant', 'tool_call', 'tool_result', 'system']),
  content: AgentMessageContentSchema,
  attachments: z.array(AgentMessageAttachmentSchema),
  toolCallId: z.string().nullable(),
  status: z.enum(['completed', 'cancelled', 'error']),
  clock: VectorClockSchema.optional(),
  createdAt: z.number().int().min(0),
  updatedAt: z.number().int().min(0),
  deletedAt: z.number().int().min(0).nullable().optional()
})

export type FolderConfigSyncPayload = z.infer<typeof FolderConfigSyncPayloadSchema>
export type CustomIconSyncPayload = z.infer<typeof CustomIconSyncPayloadSchema>
export type VaultLockSyncPayload = z.infer<typeof VaultLockSyncPayloadSchema>
export type StickyDraftSyncPayload = z.infer<typeof StickyDraftSyncPayloadSchema>
export type CalendarEventSyncPayload = z.infer<typeof CalendarEventSyncPayloadSchema>
export type CalendarSourceSyncPayload = z.infer<typeof CalendarSourceSyncPayloadSchema>
export type CalendarBindingSyncPayload = z.infer<typeof CalendarBindingSyncPayloadSchema>
export type CalendarExternalEventSyncPayload = z.infer<
  typeof CalendarExternalEventSyncPayloadSchema
>

export type TaskSyncPayload = z.infer<typeof TaskSyncPayloadSchema>
export type InboxSyncPayload = z.infer<typeof InboxSyncPayloadSchema>
export type FilterSyncPayload = z.infer<typeof FilterSyncPayloadSchema>
export type TaskActivitySyncPayload = z.infer<typeof TaskActivitySyncPayloadSchema>
export type TemplateSyncPayload = z.infer<typeof TemplateSyncPayloadSchema>
export type HomePageSyncPayload = z.infer<typeof HomePageSyncPayloadSchema>
export type BookmarkSyncPayload = z.infer<typeof BookmarkSyncPayloadSchema>
export type ReminderSyncPayload = z.infer<typeof ReminderSyncPayloadSchema>
export type CanvasSyncPayload = z.infer<typeof CanvasSyncPayloadSchema>
export type CanvasFolderSyncPayload = z.infer<typeof CanvasFolderSyncPayloadSchema>
export type ProjectSyncPayload = z.infer<typeof ProjectSyncPayloadSchema>
export type StatusSync = z.infer<typeof StatusSyncSchema>
export type ProjectLinkSync = z.infer<typeof ProjectLinkSyncSchema>
export type NoteSyncPayload = z.infer<typeof NoteSyncPayloadSchema>
export type JournalSyncPayload = z.infer<typeof JournalSyncPayloadSchema>
export type TagDefinitionSyncPayload = z.infer<typeof TagDefinitionSyncPayloadSchema>
export type PropertyDefinitionSyncPayload = z.infer<typeof PropertyDefinitionSyncPayloadSchema>
export type TagCategorySyncPayload = z.infer<typeof TagCategorySyncPayloadSchema>
export type AgentConversationSyncPayload = z.infer<typeof AgentConversationSyncPayloadSchema>
export type AgentMessageSyncPayload = z.infer<typeof AgentMessageSyncPayloadSchema>
