import { and, eq, gte, isNotNull, isNull, sql } from 'drizzle-orm'
import type { DrizzleDb } from '@memry/sync-client/drizzle-db'
import { noteMetadata } from '@memry/db-schema/data-schema'
import { tasks } from '@memry/db-schema/schema/tasks'
import { taskActivity } from '@memry/db-schema/schema/task-activity'
import { projects } from '@memry/db-schema/schema/projects'
import { inboxItems } from '@memry/db-schema/schema/inbox'
import { savedFilters, settings } from '@memry/db-schema/schema/settings'
import { tagDefinitions } from '@memry/db-schema/schema/tag-definitions'
import { propertyDefinitions, noteCache } from '@memry/db-schema/schema/notes-cache'
import { canvases } from '@memry/db-schema/schema/canvas'
import { canvasFolders } from '@memry/db-schema/schema/canvas-folder'
import { bookmarks } from '@memry/db-schema/schema/bookmarks'
import { templates } from '@memry/db-schema/schema/templates'
import { homePages } from '@memry/db-schema/schema/home-pages'
import { customIcons } from '@memry/db-schema/schema/custom-icons'
import { vaultLocks } from '@memry/db-schema/schema/vault-locks'
import { stickyDrafts } from '@memry/db-schema/schema/sticky-drafts'
import { reminders } from '@memry/db-schema/schema/reminders'
import { calendarEvents } from '@memry/db-schema/schema/calendar-events'
import { calendarSources } from '@memry/db-schema/schema/calendar-sources'
import { calendarBindings } from '@memry/db-schema/schema/calendar-bindings'
import { calendarExternalEvents } from '@memry/db-schema/schema/calendar-external-events'
import { folderConfigs } from '@memry/db-schema/schema/folder-configs'
import { tagCategories } from '@memry/db-schema/schema/tag-categories'
import { agentConversations } from '@memry/db-schema/schema/agent-conversations'
import { agentMessages } from '@memry/db-schema/schema/agent-messages'
import { syncState } from '@memry/db-schema/schema/sync-state'
import type {
  RecordSyncItemType,
  RecordSyncManifest,
  SyncItemType
} from '@memry/contracts/sync-api'
import { withRetry } from '@memry/sync-client/retry'
import { toOutboundReminderPayload } from '@memry/sync-client/reminder-outbound'
import { taskActivityRetentionCutoff } from '@memry/sync-client/task-activity-retention'
import { listDeclinedRefs, retainDeclinedRefs } from '@memry/sync-client/declined-refs'
import { getFromServer } from './http-client'
import { itemRefKey, SYNC_STATE_KEYS } from './engine/sync-context'
import type { ItemRef } from './engine/corrupt-item-tracker'
import { readUnresolved, writeUnresolved } from './engine/pack-unresolved'
import { editedHere } from './engine/pack-row-modified'
import { clearPendingDelete, isNoteKnownDeleted, listPendingDeletes } from './pending-deletes'
import type { SyncQueueManager } from '@memry/sync-client/queue'
import { getIndexDatabase } from '../database/client'
import { createLogger } from '../lib/logger'

const log = createLogger('ManifestCheck')

const MIN_INTERVAL_MS = 30 * 60 * 1000

// Page size for GET /sync/manifest — the server caps pages at its
// MAX_MANIFEST_PAGE_LIMIT (1000), so asking for more is just clamped. An old
// server ignores the pagination params entirely and answers with the complete
// manifest and no nextCursor, which the paging loop below reads as "single
// page, done" — both deploy orders stay correct.
const MANIFEST_PAGE_LIMIT = 1000

interface ManifestCheckDeps {
  db: DrizzleDb
  queue: SyncQueueManager
  getAccessToken: () => Promise<string | null>
  isOnline: () => boolean
  lastCheckAt?: number
  /** Excludes quarantined items from the server-only diff — a permanently
   * quarantined item is skipped on every pull, so counting it server-only
   * would fetch it again on every check. */
  isQuarantined?: (itemId: string, itemType: string) => boolean
  /**
   * False skips re-uploading local rows the manifest lacks (#2302). Set it when
   * this run's pull did not deliver: the pull is what applies a purged
   * tombstone first, and the server accepts a `create` over the marker of a
   * recreatable type, so a re-upload without it can resurrect a deleted item.
   * The server-to-local diff and pending-delete retirement still run.
   */
  reuploadLocalOnly?: boolean
}

