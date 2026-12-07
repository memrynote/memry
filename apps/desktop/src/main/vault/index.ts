import { dialog } from 'electron'
import { broadcastToAllWindows } from '../lib/window-broadcast'
import type {
  VaultInfo,
  VaultConfig,
  SelectVaultResponse,
  GetVaultsResponse
} from '@memry/contracts/vault-api'
import {
  getCurrentVaultPath,
  setCurrentVaultPath,
  getVaults,
  upsertVault,
  removeVault as removeVaultFromStore,
  findVault,
  touchVault,
  getStoredLocale,
  type StoredVaultInfo
} from '../store'
import {
  initVault,
  isVaultInitialized,
  isValidDirectory,
  hasWritePermission,
  getVaultName,
  readVaultConfig,
  writeVaultConfig,
  invalidateVaultConfigCache,
  countMarkdownFiles,
  getDataDbPath,
  getIndexDbPath
} from './init'
import { normalizeJournalSettings } from './journal-config'
import {
  emitStatusChanged,
  getConfig,
  getStatus,
  isVaultShuttingDown,
  updateStatus
} from './status'
import {
  initDatabase,
  isDataDatabaseCorrupt,
  initIndexDatabase,
  closeAllDatabases,
  runMigrations,
  runIndexMigrations,
  initializeFts,
  initializeFtsTasks,
  initializeFtsInbox,
  getDatabase,
  getIndexDatabase,
  checkIndexHealth,
  type IndexHealth
} from '../database'
import { ensureDefaultTaskProject } from '../database/defaults'
import { detectCorruption } from '../database/fts-rebuild'
import { isSqliteCorruptError } from '../database/sqlite-errors'
import { releaseDatabaseMemory } from '../database/client'
import { offerDataDbRecovery, offerRuntimeDataDbRecovery } from './data-db-recovery-prompt'
import { resolveObsidianVaultOpen } from './obsidian-vault-copy'
import { onDataDbCorruption } from '../database/data-db-corruption-signal'
import { VaultChannels } from '@memry/contracts/ipc-channels'
import { NoteError, NoteErrorCode, VaultError, VaultErrorCode } from '../lib/errors'
import { getWatcher, startWatcher, stopWatcher } from './watcher'
import { recoverStrandedFolderMoves } from './move-directory'
import { installVaultLockFileGuard } from '../vault-locks/files'
import { checkLockedFilesAtOpen } from '../vault-locks/service'
import { watchLockedAttachments } from '../vault-locks/attachment-watch'
import {
  renameJournalsForFormatChange,
  revertJournalRenames,
  type JournalRename
} from './journal-format-migration'
import { flushPendingWritebacks } from '../sync/crdt-writeback'
import { DEFAULT_JOURNAL_DATE_FORMAT } from '@memry/storage-vault'
import { indexVault, rebuildIndex, resetIndexDatabase } from './indexer'
import { healCaseVariantRows } from './case-variant-heal'
import { forgetStrayAttachmentRows } from './stray-attachment-rows'
import { closeActivityLog, openActivityLog } from './activity-log'
import { createLogger } from '../lib/logger'
import { trackMainError, trackMainLog } from '../telemetry/diagnostics'
import { trackMainEvent } from '../telemetry/track'
import { getMainI18n } from '../lib/main-i18n'
import { startSyncRuntime, stopSyncRuntime } from '../sync/runtime'
import { getCrdtProvider } from '../sync/crdt-provider'
import { journalClockEra } from '../sync/journal-clock-era'
import {
  isReconcileFailure,
  rebuildProjections,
  reconcileProjections,
  startProjectionRuntime,
  stopProjectionRuntime
} from '../projections'
import { createNoteDerivedStateProjector } from '../projections/projectors/note-derived-state-projector'
import { createSearchProjector } from '../projections/projectors/search-projector'
import { openPdfDocument } from '../file-text/pdf-host'
import { createNoteFoldProjector, startNoteFold, stopNoteFold } from '../note-fold'
import { createImageEmbeddingProjector } from '../projections/projectors/image-embedding-projector'
import { createEmbeddingProjector } from '../projections/projectors/embedding-projector'
import { createVoiceEmbeddingProjector } from '../projections/projectors/voice-embedding-projector'
import { createInboxStatsProjector } from '../projections/projectors/inbox-stats-projector'
import { createNoteProjectLinksProjector } from '../projections/projectors/note-project-links-projector'
import { createBlockLinkRefsProjector } from '../projections/projectors/block-link-refs-projector'
import { createPortalRefsProjector } from '../projections/projectors/portal-refs-projector'
import { createFileTextProjector } from '../projections/projectors/file-text-projector'
import { fileTextNoteChanged, startFileTextExtraction, stopFileTextExtraction } from '../file-text'
import { PropertyDefinitionsService } from './property-definitions'
import { getSetting, setSetting } from '../database/queries/settings'
import { migrateSettingsToConfig } from './settings-cache'
import { readCalloutTypes } from '../settings/callout-types-store'
import { readPreferences } from './vault-preferences'
import { readVaultIcon } from './vault-icon'
import {
  ensureSandboxVault,
  getSandboxInfo,
  isSandboxPath,
  sandboxNeedsGeneration
} from './sandbox'
import { markSyncIneligible } from '@memry/sync-client/sync-eligibility'
import { createPhaseTimer } from '../lib/phase-timer'
import {
  applyProjectFrontmatterBackfill,
  snapshotProjectFrontmatterBackfill
} from './backfill-project-frontmatter'
import {
  migrateNestedPropertiesToRoot,
  ROOT_PROPERTIES_MIGRATION_DONE,
  ROOT_PROPERTIES_MIGRATION_KEY
} from './root-properties-migration'
import { promoteSpatialCanvas } from '../settings/promote-spatial-canvas'
import { flipOpenPagesInNewTabDefault } from '../settings/flip-open-pages-in-new-tab'
import { migrateTemplateFilesToDb } from './templates-migration'
import { reindexCodeLinks } from './code-link-reindex'
import { reindexNoteCovers } from './note-cover-reindex'
import { reindexNoteTaskIds } from './note-task-ids-reindex'
import { reindexInlineTags } from './inline-tag-reindex'
import { backfillHeaderTagFlags } from './header-tag-backfill'
import { backfillNoteNames } from './note-names-backfill'
import { convergeTagIdentity } from '../tags/converge-identity'
import { resumeFieldRename } from '../tags/schema/field-rename'
import { resumeTagRename } from '../tags/rename-tag'
import { reconcileCanvasFiles } from '../canvas/reconcile'
import { pruneNoteCanvasStash, resumeNoteCanvasRemovals } from '../canvas/note-owned'
import { configureLazyAgentServices } from '../agent/lazy-services'
import { registerLazyAgentHandlers, unregisterLazyAgentHandlers } from '../ipc/agent-lazy-handlers'
import type { AgentHandle } from '../agent/bootstrap'

const logger = createLogger('Vault')

let agentHandle: AgentHandle | null = null
let agentStartupPromise: Promise<void> | null = null
/**
 * Whether the MCP lifecycle owns a listening server for the current vault.
 *
 * The MCP server comes up before the agent runtime and survives a startAgent()
 * failure, so teardown cannot be keyed on agentHandle: the server outlives it,
 * and its tool closures hold this vault's data/index database handles.
 *
 * Tracked here rather than read back from the lifecycle module so closeVault()
 * does not have to import that module — and the MCP SDK and every vault tool it
 * pulls in — on the quit path of a user who never touched the agent.
 */
