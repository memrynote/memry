/**
 * Reminder Service
 *
 * Handles CRUD operations for reminders and the reminder scheduler.
 * Supports reminders for notes, journal entries, and highlighted text.
 *
 * @module main/lib/reminders
 */

import { app } from 'electron'
import { getDatabase, getIndexDatabase } from '../database'
import type { IndexDb } from '../database/types'
import { getNoteCacheById } from '../database/queries/notes'
import { getStatus } from '../vault'
import { reminders } from '@memry/db-schema/schema/reminders'
import { tasks } from '@memry/db-schema/schema/tasks'
import { projects } from '@memry/db-schema/schema/projects'
import { inboxItems, inboxItemType } from '@memry/db-schema/schema/inbox'
import { eq, and, lte, gt, sql, or, gte, asc, isNotNull } from 'drizzle-orm'
import { generateId } from './id'
import {
  ReminderChannels,
  reminderStatus,
  type Reminder,
  type ReminderWithTarget,
  type CreateReminderInput,
  type UpdateReminderInput,
  type SnoozeReminderInput,
  type ListRemindersInput,
  type ReminderDueEvent
} from '@memry/contracts/reminders-api'
import type { ReminderSettings } from '@memry/contracts/settings-schemas'
import { InboxChannels, type ReminderMetadata } from '@memry/contracts/inbox-api'
import { createLogger } from './logger'
import { trackMainError } from '../telemetry/diagnostics'
import { broadcastToAllWindows } from './window-broadcast'
import { getMainI18n } from './main-i18n'
import { publishProjectionEvent } from '../projections'
import { registerMinuteTick, unregisterMinuteTick, hasMinuteTick } from './minute-tick'
import { emitCalendarProjectionChanged } from '../calendar/change-events'
import { scheduleGoogleCalendarSourceSync } from '../calendar/google/local-sync-effects'
import { getReminderSettings } from '../settings/reminders-settings-sync'
import {
  removeDeliveredReminderNotification as removeDeliveredNotification,
  sendTestReminderNotification,
  showReminderDesktopNotification as showDesktopNotification
} from './reminder-notifications'
import {
  enqueueLocalSyncCreate,
  enqueueLocalSyncDelete,
  enqueueLocalSyncUpdate
} from '../sync/local-mutations'

export { sendTestReminderNotification }

const logger = createLogger('Reminders')

// ============================================================================
// Types
// ============================================================================

type ReminderRow = typeof reminders.$inferSelect

// ============================================================================
// Scheduler State
// ============================================================================

/** Id for this poller's subscription to the shared minute tick. */
const MINUTE_TICK_ID = 'reminders'

/** Last value handed to the OS badge, so an idle tick skips the native call. */
let lastBadgeCount: number | null = null

/** Stop repeating missed reminders 24 hours after they first triggered. */
const REPEAT_MAX_AGE_MS = 24 * 60 * 60 * 1000

interface ReminderRepeatState {
  firstFiredAtMs: number
  lastNotifiedAtMs: number
}

/**
 * In-memory repeat cadence for triggered reminders, keyed by reminder id.
 * Seeded from `triggeredAt` on startup/tick so restarts keep repeating cleanly.
 */
const repeatTracking = new Map<string, ReminderRepeatState>()

export function clearReminderRepeatState(): void {
  repeatTracking.clear()
}

export function extractReminderIdFromInboxItem(item: {
  type: string
  metadata: unknown
}): string | null {
  if (item.type !== inboxItemType.REMINDER) return null
  if (!item.metadata || typeof item.metadata !== 'object') return null
  const reminderId = (item.metadata as { reminderId?: unknown }).reminderId
  return typeof reminderId === 'string' && reminderId.length > 0 ? reminderId : null
}

/**
 * Called when a reminder's Inbox item is archived, filed, or permanently deleted.
 * Stops repeats, clears the OS notification banner, and marks a triggered
 * reminder dismissed so it stays cleanly resolved.
 */