export interface ManifestCheckResult {
  checkedAt: number
  /** Live on the server and missing here; the caller pulls them by id (#3391). */
  serverOnly: ItemRef[]
  /** True only when a manifest was actually fetched and diffed. */
  performed: boolean
  /** Set on every result with `performed: false`, so a caller can tell a
   * no-op from a clean diff. `nextEligibleAt` holds for a caller that feeds
   * `checkedAt` back as `lastCheckAt`. */
  skipped?: { reason: ManifestCheckSkipReason; nextEligibleAt: number }
}

export type ManifestCheckSkipReason = 'throttled' | 'no-token' | 'error'

function skippedResult(checkedAt: number, reason: ManifestCheckSkipReason): ManifestCheckResult {
  return {
    checkedAt,
    serverOnly: [],
    performed: false,
    skipped: { reason, nextEligibleAt: checkedAt + MIN_INTERVAL_MS }
  }
}

/**
 * Every page of `GET /sync/manifest`. `complete` is false when the pages
 * stopped short: a cursor that failed to advance ends the walk rather than
 * looping, and the items gathered so far are not the whole inventory.
 */
export async function readManifestPages(
  token: string,
  opts: { isOnline: () => boolean; signal?: AbortSignal }
): Promise<{ items: RecordSyncManifest['items']; complete: boolean }> {
  const items: RecordSyncManifest['items'] = []
  let cursor = 0
  for (;;) {
    const result = await withRetry(
      () =>
        getFromServer<RecordSyncManifest>(
          `/sync/manifest?limit=${MANIFEST_PAGE_LIMIT}&cursor=${cursor}`,
          token
        ),
      { isOnline: opts.isOnline, ...(opts.signal ? { signal: opts.signal } : {}) }
    )
    items.push(...result.value.items)

    const next = result.value.nextCursor
    if (next === undefined) return { items, complete: true }
    if (next <= cursor) {
      log.warn('Manifest pagination cursor did not advance — stopping early', { cursor, next })
      return { items, complete: false }
    }
    cursor = next
  }
}

