import { z } from 'zod'

// ============================================================================
// Constants
// ============================================================================

export const SYNC_ITEM_TYPES = [
  'note',
  'task',
  'project',
  'settings',
  'attachment',
  'inbox',
  'filter',
  'journal',
  'tag_definition',
  'tag_category',
  'property_definition',
  'folder_config',
  'custom_icon',
  'calendar_event',
  'calendar_source',
  'calendar_binding',
  'calendar_external_event',
  'agent_conversation',
  'agent_message',
  'canvas',
  'canvas_folder',
  'bookmark',
  'reminder',
  'template',
  'task_activity',
  'home_page',
  'vault_lock',
  'sticky_draft'
] as const

export const RECORD_SYNC_ITEM_TYPES = [
  'note',
  'task',
  'project',
  'settings',
  'inbox',
  'filter',
  'journal',
  'tag_definition',
  'tag_category',
  'property_definition',
  'folder_config',
  'custom_icon',
  'calendar_event',
  'calendar_source',
  'calendar_binding',
  'calendar_external_event',
  'agent_conversation',
  'agent_message',
  'canvas',
  'canvas_folder',
  'bookmark',
  'reminder',
  'template',
  'task_activity',
  'home_page',
  'vault_lock',
  'sticky_draft'
] as const

export const RECORD_CLOCK_REQUIRED_ITEM_TYPES = [
  'note',
  'task',
  'project',
  'inbox',
  'filter',
  'journal',
  'tag_definition',
  'tag_category',
  'property_definition',
  'folder_config',
  'custom_icon',
  'calendar_event',
  'calendar_source',
  'calendar_binding',
  'calendar_external_event',
  'agent_conversation',
  'agent_message',
  'canvas',
  'canvas_folder',
  'bookmark',
  'reminder',
  'template',
  'task_activity',
  'home_page',
  'vault_lock',
  'sticky_draft'
] as const

/**
 * Item types whose body travels the CRDT feed rather than the record envelope.
 *
 * Journals belong here: their body opens a Y.Doc keyed by the journal record's
 * id (`apps/desktop/src/main/journal/runtime-effects.ts`), pull routes `journal`
 * records into the CRDT body feed (`packages/sync-client/src/pull/engine.ts`),
 * and `journalHandler` defers concurrent body merges to the CRDT. The CRDT wire
 * carries no item type, so this list scopes nothing on the server — it only has
 * to stay true for clients reading it.
 */
export const CRDT_SYNC_ITEM_TYPES = ['note', 'journal'] as const

/**
 * The record sync item types understood by every client shipped BEFORE
 * per-request sync-type negotiation existed.
 *
 * FROZEN — never add to this list, not even when adding a new sync item type.
 *
 * A pre-negotiation binary sends no `X-Memry-Sync-Types` header, so the server
 * serves it exactly these types. Without this, a newer item type reaches a
 * binary whose `z.enum(RECORD_SYNC_ITEM_TYPES)` rejects it, which fails the
 * whole-page `RecordPullResponseSchema.safeParse` and silently drops a page of
 * notes and tasks while the device cursor advances past them.
 */
export const LEGACY_RECORD_SYNC_ITEM_TYPES = [
  'note',
  'task',
  'project',
  'settings',
  'inbox',
  'filter',
  'journal',
  'tag_definition',
  'folder_config',
  'calendar_event',
  'calendar_source',
  'calendar_binding',
  'calendar_external_event',
  'agent_conversation',
  'agent_message'
] as const

export type LegacyRecordSyncItemType = (typeof LEGACY_RECORD_SYNC_ITEM_TYPES)[number]

/**
 * Tokens a client may declare in `X-Memry-Sync-Types` that are not record
 * types: never pushed through /sync/push and never a manifest or bootstrap row.
 * - `note_body` (#2295): GET /sync/changes also serves CRDT body rows.
 * - `purged_tombstones` (#2302): the client applies purged-tombstone markers,
 *   so GET /sync/changes lists their ids in `deleted` (never on a request from
 *   cursor 0) and POST /sync/pull serves them in `purgedTombstones`. A client
 *   that does not declare it never sees a marker, exactly as before markers
 *   existed, when the row was hard-deleted.
 *
 * Not in RECORD_SYNC_ITEM_TYPES on purpose: clients declare that whole list as
 * their header, so a member here would make them receive rows they cannot
 * apply. Never in LEGACY_RECORD_SYNC_ITEM_TYPES.
 */
export const FEED_ONLY_SYNC_TYPES = ['note_body', 'purged_tombstones'] as const

/** Everything the server recognises in `X-Memry-Sync-Types`. */
export const NEGOTIABLE_SYNC_TYPES = [...RECORD_SYNC_ITEM_TYPES, ...FEED_ONLY_SYNC_TYPES] as const

export const SYNC_OPERATIONS = ['create', 'update', 'delete'] as const