export function onReminderInboxItemResolved(reminderId: string): void {
  repeatTracking.delete(reminderId)
  removeDeliveredNotification(reminderId)

  try {
    const db = getDatabase()
    const row = db.select().from(reminders).where(eq(reminders.id, reminderId)).get()
    if (!row || row.status !== reminderStatus.TRIGGERED) return

    const timestamp = now()
    db.update(reminders)
      .set({
        status: reminderStatus.DISMISSED,
        dismissedAt: timestamp,
        modifiedAt: timestamp
      })
      .where(eq(reminders.id, reminderId))
      .run()

    const updated = db.select().from(reminders).where(eq(reminders.id, reminderId)).get()
    if (!updated) return

    emitEvent(ReminderChannels.events.DISMISSED, { reminder: toReminder(updated) })
    enqueueLocalSyncUpdate('reminder', reminderId)
    syncReminderCalendarState(reminderId)
    updateAppBadge()
  } catch (error) {
    logger.warn(`Failed to resolve reminder ${reminderId} from inbox action:`, error)
  }
}

/**
 * Called when a reminder's Inbox item is snoozed.
 * Stops reminder notification repeats and clears the OS banner.
 */
export function onReminderInboxItemSnoozed(reminderId: string): void {
  repeatTracking.delete(reminderId)
  removeDeliveredNotification(reminderId)
}

// ============================================================================
// Helper Functions
// ============================================================================

/**
 * Convert a database row to a Reminder object
 */
function toReminder(row: ReminderRow): Reminder {
  return {
    id: row.id,
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- string DB/wire column narrowed to the union its writers constrain
    targetType: row.targetType as Reminder['targetType'],
    targetId: row.targetId,
    remindAt: row.remindAt,
    anchorId: row.anchorId,
    highlightText: row.highlightText,
    highlightStart: row.highlightStart,
    highlightEnd: row.highlightEnd,
    title: row.title,
    note: row.note,
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- string DB/wire column narrowed to the union its writers constrain
    status: row.status as Reminder['status'],
    triggeredAt: row.triggeredAt,
    dismissedAt: row.dismissedAt,
    snoozedUntil: row.snoozedUntil,
    createdAt: row.createdAt,
    modifiedAt: row.modifiedAt
  }
}

/**
 * Resolve target title + existence flags for a reminder.
 *
 * - `note` / `highlight`: look up the note in the index cache; `targetExists`
 *   reflects whether the note is still present. For highlights we also set
 *   `highlightExists` (same value today — the file itself isn't re-scanned).
 * - `journal`: `targetId` is the YYYY-MM-DD date and doubles as the title.
 *   Journal entries are created on demand so they always "exist".
 */
// oxlint-disable-next-line typescript/consistent-return -- switch over the closed targetType union is exhaustive; a default would hide new members from the compiler
function resolveReminderTarget(
  reminder: Reminder,
  indexDb: IndexDb
): Pick<
  ReminderWithTarget,
  | 'targetTitle'
  | 'targetExists'
  | 'highlightExists'
  | 'projectId'
  | 'targetDueDate'
  | 'targetDueTime'
  | 'projectName'
> {
  switch (reminder.targetType) {
    case 'journal':
      return { targetTitle: reminder.targetId, targetExists: true, highlightExists: undefined }

    case 'note':
    case 'note_date':
    case 'highlight': {
      const note = getNoteCacheById(indexDb, reminder.targetId)
      const targetExists = !!note
      return {
        targetTitle: note?.title ?? null,
        targetExists,
        highlightExists: reminder.targetType === 'highlight' ? targetExists : undefined
      }
    }

    case 'task': {
      const task = getDatabase()
        .select({
          title: tasks.title,
          projectId: tasks.projectId,
          dueDate: tasks.dueDate,
          dueTime: tasks.dueTime,
          projectName: projects.name
        })
        .from(tasks)
        .leftJoin(projects, eq(projects.id, tasks.projectId))
        .where(eq(tasks.id, reminder.targetId))
        .get()
      return {
        targetTitle: task?.title ?? null,
        targetExists: !!task,
        highlightExists: undefined,
        projectId: task?.projectId,
        targetDueDate: task?.dueDate ?? null,
        targetDueTime: task?.dueTime ?? null,
        projectName: task?.projectName ?? null
      }
    }
  }
}