export async function checkManifestIntegrity(
  deps: ManifestCheckDeps
): Promise<ManifestCheckResult> {
  const now = Date.now()
  if (now - (deps.lastCheckAt ?? 0) < MIN_INTERVAL_MS) {
    return skippedResult(deps.lastCheckAt ?? 0, 'throttled')
  }

  const token = await deps.getAccessToken()
  if (!token) return skippedResult(now, 'no-token')

  try {
    // The diff below needs the COMPLETE server inventory, so every page must
    // land before any comparison. A row updated mid-pagination re-appears at a
    // later cursor rather than vanishing (the server pages over the
    // monotonically-growing server_cursor), so the only cross-page artifact is
    // a duplicate ref — and the (type, id) map dedups those by construction.
    const { items: serverItems } = await readManifestPages(token, { isOnline: deps.isOnline })

    // Ids repeat across item types (project 'inbox' vs tag 'inbox'), so both
    // diff directions must compare (type, id) pairs — an id-only diff hides a
    // missing item behind its same-id sibling of another type, and counts a
    // quarantined sibling as "server-only" forever (fetched on every check).
    const serverItemMap = new Map(serverItems.map((item) => [itemRefKey(item.type, item.id), item]))

    // Every id this device has deleted and the server has not yet been
    // confirmed rid of. Both diff directions must ignore them: the local→server
    // direction would re-upload a deleted-but-unpushed item as a `create`, and
    // the server→local direction would count the still-present server row as
    // server-only and fetch it back into `applyUpsert` on every check. Same
    // reason the canvas blocks below exclude
    // tombstones, for the hard-delete types that have no tombstone column.
    const pendingDeletes = listPendingDeletes(deps.db)
    const tombstonedKeys = new Set(
      pendingDeletes.flatMap((p) => tombstoneRefKeys(p.type, p.itemId))
    )

    const localRefs = getLocalSyncableRefs(deps.db).filter(
      (ref) => !tombstonedKeys.has(itemRefKey(ref.type, ref.id))
    )
    // A note held locally counts as present whether the server row calls it
    // 'note' or 'journal' — the classification is derived and must not make
    // the item look server-only.
    const localKeys = new Set(
      localRefs.flatMap((l) =>
        l.type === 'note' || l.type === 'journal'
          ? [itemRefKey('note', l.id), itemRefKey('journal', l.id)]
          : [itemRefKey(l.type, l.id)]
      )
    )
    for (const key of getPresenceOnlyKeys(deps.db)) localKeys.add(key)
    const declinedKeys = new Set(
      listDeclinedRefs(deps.db).map((ref) => itemRefKey(ref.type, ref.id))
    )
    // #5390: rows a record-pack rerun kept with no delete evidence (§8.10
    // rule 2). Their absence suggests a delete, and a create would reverse it,
    // until this device edits the row: then its own write is lost, not a delete.
    const unresolved = readUnresolved(deps.db)

    let reEnqueuedCount = 0
    for (const local of deps.reuploadLocalOnly === false ? [] : localRefs) {
      const serverRef = serverItemMap.get(itemRefKey(local.type, local.id))

      if (!serverRef) {
        if (
          unresolved.has(itemRefKey(local.type, local.id)) &&
          !editedHere(deps.db, local.type, local.id)
        ) {
          log.info('Local item missing from server manifest was kept by the pack phase, skipping', {
            id: local.id,
            type: local.type
          })
          continue
        }
        // The manifest omits tombstoned ids, so a deleted note is "missing"
        // here too, and a create for it would republish its body.
        if (
          (local.type === 'note' || local.type === 'journal') &&
          isNoteKnownDeleted(deps.db, local.id)
        ) {
          log.info('Local note missing from server manifest is deleted here, skipping', {
            id: local.id,
            type: local.type
          })
          continue
        }

        // Payloads are built here and only here: the diff above needs nothing
        // but (type, id), so a clean vault never materializes a single row.
        const payload = buildRefPayload(deps.db, local)
        if (payload === null) {
          log.warn('Local item missing from server manifest but has nothing to push, skipping', {
            id: local.id,
            type: local.type
          })
          continue
        }

        log.warn('Local item missing from server manifest, enqueuing as create', {
          id: local.id,
          type: local.type
        })

        deps.queue.enqueue({
          type: local.type,
          itemId: local.id,
          operation: 'create',
          payload,
          priority: 0
        })
        reEnqueuedCount++
      }
    }

    // Values of the dedup map, not the raw page concatenation — a ref repeated
    // across pages must not double-count as two missing items.
    const serverOnlyIds = Array.from(serverItemMap.values()).filter(
      (item) =>
        // `task_activity` is exempt in this direction only. Rows past the
        // retention cutoff are skipped on apply and pruned locally by design, so
        // the server legitimately holds rows this device will never have.
        // Counting them would fetch them again on every manifest check for the
        // rest of the vault's life. The local→server direction above still
        // repairs activity rows that never reached the server.
        item.type !== 'task_activity' &&
        // A type with no local enumeration can never be proven missing.
        ENUMERATED_TYPES.has(item.type) &&
        !localKeys.has(itemRefKey(item.type, item.id)) &&
        !tombstonedKeys.has(itemRefKey(item.type, item.id)) &&
        !declinedKeys.has(itemRefKey(item.type, item.id)) &&
        !deps.isQuarantined?.(item.id, item.type)
    )
    if (serverOnlyIds.length > 0) {
      // By type, so a set that keeps coming back says what this device cannot
      // keep. The log ships with ids redacted.
      const byType: Record<string, number> = {}
      for (const item of serverOnlyIds) byType[item.type] = (byType[item.type] ?? 0) + 1
      log.warn('Server has items not found locally, pulling them by id', {
        count: serverOnlyIds.length,
        byType
      })
    }

    // The manifest is a complete, freshly fetched server inventory, so an id
    // missing from it is an id the server is rid of — the delete landed and
    // fanned out. Retiring the tombstone here is what stops it blocking a
    // legitimate future item with the same id.
    for (const pending of pendingDeletes) {
      const stillOnServer = tombstoneRefKeys(pending.type, pending.itemId).some((key) =>
        serverItemMap.has(key)
      )
      if (stillOnServer) continue

      clearPendingDelete(deps.db, pending.type, pending.itemId)
    }
    retainDeclinedRefs(deps.db, (ref) => serverItemMap.has(itemRefKey(ref.type, ref.id)))
    // Retired once the server lists the row again or this device no longer holds it.
    const stillUnresolved = new Set(
      [...unresolved].filter((key) => !serverItemMap.has(key) && localKeys.has(key))
    )
    if (stillUnresolved.size !== unresolved.size) writeUnresolved(deps.db, stillUnresolved)

    if (reEnqueuedCount > 0) {
      log.info('Manifest check complete', { reEnqueued: reEnqueuedCount })
    }
    // Every note the server lacked is now queued as a create, which carries
    // its body; updates from here on reach a server copy that has one.
    if (deps.reuploadLocalOnly !== false) {
      deps.db
        .delete(syncState)
        .where(eq(syncState.key, SYNC_STATE_KEYS.BODY_REPUBLISH_PENDING))
        .run()
    }

    return {
      checkedAt: now,
      serverOnly: serverOnlyIds.map(({ id, type }) => ({ id, type })),
      performed: true
    }
  } catch (err) {
    log.error('Manifest integrity check failed', err)
    return skippedResult(now, 'error')
  }
}