export const ENCRYPTABLE_ITEM_TYPES = [
  'note',
  'task',
  'project',
  'settings',
  'inbox',
  'filter',
  'journal',
  'tag_definition',
  'tag_category',
  'property_definition',
  'folder_config',
  'custom_icon',
  'calendar_event',
  'calendar_source',
  'calendar_binding',
  'calendar_external_event',
  'agent_conversation',
  'agent_message',
  'canvas',
  'canvas_folder',
  'bookmark',
  'reminder',
  'template',
  'task_activity',
  'home_page',
  'vault_lock',
  'sticky_draft'
] as const
export type EncryptableItemType = (typeof ENCRYPTABLE_ITEM_TYPES)[number]

/**
 * Types whose id legitimately comes back after a delete (#2302, protocol 05
 * §5.12.3), for one of two reasons:
 * 1. The id is derived from user-visible data, so re-creating the thing
 *    re-creates the id:
 *    - `journal`: `j<YYYY-MM-DD>` (apps/desktop/src/main/lib/id.ts generateJournalId)
 *    - `tag_definition`, `property_definition`: the name (primary key)
 *    - `folder_config`: the folder path (primary key)
 *    - `canvas_folder`: `cvf_<path>` (canvasFolderSyncId)
 *    - `bookmark`: `bmk_<type>_<id>` (bookmarkSyncId)
 *    - `calendar_source`: the provider calendar (`google-calendar:<remoteId>`,
 *      caldav, EventKit, ICS ids)
 *    - `calendar_external_event`: `calendar_external_event:<source>:<remoteEventId>`
 *    - `calendar_binding`: `calendar_binding:<provider>:<sourceType>:<sourceId>`
 *      (desktop calendar write-engine)
 * 2. The id is carried in a file the user can restore: a `note`'s id lives in
 *    its markdown frontmatter, so restoring a deleted note file from a backup
 *    or the OS trash re-creates the same id (desktop vault watcher ->
 *    syncNoteCreate).
 * The server accepts a `create` over a purged-tombstone marker only for these,
 * and the desktop refuses to apply a purged tombstone over a pending or newer
 * local write of one of these. Every other clock-required type mints random
 * ids that live only in the database. `settings` has no required clock.
 */
export const RECREATABLE_AFTER_PURGE_ITEM_TYPES = [
  'journal',
  'tag_definition',
  'property_definition',
  'folder_config',
  'canvas_folder',
  'bookmark',
  'calendar_source',
  'calendar_external_event',
  'calendar_binding',
  'note'
] as const satisfies readonly (typeof RECORD_CLOCK_REQUIRED_ITEM_TYPES)[number][]

// ============================================================================
// Types
// ============================================================================

export type SyncItemType = (typeof SYNC_ITEM_TYPES)[number]
export type RecordSyncItemType = (typeof RECORD_SYNC_ITEM_TYPES)[number]
export type RecordClockRequiredItemType = (typeof RECORD_CLOCK_REQUIRED_ITEM_TYPES)[number]
export type CrdtSyncItemType = (typeof CRDT_SYNC_ITEM_TYPES)[number]
export type FeedOnlySyncType = (typeof FEED_ONLY_SYNC_TYPES)[number]
export type NegotiableSyncType = (typeof NEGOTIABLE_SYNC_TYPES)[number]
export type SyncOperation = (typeof SYNC_OPERATIONS)[number]

/**
 * Logical clock ticks keyed by device id.
 * `_offline` is a reserved pseudo-device key used for offline-local edits
 * before ticks are rebound to a concrete device id.
 */
export type VectorClock = Record<string, number>
export type FieldClocks = Record<string, VectorClock>
export const OFFLINE_CLOCK_DEVICE_ID = '_offline' as const

export interface SyncItem {
  id: string
  userId: string
  itemType: SyncItemType
  itemId: string
  blobKey: string
  sizeBytes: number
  contentHash: string
  version: number
  cryptoVersion: number
  serverCursor: number
  signerDeviceId: string
  signature: string
  stateVector?: string
  clock?: VectorClock
  createdAt: number
  updatedAt: number
  deletedAt?: number
}

export interface EncryptedItemPayload {
  encryptedKey: string
  keyNonce: string
  encryptedData: string
  dataNonce: string
}

export interface SyncQueueItem {
  id: string
  type: SyncItemType
  itemId: string
  operation: SyncOperation
  payload: string
  priority: number
  attempts: number
  lastAttempt?: number
  errorMessage?: string
  createdAt: number
}

export interface PushItem {
  id: string
  type: SyncItemType
  operation: SyncOperation
  encryptedKey: string
  keyNonce: string
  encryptedData: string
  dataNonce: string
  signature: string
  signerDeviceId: string
  clock?: VectorClock
  stateVector?: string
  deletedAt?: number
  /** Protocol 04 §4.8.4 (#2408): present only on an attestable delete (`deleteClaimOf`). */
  deleteAttestation?: string
}

export interface PushRequest {
  items: PushItem[]
}

export interface PushResponse {
  accepted: string[]
  rejected: Array<{ id: string; reason: string }>
  serverTime: number
  maxCursor: number
}

export interface SyncItemRef {
  id: string
  type: SyncItemType
  version: number
  modifiedAt: number
  size: number
  stateVector?: string
}

