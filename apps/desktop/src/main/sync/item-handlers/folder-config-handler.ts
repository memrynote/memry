import { eq, isNull } from 'drizzle-orm'
import { folderConfigs } from '@memry/db-schema/schema/folder-configs'
import { utcNow } from '@memry/shared/utc'
import {
  FolderConfigSyncPayloadSchema,
  type FolderConfigSyncPayload
} from '@memry/contracts/sync-payloads'
import { NotesChannels } from '@memry/contracts/ipc-channels'
import type { VectorClock } from '@memry/contracts/sync-api'
import type { SyncQueueManager } from '@memry/sync-client/queue'
import { nextLocalClock } from '@memry/sync-client/tombstone-clocks'
import { createLogger } from '../../lib/logger'
import { VaultError, VaultErrorCode } from '../../lib/errors'
import { BaseItemHandler } from '@memry/sync-client/item-handlers/base-handler'
import type { ApplyContext, ApplyResult, DrizzleDb } from '@memry/sync-client/item-handlers/types'
import { folderExists, readFolderConfig, writeFolderConfig } from '../../vault/folders'
import { scheduleDeletedFolderPrune } from '../deleted-folder-prune'

const log = createLogger('FolderConfigHandler')

/**
 * The sync payload only carries the icon, but .folder.md also stores local-only
 * view configuration (views/formulas/properties/summaries) and template settings.
 * Merge the icon into the existing on-disk config so applying a remote folder
 * config never wipes them.
 */
async function writeMergedFolderConfig(
  folderPath: string,
  icon: string | null,
  iconColor: string | null
): Promise<void> {
  const current = (await readFolderConfig(folderPath)) ?? {}
  await writeFolderConfig(folderPath, { ...current, icon, iconColor })
}

/**
 * Mirror the applied icon into .folder.md without letting the file write take
 * down the apply.
 *
 * The DB row is the sync record and is written inside the surrounding
 * transaction; the .folder.md write is a best-effort vault mirror, so it is
 * deliberately fire-and-forget. Un-awaited it must still be `.catch()`-ed:
 * `vault/folders` throws `VAULT_NOT_INITIALIZED` when no vault is open, so
 * every folder_config applied while the vault is closed or mid-close (quit,
 * vault switch, sign-out) otherwise surfaces as an unhandled promise rejection
 * in the main process.
 *
 * The no-vault case is expected during those transitions and is logged at warn
 * — it is a real DB/vault divergence (nothing re-mirrors the row on the next
 * vault open) but not a fault worth drowning error telemetry in. Everything
 * else is a genuine write failure and is logged at error with the itemId.
 */
function mirrorFolderConfigToVault(
  itemId: string,
  icon: string | null,
  iconColor: string | null
): void {
  void writeMergedFolderConfig(itemId, icon, iconColor).catch((error: unknown) =>
    logMirrorFailure(itemId, error)
  )
}

function logMirrorFailure(itemId: string, error: unknown): void {
  if (error instanceof VaultError && error.code === VaultErrorCode.NOT_INITIALIZED) {
    log.warn('Skipped folder config file write, no vault is open', { itemId })
    return
  }
  log.error('Failed to write synced folder config file', { itemId, error })
}

/**
 * A remote folder_config delete means the folder was deleted (or renamed away)
 * on another device. Clearing the icon used to be all it did, and the write
 * went through writeFolderConfig, which creates the folder when it is missing,
 * so the deleted folder stayed on this device and the next backfill synced it
 * back to the device that deleted it (#2512).
 *
 * The icon is cleared only on a folder that still exists, for the case where
 * the folder is kept because it still holds notes; then the folder itself is
 * removed once it is empty (see scheduleDeletedFolderPrune).
 */
function applyDeletedFolderToVault(db: DrizzleDb, itemId: string): void {
  void (async () => {
    if (folderExists(itemId)) await writeMergedFolderConfig(itemId, null, null)
  })()
    .catch((error: unknown) => logMirrorFailure(itemId, error))
    .then(() => scheduleDeletedFolderPrune(db, itemId, { folderConfigDeleted: true }))
}

class FolderConfigHandler extends BaseItemHandler<FolderConfigSyncPayload> {
  readonly type = 'folder_config' as const
  readonly schema = FolderConfigSyncPayloadSchema