/**
 * A note deleted as `note` can be listed by the server as `journal` and the
 * other way round — the classification is derived from the row, so the
 * tombstone has to cover both spellings of the id.
 */
function tombstoneRefKeys(type: SyncItemType, itemId: string): string[] {
  return type === 'note' || type === 'journal'
    ? [itemRefKey('note', itemId), itemRefKey('journal', itemId)]
    : [itemRefKey(type, itemId)]
}

/** The types `getLocalSyncableRefs` lists, and so the manifest check can re-upload. */
const REUPLOADABLE_TYPES = [
  'task',
  'project',
  'inbox',
  'filter',
  'task_activity',
  'canvas_folder',
  'template',
  'home_page',
  'custom_icon',
  'vault_lock',
  'sticky_draft',
  'bookmark',
  'reminder',
  'canvas',
  'tag_definition',
  'property_definition',
  'settings',
  'note',
  'journal'
] as const satisfies readonly RecordSyncItemType[]

interface LocalSyncableRef {
  id: string
  type: (typeof REUPLOADABLE_TYPES)[number]
}

/**
 * Types listed only so a server row this device holds is not counted
 * server-only. They are never re-uploaded from here: that needs a payload
 * builder per type, and `buildRefPayload` has none for them. Rows of a
 * device-local calendar provider never get a clock, so the clock filter keeps
 * them out.
 */
const PRESENCE_ONLY_IDS = {
  calendar_event: (db: DrizzleDb) =>
    db
      .select({ id: calendarEvents.id })
      .from(calendarEvents)
      .where(isNotNull(calendarEvents.clock))
      .all(),
  calendar_source: (db: DrizzleDb) =>
    db
      .select({ id: calendarSources.id })
      .from(calendarSources)
      .where(isNotNull(calendarSources.clock))
      .all(),
  calendar_binding: (db: DrizzleDb) =>
    db
      .select({ id: calendarBindings.id })
      .from(calendarBindings)
      .where(isNotNull(calendarBindings.clock))
      .all(),
  calendar_external_event: (db: DrizzleDb) =>
    db
      .select({ id: calendarExternalEvents.id })
      .from(calendarExternalEvents)
      .where(isNotNull(calendarExternalEvents.clock))
      .all(),
  folder_config: (db: DrizzleDb) =>
    db
      .select({ id: folderConfigs.path })
      .from(folderConfigs)
      .where(isNotNull(folderConfigs.clock))
      .all(),
  tag_category: (db: DrizzleDb) =>
    db
      .select({ id: tagCategories.id })
      .from(tagCategories)
      .where(isNotNull(tagCategories.clock))
      .all(),
  agent_conversation: (db: DrizzleDb) =>
    db.select({ id: agentConversations.id }).from(agentConversations).all(),
  agent_message: (db: DrizzleDb) => db.select({ id: agentMessages.id }).from(agentMessages).all()
} satisfies Partial<Record<RecordSyncItemType, (db: DrizzleDb) => Array<{ id: string }>>>

const ENUMERATED_TYPES: ReadonlySet<string> = new Set([
  ...REUPLOADABLE_TYPES,
  ...Object.keys(PRESENCE_ONLY_IDS)
])

function getPresenceOnlyKeys(db: DrizzleDb): string[] {
  return Object.entries(PRESENCE_ONLY_IDS).flatMap(([type, listIds]) =>
    listIds(db).map((row) => itemRefKey(type, row.id))
  )
}