/**
 * Convert a database row to a ReminderWithTarget with resolved title/existence.
 */
function toReminderWithTarget(row: ReminderRow, indexDb: IndexDb): ReminderWithTarget {
  const reminder = toReminder(row)
  return {
    ...reminder,
    ...resolveReminderTarget(reminder, indexDb)
  }
}

/**
 * Emit an event to all windows
 */
function emitEvent(channel: string, data: unknown): void {
  broadcastToAllWindows(channel, data)
}

/**
 * Get current ISO datetime
 */
function now(): string {
  return new Date().toISOString()
}

function syncReminderCalendarState(reminderId: string): void {
  emitCalendarProjectionChanged(`reminder:${reminderId}`)
  scheduleGoogleCalendarSourceSync({ sourceType: 'reminder', sourceId: reminderId })
}

/**
 * Create an inbox item for a triggered reminder
 * @param reminder - The reminder that was triggered
 */
function createReminderInboxItem(reminder: ReminderWithTarget): void {
  try {
    const db = getDatabase()
    const id = `inbox_rem_${generateId()}`
    const timestamp = now()

    // Build title from reminder or target
    const title = reminder.title || reminder.targetTitle || `Reminder: ${reminder.targetType}`

    // Build content from reminder note or highlight text
    const content = reminder.highlightText || reminder.note || null

    // Build metadata for the reminder inbox item
    const metadata: ReminderMetadata = {
      reminderId: reminder.id,
      targetType: reminder.targetType,
      targetId: reminder.targetId,
      targetTitle: reminder.targetTitle,
      remindAt: reminder.remindAt,
      anchorId: reminder.anchorId ?? undefined,
      highlightText: reminder.highlightText || undefined,
      highlightStart: reminder.highlightStart || undefined,
      highlightEnd: reminder.highlightEnd || undefined,
      reminderNote: reminder.note || undefined,
      projectId: reminder.projectId || undefined
    }

    // Insert inbox item
    db.insert(inboxItems)
      .values({
        id,
        type: inboxItemType.REMINDER,
        title,
        content,
        createdAt: timestamp,
        modifiedAt: timestamp,
        processingStatus: 'complete',
        metadata
      })
      .run()

    publishProjectionEvent({
      type: 'inbox.upserted',
      itemId: id
    })

    // Emit captured event for inbox refresh
    emitEvent(InboxChannels.events.CAPTURED, {
      item: {
        id,
        type: inboxItemType.REMINDER,
        title,
        content,
        createdAt: new Date(timestamp),
        thumbnailUrl: null,
        sourceUrl: null,
        tags: [],
        isStale: false,
        processingStatus: 'complete',
        metadata
      }
    })

    logger.debug(`Created inbox item ${id} for reminder ${reminder.id}`)
  } catch (error) {
    logger.error('Failed to create inbox item for reminder:', error)
    trackMainError('reminders', 'reminder_inbox_item_create', error)
  }
}

/**
 * Reflect the pending reminder count on the dock/taskbar badge
 * (macOS dock + Unity launcher; a no-op false return on Windows).
 * A badge failure must never break the reminder flow.
 */
function setAppBadge(count: number): void {
  // The scheduler re-asserts the badge every minute; skip the native call when
  // the count has not moved so an idle app does no dock work.
  if (count === lastBadgeCount) return

  try {
    app.setBadgeCount(count)
    lastBadgeCount = count
  } catch (error) {
    logger.warn('Failed to update app badge count:', error)
  }
}

function updateAppBadge(): void {
  setAppBadge(countPendingReminders())
}

// ============================================================================
// CRUD Operations
// ============================================================================

/**
 * Create a new reminder
 * @param input - Create reminder input
 * @returns The created reminder
 */