let agentMcpStarted = false

/**
 * How long stopVaultAgentServices() waits for an in-flight agent start before
 * tearing down without it.
 *
 * Derived from the shutdown budget, not picked for roundness: closeVault() is
 * the last step of the `before-quit` chain in main/index.ts, which force-exits
 * the app after 5000ms. flushAllWindows() ahead of it can already spend 2000ms
 * (flushWindow's default per-window timeout), and after this wait closeVault()
 * still has to stop the watcher, drain projections, stop the sync runtime and
 * close the databases. Claiming a third of the ~3000ms remainder keeps this
 * step from ever being the one that blows the budget.
 *
 * It is a backstop, not a throttle: a healthy start is a localhost HTTP bind,
 * one keychain read, a KDF and a few SQLite statements — orders of magnitude
 * under this — so the timeout only fires when the start is genuinely wedged.
 */
const AGENT_STARTUP_TEARDOWN_WAIT_MS = 1000
/** See `isVaultSwitchInProgress`. */
let switchInProgress = false
/**
 * Tail of the vault lifecycle queue. Main holds one vault at a time, so a
 * select/close/remove that started while another was still closing or opening
 * interleaved the two: e.g. switch B closes A, switch C closes nothing, opens C,
 * then B opens over C's live databases. Each lifecycle operation runs only
 * after the previous one settled.
 */
let vaultLifecycleTail: Promise<unknown> = Promise.resolve()

/**
 * True while `switchVault` closes one vault and opens the next. The status in
 * that gap reads `isOpen: false`, which is not "no vault": main-process
 * listeners that react to a closed vault (the window shrinking to the picker)
 * check this and wait for the switch to settle.
 */
export function isVaultSwitchInProgress(): boolean {
  return switchInProgress
}

function runVaultLifecycleOperation<T>(operation: () => Promise<T>): Promise<T> {
  const run = vaultLifecycleTail.then(operation, operation)
  vaultLifecycleTail = run.catch(() => undefined)
  return run
}

/**
 * Show native folder picker dialog
 */
async function showFolderPicker(): Promise<string | null> {
  const t = getMainI18n().getFixedT(null, 'system')
  const result = await dialog.showOpenDialog({
    properties: ['openDirectory', 'createDirectory'],
    title: t('dialog.vault.title'),
    buttonLabel: t('dialog.vault.button')
  })

  if (result.canceled || result.filePaths.length === 0) {
    return null
  }

  return result.filePaths[0]
}

/**
 * Show the native folder picker to the renderer (used by the multi-vault
 * linking picker to choose where adopted vaults are stored on disk).
 */
export const pickVaultFolder = (): Promise<string | null> => showFolderPicker()

/**
 * Validate a vault path
 */
function validateVaultPath(vaultPath: string): void {
  if (!isValidDirectory(vaultPath)) {
    throw new VaultError('Selected path is not a valid directory', VaultErrorCode.INVALID_PATH)
  }

  if (!hasWritePermission(vaultPath)) {
    throw new VaultError(
      'No write permission for selected directory',
      VaultErrorCode.PERMISSION_DENIED
    )
  }
}

/**
 * Convert stored vault info to VaultInfo interface
 */
function toVaultInfo(stored: StoredVaultInfo): VaultInfo {
  const isMissing = !isValidDirectory(stored.path)
  return {
    path: stored.path,
    name: stored.name,
    noteCount: stored.noteCount,
    taskCount: stored.taskCount,
    lastOpened: stored.lastOpened,
    isDefault: stored.isDefault,
    vaultUuid: stored.vaultUuid,
    isMissing,
    // Read from the vault's own config.json, so the sidebar can paint a vault it
    // has not opened. `readPreferences` never throws and falls back to the
    // default accent for vaults written before preferences moved to disk.
    accentColor: isMissing ? undefined : readPreferences(stored.path).accentColor,
    // Same source and the same fallback: no stored icon draws the default one.
    icon: isMissing ? undefined : (readVaultIcon(stored.path)?.value ?? undefined)
  }
}

/**
 * Create VaultInfo for a vault path
 */
export function createVaultInfo(vaultPath: string): VaultInfo {
  const config = readVaultConfig(vaultPath)
  const noteCount = countMarkdownFiles(vaultPath, config.excludePatterns)
  const existingVault = findVault(vaultPath)

  return {
    path: vaultPath,
    name: getVaultName(vaultPath),
    noteCount,
    taskCount: existingVault?.taskCount ?? 0,
    lastOpened: new Date().toISOString(),
    isDefault: existingVault?.isDefault ?? getVaults().length === 0,
    vaultUuid: existingVault?.vaultUuid
  }
}

/**
 * Index recovered event data
 */
export interface IndexRecoveredEvent {
  reason: IndexHealth
  filesIndexed: number
  duration: number
}

/**
 * Emit index recovered event to all windows.
 * Sent after automatic recovery from corrupt or missing index.
 */
export function emitIndexRecovered(event: IndexRecoveredEvent): void {
  // Automatic recovery from a corrupt index or a failed index migration is
  // user-visible data-corruption recovery — count it, at `warn`.
  //
  // `missing` is not that. `checkIndexHealth` reports it when index.db is simply
  // not on disk, which is the expected first open of a vault: fresh install,
  // newly linked device, or a user who deleted the file. The index is a fully
  // derived cache — data.db and the markdown are untouched — so rebuilding it is
  // the healthy path, with no user impact. Logged at `warn` it landed in the
  // error dashboard and, spread across ~24 installs, read as the most widespread
  // problem in the release while being no problem at all. Still emitted, with the
  // same action and errorCode, so the event stays queryable; only the level moves.
  const level = event.reason === 'missing' ? 'info' : 'warn'
  trackMainLog(level, {
    scope: 'vault',
    action: 'index_recovered',
    errorCode: event.reason,
    metrics: { durationMs: event.duration, itemCount: event.filesIndexed }
  })
  broadcastToAllWindows(VaultChannels.events.INDEX_RECOVERED, event)
}

/**
 * Rebuild the full-text indexes when — and only when — fts5 says they are corrupt.
 *
 * Derived state only. `fts_notes` lives in the index DB; `fts_tasks` and
 * `fts_inbox` live in data.db but are projections of the `tasks` / `inbox_items`
 * rows beside them. Every one of the three is dropped, re-created and
 * repopulated from `note_cache` plus the markdown on disk, so a repair costs a
 * re-index and cannot lose anything the user wrote. No vault file, no
 * user-authored row and no schema is touched.
 *
 * The verdict is re-taken here with fts5's own integrity check rather than
 * trusting the caller's suspicion: a rebuild is expensive, and a lock or a
 * one-off read failure must not buy the user one (#1585).
 */