export interface SyncManifest {
  items: SyncItemRef[]
  serverTime: number
}

export interface ChangesResponse {
  items: SyncItemRef[]
  deleted: string[]
  hasMore: boolean
  nextCursor: number
}

/** Platforms the server can hold a write policy for (sync protocol §1). */
export const CLIENT_PLATFORMS = ['ios', 'android', 'desktop'] as const
export type ClientPlatform = (typeof CLIENT_PLATFORMS)[number]

/**
 * The calling platform's current write policy, echoed on sync status so a
 * client learns about a flipped kill switch or a raised version floor WITHOUT
 * having to attempt a write and be rejected.
 *
 * Optional and only present when the request identified itself with
 * `x-memry-client`; a legacy desktop client sees the exact response it always
 * has.
 */
export interface ClientPolicy {
  platform: ClientPlatform
  writesEnabled: boolean
  minWriteVersion?: string
}

export interface SyncStatus {
  connected: boolean
  lastSyncAt?: number
  pendingItems: number
  serverTime: number
  clientPolicy?: ClientPolicy
}

export interface ConflictResponse {
  conflicts: Array<{
    id: string
    localClock: VectorClock
    serverClock: VectorClock
    serverVersion: EncryptedItemPayload
  }>
}

export interface DeviceSyncState {
  deviceId: string
  lastCursorSeen: number
  updatedAt: number
}

// ============================================================================
// Zod Schemas
// ============================================================================

export const VectorClockSchema = z.record(z.string(), z.number().int().nonnegative())
export const FieldClocksSchema = z.record(z.string(), VectorClockSchema)

export const EncryptedItemPayloadSchema = z.object({
  encryptedKey: z.string().min(1),
  keyNonce: z.string().min(1),
  encryptedData: z.string().min(1),
  dataNonce: z.string().min(1)
})

export const SyncItemSchema = z.object({
  id: z.uuid(),
  userId: z.string().min(1),
  itemType: z.enum(SYNC_ITEM_TYPES),
  itemId: z.string().min(1),
  blobKey: z.string().min(1),
  sizeBytes: z.number().int().min(0),
  contentHash: z.string().min(1),
  version: z.number().int().min(1).default(1),
  cryptoVersion: z.number().int().min(1).default(1),
  serverCursor: z.number().int().min(0),
  signerDeviceId: z.string().min(1),
  signature: z.string().min(1),
  stateVector: z.string().optional(),
  clock: VectorClockSchema.optional(),
  createdAt: z.number().int().min(0),
  updatedAt: z.number().int().min(0),
  deletedAt: z.number().int().min(0).optional()
})

export const SyncQueueItemSchema = z.object({
  id: z.uuid(),
  type: z.enum(SYNC_ITEM_TYPES),
  itemId: z.string().min(1),
  operation: z.enum(SYNC_OPERATIONS),
  payload: z.string().min(1),
  priority: z.number().int().min(0).default(0),
  attempts: z.number().int().min(0).default(0),
  lastAttempt: z.number().int().min(0).optional(),
  errorMessage: z.string().optional(),
  createdAt: z.number().int().min(0)
})

const PushItemBaseSchema = z.object({
  id: z.string().min(1),
  type: z.enum(SYNC_ITEM_TYPES),
  operation: z.enum(SYNC_OPERATIONS),
  encryptedKey: z.string().min(1),
  keyNonce: z.string().min(1),
  encryptedData: z.string().min(1),
  dataNonce: z.string().min(1),
  signature: z.string().min(1),
  signerDeviceId: z.string().min(1),
  clock: VectorClockSchema.optional(),
  stateVector: z.string().optional(),
  deletedAt: z.number().int().min(0).optional(),
  deleteAttestation: z.string().min(1).optional()
})

const recordClockRequiredItemTypeSet = new Set<RecordSyncItemType>(RECORD_CLOCK_REQUIRED_ITEM_TYPES)

export const PushItemSchema = PushItemBaseSchema

export const PushRequestSchema = z.object({
  items: z.array(PushItemSchema).min(1).max(100)
})

export const RecordPushItemSchema = PushItemBaseSchema.omit({ type: true, stateVector: true })
  .extend({
    type: z.enum(RECORD_SYNC_ITEM_TYPES)
  })
  .superRefine((item, ctx) => {
    if (recordClockRequiredItemTypeSet.has(item.type) && item.clock === undefined) {
      ctx.addIssue({
        code: 'custom',
        path: ['clock'],
        message: `Record sync item type "${item.type}" requires clock metadata`
      })
    }
  })

export const RecordPushRequestSchema = z.object({
  items: z.array(RecordPushItemSchema).min(1).max(100)
})