export function createReminder(input: CreateReminderInput): Reminder {
  const db = getDatabase()
  const id = `rem_${generateId()}`
  const timestamp = now()

  if (new Date(input.remindAt) <= new Date()) {
    throw new Error(getMainI18n().t('system:error.reminderTimeMustBeFuture'))
  }

  const values: typeof reminders.$inferInsert = {
    id,
    targetType: input.targetType,
    targetId: input.targetId,
    remindAt: input.remindAt,
    title: input.title || null,
    note: input.note || null,
    status: reminderStatus.PENDING,
    createdAt: timestamp,
    modifiedAt: timestamp
  }

  // Add highlight fields if applicable
  if (input.targetType === 'highlight') {
    values.highlightText = input.highlightText
    values.highlightStart = input.highlightStart
    values.highlightEnd = input.highlightEnd
  }

  db.insert(reminders).values(values).run()

  const reminder = db.select().from(reminders).where(eq(reminders.id, id)).get()
  if (!reminder) {
    throw new Error('Failed to create reminder')
  }

  const result = toReminder(reminder)
  emitEvent(ReminderChannels.events.CREATED, { reminder: result })
  enqueueLocalSyncCreate('reminder', id)
  syncReminderCalendarState(id)
  updateAppBadge()

  logger.info(`Created reminder ${id} for ${input.targetType}:${input.targetId}`)
  return result
}

/**
 * Update an existing reminder
 * @param input - Update reminder input
 * @returns The updated reminder or null if not found
 */
export function updateReminder(input: UpdateReminderInput): Reminder | null {
  const db = getDatabase()
  const timestamp = now()

  if (input.remindAt && new Date(input.remindAt) <= new Date()) {
    throw new Error(getMainI18n().t('system:error.reminderTimeMustBeFuture'))
  }

  const updates: Partial<typeof reminders.$inferInsert> = {
    modifiedAt: timestamp
  }

  if (input.remindAt !== undefined) {
    updates.remindAt = input.remindAt
    // Reset status to pending if rescheduling
    updates.status = reminderStatus.PENDING
    updates.triggeredAt = null
    updates.snoozedUntil = null
    repeatTracking.delete(input.id)
    removeDeliveredNotification(input.id)
  }

  if (input.title !== undefined) {
    updates.title = input.title
  }

  if (input.note !== undefined) {
    updates.note = input.note
  }

  db.update(reminders).set(updates).where(eq(reminders.id, input.id)).run()

  const reminder = db.select().from(reminders).where(eq(reminders.id, input.id)).get()
  if (!reminder) {
    return null
  }

  const result = toReminder(reminder)
  emitEvent(ReminderChannels.events.UPDATED, { reminder: result })
  enqueueLocalSyncUpdate('reminder', input.id)
  syncReminderCalendarState(input.id)
  updateAppBadge()

  logger.info(`Updated reminder ${input.id}`)
  return result
}

/**
 * Delete a reminder
 * @param id - Reminder ID
 * @returns Whether the reminder was deleted
 */
export function deleteReminder(id: string): boolean {
  const db = getDatabase()

  const reminder = db.select().from(reminders).where(eq(reminders.id, id)).get()
  if (!reminder) {
    return false
  }

  // Snapshot must be captured BEFORE the delete runs (a post-delete read
  // returns undefined) and triggeredAt must be stripped — it is device-local
  // and must never sync. enqueueLocalSyncDelete no-ops on a falsy snapshot,
  // so a missing snapshot here means the delete silently never syncs.
  const { triggeredAt: _triggeredAt, ...snapshot } = reminder

  enqueueLocalSyncDelete('reminder', id, JSON.stringify(snapshot))
  db.delete(reminders).where(eq(reminders.id, id)).run()

  emitEvent(ReminderChannels.events.DELETED, {
    id,
    targetType: reminder.targetType,
    targetId: reminder.targetId
  })
  syncReminderCalendarState(id)
  repeatTracking.delete(id)
  // Deleting is an explicit user action on this exact reminder, so its banner
  // must go with the row — otherwise Notification Center keeps a clickable
  // banner that navigates to something that no longer exists.
  removeDeliveredNotification(id)
  updateAppBadge()

  logger.info(`Deleted reminder ${id}`)
  return true
}

/**
 * Get a reminder by ID
 * @param id - Reminder ID
 * @returns The reminder or null if not found
 */
export function getReminder(id: string): ReminderWithTarget | null {
  const db = getDatabase()
  const row = db.select().from(reminders).where(eq(reminders.id, id)).get()
  if (!row) return null
  const indexDb = getIndexDatabase()
  return toReminderWithTarget(row, indexDb)
}