async function repairCorruptFtsIndexes(vaultPath: string): Promise<void> {
  // The callers are backgrounded, so this can land after a vault switch or
  // during shutdown — both of which close the databases underneath it.
  if (isVaultShuttingDown() || getStatus().path !== vaultPath) {
    return
  }

  try {
    const corruptTables = detectCorruption(getIndexDatabase(), getDatabase())
    if (corruptTables.length === 0) {
      logger.info('FTS integrity check found nothing to repair')
      return
    }

    logger.warn('Rebuilding corrupt FTS indexes', { tables: corruptTables })

    const startedAt = Date.now()
    const results = await rebuildProjections(['search'])
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- untyped external object narrowed to a loose record; members are checked before use
    const rebuilt = results.search as { notes: number } | undefined

    emitIndexRecovered({
      reason: 'fts_corrupt',
      filesIndexed: rebuilt?.notes ?? 0,
      duration: Date.now() - startedAt
    })
  } catch (error) {
    // rebuildProjections reads the real `tasks` and `inbox_items` tables in
    // data.db to repopulate the index. A corruption error from that read is
    // data.db being malformed, not a damaged search index — filing it as
    // `fts_index_repair` sent the last sweep looking at fts5 for a fault that
    // was never there.
    const action = isDataDatabaseCorrupt() ? 'data_db_corrupt' : 'fts_index_repair'
    logger.error(`FTS index repair failed (${action}):`, error)
    trackMainError('vault', action, error)
  }
}

/**
 * Report every projector that failed its reconcile pass, and repair the one
 * failure the app can fix by itself.
 *
 * `runReconcilePass` now isolates projectors instead of abandoning the pass at
 * the first throw, so failures arrive as records instead of a rejection. They
 * still have to reach telemetry under the same action name — that is the signal
 * this whole class of problem was found through.
 */
async function reportAndRepairReconcileFailures(
  vaultPath: string,
  results: Record<string, unknown>
): Promise<void> {
  let sawCorruption = false

  for (const outcome of Object.values(results)) {
    if (!isReconcileFailure(outcome)) {
      continue
    }

    logger.error(`Projection reconcile failed: ${outcome.projector}`, outcome.error)
    trackMainError('vault', 'projection_reconcile', outcome.error)
    sawCorruption = sawCorruption || isSqliteCorruptError(outcome.error)
  }

  if (sawCorruption) {
    await repairCorruptFtsIndexes(vaultPath)
  }
}

/**
 * The in-flight open-time index build, so closeVault() can stop it and wait it
 * out before tearing down the databases it reads and writes.
 */
let backgroundIndexBuild: Promise<void> | null = null
let backgroundIndexBuildCancelled = false

/**
 * Stop the in-flight open-time index build and wait it out.
 *
 * Two callers need this before they touch the index database: closeVault(),
 * because teardown must not close better-sqlite3 handles under a running walk,
 * and manual/structural rebuilds, because resetIndexDatabase() closes and
 * recreates that same DB mid-walk — two concurrent passes interleave status
 * writes and spam unique-constraint errors. A cancelled build is resumable by
 * construction: the next open re-runs the walk and skips cached paths.
 */
async function stopBackgroundIndexBuild(): Promise<void> {
  backgroundIndexBuildCancelled = true
  if (backgroundIndexBuild) {
    await backgroundIndexBuild
    backgroundIndexBuild = null
  }
}

interface BackgroundIndexBuildInput {
  vaultPath: string
  dataDb: ReturnType<typeof getDatabase>
  indexHealth: IndexHealth
  forcePaths: string[]
  /** Non-null when openVault reset the index DB and a recovery event is owed. */
  recoveredReason: IndexHealth | 'migration_failed' | null
  /**
   * Settles once locked files changed or removed while the app was closed are
   * restored. Awaited before `replayMissedRemovals`, so a removed locked note
   * is back on disk before the scan could take it for a delete (#2606).
   */
  lockedFilesChecked: Promise<void>
}

/**
 * The open-time index pass, off the blocking path (#1832).
 *
 * Walks the vault and indexes every file not already in the cache — fast on an
 * existing vault whose index is current (every path is skipped), the full build
 * after a reset. Runs with `isIndexing` still set, so the embedding projector
 * keeps deferring, and ends the indexing window exactly where the old awaited
 * code did: after the walk and the project-frontmatter backfill.
 *
 * Never throws. Cooperatively cancelled via `backgroundIndexBuildCancelled`
 * (checked per file inside indexVault, and between phases here): closeVault()
 * flips the flag and awaits the promise, so the walk stops within one file's
 * work and never races the database teardown. A cancelled or crashed build is
 * resumable by construction — the next open runs the same walk and skips the
 * paths already cached.
 */