  applyUpsert(
    ctx: ApplyContext,
    itemId: string,
    data: FolderConfigSyncPayload,
    clock: VectorClock
  ): ApplyResult {
    return ctx.db.transaction((tx): ApplyResult => {
      const existing = tx.select().from(folderConfigs).where(eq(folderConfigs.path, itemId)).get()
      const remoteClock = Object.keys(clock).length > 0 ? clock : (data.clock ?? {})
      const now = utcNow()

      if (existing) {
        const resolution = this.resolveUpsertClock(
          ctx,
          itemId,
          // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- clock column is a JSON blob typed loosely by the schema; it is always a VectorClock or null
          existing.clock as VectorClock | null,
          remoteClock,
          data
        )
        if (resolution.action === 'skip') {
          log.info('Skipping remote folder config update, local is newer', { itemId })
          return 'skipped'
        }
        if (resolution.action === 'merge') {
          log.warn('Concurrent folder config edit, using last-write-wins', { itemId })
        }

        const resolvedIcon = data.icon ?? existing.icon
        const resolvedIconColor = data.iconColor !== undefined ? data.iconColor : existing.iconColor

        tx.update(folderConfigs)
          .set({
            icon: resolvedIcon,
            iconColor: resolvedIconColor,
            clock: resolution.mergedClock,
            modifiedAt: data.modifiedAt ?? now
          })
          .where(eq(folderConfigs.path, itemId))
          .run()

        mirrorFolderConfigToVault(itemId, resolvedIcon, resolvedIconColor)
        ctx.emit(NotesChannels.events.FOLDER_CONFIG_UPDATED, {
          path: itemId,
          icon: resolvedIcon,
          iconColor: resolvedIconColor
        })
        return resolution.action === 'merge' ? 'conflict' : 'applied'
      }

      const resolvedIcon = data.icon ?? null
      const resolvedIconColor = data.iconColor ?? null

      tx.insert(folderConfigs)
        .values({
          path: itemId,
          icon: resolvedIcon,
          iconColor: resolvedIconColor,
          clock: remoteClock,
          createdAt: data.createdAt ?? now,
          modifiedAt: data.modifiedAt ?? now
        })
        .run()

      mirrorFolderConfigToVault(itemId, resolvedIcon, resolvedIconColor)
      ctx.emit(NotesChannels.events.FOLDER_CONFIG_UPDATED, {
        path: itemId,
        icon: resolvedIcon,
        iconColor: resolvedIconColor
      })
      return 'applied'
    })
  }

  applyDelete(ctx: ApplyContext, itemId: string, clock?: VectorClock): 'applied' | 'skipped' {
    const existing = ctx.db.select().from(folderConfigs).where(eq(folderConfigs.path, itemId)).get()
    if (!existing) {
      // The folder can still be on disk without a row (made before rows were
      // backfilled, or the backfill has not run yet), so it is removed all the
      // same when empty.
      log.info('Remote folder config delete has no local row', { itemId })
      scheduleDeletedFolderPrune(ctx.db, itemId, { folderConfigDeleted: true })
      return 'skipped'
    }

    if (clock && existing.clock) {
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- clock column is a JSON blob typed loosely by the schema; it is always a VectorClock or null
      const resolution = this.resolveDeleteClock(existing.clock as VectorClock | null, clock)
      if (resolution.skip) {
        log.info('Skipping remote folder config delete, local is ahead of the tombstone', {
          itemId
        })
        return 'skipped'
      }
    }

    ctx.db.delete(folderConfigs).where(eq(folderConfigs.path, itemId)).run()
    applyDeletedFolderToVault(ctx.db, itemId)
    ctx.emit(NotesChannels.events.FOLDER_CONFIG_UPDATED, {
      path: itemId,
      icon: null,
      iconColor: null
    })
    return 'applied'
  }

  fetchLocal(db: DrizzleDb, itemId: string): Record<string, unknown> | undefined {
    return db.select().from(folderConfigs).where(eq(folderConfigs.path, itemId)).get()
  }

  buildPushPayload(
    db: DrizzleDb,
    itemId: string,
    _deviceId: string,
    _operation: string
  ): string | null {
    const row = db.select().from(folderConfigs).where(eq(folderConfigs.path, itemId)).get()
    if (!row) return null
    const payload: FolderConfigSyncPayload = {
      icon: row.icon ?? null,
      iconColor: row.iconColor ?? null,
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- clock column is a JSON blob typed loosely by the schema; it is always a VectorClock or null
      clock: (row.clock as VectorClock) ?? undefined,
      createdAt: row.createdAt,
      modifiedAt: row.modifiedAt
    }
    return JSON.stringify(payload)
  }

  seedUnclocked(db: DrizzleDb, deviceId: string, queue: SyncQueueManager): number {
    const items = db.select().from(folderConfigs).where(isNull(folderConfigs.clock)).all()
    for (const item of items) {
      const clock = nextLocalClock(db, 'folder_config', item.path, null, deviceId, 'create')
      db.update(folderConfigs).set({ clock }).where(eq(folderConfigs.path, item.path)).run()
      queue.enqueue({
        type: 'folder_config',
        itemId: item.path,
        operation: 'create',
        payload: JSON.stringify({ ...item, clock }),
        priority: 0
      })
    }
    return items.length
  }
}

export const folderConfigHandler = new FolderConfigHandler()