/**
 * List reminders with optional filters
 * @param options - Filter and pagination options
 * @returns Object with reminders array, total count, and hasMore flag
 */
export function listReminders(options: Partial<ListRemindersInput> = {}): {
  reminders: ReminderWithTarget[]
  total: number
  hasMore: boolean
} {
  const db = getDatabase()
  const { targetType, targetId, status, fromDate, toDate, limit = 50, offset = 0 } = options

  // Get all rows and filter manually (simpler approach for SQLite)
  let query = db.select().from(reminders)

  // Build where clause
  if (targetType || targetId || status || fromDate || toDate) {
    const conditions: ReturnType<typeof eq>[] = []

    if (targetType) {
      conditions.push(eq(reminders.targetType, targetType))
    }

    if (targetId) {
      conditions.push(eq(reminders.targetId, targetId))
    }

    if (status) {
      if (Array.isArray(status) && status.length > 0) {
        const statusCondition = or(...status.map((s) => eq(reminders.status, s)))
        if (statusCondition) {
          conditions.push(statusCondition)
        }
      } else if (typeof status === 'string') {
        conditions.push(eq(reminders.status, status))
      }
    }

    if (fromDate) {
      conditions.push(gte(reminders.remindAt, fromDate))
    }

    if (toDate) {
      conditions.push(lte(reminders.remindAt, toDate))
    }

    if (conditions.length > 0) {
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- drizzle where() narrows the builder type; assertion restores the dynamic-query type
      query = query.where(and(...conditions)) as typeof query
    }
  }

  // Get all rows matching the filter
  const allRows = query.orderBy(asc(reminders.remindAt)).all()
  const total = allRows.length

  // Apply pagination
  const paginatedRows = allRows.slice(offset, offset + limit)
  const indexDb = getIndexDatabase()

  return {
    reminders: paginatedRows.map((row) => toReminderWithTarget(row, indexDb)),
    total,
    hasMore: offset + paginatedRows.length < total
  }
}

/**
 * Get upcoming reminders (next N days)
 * @param days - Number of days to look ahead (default: 7)
 * @returns Object with reminders array, total count, and hasMore flag
 */
export function getUpcomingReminders(days = 7): {
  reminders: ReminderWithTarget[]
  total: number
  hasMore: boolean
} {
  const fromDate = now()
  const toDate = new Date()
  toDate.setDate(toDate.getDate() + days)

  return listReminders({
    status: [reminderStatus.PENDING, reminderStatus.SNOOZED],
    fromDate,
    toDate: toDate.toISOString(),
    limit: 100
  })
}

/**
 * Get due reminders (remindAt <= now and status = pending, or snoozedUntil <= now)
 * @returns Array of due reminders
 */
export function getDueReminders(): ReminderWithTarget[] {
  const db = getDatabase()
  const currentTime = now()

  const rows = db
    .select()
    .from(reminders)
    .where(
      or(
        // Pending reminders that are due
        and(eq(reminders.status, reminderStatus.PENDING), lte(reminders.remindAt, currentTime)),
        // Snoozed reminders that are due
        and(eq(reminders.status, reminderStatus.SNOOZED), lte(reminders.snoozedUntil, currentTime))
      )
    )
    .orderBy(asc(reminders.remindAt))
    .all()

  const indexDb = getIndexDatabase()
  return rows.map((row) => toReminderWithTarget(row, indexDb))
}

/**
 * Get reminders for a specific target
 * @param targetType - Type of target (note, journal, highlight)
 * @param targetId - ID of the target
 * @returns Array of reminders for the target
 */
export function getRemindersForTarget(targetType: string, targetId: string): Reminder[] {
  const db = getDatabase()

  const rows = db
    .select()
    .from(reminders)
    .where(and(eq(reminders.targetType, targetType), eq(reminders.targetId, targetId)))
    .orderBy(asc(reminders.remindAt))
    .all()

  return rows.map(toReminder)
}

/**
 * Dismiss a reminder
 * @param id - Reminder ID
 * @returns The updated reminder or null if not found
 */