async function runBackgroundIndexBuild(input: BackgroundIndexBuildInput): Promise<void> {
  const { vaultPath, dataDb, indexHealth, recoveredReason, forcePaths, lockedFilesChecked } = input
  const startedAt = Date.now()
  // getStatus().path stays vaultPath for the whole build: closeVault() nulls
  // it only after awaiting this promise, and a vault switch closes first.
  const isStale = (): boolean =>
    backgroundIndexBuildCancelled || isVaultShuttingDown() || getStatus().path !== vaultPath

  await lockedFilesChecked
  if (isStale()) return

  // First, to tick each day before the sync runtime's first pull can apply a
  // peer's delete over it.
  try {
    await getWatcher().replayMissedJournalEdits()
  } catch (error) {
    logger.error('Replaying journal edits made while the app was closed failed:', error)
    trackMainError('vault', 'replay_missed_journal_edits', error)
  }
  if (isStale()) return

  try {
    await healCaseVariantRows(vaultPath)
  } catch (error) {
    logger.error('Dropping case-variant copies of notes and folders failed:', error)
    trackMainError('vault', 'case_variant_heal', error)
  }
  if (isStale()) return

  // Before the removal replay, so it never sees a stray row: one whose file
  // went missing would be taken for a delete there.
  try {
    await forgetStrayAttachmentRows(vaultPath)
  } catch (error) {
    logger.error('Dropping note rows made of attachment files failed:', error)
    trackMainError('vault', 'stray_attachment_rows', error)
  }
  if (isStale()) return

  // Before the removal replay, which would take the files a failed folder move
  // left in its hidden staging directory for deletes (#5695).
  try {
    await recoverStrandedFolderMoves(vaultPath)
  } catch (error) {
    logger.error('Putting back the entries of a failed folder move failed:', error)
    trackMainError('vault', 'recover_folder_moves', error)
  }
  if (isStale()) return

  // Before the walk: a file renamed or moved while closed pairs with its
  // missing old path here and keeps its id. The walk would index the new path
  // under a fresh id, and the old id's delete would sync (#3013).
  try {
    await getWatcher().replayMissedRemovals()
  } catch (error) {
    logger.error('Replaying removals made while the app was closed failed:', error)
    trackMainError('vault', 'replay_missed_removals', error)
  }
  if (isStale()) return

  try {
    // Indexes every new/missing note; skips files already in cache, so this is
    // fast for subsequent opens of an up-to-date vault.
    const result = await indexVault(vaultPath, {
      shouldStop: isStale,
      ...(forcePaths.length > 0 ? { forcePaths } : {}),
      activity: recoveredReason ? 'rebuild' : 'scan'
    })
    if (result.cancelled || isStale()) return

    // The open-time lock check resolves notes through the index, so on an
    // empty or reset index it skipped every locked note. Re-run it now that
    // the walk has indexed them (#2978).
    if (result.indexed > 0) {
      await checkLockedFilesAtOpen().catch((err: unknown) =>
        logger.warn('Re-checking locked files after the index walk failed', err)
      )
      if (isStale()) return
    }

    if (forcePaths.length > 0 && result.errors === 0) {
      setSetting(dataDb, ROOT_PROPERTIES_MIGRATION_KEY, ROOT_PROPERTIES_MIGRATION_DONE)
    }

    if (recoveredReason) {
      // Notify renderer about recovery
      emitIndexRecovered({
        reason: recoveredReason,
        filesIndexed: result.indexed,
        duration: Date.now() - startedAt
      })
    } else if (indexHealth === 'fts_corrupt') {
      // After indexVault, so the rebuild reads a populated note_cache.
      await repairCorruptFtsIndexes(vaultPath)
    }
  } catch (error) {
    logger.error('Indexing failed:', error)
    trackMainError('vault', 'index_on_open', error)
    // Continue anyway - watcher will pick up files
  }

  if (isStale()) return

  // Write the snapshotted project links into note frontmatter. Here because
  // this is the first point the index cache `setEntityProperties` resolves
  // entities through is populated, and still inside the indexing window, so
  // the embedding projector defers the notes it rewrites instead of embedding
  // each one inline (#803).
  try {
    await applyProjectFrontmatterBackfill(dataDb)
  } catch (error) {
    logger.error('Project frontmatter backfill failed:', error)
    trackMainError('vault', 'project_frontmatter_backfill', error)
  }

  if (isStale()) return

  await reindexCodeLinks({ dataDb, getIndexDb: getIndexDatabase, vaultPath, shouldStop: isStale })

  if (isStale()) return

  await reindexNoteCovers({ dataDb, getIndexDb: getIndexDatabase, vaultPath, shouldStop: isStale })

  if (isStale()) return

  await reindexNoteTaskIds({ dataDb, getIndexDb: getIndexDatabase, vaultPath, shouldStop: isStale })

  if (isStale()) return

  await reindexInlineTags({ dataDb, getIndexDb: getIndexDatabase, vaultPath, shouldStop: isStale })

  if (isStale()) return

  await backfillHeaderTagFlags({ getIndexDb: getIndexDatabase, vaultPath, shouldStop: isStale })

  if (isStale()) return

  await backfillNoteNames({ getIndexDb: getIndexDatabase, vaultPath, shouldStop: isStale })

  if (isStale()) return

  try {
    convergeTagIdentity(dataDb, getIndexDatabase())
  } catch (error) {
    logger.error('Tag identity convergence failed:', error)
    trackMainError('vault', 'tag_identity_converge', error)
  }

  try {
    await resumeFieldRename(dataDb)
  } catch (error) {
    logger.error('Resuming a field rename failed:', error)
    trackMainError('vault', 'field_rename_resume', error)
  }

  try {
    const resumed = await resumeTagRename(getIndexDatabase(), dataDb)
    if (resumed && resumed.failedNoteIds.length > 0) {
      logger.warn('A resumed tag rename could not write some notes', {
        failedNoteIds: resumed.failedNoteIds
      })
    }
  } catch (error) {
    logger.error('Resuming a tag rename failed:', error)
    trackMainError('vault', 'tag_rename_resume', error)
  }

  if (isStale()) return

  updateStatus({
    isIndexing: false,
    indexProgress: 100,
    indexBuilt: undefined,
    indexTotal: undefined
  })
  // The walk just pulled the whole vault through both page caches; nothing
  // afterwards needs most of those pages hot.
  releaseDatabaseMemory()

  // After the walk, so reading PDFs and images never competes with it.
  startFileTextExtraction(vaultPath)

  void reconcileProjections()
    .then((results) => reportAndRepairReconcileFailures(vaultPath, results))
    .catch((error: unknown) => {
      logger.error('Background projection reconcile failed:', error)
      trackMainError('vault', 'projection_reconcile', error)
    })
    // Reconcile (embedding backfill) is the other open-time burst. A no-op on
    // connections closed meanwhile.
    .finally(releaseDatabaseMemory)
}

/**
 * Open a vault: initialize structure, run migrations, start database, index notes
 */