/**
 * The same `/sync/push` body with its items left UNVALIDATED on purpose.
 *
 * `RecordPushRequestSchema` validates all 100 items as one value, so one
 * malformed item fails the whole body and the route can only answer 400 — a
 * verdict that names no item. The client cannot learn which queue row to drop
 * from that, marks nothing, and re-sends the identical batch every cycle: one
 * clock-less note stopped a paid vault from syncing at all, 29 failed pushes in
 * two hours (#2320).
 *
 * The route parses this envelope first and then runs `RecordPushItemSchema` per
 * item, which costs a bad item one entry in `rejected[]` instead of the batch.
 * The envelope itself still bounds the array, so a malformed request shape is
 * rejected as a request, exactly as before.
 */
export const RecordPushEnvelopeSchema = z.object({
  items: z.array(z.unknown()).min(1).max(100)
})

/**
 * The two fields needed to name an item that failed `RecordPushItemSchema` in
 * `rejected[]`. An item that cannot even produce these is unaddressable in the
 * response; the client marks such an id failed on its own when the response
 * mentions it in neither `accepted` nor `rejected`.
 */
export const RecordPushItemIdentitySchema = z.object({
  id: z.string().min(1),
  type: z.enum(RECORD_SYNC_ITEM_TYPES)
})

export const PushResponseSchema = z.object({
  accepted: z.array(z.string().min(1)),
  rejected: z.array(
    z.object({
      id: z.string().min(1),
      reason: z.string()
    })
  ),
  serverTime: z.number().int().min(0),
  maxCursor: z.number().int().min(0)
})

export const PullRequestSchema = z.object({
  itemIds: z.array(z.string().min(1)).min(1).max(100)
})

export const SyncItemRefSchema = z.object({
  id: z.string().min(1),
  type: z.enum(SYNC_ITEM_TYPES),
  version: z.number().int().min(1),
  modifiedAt: z.number().int().min(0),
  size: z.number().int().min(0),
  stateVector: z.string().optional()
})

export const RecordSyncItemRefSchema = SyncItemRefSchema.omit({
  type: true,
  stateVector: true
}).extend({
  type: z.enum(RECORD_SYNC_ITEM_TYPES)
})

export const SyncManifestSchema = z.object({
  items: z.array(SyncItemRefSchema),
  serverTime: z.number().int().min(0)
})

/**
 * A `GET /sync/manifest` item. `serverCursor` is the row's `server_cursor`,
 * which a record pack reader reconciles on (protocol 08 §8.10). Absent from
 * every server before step 04 of #5221.
 */
export const RecordSyncManifestItemSchema = RecordSyncItemRefSchema.extend({
  serverCursor: z.number().int().min(0).optional()
})

export const RecordSyncManifestSchema = z.object({
  items: z.array(RecordSyncManifestItemSchema),
  serverTime: z.number().int().min(0),
  /**
   * Present only on a paginated response (`GET /sync/manifest?limit=N`) that
   * has more rows: pass it back as `cursor` to fetch the next page. Absent on
   * the final page and on every param-less (legacy, everything-at-once) call.
   */
  nextCursor: z.number().int().min(0).optional()
})

export const ChangesResponseSchema = z.object({
  items: z.array(SyncItemRefSchema),
  deleted: z.array(z.string().min(1)),
  hasMore: z.boolean(),
  nextCursor: z.number().int().min(0)
})

/**
 * A `/sync/changes` ref. The two optional fields are the end-to-end sync trace
 * (#2280), absent on a server that predates it and on a row written before the
 * commit time was recorded:
 * - `serverCursor` is the row's cursor, the join key across push accept, the
 *   broadcast and the receiving device's apply. It is NOT a pull cursor: only
 *   the page's `nextCursor`, after apply, advances one (protocol 05 §5.11).
 * - `committedAtMs` is the server's epoch-ms time of the push batch that last
 *   wrote the row.
 */
export const RecordChangesItemRefSchema = RecordSyncItemRefSchema.extend({
  serverCursor: z.number().int().min(0).optional(),
  committedAtMs: z.number().int().min(0).optional()
})

const NoteBodyChangeBaseSchema = z.object({
  /** The CRDT document id: a note id or a journal id (protocol 07 §7.1). */
  noteId: z.string().min(1),
  /** The row's server_cursor. Orders the entry among the page's records; never a pull cursor. */
  cursor: z.number().int().min(1),
  signerDeviceId: z.string().min(1),
  /** Epoch seconds, as the CRDT tables store it. */
  createdAt: z.number().int().min(0),
  /** Stored bytes of the update or snapshot. */
  size: z.number().int().min(0)
})

/**
 * A crdt_updates row. `data` is the same base64 packed envelope GET
 * /sync/crdt/updates returns. Absent when the update is too large to inline:
 * fetch it with GET /sync/crdt/updates?note_id=<noteId>&since=<sequenceNum - 1>&limit=1.
 */
export const NoteBodyUpdateChangeSchema = NoteBodyChangeBaseSchema.extend({
  op: z.literal('update'),
  sequenceNum: z.number().int().min(1),
  data: z.string().min(1).optional()
})

/**
 * A crdt_snapshots row, always a ref: fetch GET /sync/crdt/snapshot/<noteId>,
 * or skip it when `revision` equals the one held.
 */
export const NoteBodySnapshotChangeSchema = NoteBodyChangeBaseSchema.extend({
  op: z.literal('snapshot'),
  sequenceNum: z.number().int().min(0),
  revision: z.string().min(1)
})