export function dismissReminder(id: string): Reminder | null {
  const db = getDatabase()
  const timestamp = now()

  db.update(reminders)
    .set({
      status: reminderStatus.DISMISSED,
      dismissedAt: timestamp,
      modifiedAt: timestamp
    })
    .where(eq(reminders.id, id))
    .run()

  const reminder = db.select().from(reminders).where(eq(reminders.id, id)).get()
  if (!reminder) {
    return null
  }

  const result = toReminder(reminder)
  emitEvent(ReminderChannels.events.DISMISSED, { reminder: result })
  enqueueLocalSyncUpdate('reminder', id)
  syncReminderCalendarState(id)
  repeatTracking.delete(id)
  removeDeliveredNotification(id)
  updateAppBadge()

  logger.info(`Dismissed reminder ${id}`)
  return result
}

/**
 * Snooze a reminder to a later time
 * @param input - Snooze input with id and snoozeUntil time
 * @returns The updated reminder or null if not found
 */
export function snoozeReminder(input: SnoozeReminderInput): Reminder | null {
  const db = getDatabase()
  const timestamp = now()

  // Validate snooze time is in the future
  if (new Date(input.snoozeUntil) <= new Date()) {
    throw new Error('Snooze time must be in the future')
  }

  db.update(reminders)
    .set({
      status: reminderStatus.SNOOZED,
      snoozedUntil: input.snoozeUntil,
      modifiedAt: timestamp
    })
    .where(eq(reminders.id, input.id))
    .run()

  const reminder = db.select().from(reminders).where(eq(reminders.id, input.id)).get()
  if (!reminder) {
    return null
  }

  const result = toReminder(reminder)
  emitEvent(ReminderChannels.events.SNOOZED, { reminder: result })
  enqueueLocalSyncUpdate('reminder', input.id)
  syncReminderCalendarState(input.id)
  repeatTracking.delete(input.id)
  removeDeliveredNotification(input.id)
  updateAppBadge()

  logger.info(`Snoozed reminder ${input.id} until ${input.snoozeUntil}`)
  return result
}

/**
 * Bulk dismiss multiple reminders
 * @param reminderIds - Array of reminder IDs to dismiss
 * @returns Number of reminders dismissed
 */
export function bulkDismissReminders(reminderIds: string[]): number {
  const db = getDatabase()
  const timestamp = now()

  let dismissedCount = 0

  for (const id of reminderIds) {
    // RETURNING hands back the updated row in the same statement, so the
    // DISMISSED event carries a real reminder without a second SELECT per id.
    // A row comes back only when the id matched, which is the old
    // `result.changes > 0` test.
    const row = db
      .update(reminders)
      .set({
        status: reminderStatus.DISMISSED,
        dismissedAt: timestamp,
        modifiedAt: timestamp
      })
      .where(eq(reminders.id, id))
      .returning()
      .get()

    if (row) {
      dismissedCount++
      // Same event as the single-reminder dismiss, one per dismissed id.
      // Without it no reminder view invalidates: the target-scoped hooks match
      // on `reminder.targetType`/`targetId`, so the row itself has to travel.
      emitEvent(ReminderChannels.events.DISMISSED, { reminder: toReminder(row) })
      enqueueLocalSyncUpdate('reminder', id)
      syncReminderCalendarState(id)
      repeatTracking.delete(id)
      // Same contract as the single-reminder dismiss: only ids the user actually
      // dismissed lose their banner, so an unrelated reminder that is not part
      // of this batch is left alone.
      removeDeliveredNotification(id)
    }
  }

  updateAppBadge()

  logger.info(`Bulk dismissed ${dismissedCount} reminders`)
  return dismissedCount
}

// ============================================================================
// Scheduler
// ============================================================================

/**
 * Check whether every Inbox item linked to `reminderId` has been resolved
 * (archived, filed, or snoozed). When no Inbox item exists for the reminder,
 * returns false so repeat behavior still respects the reminder's own status.
 */