async function openVault(vaultPath: string): Promise<void> {
  const timer = createPhaseTimer()
  // Start from disk, never from whatever the previously open vault left behind.
  invalidateVaultConfigCache()

  // Initialize vault structure if needed
  if (!isVaultInitialized(vaultPath)) {
    initVault(vaultPath)
  }

  // Get database paths
  const dataDbPath = getDataDbPath(vaultPath)
  const indexDbPath = getIndexDbPath(vaultPath)

  // Take the verdict on data.db here, once, while it is still attributable.
  // Left unchecked, a malformed data.db is reported a dozen times over by
  // whichever handlers happen to read it first, and never names the file.
  // SQLITE_CORRUPT from migrations or init is the same signal as quick_check.
  let corruptOpenError: Error | null = null
  try {
    runMigrations(dataDbPath)
    timer.mark('dataMigrations')
    initDatabase(dataDbPath)
    timer.mark('dataDbInit')
  } catch (error) {
    if (!isSqliteCorruptError(error) || !(error instanceof Error)) throw error
    corruptOpenError = error
  }
  if (corruptOpenError !== null || isDataDatabaseCorrupt()) {
    logger.error('data.db failed its integrity check — reads against it will fail')
    trackMainError(
      'vault',
      'data_db_corrupt',
      corruptOpenError ?? new Error('data.db failed PRAGMA quick_check')
    )
    const recovered = await offerDataDbRecovery(dataDbPath)
    if (!recovered && corruptOpenError !== null) throw corruptOpenError
  }
  // Registered after the open-time verdict so one corruption is never offered twice.
  onDataDbCorruption(offerRuntimeDataDbRecovery)
  timer.mark('quickCheck')

  // The CRDT store is scoped to this vault's uuid, which lives in the data DB
  // just opened — main's bootstrap call runs before any vault exists and
  // deliberately defers, so this is the call that actually opens the store.
  // Not awaited: it pays for a preflight child process, and the vault must not
  // wait on it. Editors that raced it rebind on the PROVIDER_READY broadcast.
  // The path is passed because the vault status does not carry it yet (it is
  // set further down), and the ready broadcast has to name this vault.
  void getCrdtProvider()
    .initPersistence(vaultPath)
    .catch((error: unknown) => logger.warn('CRDT persistence init failed (non-fatal):', error))

  // Create FTS5 virtual tables for tasks and inbox in data.db
  const dataDb = getDatabase()
  initializeFtsTasks(dataDb)
  initializeFtsInbox(dataDb)

  // Before the watcher can observe an outside edit, so every journal edit this
  // build observes is dated in its era (`recoverDirtyJournals`).
  journalClockEra(dataDb)

  // Ensure task infrastructure expected by new vaults exists.
  ensureDefaultTaskProject(dataDb)

  // Migrate settings: config.json ↔ SQLite cache
  migrateSettingsToConfig(dataDb, vaultPath, getStoredLocale())

  // The markdown parser decides what is a callout from these, so they load
  // before any note is opened or seeded (#3207).
  readCalloutTypes(dataDb)

  // One-time: clear a collateral `spatialCanvas: false` left by pre-M7 writes.
  promoteSpatialCanvas(dataDb)

  // One-time: clear the collateral `openPagesInNewTab: true` left by writes made
  // while that was the default. Must follow migrateSettingsToConfig, which is
  // what settles config.json as the source of truth for this field.
  flipOpenPagesInNewTabDefault(dataDb, vaultPath)

  // One-time import of pre-sync template files into the data DB. Settings
  // guarded, so deleted templates are never resurrected.
  migrateTemplateFilesToDb(dataDb, vaultPath)

  // Canvases are `.excalidraw` files in the vault: migrate any pre-file
  // encrypted snapshot, and adopt documents that arrived with the folder (USB,
  // git, Dropbox). Never blocks the open — a canvas failure must not cost the
  // user their notes.
  void reconcileCanvasFiles(dataDb, vaultPath)
    .catch((error: unknown) => {
      logger.error('Canvas file reconcile failed:', error)
    })
    // After reconcile, which may move the documents it stashes. A note whose
    // removal a crash cut short takes its whiteboards with it now (#6703).
    .then(() => resumeNoteCanvasRemovals(dataDb))
    .catch((error: unknown) => {
      logger.error('Resuming note canvas removals failed:', error)
    })
  // A whiteboard deleted with its note comes back only within the grace period
  // its images are kept for (#6668).
  pruneNoteCanvasStash(vaultPath)

  // Snapshot pre-frontmatter project links BEFORE the projection runtime can
  // reconcile any of them away. Only data.db is needed to read them; the write
  // half runs once the index cache is up (see below).
  snapshotProjectFrontmatterBackfill(dataDb)
  timer.mark('dataSetup')

  // Check index database health before proceeding
  const indexHealth: IndexHealth = checkIndexHealth(indexDbPath)
  timer.mark('indexHealth')
  if (indexHealth !== 'healthy') {
    logger.warn(`Index health check: ${indexHealth}`)
  }

  // 'fts_corrupt' says the index DB file itself is sound and only the fts5
  // search index inside it is unreadable. Deleting the whole file for that
  // would also throw away every note embedding, which is minutes of CPU the
  // user does not owe — it opens normally and is repaired in place below.
  const needsFullIndexRebuild = indexHealth !== 'healthy' && indexHealth !== 'fts_corrupt'

  // Initialize property definitions service BEFORE indexing
  // so getPropertyType() finds correct types during note sync
  const propDefService = PropertyDefinitionsService.init(vaultPath)

  startProjectionRuntime([
    createNoteDerivedStateProjector(() => vaultPath),
    createSearchProjector(
      () => vaultPath,
      () => void repairCorruptFtsIndexes(vaultPath)
    ),
    createEmbeddingProjector(
      () => vaultPath,
      () => getStatus().isIndexing
    ),
    createImageEmbeddingProjector(() => vaultPath, openPdfDocument),
    createVoiceEmbeddingProjector(() => vaultPath),
    createInboxStatsProjector(),
    createNoteProjectLinksProjector(),
    createPortalRefsProjector(),
    createBlockLinkRefsProjector(),
    createFileTextProjector(fileTextNoteChanged),
    createNoteFoldProjector()
  ])

  // Set the vault path before indexing so getConfig() (and the journal-config
  // holder) resolve the real config.json instead of the closed-vault fallback —
  // otherwise the initial index uses default journal config + empty excludes.
  updateStatus({ isIndexing: true, indexProgress: 0, path: vaultPath })

  // Before the watcher and the background walk, which both record into it.
  openActivityLog(vaultPath)
  timer.mark('projections')

  // The file walk must not block the open (#1832: measured ~72.5s per 1,000
  // notes, fully blocking first open). The awaited work below only guarantees
  // an initialized index DB — cheap, no file walk — so the vault opens against
  // whatever index exists; runBackgroundIndexBuild() repopulates it after
  // isOpen, with progress on the existing index-progress plumbing.
  let recoveredReason: IndexHealth | 'migration_failed' | null = null
  let migratedRootPropertyPaths: string[] = []
  try {
    if (needsFullIndexRebuild) {
      // Index is corrupt or missing — reset the DB file now so every consumer
      // sees a healthy (empty) index, and let the background build repopulate
      // it from the source files.
      logger.warn(`Index ${indexHealth}, resetting index database for rebuild...`)
      resetIndexDatabase(indexDbPath)
      recoveredReason = indexHealth
    } else {
      // Index is healthy - try to run migrations
      try {
        runIndexMigrations(indexDbPath)
        initIndexDatabase(indexDbPath)
        initializeFts(getIndexDatabase())
      } catch (migrationError) {
        // Migration failed (e.g., table already exists) - rebuild index from scratch
        logger.error('Migration failed, resetting index database:', migrationError)
        resetIndexDatabase(indexDbPath)
        recoveredReason = 'migration_failed'
      }
    }

    // Reload property definitions into DB cache before indexing
    // so getPropertyType() finds correct types during note sync
    await propDefService.reload()

    const migrationState = getSetting(dataDb, ROOT_PROPERTIES_MIGRATION_KEY)
    if (migrationState !== ROOT_PROPERTIES_MIGRATION_DONE) {
      const pendingPaths = pendingRootPropertyPaths(migrationState)
      const migration = await migrateNestedPropertiesToRoot(vaultPath, {
        excludePatterns: readVaultConfig(vaultPath).excludePatterns
      })
      migratedRootPropertyPaths = [
        ...new Set([...pendingPaths, ...(migration.migratedPaths ?? [])])
      ]
      if (migration.deferred === 0 && migration.failed === 0) {
        setSetting(
          dataDb,
          ROOT_PROPERTIES_MIGRATION_KEY,
          migratedRootPropertyPaths.length > 0
            ? JSON.stringify({ paths: migratedRootPropertyPaths })
            : ROOT_PROPERTIES_MIGRATION_DONE
        )
      } else if (migratedRootPropertyPaths.length > 0) {
        // Preserve paths already written before a partial pass failed. The
        // next open will retry both the write and the cache refresh.
        setSetting(
          dataDb,
          ROOT_PROPERTIES_MIGRATION_KEY,
          JSON.stringify({ paths: migratedRootPropertyPaths })
        )
      } else {
        logger.warn('Root property migration will retry on the next vault open', migration)
      }
    }
  } catch (error) {
    logger.error('Index database init failed:', error)
    trackMainError('vault', 'index_on_open', error)
    // Continue anyway - watcher will pick up files
  }
  timer.mark('indexDb')

  // After the index DB is open: it prunes expired fold chunks from that DB. The
  // fold projector reads the service lazily, so nothing misses it before now.
  startNoteFold()

  // Start file watcher for external changes. Ahead of the background build:
  // ignoreInitial keeps startup quiet, and edits made while the build walks the
  // vault must not be missed. Watcher, sync apply and the walker all upsert the
  // cache keyed by path (the walker skips paths already cached), so the three
  // can interleave without duplicating entries.
  installVaultLockFileGuard()
  await startWatcher(vaultPath)
  timer.mark('watcher')

  // Mark the vault open BEFORE the sync runtime starts: the engine's first
  // fullSync on a freshly provisioned (downloaded or linked) vault writes
  // notes/journals to disk via the current vault path — which throws "No vault
  // is currently open" if the status isn't set yet.
  //
  // Vault-open must NOT wait on embeddings: the renderer only needs the index
  // to render. Embedding is deferred out of the indexing pass — the embedding
  // projector no-ops while isIndexing and records the note ids — so the ~210MB
  // model load + per-note CPU inference never runs on the blocking path (this
  // stranded imported vaults on the picker for minutes; #803). The background
  // index build's tail runs reconcileProjections() to embed those
  // deferred/missing notes; a slow or failed model load can no longer block open.
  updateStatus({
    isOpen: true,
    path: vaultPath,
    error: null
  })
  timer.mark('statusOpen')
  logger.info('Vault open timing', timer.summary())

  // Locked files edited or removed while the app was closed get their locked
  // text back, and every lock is re-applied on disk (#2606).
  const lockedFilesChecked = checkLockedFilesAtOpen().catch((err: unknown) =>
    logger.warn('Checking locked files at vault open failed', err)
  )

  // Kick the file walk after isOpen so its tail (backfill, reconcile) runs
  // against an open vault, exactly like the old post-open reconcile call did.
  // The handle lets closeVault() stop the walk and wait it out before it tears
  // the databases down underneath it.
  backgroundIndexBuildCancelled = false
  backgroundIndexBuild = runBackgroundIndexBuild({
    vaultPath,
    dataDb,
    indexHealth,
    recoveredReason,
    forcePaths: migratedRootPropertyPaths,
    lockedFilesChecked
  })

  // Register the agent IPC handlers before the sync runtime starts: agent chat
  // does not depend on sync, and if startSyncRuntime throws or stalls the agent
  // handlers would otherwise never register, leaving the pane stuck on
  // "Loading agent chat..." with "No handler registered".
  configureLazyAgentServices(startVaultAgentServices)
  registerLazyAgentHandlers()

  // Detached on purpose (#1830): startSyncRuntime awaits the engine's first
  // fullSync, and on a fresh device with a big vault that is every record page
  // and every cold CRDT batch — minutes on the open/select IPC promise. The
  // vault is usable the moment the index is up; notes stream in behind it and
  // the renderer follows along via note events + INITIAL_SYNC_PROGRESS.
  //
  // Failure handling is NOT weakened by the detach: startSyncRuntime resolves
  // null on every failure it knows about (policy skips, vault-key recovery
  // prompts, sync_error telemetry, engine.start's own initial-sync catch), so
  // this promise rejecting means a bug upstream of those guards — surface it
  // rather than let it become an unhandled rejection. A close/switch during
  // the detached start is safe: stopSyncRuntime awaits the in-flight start
  // before tearing anything down.
  // The sandbox is local-only: it holds generated demo content, and syncing it
  // would put that content into the user's account.
  if (isSandboxPath(vaultPath)) {
    markSyncIneligible()
    // With no CRDT store, an editor that opened before this verdict waits
    // unseeded for it.
    void getCrdtProvider()
      .settleUnwiredEditorDocs()
      .catch((error: unknown) => logger.warn('Seeding the waiting editor docs failed:', error))
    return
  }
  void startSyncRuntime().catch((error: unknown) => {
    logger.error('Sync runtime start failed after vault open:', error)
    trackMainError('vault', 'sync_runtime_start', error)
  })
}