/**
 * One note-body row in a /sync/changes page (#2295). The op set is frozen: a
 * new op ships under a new negotiated type, because a reader that meets an op
 * it does not know fails the entry.
 */
export const NoteBodyChangeSchema = z.discriminatedUnion('op', [
  NoteBodyUpdateChangeSchema,
  NoteBodySnapshotChangeSchema
])

/**
 * Optional `coversThrough` on a CRDT snapshot push, single and batch entry
 * (#2299, protocol 07 §7.7): every note_body feed row of this note with
 * `server_cursor <= coversThrough` is merged into the pushed state. With it the
 * server prunes by cursor and refuses to replace a snapshot the pusher has not
 * seen; without it, or on a server that predates it, the prune is the
 * sequence-number rule.
 */
export const CrdtSnapshotCoversThroughSchema = z.number().int().min(0)

/**
 * Optional `baseRevision` beside `coversThrough` (#2299): the revision of the
 * stored snapshot the pusher last merged or pushed. When it still names the
 * stored snapshot, the push may replace it whatever that snapshot's cursor.
 */
export const CrdtSnapshotBaseRevisionSchema = z.string().min(1).max(256)

/** One snapshot push: the single route's body, and one batch entry. */
export interface CrdtSnapshotPushEntry {
  noteId: string
  /** Base64 of the packed envelope (protocol 04 §4.11). */
  snapshot: string
  coversThrough?: number
  baseRevision?: string
}

/**
 * The per-note refusal of a snapshot push that would replace a stored snapshot
 * holding state the push does not cover (#2299): HTTP 409 on the single route
 * with `error.blockingCursor`, `reason` plus `blockingCursor` in a batch.
 */
export const CRDT_SNAPSHOT_NOT_COVERED = 'CRDT_SNAPSHOT_NOT_COVERED' as const

export const RecordChangesResponseSchema = z.object({
  items: z.array(RecordChangesItemRefSchema),
  deleted: z.array(z.string().min(1)),
  hasMore: z.boolean(),
  nextCursor: z.number().int().min(0),
  /** Server epoch ms when the page was answered; clock-offset reference (#2280). */
  serverTimeMs: z.number().int().min(0).optional(),
  /**
   * Present only on `GET /sync/changes?inline=1` (#2292, protocol 05 §5.11.2):
   * `/sync/pull` items for some of this page's `items` and `deleted` ids,
   * byte-identical to what `/sync/pull` returns for them. The reader pulls only
   * the ids no element names. `unknown` on purpose: each element is validated
   * with RecordPullItemResponseSchema on its own (§5.14), so one bad element
   * never fails the page.
   */
  inline: z.array(z.unknown()).optional(),
  /**
   * Present, possibly empty, iff the request declared `note_body` (#2295).
   * Absent means the server does not serve bodies in the feed. Cursor-ordered;
   * every entry, like every item, lies in (cursor, nextCursor]. `unknown` on
   * purpose, like `inline`: each entry is validated with NoteBodyChangeSchema
   * on its own (§5.14), so one bad entry never fails the page.
   */
  noteBodies: z.array(z.unknown()).optional()
})

export const ClientPlatformSchema = z.enum(CLIENT_PLATFORMS)

export const ClientPolicySchema = z.object({
  platform: ClientPlatformSchema,
  writesEnabled: z.boolean(),
  minWriteVersion: z.string().min(1).optional()
})

export const SyncStatusSchema = z.object({
  connected: z.boolean(),
  lastSyncAt: z.number().int().min(0).optional(),
  pendingItems: z.number().int().min(0),
  serverTime: z.number().int().min(0),
  clientPolicy: ClientPolicySchema.optional()
})

export const ConflictResponseSchema = z.object({
  conflicts: z.array(
    z.object({
      id: z.string().min(1),
      localClock: VectorClockSchema,
      serverClock: VectorClockSchema,
      serverVersion: EncryptedItemPayloadSchema
    })
  )
})

export const DeviceSyncStateSchema = z.object({
  deviceId: z.string().min(1),
  lastCursorSeen: z.number().int().min(0),
  updatedAt: z.number().int().min(0)
})

// ============================================================================
// Pack Compaction — derived cache bootstrap (#1839)
// ============================================================================

/**
 * What a pack file compacts. `record` packs hold sync-item payload blobs and
 * their min/max are server_cursor values; `crdt_snapshot` packs hold note-body
 * snapshots and their min/max are created_at epoch-second bounds.
 * `crdt_update` has no writer yet; its entries and min/max use server_cursor
 * (protocol 08 §8.4.3).
 */
export const PACK_KINDS = ['record', 'crdt_snapshot', 'crdt_update'] as const

export const PackKindSchema = z.enum(PACK_KINDS)