function areLinkedInboxItemsResolved(
  db: ReturnType<typeof getDatabase>,
  reminderId: string
): boolean {
  const linked = db
    .select({
      archivedAt: inboxItems.archivedAt,
      filedAt: inboxItems.filedAt,
      snoozedUntil: inboxItems.snoozedUntil
    })
    .from(inboxItems)
    .where(
      and(
        eq(inboxItems.type, inboxItemType.REMINDER),
        sql`json_extract(${inboxItems.metadata}, '$.reminderId') = ${reminderId}`
      )
    )
    .all()

  if (linked.length === 0) return false
  return linked.every(
    (item) => item.archivedAt !== null || item.filedAt !== null || item.snoozedUntil !== null
  )
}

function processRepeatReminders(
  db: ReturnType<typeof getDatabase>,
  reminderSettings: ReminderSettings,
  nowMs: number
): void {
  const intervalMinutes = reminderSettings.repeatIntervalMinutes
  if (intervalMinutes === null) return

  const intervalMs = intervalMinutes * 60_000
  const cutoffIso = new Date(nowMs - REPEAT_MAX_AGE_MS).toISOString()

  const triggeredRows = db
    .select()
    .from(reminders)
    .where(
      and(
        eq(reminders.status, reminderStatus.TRIGGERED),
        isNotNull(reminders.triggeredAt),
        gt(reminders.triggeredAt, cutoffIso)
      )
    )
    .orderBy(asc(reminders.remindAt))
    .all()

  const activeIds = new Set(triggeredRows.map((row) => row.id))
  for (const trackedId of repeatTracking.keys()) {
    if (!activeIds.has(trackedId)) {
      repeatTracking.delete(trackedId)
    }
  }

  if (triggeredRows.length === 0) return

  const indexDb = getIndexDatabase()
  const repeated: ReminderWithTarget[] = []

  for (const row of triggeredRows) {
    const triggeredAtMs = row.triggeredAt ? Date.parse(row.triggeredAt) : Number.NaN
    if (Number.isNaN(triggeredAtMs) || nowMs - triggeredAtMs >= REPEAT_MAX_AGE_MS) {
      repeatTracking.delete(row.id)
      continue
    }

    if (areLinkedInboxItemsResolved(db, row.id)) {
      repeatTracking.delete(row.id)
      removeDeliveredNotification(row.id)
      continue
    }

    let state = repeatTracking.get(row.id)
    if (!state) {
      state = { firstFiredAtMs: triggeredAtMs, lastNotifiedAtMs: triggeredAtMs }
      repeatTracking.set(row.id, state)
    }

    if (nowMs - state.lastNotifiedAtMs >= intervalMs) {
      state.lastNotifiedAtMs = nowMs
      const resolved = toReminderWithTarget(row, indexDb)
      if (reminderSettings.notificationsEnabled) {
        showDesktopNotification(resolved)
      }
      repeated.push(resolved)
    }
  }

  if (repeated.length > 0) {
    const event: ReminderDueEvent = {
      reminders: repeated,
      count: repeated.length,
      isRepeat: true
    }
    emitEvent(ReminderChannels.events.DUE, event)
    logger.debug(`Re-emitted ${repeated.length} repeated reminder(s)`)
  }
}

/**
 * Count active reminders in one cheap query so an idle vault runs a single
 * SQL statement per minute tick and skips settings / repeat queries.
 */
function countActiveReminders(db: ReturnType<typeof getDatabase>): {
  pendingCount: number
  triggeredCount: number
} {
  const row = db
    .select({
      activeCount: sql<number>`count(*)`,
      pendingCount: sql<number>`coalesce(sum(case when ${reminders.status} in (${reminderStatus.PENDING}, ${reminderStatus.SNOOZED}) then 1 else 0 end), 0)`,
      triggeredCount: sql<number>`coalesce(sum(case when ${reminders.status} = ${reminderStatus.TRIGGERED} then 1 else 0 end), 0)`
    })
    .from(reminders)
    .where(
      or(
        eq(reminders.status, reminderStatus.PENDING),
        eq(reminders.status, reminderStatus.SNOOZED),
        eq(reminders.status, reminderStatus.TRIGGERED)
      )
    )
    .get()

  return {
    pendingCount: row?.pendingCount || 0,
    triggeredCount: row?.triggeredCount || 0
  }
}