function pendingRootPropertyPaths(value: string | null): string[] {
  if (!value || value === ROOT_PROPERTIES_MIGRATION_DONE) return []
  try {
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- JSON.parse is untyped; paths is checked with Array.isArray and filtered to strings
    const parsed = JSON.parse(value) as { paths?: unknown }
    return Array.isArray(parsed.paths)
      ? parsed.paths.filter((path): path is string => typeof path === 'string')
      : []
  } catch {
    return []
  }
}

/**
 * Select a vault (show folder picker if no path provided)
 */
export async function selectVault(input: { path?: string }): Promise<SelectVaultResponse> {
  try {
    const picked = input.path ?? (await showFolderPicker())

    if (!picked) {
      return { success: false, vault: null, error: 'No folder selected' }
    }

    // The folder picker, the Obsidian prompt and its copy stay outside the
    // queue: a dialog left open must not hold up a close or quit.
    const vaultPath = await resolveObsidianVaultOpen(picked)
    if (!vaultPath) {
      return { success: false, vault: null, error: 'No folder selected' }
    }

    return await runVaultLifecycleOperation(() => replaceOpenVault(vaultPath))
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Failed to select vault'
    // The error envelope below is the only signal the IPC layer sees — the
    // handler never observes a throw — so report the failure here.
    trackMainError('vault', 'open', error)
    updateStatus({ error: message })
    return { success: false, vault: null, error: message }
  }
}

/** Close the open vault and open `vaultPath`. Runs inside the lifecycle queue. */
async function replaceOpenVault(vaultPath: string): Promise<SelectVaultResponse> {
  // Validate the path
  validateVaultPath(vaultPath)

  // Close current vault if open
  if (getStatus().isOpen) {
    await closeOpenVault()
  }

  // Open the vault
  await openVault(vaultPath)

  // Create vault info
  const vaultInfo = createVaultInfo(vaultPath)

  // The sandbox stays out of the vault list and out of "last vault", so a
  // relaunch lands back on the user's own vault and the way back is known.
  if (isSandboxPath(vaultPath)) return { success: true, vault: vaultInfo }

  // Stamp the server vault uuid so the account vault directory can match
  // this vault without opening its data.db (best-effort: re-stamps next open)
  try {
    const { getOrCreateVaultUuid } = await import('../agent/storage/vault-id')
    const { getDatabase: getClientDatabase } = await import('../database/client')
    vaultInfo.vaultUuid = getOrCreateVaultUuid(getClientDatabase())
  } catch (err) {
    // vault opened without a data db (or uuid minting failed) — the registry
    // keeps any previously stored uuid (createVaultInfo carries it forward),
    // but a first-time stamp failure leaves this vault unmatched in the
    // account directory, so make it visible instead of swallowing it.
    logger.warn('Vault uuid stamp failed; account-directory match may be stale', {
      vaultPath,
      error: err instanceof Error ? err.message : String(err)
    })
  }

  // Store in electron-store
  setCurrentVaultPath(vaultPath)
  upsertVault(vaultInfo)
  touchVault(vaultPath)

  return { success: true, vault: vaultInfo }
}

/**
 * Update vault configuration.
 * If excludePatterns change, the file watcher is restarted with the new patterns.
 */
/**
 * A full index pass runs with `isIndexing` set, and the embedding projector
 * defers every note it sees in that window instead of embedding it inline, to
 * keep the model load off the blocking path (#803). Only `openVault` reconciled
 * afterwards, so notes touched by a manual reindex or a structural config
 * rebuild kept a stale (or missing) vector — and their ids sat in the
 * projector's deferred set — until the next vault open.
 *
 * Backgrounded and scoped to the embedding projector: the caller must never
 * wait on a model load, and `stopProjectionRuntime` aborts the pass, so this
 * cannot hold vault close open.
 */
function drainDeferredEmbeddings(): void {
  void reconcileProjections(['embedding']).catch((error: unknown) => {
    logger.error('Deferred embedding drain failed:', error)
    trackMainError('vault', 'projection_reconcile', error)
  })
}