/**
 * One pack in `GET /sync/packs`. A pack is an immutable, versioned byte-concat
 * of encrypted blobs + a trailing index block (see the server's pack-format
 * module for the exact layout); the server never decrypts any of it.
 *
 * `url` is a presigned GET valid for minutes (expiresAt, epoch seconds) and is
 * present only when the deployment opted into presigned transfers (#1836);
 * absent means "use the item-granular endpoints".
 *
 * Coverage (protocol 08 §8.10): `coverFrom`/`coverThrough` are the pack's
 * coverage range on the server_cursor axis, for every kind. `minCursor` and
 * `maxCursor` keep their per-kind meaning for released readers. A pack without
 * a coverage range is a cache only: it never moves where a reader's tail
 * starts. Membership is verified against the pack's own index block, never
 * assumed, and individual blobs remain the source of truth throughout.
 */
export const PackSummarySchema = z.object({
  id: z.string().min(1),
  itemKind: PackKindSchema,
  packKey: z.string().min(1),
  minCursor: z.number().int().min(0),
  maxCursor: z.number().int().min(0),
  itemCount: z.number().int().min(0),
  /**
   * Payload-region bytes only — header, index block and footer are excluded.
   * NOT a file length: do not Range-request against it; read the pack's
   * footer/index for real offsets.
   */
  byteSize: z.number().int().min(1),
  createdAt: z.number().int().min(0),
  url: z.url().optional(),
  /** Epoch seconds at which `url` stops working; mirrors the presign TTL. */
  expiresAt: z.number().int().min(0).optional(),
  /** Exclusive lower bound of the coverage range, a server_cursor. */
  coverFrom: z.number().int().min(0).optional(),
  /** Inclusive upper bound of the coverage range, a server_cursor. */
  coverThrough: z.number().int().min(0).optional()
})

/**
 * What the listed packs of one kind cover (protocol 08 §8.10), read in the
 * same D1 batch as the first page. Every row of the kind a reader needs whose
 * server_cursor is inside a listed pack's range is held by that pack, and none
 * has a server_cursor in `(packedThrough, coveredThrough]`.
 */
export const PackCoverageSchema = z.object({
  itemKind: PackKindSchema,
  /**
   * `coverThrough` of the newest pack the writer committed for this kind, 0
   * when none. A rollup or purge that takes packs out of the listing never
   * lowers it, so a reader whose packs do not chain up to it sees the gap.
   */
  packedThrough: z.number().int().min(0),
  coveredThrough: z.number().int().min(0)
})

/**
 * The `coverage` statement of the first listing page and of the bootstrap open
 * response. An entry of a kind this build does not know, or a malformed one,
 * leaves that kind uncovered (its tail starts at 0) instead of failing the
 * response (§8.9).
 */
export const PackCoverageListSchema = z.array(z.unknown()).transform((entries) =>
  entries.flatMap((entry) => {
    const parsed = PackCoverageSchema.safeParse(entry)
    return parsed.success ? [parsed.data] : []
  })
)

/**
 * A replaced or purged pack's object outlives its listing row by at least this
 * long, twice the presigned URL lifetime (`DEFAULT_PRESIGN_TTL_SECONDS`, 300),
 * so a URL handed out before the row went away still reads (protocol 08 §8.12).
 */
export const PACK_REPLACED_GRACE_SECONDS = 600

/** A deleted document's ciphertext leaves every pack object within this (§8.13). */
export const PACK_PURGE_DEADLINE_SECONDS = 900

/**
 * Listed packs per vault stay at or below this, so a released reader's
 * 20-page walk of 50 never ends truncated (protocol 08 §8.14).
 */
export const PACK_LIST_MAX_PACKS_PER_VAULT = 999

export const PackListResponseSchema = z.object({
  packs: z.array(PackSummarySchema),
  serverTime: z.number().int().min(0),
  /**
   * Present on the first page only, from a server that keeps the §8.10
   * invariant. A kind it omits, or no `coverage` at all, means nothing of that
   * kind is covered: the reader's tail for it starts at 0.
   */
  coverage: PackCoverageListSchema.optional(),
  /**
   * Opaque keyset token (max_cursor + row id of the last returned pack).
   * Pass back as `cursor` on GET /sync/packs to fetch the next (older) page;
   * absent on the final page. Packs arrive newest-first (max_cursor DESC).
   */
  nextCursor: z.string().min(1).optional()
})

export type PackKind = z.infer<typeof PackKindSchema>
export type PackSummary = z.infer<typeof PackSummarySchema>
export type PackCoverage = z.infer<typeof PackCoverageSchema>
export type PackListResponse = z.infer<typeof PackListResponseSchema>

// ============================================================================
// Pull Response (validated client-side)
// ============================================================================

export const PullItemResponseSchema = z.object({
  id: z.string().min(1),
  type: z.enum(SYNC_ITEM_TYPES),
  operation: z.enum(SYNC_OPERATIONS),
  cryptoVersion: z.number().int().min(1).optional(),
  signature: z.string().min(1),
  signerDeviceId: z.string().min(1),
  deletedAt: z.number().int().min(0).optional(),
  clock: VectorClockSchema.optional(),
  stateVector: z.string().optional(),
  blob: EncryptedItemPayloadSchema
})