/**
 * Ids and types only — deliberately no row bodies. The manifest diff compares
 * (type, id) pairs, and payloads are only ever needed for the rare ref the
 * server manifest is missing, so materializing every row up front was pure
 * waste on the clean path. `buildRefPayload` fetches those rows lazily.
 */
function getLocalSyncableRefs(db: DrizzleDb): LocalSyncableRef[] {
  const refs: LocalSyncableRef[] = []
  const localIds = new Set<string>()
  // Dedup by (type, id): a bare-id dedup silently dropped the same-id sibling
  // of another type (project 'inbox' vs tag 'inbox'), making it look
  // server-only on every manifest check. Notes and journals stay one dedup
  // family: the same note id is listed by both the data DB and the index DB,
  // and their journal-ness classification must not create a double entry.
  const dedupKey = (ref: LocalSyncableRef): string =>
    ref.type === 'note' || ref.type === 'journal'
      ? `note~journal:${ref.id}`
      : itemRefKey(ref.type, ref.id)
  const addLocalRef = (ref: LocalSyncableRef) => {
    const key = dedupKey(ref)
    if (localIds.has(key)) return
    localIds.add(key)
    refs.push(ref)
  }

  const syncedTasks = db.select({ id: tasks.id }).from(tasks).where(isNotNull(tasks.clock)).all()
  for (const t of syncedTasks) {
    addLocalRef({ id: t.id, type: 'task' })
  }

  const syncedProjects = db
    .select({ id: projects.id })
    .from(projects)
    .where(isNotNull(projects.clock))
    .all()
  for (const p of syncedProjects) {
    addLocalRef({ id: p.id, type: 'project' })
  }

  const syncedInbox = db
    .select({ id: inboxItems.id })
    .from(inboxItems)
    .where(isNotNull(inboxItems.clock))
    .all()
  for (const i of syncedInbox) {
    addLocalRef({ id: i.id, type: 'inbox' })
  }

  const syncedFilters = db
    .select({ id: savedFilters.id })
    .from(savedFilters)
    .where(isNotNull(savedFilters.clock))
    .all()
  for (const f of syncedFilters) {
    addLocalRef({ id: f.id, type: 'filter' })
  }

  // Only rows still inside the retention window: an expired row re-pushed from
  // here would land on peers that have already pruned it, and their apply would
  // reject it anyway.
  const syncedTaskActivity = db
    .select({ id: taskActivity.id })
    .from(taskActivity)
    .where(
      and(isNotNull(taskActivity.clock), gte(taskActivity.createdAt, taskActivityRetentionCutoff()))
    )
    .all()
  for (const a of syncedTaskActivity) {
    addLocalRef({ id: a.id, type: 'task_activity' })
  }

  // Tombstones MUST be excluded, for the same reason the canvases block below
  // excludes them: the server manifest omits soft-deleted items, so a
  // locally-tombstoned folder listed here is seen as `!serverRef` and
  // re-enqueued as a `create`, NULLing the server's deleted_at and bringing the
  // folder back on every device within 30 minutes.
  const syncedCanvasFolders = db
    .select({ id: canvasFolders.id })
    .from(canvasFolders)
    .where(and(isNotNull(canvasFolders.clock), isNull(canvasFolders.deletedAt)))
    .all()
  for (const f of syncedCanvasFolders) {
    addLocalRef({ id: f.id, type: 'canvas_folder' })
  }

  const syncedTemplates = db
    .select({ id: templates.id })
    .from(templates)
    .where(isNotNull(templates.clock))
    .all()
  for (const t of syncedTemplates) {
    addLocalRef({ id: t.id, type: 'template' })
  }

  // `home_pages` is a hard-delete table, so there are no tombstoned rows here to
  // resurrect. A row that survives locally did so because `applyDelete` found
  // the local clock newer or concurrent — a concurrent local edit beating a
  // remote delete — and re-pushing it from here is the intended repair.
  const syncedHomePages = db
    .select({ id: homePages.id })
    .from(homePages)
    .where(isNotNull(homePages.clock))
    .all()
  for (const h of syncedHomePages) {
    addLocalRef({ id: h.id, type: 'home_page' })
  }

  const syncedCustomIcons = db
    .select({ id: customIcons.id })
    .from(customIcons)
    .where(isNotNull(customIcons.clock))
    .all()
  for (const icon of syncedCustomIcons) {
    addLocalRef({ id: icon.id, type: 'custom_icon' })
  }

  const syncedVaultLocks = db
    .select({ id: vaultLocks.id })
    .from(vaultLocks)
    .where(isNotNull(vaultLocks.clock))
    .all()
  for (const lock of syncedVaultLocks) {
    addLocalRef({ id: lock.id, type: 'vault_lock' })
  }

  const syncedStickyDrafts = db
    .select({ id: stickyDrafts.id })
    .from(stickyDrafts)
    .where(isNotNull(stickyDrafts.clock))
    .all()
  for (const draft of syncedStickyDrafts) {
    addLocalRef({ id: draft.id, type: 'sticky_draft' })
  }

  const syncedBookmarks = db
    .select({ id: bookmarks.id })
    .from(bookmarks)
    .where(isNotNull(bookmarks.clock))
    .all()
  for (const b of syncedBookmarks) {
    addLocalRef({ id: b.id, type: 'bookmark' })
  }

  const syncedReminders = db
    .select({ id: reminders.id })
    .from(reminders)
    .where(isNotNull(reminders.clock))
    .all()
  for (const r of syncedReminders) {
    addLocalRef({ id: r.id, type: 'reminder' })
  }

  // Diverges from the tasks template (D2): tombstones MUST be excluded. The
  // server manifest omits soft-deleted items, so a locally-tombstoned canvas
  // listed here would be seen as `!serverRef` and re-enqueued as a `create`,
  // NULLing the server's deleted_at and resurrecting the canvas fleet-wide
  // within 30 min.
  const syncedCanvases = db
    .select({ id: canvases.id })
    .from(canvases)
    .where(and(isNotNull(canvases.clock), isNull(canvases.deletedAt)))
    .all()
  for (const c of syncedCanvases) {
    addLocalRef({ id: c.id, type: 'canvas' })
  }

  const syncedTagDefs = db
    .select({ name: tagDefinitions.name })
    .from(tagDefinitions)
    .where(isNotNull(tagDefinitions.clock))
    .all()
  for (const td of syncedTagDefs) {
    addLocalRef({ id: td.name, type: 'tag_definition' })
  }

  const syncedPropertyDefs = db
    .select({ name: propertyDefinitions.name })
    .from(propertyDefinitions)
    .where(isNotNull(propertyDefinitions.clock))
    .all()
  for (const pd of syncedPropertyDefs) {
    addLocalRef({ id: pd.name, type: 'property_definition' })
  }

  const syncedSettings = db
    .select({ key: settings.key })
    .from(settings)
    .where(eq(settings.key, 'synced_settings'))
    .get()
  if (syncedSettings) {
    addLocalRef({ id: 'synced_settings', type: 'settings' })
  }

  const syncedNoteMetadata = db
    .select({ id: noteMetadata.id, journalDate: noteMetadata.journalDate })
    .from(noteMetadata)
    .where(and(isNotNull(noteMetadata.clock), sql`${noteMetadata.localOnly} IS NOT 1`))
    .all()
  for (const n of syncedNoteMetadata) {
    addLocalRef({ id: n.id, type: n.journalDate ? 'journal' : 'note' })
  }

  const indexDb = getIndexDatabase()

  const syncedNotes = indexDb
    .select({ id: noteCache.id })
    .from(noteCache)
    .where(and(isNotNull(noteCache.clock), isNull(noteCache.date)))
    .all()
  for (const n of syncedNotes) {
    addLocalRef({ id: n.id, type: 'note' })
  }

  const syncedJournals = indexDb
    .select({ id: noteCache.id })
    .from(noteCache)
    .where(and(isNotNull(noteCache.clock), isNotNull(noteCache.date)))
    .all()
  for (const j of syncedJournals) {
    addLocalRef({ id: j.id, type: 'journal' })
  }

  return refs
}