export async function updateConfig(rawUpdates: Partial<VaultConfig>): Promise<VaultConfig> {
  const vaultPath = getStatus().path
  if (!vaultPath) {
    throw new VaultError('No vault is currently open', VaultErrorCode.NOT_INITIALIZED)
  }

  const oldConfig = getConfig()
  const updates = normalizeJournalSettings(rawUpdates)
  const renameJournals = journalFormatChange(oldConfig, updates)

  // Journal files move to their new names before the new format is written.
  // The watcher is off for the whole of it: it classifies paths with whatever
  // config is current, so the unlink of an old name could be read as a journal
  // deletion and synced as one. Pending write-backs land first, at the old
  // paths they were computed for. Restarting after the renames replays nothing
  // (`ignoreInitial`), and the rebuild below re-indexes every moved file.
  let watcherPaused = false
  let movedJournals: JournalRename[] = []
  if (renameJournals) {
    await flushPendingWritebacks()
    watcherPaused = getWatcher().isWatching()
    if (watcherPaused) await stopWatcher()
    try {
      const renamed = await renameJournalsForFormatChange(
        vaultPath,
        oldConfig.journalFolder,
        oldConfig.journalDateFormat,
        renameJournals.newFormat
      )
      movedJournals = renamed.moved
    } catch (error) {
      // A locked entry refuses the whole change: the old format stays, so every
      // journal file still matches the format it is read with.
      if (error instanceof NoteError && error.code === NoteErrorCode.READ_ONLY) {
        if (watcherPaused) await startWatcher(vaultPath)
        throw error
      }
      logger.error('Journal rename for new date format failed', error)
      trackMainError('vault', 'journal_format_rename', error)
    }
  }

  try {
    writeVaultConfig(vaultPath, updates)
  } catch (error) {
    // The old format stays, so the moved files go back to the names it reads.
    await revertJournalRenames(vaultPath, oldConfig.journalFolder, movedJournals)
    throw error
  } finally {
    if (watcherPaused) await startWatcher(vaultPath)
  }
  const newConfig = getConfig()

  // Restart watcher if exclude patterns changed
  if (
    !watcherPaused &&
    updates.excludePatterns &&
    JSON.stringify(oldConfig.excludePatterns) !== JSON.stringify(newConfig.excludePatterns)
  ) {
    logger.info('Exclude patterns changed, restarting watcher...')
    await stopWatcher()
    await startWatcher(vaultPath, newConfig.excludePatterns)
  }

  // Re-index when config that affects note/journal classification changes, so the
  // collection/journal split and folder tree update live.
  const structuralChanged =
    oldConfig.journalFolder !== newConfig.journalFolder ||
    oldConfig.journalDateFormat !== newConfig.journalDateFormat ||
    oldConfig.defaultNoteFolder !== newConfig.defaultNoteFolder ||
    JSON.stringify(oldConfig.excludePatterns) !== JSON.stringify(newConfig.excludePatterns)

  if (structuralChanged) {
    logger.info('Structural vault config changed, rebuilding index...')
    // Same race as reindex(): the structural rebuild resets the index database,
    // which must not land mid-walk of the open-time background build.
    await stopBackgroundIndexBuild()
    updateStatus({ isIndexing: true, indexProgress: 0 })
    try {
      // Full rebuild, not incremental reindex: indexFile skips paths already in
      // cache, so re-classifying existing notes/journals needs a clean rebuild.
      await rebuildIndex(vaultPath)
    } finally {
      updateStatus({ isIndexing: false, indexProgress: 100 })
    }

    drainDeferredEmbeddings()
  }

  broadcastToAllWindows(VaultChannels.events.CONFIG_CHANGED, newConfig)
  return newConfig
}

/**
 * The new format when this update changes only the journal date format.
 * Changing the folder in the same update is left alone: files are never moved
 * between folders by a settings change.
 */
function journalFormatChange(
  current: VaultConfig,
  updates: Partial<VaultConfig>
): { newFormat: string } | null {
  if (updates.journalDateFormat === undefined) return null
  if (updates.journalFolder !== undefined && updates.journalFolder !== current.journalFolder) {
    return null
  }
  const from = current.journalDateFormat || DEFAULT_JOURNAL_DATE_FORMAT
  const to = updates.journalDateFormat || DEFAULT_JOURNAL_DATE_FORMAT
  return from === to ? null : { newFormat: to }
}

/**
 * Close current vault
 */
export function closeVault(options?: { projectionDrainTimeoutMs?: number }): Promise<void> {
  return runVaultLifecycleOperation(() => closeOpenVault(options))
}

/** Teardown behind `closeVault`, for callers already inside the lifecycle queue. */
async function closeOpenVault(options?: { projectionDrainTimeoutMs?: number }): Promise<void> {
  if (!getStatus().isOpen) {
    return
  }

  // Stop the background index build first: it holds the index DB handle and
  // feeds the projection queue this teardown is about to drain and close. The
  // flag stops the walk within one file's work, so the await is short.
  const timer = createPhaseTimer()
  await stopBackgroundIndexBuild()
  timer.mark('indexBuild')

  await stopFileTextExtraction()
  timer.mark('fileText')

  stopNoteFold()
  await stopVaultAgentServices()
  timer.mark('agent')

  // Stop file watcher
  await stopWatcher()
  timer.mark('watcher')

  await stopProjectionRuntime({ drain: true, drainTimeoutMs: options?.projectionDrainTimeoutMs })
  timer.mark('projections')

  await stopSyncRuntime()
  timer.mark('sync')

  // After everything that records into it has stopped.
  await closeActivityLog()

  PropertyDefinitionsService.destroy()

  invalidateVaultConfigCache()

  // Close databases
  closeAllDatabases()
  timer.mark('databases')
  logger.info('Vault close timing', timer.summary())

  // Update status
  updateStatus({
    isOpen: false,
    path: null,
    isIndexing: false,
    indexProgress: 0,
    indexBuilt: undefined,
    indexTotal: undefined,
    error: null
  })
  // After the status drops the path, so a lock reconcile still running cannot start it again.
  await watchLockedAttachments(null)
}

async function startVaultAgentServices(): Promise<void> {
  if (agentHandle) return
  if (agentStartupPromise) return agentStartupPromise

  agentStartupPromise = startVaultAgentServicesOnce().finally(() => {
    agentStartupPromise = null
  })
  return agentStartupPromise
}

async function startVaultAgentServicesOnce(): Promise<void> {
  try {
    const [{ startAgentMcpLifecycle }, { startAgent }] = await Promise.all([
      import('../agent/mcp/lifecycle'),
      import('../agent/bootstrap')
    ])

    await startAgentMcpLifecycle()
    agentMcpStarted = true
    agentHandle = await startAgent()
  } catch (error) {
    logger.warn('Agent runtime failed to start:', error)
    agentHandle = null
    // Without this the channels stay unregistered and every agent IPC call
    // rejects with a bare "no handler" from Electron. startAgent() itself no
    // longer bails on an unreadable vault key — it downgrades the transcript to
    // memory — so reaching here means the runtime genuinely could not be built.
    const { registerUnavailableAgentHandlers } = await import('../ipc/agent-handlers')
    registerUnavailableAgentHandlers(
      error instanceof Error && error.message ? error.message : 'Agent runtime failed to start'
    )
  }
}