/**
 * Process due reminders and emit notifications
 */
function processDueReminders(): void {
  if (!getStatus().isOpen) return

  try {
    const db = getDatabase()
    const { pendingCount, triggeredCount } = countActiveReminders(db)

    if (pendingCount === 0 && triggeredCount === 0) {
      setAppBadge(0)
      repeatTracking.clear()
      return
    }

    const nowMs = Date.now()
    let reminderSettings: ReminderSettings | null = null
    const readSettings = (): ReminderSettings => {
      reminderSettings ??= getReminderSettings(db)
      return reminderSettings
    }

    if (pendingCount === 0) {
      setAppBadge(0)
    } else {
      const dueReminders = getDueReminders()

      if (dueReminders.length === 0) {
        // Reminders can also mutate outside this module (e.g. note date pills),
        // so refresh the badge on every tick to self-heal a stale count.
        setAppBadge(pendingCount)
      } else {
        logger.info(`Found ${dueReminders.length} due reminders`)

        const settings = readSettings()
        const timestamp = new Date(nowMs).toISOString()

        for (const reminder of dueReminders) {
          // triggeredAt is device-local (see reminder-handler): each device shows its
          // own notification, so this transition must never push.
          db.update(reminders)
            .set({
              status: reminderStatus.TRIGGERED,
              triggeredAt: timestamp,
              modifiedAt: timestamp
            })
            .where(eq(reminders.id, reminder.id))
            .run()
          syncReminderCalendarState(reminder.id)

          repeatTracking.set(reminder.id, {
            firstFiredAtMs: nowMs,
            lastNotifiedAtMs: nowMs
          })

          // T231: Show desktop notification for each due reminder when enabled
          // (targetTitle is already resolved by toReminderWithTarget inside getDueReminders)
          if (settings.notificationsEnabled) {
            showDesktopNotification(reminder)
          }

          // Create inbox item once for the triggered reminder
          createReminderInboxItem(reminder)
        }

        // Emit due event with all due reminders (for in-app notifications)
        const event: ReminderDueEvent = {
          reminders: dueReminders,
          count: dueReminders.length
        }

        emitEvent(ReminderChannels.events.DUE, event)
        logger.debug(`Emitted due event for ${dueReminders.length} reminders`)

        // Fired reminders left the pending/snoozed set — reflect that on the badge.
        updateAppBadge()
      }
    }

    if (triggeredCount > 0) {
      processRepeatReminders(db, readSettings(), nowMs)
    }
  } catch (error) {
    logger.error('Error processing due reminders:', error)
  }
}

/**
 * Start the reminder scheduler
 * Called on app ready
 */
export function startReminderScheduler(): void {
  if (hasMinuteTick(MINUTE_TICK_ID)) {
    logger.warn('Scheduler already running')
    return
  }

  // Process any reminders that became due while app was closed
  processDueReminders()

  // Seed the dock/taskbar badge on startup (processDueReminders skips it
  // when the vault is not open yet).
  updateAppBadge()

  // Check for due reminders on the shared main-process minute tick
  registerMinuteTick(MINUTE_TICK_ID, processDueReminders)
}

/**
 * Stop the reminder scheduler
 * Called on app quit
 */
export function stopReminderScheduler(): void {
  if (hasMinuteTick(MINUTE_TICK_ID)) {
    unregisterMinuteTick(MINUTE_TICK_ID)
    logger.info('Scheduler stopped')
  }
}

/**
 * Check if the scheduler is running
 */
export function isSchedulerRunning(): boolean {
  return hasMinuteTick(MINUTE_TICK_ID)
}

/**
 * Count pending reminders (for badge display)
 * @returns Number of pending reminders
 */
export function countPendingReminders(): number {
  try {
    const db = getDatabase()
    const result = db
      .select({ count: sql<number>`count(*)` })
      .from(reminders)
      .where(
        or(
          eq(reminders.status, reminderStatus.PENDING),
          eq(reminders.status, reminderStatus.SNOOZED)
        )
      )
      .get()
    return result?.count || 0
  } catch {
    return 0
  }
}