export const RecordPullItemResponseSchema = PullItemResponseSchema.omit({
  type: true,
  stateVector: true
}).extend({
  type: z.enum(RECORD_SYNC_ITEM_TYPES)
})

/**
 * `metaBytes` of a `record` pack entry (protocol 08 §8.4.2): the `/sync/pull`
 * item minus what the entry already holds. `id` and `type` are the entry's
 * `type:id` identity and `blob` is its payload, so meta plus payload rebuild
 * the pull item exactly. Derived, so a field added to the pull item reaches
 * packs too. Unknown keys are stripped: a newer writer may add keys.
 */
export const RecordPackEntryMetaSchema = RecordPullItemResponseSchema.omit({
  id: true,
  type: true,
  blob: true
})

/**
 * `metaBytes` of a `crdt_update` pack entry (protocol 08 §8.4.3): the update
 * entry of `GET /sync/crdt/updates` (protocol 07 §7.11) minus `data`, which is
 * the entry's payload.
 */
export const CrdtUpdatePackEntryMetaSchema = z.object({
  sequenceNum: z.number().int().min(1),
  signerDeviceId: z.string().min(1),
  createdAt: z.number().int().min(0)
})

export type RecordPackEntryMeta = z.infer<typeof RecordPackEntryMetaSchema>
export type CrdtUpdatePackEntryMeta = z.infer<typeof CrdtUpdatePackEntryMetaSchema>

/** Most documents one `GET /sync/crdt/manifest` page answers (protocol 07 §7.4.1). */
export const CRDT_MANIFEST_PAGE_LIMIT = 1000

/** Most documents one `POST /sync/crdt/snapshots/batch` request may ask for. */
export const CRDT_SNAPSHOT_BATCH_PULL_MAX_NOTES = 50

const CrdtNoteIdSchema = z
  .string()
  .regex(/^[a-zA-Z0-9_-]+$/)
  .max(128)

/**
 * Request body for `POST /sync/crdt/snapshots/batch`: bounded 1..=50 noteIds,
 * deduplicated while preserving order.
 */
export const CrdtSnapshotBatchPullRequestSchema = z.object({
  noteIds: z
    .array(CrdtNoteIdSchema)
    .min(1)
    .max(CRDT_SNAPSHOT_BATCH_PULL_MAX_NOTES)
    .transform((ids) => [...new Set(ids)])
})

/** One snapshot in `POST /sync/crdt/snapshots/batch`, matching `GET /sync/crdt/snapshot/:noteId`. */
export const CrdtSnapshotEntrySchema = z.object({
  snapshot: z.string(),
  sequenceNum: z.number().int().min(0),
  signerDeviceId: z.string().min(1),
  revision: z.string().min(1)
})

/**
 * Response body for `POST /sync/crdt/snapshots/batch`.
 * - `snapshots[noteId] = null` means the note has no snapshot on the server.
 * - A requested `noteId` omitted from `snapshots` (with `truncated: true`) was
 *   deferred by the server's response byte budget and must be re-requested.
 */
export const CrdtSnapshotBatchPullResponseSchema = z.object({
  snapshots: z.record(z.string(), CrdtSnapshotEntrySchema.nullable()),
  truncated: z.boolean().optional()
})

export type CrdtSnapshotBatchPullRequest = z.infer<typeof CrdtSnapshotBatchPullRequestSchema>
export type CrdtSnapshotEntry = z.infer<typeof CrdtSnapshotEntrySchema>
export type CrdtSnapshotBatchPullResponse = z.infer<typeof CrdtSnapshotBatchPullResponseSchema>

/**
 * One document of `GET /sync/crdt/manifest` (protocol 07 §7.4.1, #5232). `floor`
 * is 0 when the document was never purged, `snapshot` null when it has none,
 * and `maxSequenceNum` its highest stored update, 0 when it stores none. The
 * three are one D1 read.
 */
export const CrdtManifestDocumentSchema = z.object({
  noteId: z.string().min(1),
  floor: z.number().int().min(0),
  snapshot: z
    .object({
      revision: z.string().min(1),
      sequenceNum: z.number().int().min(0)
    })
    .nullable(),
  maxSequenceNum: z.number().int().min(0)
})

/**
 * A page of `GET /sync/crdt/manifest`, documents in ascending `noteId`.
 * `nextCursor` is the `cursor` of the next page, null on the last one.
 */
export const CrdtManifestResponseSchema = z.object({
  documents: z.array(CrdtManifestDocumentSchema),
  nextCursor: z.string().min(1).nullable()
})

export type CrdtManifestDocument = z.infer<typeof CrdtManifestDocumentSchema>
export type CrdtManifestResponse = z.infer<typeof CrdtManifestResponseSchema>

export const PullResponseSchema = z.object({
  items: z.array(PullItemResponseSchema)
})

export type PullItemResponse = z.infer<typeof PullItemResponseSchema>