/**
 * Materializes the repair payload for one ref, byte-identical to the eager
 * pass this replaced: the same full-row select feeds the same `JSON.stringify`,
 * so what a manifest repair pushes is unchanged for existing installs.
 * Returns null when the row is gone or cannot be pushed (nothing to re-create).
 */
function buildRefPayload(db: DrizzleDb, ref: LocalSyncableRef): string | null {
  switch (ref.type) {
    case 'task': {
      const row = db.select().from(tasks).where(eq(tasks.id, ref.id)).get()
      return row ? JSON.stringify(row) : null
    }
    case 'project': {
      const row = db.select().from(projects).where(eq(projects.id, ref.id)).get()
      return row ? JSON.stringify(row) : null
    }
    case 'inbox': {
      const row = db.select().from(inboxItems).where(eq(inboxItems.id, ref.id)).get()
      return row ? JSON.stringify(row) : null
    }
    case 'filter': {
      const row = db.select().from(savedFilters).where(eq(savedFilters.id, ref.id)).get()
      return row ? JSON.stringify(row) : null
    }
    case 'task_activity': {
      const row = db.select().from(taskActivity).where(eq(taskActivity.id, ref.id)).get()
      return row ? JSON.stringify(row) : null
    }
    case 'template': {
      const row = db.select().from(templates).where(eq(templates.id, ref.id)).get()
      return row ? JSON.stringify(row) : null
    }
    case 'home_page': {
      const row = db.select().from(homePages).where(eq(homePages.id, ref.id)).get()
      return row ? JSON.stringify(row) : null
    }
    case 'custom_icon': {
      const row = db.select().from(customIcons).where(eq(customIcons.id, ref.id)).get()
      return row ? JSON.stringify(row) : null
    }
    case 'vault_lock': {
      const row = db.select().from(vaultLocks).where(eq(vaultLocks.id, ref.id)).get()
      return row ? JSON.stringify(row) : null
    }
    case 'sticky_draft': {
      const row = db.select().from(stickyDrafts).where(eq(stickyDrafts.id, ref.id)).get()
      return row ? JSON.stringify(row) : null
    }
    case 'bookmark': {
      const row = db.select().from(bookmarks).where(eq(bookmarks.id, ref.id)).get()
      return row ? JSON.stringify(row) : null
    }
    // Device-local reminder fields are stripped by the same helper the real push
    // paths use, so this manifest payload matches exactly what reminder-sync.ts
    // and reminder-handler.ts send. A mismatch here reads as a spurious manifest
    // disagreement with the server. See reminder-outbound.ts.
    case 'reminder': {
      const row = db.select().from(reminders).where(eq(reminders.id, ref.id)).get()
      return row ? JSON.stringify(toOutboundReminderPayload(row)) : null
    }
    // Metadata-only (never the encrypted snapshot); the re-enqueued push
    // rebuilds the scene via canvas-handler.buildPushPayload.
    case 'canvas': {
      const row = db.select().from(canvases).where(eq(canvases.id, ref.id)).get()
      return row
        ? JSON.stringify({
            id: row.id,
            vaultId: row.vaultId,
            title: row.title,
            clock: row.clock,
            deletedAt: null
          })
        : null
    }
    case 'canvas_folder': {
      const row = db.select().from(canvasFolders).where(eq(canvasFolders.id, ref.id)).get()
      return row ? JSON.stringify(row) : null
    }
    case 'tag_definition': {
      const row = db.select().from(tagDefinitions).where(eq(tagDefinitions.name, ref.id)).get()
      return row ? JSON.stringify(row) : null
    }
    case 'property_definition': {
      const row = db
        .select()
        .from(propertyDefinitions)
        .where(eq(propertyDefinitions.name, ref.id))
        .get()
      return row ? JSON.stringify(row) : null
    }
    case 'settings': {
      const row = db.select().from(settings).where(eq(settings.key, 'synced_settings')).get()
      return row ? JSON.stringify(row) : null
    }
    // Note and journal bodies never travel in the manifest payload — the CRDT
    // push path owns them. The eager pass emitted '' here too. That '' is only a
    // placeholder: the push rebuilds the record from the data-DB row. When the
    // rebuild returns nothing (a local-only note, or a journal row without its
    // date), '' is what gets pushed. It is not JSON, so it never gets a clock,
    // and the push drops it as "requires clock metadata". The index-DB refs above
    // do not filter on `localOnly`, so without this check every manifest pass
    // queued that same doomed create again (#2520).
    case 'note':
    case 'journal': {
      const row = db
        .select({ localOnly: noteMetadata.localOnly, journalDate: noteMetadata.journalDate })
        .from(noteMetadata)
        .where(eq(noteMetadata.id, ref.id))
        .get()
      if (!row || row.localOnly) return null
      if (ref.type === 'journal' && !row.journalDate) return null
      return ''
    }
    default:
      return ''
  }
}