async function stopVaultAgentServices(): Promise<void> {
  configureLazyAgentServices(null)
  unregisterLazyAgentHandlers()

  // A start that is still in flight owns this vault's db handles and calls
  // registerAgentHandlers() when it resolves. Dropping the promise here let it
  // land after the *next* vault had registered its own handlers, replacing them
  // with handlers closed over the previous vault's db/conversations/vaultId,
  // and left that runtime alive (vault key unzeroed, subprocesses running).
  // Waiting makes the handle read below the one to tear down.
  //
  // The wait is bounded because closeVault() also runs on the quit path, where
  // main/index.ts force-exits the app once its 5s budget is gone. A start
  // that never settles must not turn the leak into a hung quit — on timeout,
  // fall through to the teardown below and accept that the orphan may still
  // land late (the pre-fix behaviour), which is strictly better than freezing.
  if (agentStartupPromise) {
    let settleTimer: ReturnType<typeof setTimeout> | undefined
    const settled = await Promise.race([
      // startVaultAgentServicesOnce swallows its own failures, so this only
      // rejects if that ever changes; either way the start is over.
      agentStartupPromise.then(
        () => true,
        () => true
      ),
      new Promise<boolean>((resolve) => {
        settleTimer = setTimeout(() => resolve(false), AGENT_STARTUP_TEARDOWN_WAIT_MS)
      })
    ])
    clearTimeout(settleTimer)
    if (!settled) {
      logger.warn(
        `Agent startup did not settle within ${AGENT_STARTUP_TEARDOWN_WAIT_MS}ms; tearing down without it`
      )
    }
  }

  const currentAgentHandle = agentHandle
  const mcpStarted = agentMcpStarted
  agentHandle = null
  agentStartupPromise = null
  agentMcpStarted = false

  // Not `!currentAgentHandle` alone: startAgent() can throw after the MCP
  // server is listening, and skipping teardown then left a bearer-authenticated
  // localhost server holding the outgoing vault's database handles. Because
  // startAgentMcpLifecycle() early-returns while its handle is set, the next
  // vault inherited that server instead of binding one to its own databases.
  if (!currentAgentHandle && !mcpStarted) return

  const { stopAgentMcpLifecycle } = await import('../agent/mcp/lifecycle')
  // The agent runtime routes its tool calls through this server, so it goes
  // first; on the failed-start path there is no runtime left to stop.
  await currentAgentHandle?.shutdown()
  await stopAgentMcpLifecycle()
}

/**
 * Get all known vaults
 */
export function getAllVaults(): GetVaultsResponse {
  const vaults = getVaults().map(toVaultInfo)
  return {
    vaults,
    currentVault: getCurrentVaultPath(),
    sandbox: getSandboxInfo()
  }
}

/**
 * Generate the sandbox vault when it is missing, left over from another app
 * version, or `reset`. Switching into it stays the renderer's `vault:switch`.
 */
export function prepareSandboxVault(reset = false): Promise<{ path: string }> {
  return runVaultLifecycleOperation(async () => {
    const sandbox = getSandboxInfo()
    if (getStatus().path === sandbox.path) {
      if (!reset && !sandboxNeedsGeneration()) return { path: sandbox.path }
      throw new VaultError('Leave the sandbox before resetting it', VaultErrorCode.INVALID_PATH)
    }
    await ensureSandboxVault(reset)
    return { path: sandbox.path }
  })
}

/**
 * Switch to a different vault
 */
export async function switchVault(vaultPath: string): Promise<SelectVaultResponse> {
  // A second switch would end the first one's in-progress window early (the
  // flag below is not a counter), so it is refused rather than queued.
  if (switchInProgress) {
    return { success: false, vault: null, error: 'A vault switch is already in progress' }
  }
  switchInProgress = true
  const startedAt = performance.now()
  try {
    return await selectVault({ path: vaultPath })
  } finally {
    logger.info('Vault switch timing', {
      totalMs: Math.round(performance.now() - startedAt),
      isOpen: getStatus().isOpen
    })
    switchInProgress = false
    // A failed switch can leave no vault open. Listeners that skipped the
    // closed status mid-switch get it again now that it is final.
    if (!getStatus().isOpen) emitStatusChanged()
  }
}

/**
 * Remove a vault from known list (doesn't delete files)
 */
export function removeVault(vaultPath: string): Promise<void> {
  return runVaultLifecycleOperation(async () => {
    // Close if it's the current vault
    if (getStatus().path === vaultPath) {
      await closeOpenVault()
      setCurrentVaultPath(null)
    }

    removeVaultFromStore(vaultPath)
  })
}

/**
 * Trigger manual reindex of current vault
 */
export async function reindex(): Promise<void> {
  const reindexPath = getStatus().path
  if (!reindexPath) {
    throw new VaultError('No vault is currently open', VaultErrorCode.NOT_INITIALIZED)
  }

  // Pre-#1832 the open-time walk always finished before isOpen, so a manual
  // reindex could never overlap it. Backgrounded, it can: cancel+await the
  // active build first so the two passes never share the index database.
  await stopBackgroundIndexBuild()

  updateStatus({ isIndexing: true, indexProgress: 0 })

  try {
    await indexVault(reindexPath, { activity: 'scan' })
    updateStatus({ isIndexing: false, indexProgress: 100 })
    drainDeferredEmbeddings()
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Reindex failed'
    updateStatus({ isIndexing: false, error: message })
    throw error
  }
}

/**
 * The vault a main window created now will show: the open vault (a macOS dock
 * reopen), or else the one autoOpenLastVault is about to open. It mirrors
 * autoOpenLastVault's choice, so change the two together.
 */
export function getLaunchVaultPath(): string | null {
  if (getStatus().isOpen) return getStatus().path

  const testVaultPath = process.env.TEST_VAULT_PATH
  if (testVaultPath && process.env.NODE_ENV === 'test') return testVaultPath
  if (process.env.MEMRY_FORCE_VAULT_PICKER === '1') return null

  const lastVault = getCurrentVaultPath()
  return lastVault && isVaultInitialized(lastVault) ? lastVault : null
}

/**
 * Auto-open the last vault on app start
 * In test mode (TEST_VAULT_PATH env var), opens the test vault instead
 */
export async function autoOpenLastVault(): Promise<void> {
  // Support E2E testing with TEST_VAULT_PATH environment variable
  const testVaultPath = process.env.TEST_VAULT_PATH
  if (testVaultPath && process.env.NODE_ENV === 'test') {
    try {
      // Initialize the test vault if needed
      if (!isVaultInitialized(testVaultPath)) {
        initVault(testVaultPath)
      }
      await openVault(testVaultPath)
      // The normal launch path registers the vault it opens (selectVault ->
      // upsertVault/touchVault). Without the same registration here the E2E
      // vault is open but absent from the vault list, so surfaces that read the
      // list -- the vault switcher's rows -- render as if no vault existed.
      upsertVault(createVaultInfo(testVaultPath))
      touchVault(testVaultPath)
      return
    } catch (error) {
      logger.error('Failed to open test vault:', error)
    }
  }

  // Dev ergonomics: land on the vault picker instead of restoring the last
  // vault. Opt-in via MEMRY_FORCE_VAULT_PICKER=1 (wired into the dev scripts).
  if (process.env.MEMRY_FORCE_VAULT_PICKER === '1') {
    return
  }

  const lastVault = getCurrentVaultPath()

  if (lastVault && isVaultInitialized(lastVault)) {
    try {
      await openVault(lastVault)
      touchVault(lastVault)
      // The IPC handlers only track explicit select/switch/download-remote;
      // without this the most common open path (app launch) is never counted.
      trackMainEvent('vault_opened', {
        surface: 'vault',
        action: 'opened',
        source: 'auto',
        result: 'success'
      })
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Failed to open last vault'
      logger.error('Auto-open of last vault failed:', error)
      trackMainError('vault', 'auto_open', error)
      updateStatus({ error: message })
      // Clear the invalid vault path
      setCurrentVaultPath(null)
    }
  }
}

// Moved to ./status so modules the vault lifecycle imports can read vault state
// without importing the lifecycle back. Importers outside any import cycle keep
// reading them from here.
export {
  beginVaultShutdown,
  emitIndexProgress,
  emitVaultError,
  getConfig,
  getStatus,
  onVaultStatusChanged,
  updateStatus
} from './status'