/**
 * A tombstone whose signed payload the server shed after `version_history_days`
 * (#2302, protocol 05 §5.12.3). The row is kept as a marker so delete-wins keeps
 * refusing stale pushes; this entry carries the delete fact only. `clock` is
 * absent for a legacy tombstone stored without one. `signerDeviceId` and
 * `deleteAttestation` (#2408, protocol 04 §4.8.4) are present together, only
 * when the deleting device attested the delete; a client applies nothing else.
 */
export const RecordPullPurgedTombstoneSchema = z.object({
  id: z.string().min(1),
  type: z.enum(RECORD_SYNC_ITEM_TYPES),
  deletedAt: z.number().int().min(0),
  clock: VectorClockSchema.optional(),
  serverCursor: z.number().int().min(0),
  signerDeviceId: z.string().min(1).optional(),
  deleteAttestation: z.string().min(1).optional()
})

/** A live row whose payload bytes are lost (#2302, protocol 05 §5.12.4). Nothing to apply. */
export const RecordPullBlobMissingSchema = z.object({
  id: z.string().min(1),
  type: z.enum(RECORD_SYNC_ITEM_TYPES),
  serverCursor: z.number().int().min(0)
})

export const RecordPullResponseSchema = z.object({
  items: z.array(RecordPullItemResponseSchema),
  /**
   * Present only when non-empty, and absent on a server that predates #2302.
   * `unknown` on purpose, like `inline`: each entry is validated on its own
   * (§5.14), so one bad entry never fails the page. Never inside `items`: a
   * client that predates these entries would record them as invalid items.
   */
  purgedTombstones: z.array(z.unknown()).optional(),
  blobMissing: z.array(z.unknown()).optional()
})

export type RecordPullItemResponse = z.infer<typeof RecordPullItemResponseSchema>
export type RecordPullPurgedTombstone = z.infer<typeof RecordPullPurgedTombstoneSchema>
export type RecordPullBlobMissing = z.infer<typeof RecordPullBlobMissingSchema>
export type RecordPullResponse = z.infer<typeof RecordPullResponseSchema>

// ============================================================================
// Device Keys (key distribution for multi-device signature verification)
// ============================================================================

export const DeviceKeySchema = z.object({
  id: z.string(),
  name: z.string(),
  platform: z.string(),
  signingPublicKey: z.string(),
  revokedAt: z.number().nullable()
})

export const DeviceKeysResponseSchema = z.object({
  devices: z.array(DeviceKeySchema)
})

export type DeviceKeysResponse = z.infer<typeof DeviceKeysResponseSchema>

// ============================================================================
// Cursor & Signature Metadata (T041g)
// ============================================================================

export interface CursorPosition {
  cursor: number
  deviceId: string
  updatedAt: number
}

export interface SignatureMetadata {
  signerDeviceId: string
  signerPublicKey: string
  signedAt: number
  algorithm: 'ed25519'
}

export const CursorPositionSchema = z.object({
  cursor: z.number().int().min(0),
  deviceId: z.string().min(1),
  updatedAt: z.number().int().min(0)
})

export const SignatureMetadataSchema = z.object({
  signerDeviceId: z.string().min(1),
  signerPublicKey: z.string().min(1),
  signedAt: z.number().int().min(0),
  algorithm: z.literal('ed25519')
})

// ============================================================================
// Type Inference
// ============================================================================

export type SyncItemInput = z.infer<typeof SyncItemSchema>
export type EncryptedItemPayloadInput = z.infer<typeof EncryptedItemPayloadSchema>
export type SyncQueueItemInput = z.infer<typeof SyncQueueItemSchema>
export type PushItemInput = z.infer<typeof PushItemSchema>
export type PushRequestInput = z.infer<typeof PushRequestSchema>
export type RecordPushItemInput = z.infer<typeof RecordPushItemSchema>
export type RecordPushRequestInput = z.infer<typeof RecordPushRequestSchema>
export type RecordPushEnvelopeInput = z.infer<typeof RecordPushEnvelopeSchema>
export type RecordPushItemIdentity = z.infer<typeof RecordPushItemIdentitySchema>
export type PushResponseInput = z.infer<typeof PushResponseSchema>
export type SyncItemRefInput = z.infer<typeof SyncItemRefSchema>
export type RecordSyncItemRefInput = z.infer<typeof RecordSyncItemRefSchema>
export type SyncManifestInput = z.infer<typeof SyncManifestSchema>
export type RecordSyncManifest = z.infer<typeof RecordSyncManifestSchema>
export type ChangesResponseInput = z.infer<typeof ChangesResponseSchema>
export type RecordChangesResponse = z.infer<typeof RecordChangesResponseSchema>
export type NoteBodyChange = z.infer<typeof NoteBodyChangeSchema>
export type SyncStatusInput = z.infer<typeof SyncStatusSchema>
export type ConflictResponseInput = z.infer<typeof ConflictResponseSchema>
export type DeviceSyncStateInput = z.infer<typeof DeviceSyncStateSchema>
export type PullRequestInput = z.infer<typeof PullRequestSchema>
export type CursorPositionInput = z.infer<typeof CursorPositionSchema>
export type SignatureMetadataInput = z.infer<typeof SignatureMetadataSchema>
