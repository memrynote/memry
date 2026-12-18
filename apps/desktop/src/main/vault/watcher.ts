/**
 * File Watcher for External Change Detection
 *
 * Uses chokidar to watch vault folders for external file changes.
 * Updates the cache and emits IPC events to renderer.
 *
 * @module vault/watcher
 */

import path from 'path'
import fs from 'fs/promises'
import { existsSync, lstatSync, statSync, type Stats } from 'fs'
import { watch as chokidarWatch } from 'chokidar'
import type { FSWatcher } from 'chokidar'
import { broadcastToAllWindows } from '../lib/window-broadcast'
import { getConfig } from './status'
import { parseNote, extractProperties, extractTitleFromPath } from './frontmatter'
import { scanMarkdownFile } from './file-scan'
import { enqueueIngestBackfill, clearIngestBackfill } from './ingest-backfill'
import { generateNoteId } from '../lib/id'
import {
  syncNoteToCache,
  syncNoteStatToCache,
  syncFileToCache,
  moveFileInCache,
  deleteNoteFromCache,
  findCanonicalNoteForFile,
  listCaseTwinPaths,
  refusesCaseTwinFile,
  findCanonicalNotePath,
  isRemoteApplySpelling,
  type CanonicalNoteRef
} from './note-sync'
import {
  getAllNoteRefRows,
  listJournalEntries,
  getNoteCacheByPath,
  getNoteCacheById,
  ensureTagDefinitions,
  isJournalEntry,
  extractDateFromPath,
  newMarkdownFileId
} from '@main/database/queries/notes'
import { getDatabase, getIndexDatabase } from '../database'
import { NotesChannels, JournalChannels } from '@memry/contracts/ipc-channels'
import {
  trackPendingDelete,
  checkForRename,
  clearAllPendingDeletes,
  hasPendingDeletes,
  settleDeferredDeletes,
  discardDeferredDeletes,
  createDeferredDeletes,
  forgetRenameTarget,
  type DeferredDeletes,
  buildStatRenameKey,
  buildAddedFileIdentityKey,
  processRename,
  type RenameMatch
} from './rename-tracker'
import { RecentFileIdentities } from './recent-file-identities'
import { RenameTargets } from './rename-targets'
import { AddedFileKeys } from './added-file-keys'
import { probeBirthtime } from './birthtime-probe'
import {
  folderExistsExactCase,
  followJournalFolder,
  inferMovedJournalFolder
} from './journal-folder-follow'
import { isSupportedPath, getFileType, getMimeType, getExtension } from '@memry/shared/file-types'
import { createLogger } from '../lib/logger'
import { trackMainError } from '../telemetry/diagnostics'
import { isWatchEnvironmentError, markExpectedCondition } from '../telemetry/expected-conditions'
import { appWriteCheck, fileHoldsAppWrite } from './app-writes'
import { attachmentEvents } from '@memry/sync-client/attachment-events'
import { flushProjectionEvents } from '../projections'
import { feedExternalEditToCrdt } from '../sync/crdt-external-feed'
import { baselineBeforeFeed, ingestOutsideEdit, isOutsideEdit } from '../sync/writeback-baseline'
import { isNoteLocked } from '../vault-locks/registry'
import { restoreLockedNoteFile } from '../vault-locks/service'
import { protectLockedFile } from '../vault-locks/files'
import { writingFrontmatterOf } from '@memry/shared/writing-tools/markdown'
import { reconcileTaskCheckboxesFromMarkdown } from '../tasks/reconcile-markdown-tasks'
import { enqueueJournalDelete, enqueueJournalUpdate } from '../journal/runtime-effects'
import { pushOutsideHeaderEdit } from './outside-header-push'
import { recordTick, wasTicked } from './missed-journal-ticks'
import { externalJournalEntry } from '../journal/external-entry'
import {
  syncNoteCreate,
  syncNoteDelete,
  syncNoteUpdate,
  queueEmbeddedVaultFiles,
  unlinkTasksFromDeletedNote
} from '../notes/runtime-effects'
import { syncFolderConfigDelete, syncFolderConfigDiscovered } from '../notes/folder-config-effects'
import { isAppFolderChange } from './app-folder-changes'
import { normalizeRelativePath, openVaultFile, readVaultFile } from '../lib/paths'
import { createTreeFolderFilter } from './folder-visibility'
import { recordActivity, recordSkippedFile, toActivityPath } from './activity-log'
import { isVaultReachable } from './init'
import { findVaultFiles } from './indexer'
import { isInAttachmentStore } from '@memry/shared/attachment-store'
import { liveCanvasPaths, trackExternalCanvasRemoval } from '../canvas/delete'
import { markNoteCanvasesForRemoval, removeNoteCanvases } from '../canvas/note-owned'
import { isCanvasFilePath, resolveCanvasFile } from '../canvas/scene-file'
import { hasBulkApplyJournal } from '../sync/bulk-apply'
import { isGoneFromDisk } from './gone-from-disk'
import { diskCaseOf } from './disk-case'
import { foldNotePath } from '@memry/storage-data'
import { holdsBinaryChange } from './case-twin-hold'

const logger = createLogger('Watcher')

const VAULT_RETURN_POLL_MS = 2000
/**
 * A scan that finds this many files missing at once, and more than this share
 * of the indexed notes and canvases, syncs none of their deletes. A half-copied
 * or half-restored vault (`.memry/` landed, most files not yet) looks exactly
 * like a mass delete, and a synced delete unlinks the files on every device.
 * The floor keeps a small vault's ordinary cleanup flowing; the share keeps a
 * large vault's folder delete flowing. Renames still pair, and the skipped rows
 * are checked again at the next open.
 */
const MASS_REMOVAL_MIN_COUNT = 20
const MASS_REMOVAL_MIN_SHARE = 0.25
/**
 * How long a folder removed outside the app waits before its folder_config
 * rows are deleted, so a remove-and-recreate (an editor's atomic swap) keeps
 * them. The app's own rename and delete are skipped by isAppFolderChange.
 */
const DIR_UNLINK_SETTLE_MS = 1000

/** An add that read no bytes of the file. */
const NOTHING_READ = { readHash: null }

async function contentHashOf(filePath: string): Promise<string | null> {
  return (await scanMarkdownFile(filePath, 0))?.contentHash ?? null
}

// ============================================================================
// Types
// ============================================================================

interface NoteListItem {
  id: string
  path: string
  title: string
  created: Date
  modified: Date
  tags: string[]
  /** Null until the tier-1 backfill has measured the body. */
  wordCount: number | null
  snippet?: string | null
  emoji?: string | null
  iconColor?: string | null
  localOnly?: boolean
}

interface WatcherOptions {
  vaultPath: string
  excludePatterns?: string[]
  onError?: (error: Error) => void
}

// ============================================================================
// Debounce Utility
// ============================================================================

/**
 * Creates a debounced function that batches calls by path.
 * Waits for 100ms of inactivity before processing.
 */
function createPathDebouncer(
  handler: (filePath: string) => Promise<void>,
  delayMs: number = 100
): (filePath: string) => void {
  const pending = new Map<string, NodeJS.Timeout>()

  return (filePath: string) => {
    // Clear any existing timeout for this path
    const existingTimeout = pending.get(filePath)
    if (existingTimeout) {
      clearTimeout(existingTimeout)
    }

    // Set new timeout
    const timeout = setTimeout(() => {
      pending.delete(filePath)
      handler(filePath).catch((error: unknown) => {
        logger.error(`Error processing ${filePath}:`, error)
      })
    }, delayMs)

    pending.set(filePath, timeout)
  }
}

// ============================================================================
// Event Emission
// ============================================================================

/**
 * Emit event to all renderer windows.
 */
function emitEvent(channel: string, payload: unknown): void {
  broadcastToAllWindows(channel, payload)
}

/**
 * Check if a path is a journal entry, per the active vault's journal folder +
 * date format (delegates to the shared config-aware detector).
 */
function isJournalPath(relativePath: string): boolean {
  return isJournalEntry(relativePath)
}

/**
 * Extract the canonical ISO date (YYYY-MM-DD) from a journal path.
 */
function extractJournalDate(relativePath: string): string {
  return extractDateFromPath(relativePath) ?? ''
}

async function isModifiedSince(absolutePath: string, indexedAt: string): Promise<boolean> {
  const stats = await fs.stat(absolutePath).catch(() => null)
  return stats !== null && stats.mtimeMs > Date.parse(indexedAt)
}

/**
 * An add or change under a folder the app is renaming, at a path the app has
 * already moved a note to: the echo of its own move, whose rows
 * `moveIndexedNotesWithFolder` writes. Handled as adds while the index caught
 * up, the echoes re-listed and re-read every file of a large folder.
 */
function isAppMoveEcho(vaultPath: string, relativePath: string): boolean {
  return (
    isAppFolderChange(relativePath) && findCanonicalNoteForFile(vaultPath, relativePath) !== null
  )
}

/** Cache timestamps come back as an ISO string or a Date, depending on driver. */
function toIsoOrNull(value: string | Date | null | undefined): string | null {
  if (!value) return null
  return value instanceof Date ? value.toISOString() : value
}

// ============================================================================
// VaultWatcher Class
// ============================================================================

export class VaultWatcher {
  private watcher: FSWatcher | null = null
  private vaultPath: string | null = null
  private excludePatterns: string[] = []
  private onError?: (error: Error) => void
  private isReady = false
  private options: WatcherOptions | null = null
  private generation = 0
  private vaultReturnPoll: NodeJS.Timeout | null = null
  private dirUnlinkTimers = new Set<NodeJS.Timeout>()

  // Debounced handlers
  private debouncedChange: ((path: string) => void) | null = null
  private recentIdentities = new RecentFileIdentities()
  private renameTargets = new RenameTargets()
  private addsInFlight = new Map<string, Promise<void>>()
  private addedFileKeys = new AddedFileKeys()
  private rawWrites = new Set<string>()
  private rawWritesFlush: NodeJS.Immediate | null = null

  /**
   * Start watching the vault for file changes.
   */
  async start(options: WatcherOptions): Promise<void> {
    const { vaultPath, excludePatterns = [], onError } = options

    if (this.watcher) {
      await this.stop()
    }

    this.options = options
    this.vaultPath = vaultPath
    this.excludePatterns = excludePatterns
    this.onError = onError
    this.isReady = false
    void probeBirthtime()

    // Watch the entire vault root. The `ignored` filter below drops dotfolders
    // (.memry, .obsidian, .git) and excluded dirs, and the root attachments folder so
    // binaries are not watched/indexed as notes.
    const watchPaths = [vaultPath]

    // Create debounced handlers
    this.debouncedChange = createPathDebouncer(async (filePath) => {
      const release = this.recentIdentities.changeRan(filePath)
      try {
        await this.handleFileChange(filePath)
      } finally {
        release()
      }
    }, 100)

    // Create watcher with chokidar
    this.watcher = chokidarWatch(watchPaths, {
      persistent: true,

      ignored: (filePath: string, stats) => this.isIgnored(vaultPath, filePath, stats),

      // Wait for file writes to complete (100ms stability)
      awaitWriteFinish: {
        stabilityThreshold: 100,
        pollInterval: 50
      },

      // Handle atomic writes (temp file -> rename pattern)
      atomic: true,

      // Skip initial scan events (files already in cache)
      ignoreInitial: true,

      // Watch recursively with deep nesting support
      depth: 99,

      // Don't follow symlinks for security
      followSymlinks: false,

      // Use native OS APIs (not polling)
      usePolling: false
    })

    // Set up event handlers
    this.watcher
      .on('add', (filePath) => void this.handleFileAdd(filePath))
      .on('change', (filePath, stats?: Stats) => void this.handleRawChange(filePath, stats))
      .on('raw', (_event, eventPath, details) => this.recordRawEvent(eventPath, details))
      .on('unlink', (filePath) => this.handleFileDelete(filePath))
      .on('addDir', (dirPath) => this.handleDirAdd(dirPath))
      .on('unlinkDir', (dirPath) => this.handleDirUnlink(dirPath))
      .on('ready', () => {
        this.isReady = true
      })
      .on('error', (err) => {
        const error = err instanceof Error ? err : new Error(String(err))
        logger.error('Error:', error)
        this.onError?.(error)
      })

    // Wait for ready state
    await new Promise<void>((resolve) => {
      if (this.isReady) {
        resolve()
      } else {
        this.watcher?.once('ready', () => resolve())
      }
    })
  }

  /** Hidden files, excluded patterns, unsupported file types. */
  private isIgnored(vaultPath: string, filePath: string, stats?: Stats): boolean {
    const basename = path.basename(filePath)

    // Always ignore hidden files and directories
    if (basename.startsWith('.')) return true

    // `filePath` has forward slashes on Windows, whatever `vaultPath` has.
    const relativePath = normalizeRelativePath(path.relative(vaultPath, filePath))
    if (isInAttachmentStore(relativePath)) return true

    // Check user-defined exclude patterns
    for (const pattern of this.excludePatterns) {
      // Exact match (e.g., 'node_modules', '.git')
      if (basename === pattern) return true
      // Check if file is inside an excluded directory
      if (filePath.includes(`/${pattern}/`) || filePath.includes(`\\${pattern}\\`)) return true
    }

    // For files, only watch supported file types (md, pdf, images, audio, video)
    if (stats?.isFile()) {
      // Canvas documents are watched only so a removal outside the app
      // becomes a canvas delete (#2938); the note index never takes them.
      const supported = isSupportedPath(filePath) || isCanvasFilePath(relativePath)
      // Before `ready` this is the initial walk over files that were
      // already there; the open-time scan reports those. After it, an
      // unsupported file is one the user just put in the vault, and
      // ignoring it silently is what #2359 was about.
      if (!supported && this.isReady && this.vaultPath) {
        recordSkippedFile(path.relative(this.vaultPath, filePath), 'watcher')
      }
      return !supported
    }

    return false
  }

  /**
   * Stop watching the vault.
   */
  async stop(): Promise<void> {
    this.generation++
    if (this.vaultReturnPoll) {
      clearTimeout(this.vaultReturnPoll)
      this.vaultReturnPoll = null
    }
    for (const timer of this.dirUnlinkTimers) clearTimeout(timer)
    this.dirUnlinkTimers.clear()
    // Clear any pending rename detections
    clearAllPendingDeletes()
    // Drop queued backfills: they belong to the vault being closed.
    clearIngestBackfill()

    if (this.watcher) {
      await this.watcher.close()
      this.watcher = null
    }
    this.vaultPath = null
    this.debouncedChange = null
    if (this.rawWritesFlush) clearImmediate(this.rawWritesFlush)
    this.rawWritesFlush = null
    this.rawWrites.clear()
    this.recentIdentities.clear()
    this.renameTargets.clear()
    this.addedFileKeys.clear()
    this.isReady = false
  }

  /**
   * A raw fs event arrives before chokidar's write-finish wait ends, so the
   * file's identity is recorded while it is still at its path: an outside
   * rename inside that wait gets no `change`, and its unlink needs the key
   * (#5549). One write reports several raw events, so each file is stat'ed
   * once per event-loop turn, right after the turn's fs events; a rename that
   * beats the stat keeps the hash-only match. A file's own event that names
   * another file names the file it was renamed to (`RenameTargets`).
   *
   * A case-only rename on a disk that ignores case leaves the old spelling
   * openable, so chokidar hears no unlink, and only the folder's FSEvents
   * stream reports the new spelling, seconds late or never. When the disk now
   * spells the file as its own event names it, the event is the unlink,
   * which adds the file in its new spelling. chokidar's own unlink of the old
   * spelling, if it comes, finds no row.
   */
  private recordRawEvent(eventPath: string, details: unknown): void {
    if (!this.isReady || typeof details !== 'object' || details === null) return
    const watchedPath = 'watchedPath' in details ? details.watchedPath : null
    if (typeof watchedPath !== 'string') return
    // On a loaded machine kqueue can fold a write and the rename after it into
    // one `change`, which names the new file all the same.
    if (eventPath && path.basename(watchedPath) !== eventPath) {
      const target = path.join(path.dirname(watchedPath), eventPath)
      // The event can also fold in a write made just before the rename, which
      // the row's hash trails: the unlink matches the file by its identity
      // (#5549), read at its new name.
      if (isSupportedPath(target) && this.isCaseOnlyRename(watchedPath, target)) {
        // One directory entry holds both spellings: the file is the renamed one.
        this.recordIdentity(target, watchedPath)
        this.handleFileDelete(watchedPath, { renamedTo: target })
      } else if (isSupportedPath(target) && this.renameTargets.record(watchedPath, target)) {
        // A move to another folder names its new name here too, where an
        // unrelated file can sit: only the file the watcher knew takes the key.
        const stats = this.statOf(target)
        if (stats?.isFile()) this.recentIdentities.recordRenamed(watchedPath, stats)
      }
    }
    // A file's own fs.watch names the file; a folder's names the child.
    const filePath =
      !eventPath || path.basename(watchedPath) === eventPath
        ? watchedPath
        : path.join(watchedPath, eventPath)
    if (path.basename(filePath).startsWith('.') || !isSupportedPath(filePath)) return
    this.rawWrites.add(filePath)
    this.rawWritesFlush ??= setImmediate(() => {
      this.rawWritesFlush = null
      for (const written of this.rawWrites) this.recordIdentity(written)
      this.rawWrites.clear()
    })
  }

  /** Whether the disk spells `filePath` as `target`, which differs only in case. */
  private isCaseOnlyRename(filePath: string, target: string): boolean {
    const vaultPath = this.vaultPath
    if (!vaultPath) return false
    // A folder's events name its files: checked by name first, without a disk read.
    if (foldNotePath(path.basename(filePath)) !== foldNotePath(path.basename(target))) return false
    const relativePath = normalizeRelativePath(path.relative(vaultPath, filePath))
    const targetPath = normalizeRelativePath(path.relative(vaultPath, target))
    return diskCaseOf(vaultPath, relativePath) === targetPath
  }

  /** Records the identity of the file at `statPath` as `filePath`'s. */
  private recordIdentity(statPath: string, filePath = statPath): void {
    let stats: Stats | undefined
    try {
      stats = statSync(statPath, { throwIfNoEntry: false })
    } catch (error) {
      logger.debug(`No identity for ${filePath}: ${String(error)}`)
      return
    }
    if (stats?.isFile()) this.recentIdentities.recordWrite(filePath, stats)
  }

  /**
   * Check if the watcher is currently active.
   */
  isWatching(): boolean {
    return this.watcher !== null && this.isReady
  }

  // ==========================================================================
  // Unreachable vault
  // ==========================================================================

  /**
   * The vault went away: a drive unplugged, a network share dropped, its folder
   * renamed. chokidar reports that as every file unlinked and then hears
   * nothing when the vault returns, so the watcher polls for it, restarts and
   * rescans.
   */
  private waitForVaultReturn(): void {
    const options = this.options
    if (this.vaultReturnPoll || !options) return
    logger.warn('Vault is unreachable; file removals are ignored until it is back', {
      vaultPath: options.vaultPath
    })
    const generation = this.generation
    const poll = (): void => {
      this.vaultReturnPoll = setTimeout(() => {
        if (!isVaultReachable(options.vaultPath)) return poll()
        this.vaultReturnPoll = null
        void this.resumeAfterReturn(options, generation)
      }, VAULT_RETURN_POLL_MS)
    }
    poll()
  }

  private async resumeAfterReturn(options: WatcherOptions, generation: number): Promise<void> {
    logger.info('Vault is reachable again; restarting the watcher and rescanning', {
      vaultPath: options.vaultPath
    })
    try {
      await this.stop()
      // Anything else that stopped or started the watcher meanwhile owns it now.
      if (this.generation !== generation + 1) return
      await this.start(options)
      await this.rescan(this.generation, true)
    } catch (err) {
      this.onError?.(err instanceof Error ? err : new Error(String(err)))
    }
  }

  /**
   * Replay what changed while the vault was away through the handlers chokidar
   * would have called. Removals go first, so a file renamed meanwhile matches
   * its pending delete by content hash when its new path is added. Both lists
   * are known up front, so the deletes arm no rename window: every add gets to
   * claim one, and only the deletes left after the last add are settled. A
   * window would expire while a large folder move is still being added, and
   * delete the old ids (#2797, #3013). `withChanges` also replays edits; vault
   * open leaves those to its index walk.
   */
  private async rescan(generation: number, withChanges: boolean): Promise<void> {
    const vaultPath = this.vaultPath
    if (!vaultPath) return
    const isCurrent = (): boolean => this.generation === generation
    const db = getIndexDatabase()

    const scan = await this.collectMissedRemovals(vaultPath, isCurrent)
    if (scan === null) return
    const { missing, checked } = scan
    // With nothing missing no add can be a rename, and the open walk indexes adds.
    if (missing.length === 0 && !withChanges) return
    const keepUnpaired =
      missing.length > MASS_REMOVAL_MIN_COUNT && missing.length > checked * MASS_REMOVAL_MIN_SHARE
    if (keepUnpaired) {
      logger.warn('Too many files are missing at once; syncing no deletes until the next open', {
        missing: missing.length,
        checked
      })
    }

    const added: string[] = []
    const changed: string[] = []
    for (const relativePath of await findVaultFiles(vaultPath, vaultPath, this.excludePatterns)) {
      if (!isCurrent()) return
      const absolutePath = path.join(vaultPath, relativePath)
      const cached = getNoteCacheByPath(db, relativePath)
      if (!cached) {
        added.push(absolutePath)
      } else if (await isModifiedSince(absolutePath, cached.indexedAt)) {
        changed.push(absolutePath)
      }
    }

    if (!isCurrent()) return
    const deferred = createDeferredDeletes()
    try {
      for (const absolutePath of missing) {
        this.handleFileDelete(absolutePath, { keepUnpaired, deferred })
      }
      for (const absolutePath of added) {
        if (!isCurrent()) return
        await this.handleFileAdd(absolutePath)
      }
    } catch (err) {
      // An add that never ran could be the rename that keeps a missing note's
      // id, so settling now could sync a wrong delete. Keep every row instead.
      const dropped = discardDeferredDeletes(deferred)
      logger.error('Vault rescan failed; syncing none of its deletes until the next rescan', {
        vaultPath,
        missing: missing.length,
        added: added.length,
        dropped,
        error: err instanceof Error ? err.message : String(err)
      })
      throw err
    }
    // A stop meanwhile cleared the deferred deletes with the rest.
    if (!isCurrent()) return
    await settleDeferredDeletes(deferred)
    if (!withChanges) return
    for (const absolutePath of changed) {
      if (!isCurrent()) return
      await this.handleFileChange(absolutePath)
    }
  }

  /**
   * Vault open: a note or canvas removed while the app was closed gets the
   * delete a live unlink would have given it (#3013). `ignoreInitial` keeps
   * chokidar quiet about those, so the indexed rows are checked against disk.
   * Called before the open's index walk: a file renamed or moved while closed
   * has to be added here, against its pending delete, to keep its id. The walk
   * would index the new path under a fresh id first.
   */
  async replayMissedRemovals(): Promise<void> {
    await this.rescan(this.generation, false)
  }

  /**
   * Vault open: a journal day whose file changed while the app was closed
   * (#5752). `ignoreInitial` hides the edit and the walk skips indexed paths,
   * so nothing moved the day's clock: its tags and properties never synced,
   * and a peer's delete, in step with the old clock, removed the day and the
   * edit with it. A day whose bytes differ from its baseline gets the tick an
   * in-app edit gets (`enqueueJournalUpdate`), then the live watcher's ingest.
   * The same bytes (a re-index, a touched mtime) tick nothing. A locked day is
   * left to the lock check, which put its locked text back. A day the ingest
   * refuses (a case twin shares its file) ticks nothing (#5757). Bytes ticked
   * on an earlier open that the doc could not take yet (a day never opened in
   * Memry, whose empty doc declines the feed until its first open seeds it)
   * tick once, not on every open (`missed-journal-ticks.ts`).
   */
  async replayMissedJournalEdits(): Promise<void> {
    const vaultPath = this.vaultPath
    if (!vaultPath) return
    const generation = this.generation
    const db = getIndexDatabase()
    for (const cached of listJournalEntries(db)) {
      if (this.generation !== generation) return
      if (!cached.date || !cached.contentHash || cached.fileType !== 'markdown') continue
      const raw = await readVaultFile(vaultPath, cached.path)
      if (raw === null || !isOutsideEdit(db, cached.id, cached, raw)) continue
      if (isNoteLocked(cached.id, cached.path)) continue
      const ingest = await this.handleMarkdownFileChange(cached.path, cached, db)
      if (!ingest) continue
      if (wasTicked(getDatabase(), cached.id, cached, raw)) continue
      // Invariant: an edit this device did not see happen still counts as this
      // device's edit once found. A header edit the ingest pushed has ticked.
      if (!ingest.headerPushed) enqueueJournalUpdate(cached.id, cached.date)
      recordTick(getDatabase(), cached.id, cached, raw)
    }
  }

  /**
   * Indexed notes and live canvases whose file is gone from the vault, as
   * absolute paths for `handleFileDelete`, and how many rows were checked.
   * Null when the watcher moved on to another vault meanwhile.
   *
   * Two kinds of row can lack a file without having lost one, and are left out:
   * - A synced attachment note this device never downloaded (auto-download
   *   off, or still queued) has no file yet. Its row says so with no size.
   * - A crashed sync apply leaves note files the bulk-apply journal writes on
   *   the next pull. While the journal is there, nothing is collected.
   *
   * Checking the journal once, up front, is enough: the rows checked are read
   * after it, and an apply that commits later adds rows this scan never sees.
   * A delete captures its row when it is tracked, not when it settles. A
   * remote move of the same note between the two still gets deleted if the old
   * path stays gone: delete wins that conflict.
   */
  private async collectMissedRemovals(
    vaultPath: string,
    isCurrent: () => boolean
  ): Promise<{ missing: string[]; checked: number } | null> {
    if (hasBulkApplyJournal()) {
      logger.info('Unflushed sync writes are pending; skipping the removal scan')
      return { missing: [], checked: 0 }
    }
    const indexDb = getIndexDatabase()
    const missing: string[] = []
    let checked = 0
    for (const row of getAllNoteRefRows(indexDb)) {
      checked += 1
      if (!isCurrent()) return null
      const absolutePath = path.join(vaultPath, row.path)
      if (!(await isGoneFromDisk(absolutePath))) continue
      const cached = getNoteCacheById(indexDb, row.id)
      if (cached && cached.fileType !== 'markdown' && !cached.fileSize) continue
      missing.push(absolutePath)
    }
    for (const row of liveCanvasPaths(getDatabase())) {
      if (!isCurrent()) return null
      if (!row.filePath) continue
      checked += 1
      const absolutePath = resolveCanvasFile(vaultPath, row.filePath)
      if (await isGoneFromDisk(absolutePath)) missing.push(absolutePath)
    }
    return isCurrent() ? { missing, checked } : null
  }

  // ==========================================================================
  // File Event Handlers
  // ==========================================================================

  /**
   * Handle new file creation.
   * Also checks if this might be a rename (matching UUID with pending delete).
   * Supports all file types: markdown, pdf, images, audio, video.
   *
   * A renamed file's add comes from the unlink (`addRenamedFile`) and can come
   * from chokidar too, at once or seconds later. The second add of a path
   * waits for the first: run together, both missed the row, and the one that
   * lost the rename match listed the file again under a new id. An add of a
   * file unchanged since an add read it is dropped (`AddedFileKeys`).
   */
  private handleFileAdd(eventPath: string, renamedFile = false): Promise<void> {
    const prior = this.addsInFlight.get(eventPath)
    const add = async (): Promise<void> => {
      const stats = this.statOf(eventPath)
      if (!renamedFile && (await this.repeatsAdd(eventPath, stats))) return
      // A failed add leaves no key, so chokidar's add of the file retries it.
      this.addedFileKeys.forget(eventPath)
      const added = await this.addFile(eventPath)
      if (added && stats) this.addedFileKeys.record(eventPath, stats, added.readHash)
    }
    const run = prior ? prior.then(add, add) : add()
    this.addsInFlight.set(eventPath, run)
    const settled = (): void => {
      if (this.addsInFlight.get(eventPath) === run) this.addsInFlight.delete(eventPath)
    }
    void run.then(settled, settled)
    return run
  }

  /**
   * Whether the event is an add's own, of a file unchanged since the add read
   * it. The index lost an add whose row is gone, and a re-add restores it.
   */
  private async repeatsAdd(filePath: string, stats: Stats | null): Promise<boolean> {
    const vaultPath = this.vaultPath
    if (!vaultPath) return false
    try {
      if (!(await this.addedFileKeys.unchanged(filePath, stats, contentHashOf))) return false
    } catch (error) {
      // A file another process holds (EBUSY, EPERM) cannot be hashed: the
      // event runs, and its own read reports what it finds.
      logger.warn('Could not tell an event from its add; running it', { path: filePath, error })
      return false
    }
    const relativePath = normalizeRelativePath(path.relative(vaultPath, filePath))
    try {
      return !!getNoteCacheByPath(getIndexDatabase(), relativePath)
    } catch (error) {
      // The event runs, and the add or change reports the index's failure.
      logger.debug(`No index row check for ${filePath}: ${String(error)}`)
      return false
    }
  }

  private async handleRawChange(filePath: string, stats: Stats | undefined): Promise<void> {
    if (await this.repeatsAdd(filePath, this.statOf(filePath))) return
    this.addedFileKeys.forget(filePath)
    this.recentIdentities.recordChange(filePath, stats)
    this.debouncedChange?.(filePath)
  }

  private statOf(filePath: string): Stats | null {
    try {
      return lstatSync(filePath, { throwIfNoEntry: false }) ?? null
    } catch (error) {
      logger.debug(`No identity for ${filePath}: ${String(error)}`)
      return null
    }
  }

  /**
   * The add's outcome, null if it threw and is chokidar's to retry. `readHash`
   * is the content hash of the bytes the add read, if it read the file.
   */
  private async addFile(eventPath: string): Promise<{ readHash: string | null } | null> {
    if (!this.vaultPath) return null
    const absolutePath = this.inDiskCase(eventPath)
    let echo = false

    try {
      // The echo of the app's own write. Other bytes are an edit, however soon
      // after an app write they land (#5605).
      echo = await this.isOwnWrite(absolutePath)
      if (echo) return NOTHING_READ

      const relativePath = normalizeRelativePath(path.relative(this.vaultPath, absolutePath))
      const fileType = getFileType(getExtension(absolutePath))

      // `ignored` keeps the attachment store out. An event that gets past it
      // anyway (a change to a path with no row lands here) must not make a
      // note of another note's attachment either (#5607).
      if (
        !fileType ||
        isInAttachmentStore(relativePath) ||
        isAppMoveEcho(this.vaultPath, relativePath)
      ) {
        return NOTHING_READ
      }

      const db = getIndexDatabase()

      const existing = getNoteCacheByPath(db, relativePath)
      if (existing) {
        // A note file that turns readable again arrives as an add (#2764).
        if (fileType === 'markdown') {
          await this.handleMarkdownFileChange(relativePath, existing, db)
        }
        return NOTHING_READ
      }

      // The index cache is derived: it is rebuilt, and the projector that fills
      // it runs behind the canonical write, so "no cache row" does not mean
      // "the vault has never seen this path". The canonical row is the one with
      // a unique path, and if it is already there this add has to adopt its id.
      let claimed = findCanonicalNoteForFile(this.vaultPath, relativePath)
      if (claimed !== null && claimed.path !== relativePath) {
        if (isRemoteApplySpelling(claimed, relativePath)) {
          await this.adoptCaseVariantRow(absolutePath, relativePath, fileType, claimed, db)
          return NOTHING_READ
        }
        // A file renamed by case outside the app, or a folder renamed by case
        // whose unlink is already pending: a rename, which the add path below
        // matches to its pending delete and syncs, as before #5261.
        claimed = null
      }

      if (fileType === 'markdown') {
        return {
          readHash: await this.handleMarkdownFileAdd(absolutePath, relativePath, db, claimed)
        }
      }
      await this.handleNonMarkdownFileAdd(
        absolutePath,
        relativePath,
        fileType,
        db,
        claimed?.id ?? null
      )
      return NOTHING_READ
    } catch (err) {
      const error = err instanceof Error ? err : new Error(String(err))
      // A thrown add costs the user a sidebar row and says nothing on screen,
      // so it has to be countable rather than left to a promise nobody awaits.
      logger.error('Failed to add file', { path: absolutePath, error })
      trackMainError('vault', 'file_add', error)
      recordActivity({
        kind: 'failed',
        source: 'watcher',
        path: toActivityPath(absolutePath),
        reason: 'index-failed',
        message: error.message
      })
      this.onError?.(error)
      return null
    } finally {
      // A file moved into a locked folder, a locked note renamed or a locked
      // file recreated from outside comes in writable. The app's own write is
      // left alone: `protectLockedFile` would take it as replaced from outside.
      if (!echo) protectLockedFile(absolutePath)
    }
  }

  /**
   * The file is a note or attachment the vault already has under another
   * case of its path, as sync applies it into a folder the disk spells
   * differently. The row moves to the disk's spelling, which every later
   * event and the open-time heal use, and keeps its id. Nothing is pushed:
   * the add path would push a create and seed a second CRDT body from the
   * file. A body that differs from the indexed one is an edit of this note.
   *
   * The row keeps its modifiedAt: the file's mtime is sync's own write, and
   * a pulled note stamped with it reads as edited since its sync. A doc the
   * store never held then takes the file over the server body (#5276).
   */
  private async adoptCaseVariantRow(
    absolutePath: string,
    relativePath: string,
    fileType: NonNullable<ReturnType<typeof getFileType>>,
    claimed: CanonicalNoteRef,
    db: ReturnType<typeof getIndexDatabase>
  ): Promise<void> {
    if (!this.vaultPath) return
    const stats = await fs.stat(absolutePath).catch(() => null)
    if (!stats) return
    // A size other than the row's is a file replaced before adoption: a local
    // change, stamped and pushed as `handleNonMarkdownFileChange` does, and
    // held as it holds it. A pull writes the row with size 0 and records the
    // size once the download lands, so 0 says nothing about the file.
    const replaced =
      fileType !== 'markdown' &&
      !!claimed.fileSize &&
      claimed.fileSize !== stats.size &&
      !holdsBinaryChange(this.vaultPath, relativePath, claimed.id)
    if (fileType === 'markdown') {
      syncNoteStatToCache(
        db,
        {
          id: claimed.id,
          path: relativePath,
          title: claimed.title,
          createdAt: claimed.createdAt,
          modifiedAt: claimed.modifiedAt,
          fileSize: stats.size,
          // The canonical row owns both; the index row can lag behind it.
          localOnly: claimed.localOnly,
          emoji: claimed.emoji,
          iconColor: claimed.iconColor
        },
        { isNew: false }
      )
    } else {
      moveFileInCache(db, {
        id: claimed.id,
        path: relativePath,
        title: claimed.title,
        fileType,
        mimeType: getMimeType(getExtension(absolutePath)),
        fileSize: stats.size,
        createdAt: new Date(claimed.createdAt),
        modifiedAt: replaced ? stats.mtime : new Date(claimed.modifiedAt)
      })
    }
    await flushProjectionEvents()
    processRename(claimed.id, claimed.path, relativePath, { sync: false })
    if (replaced) {
      syncNoteUpdate(claimed.id)
      attachmentEvents.emitSaved({ noteId: claimed.id, diskPath: absolutePath })
    }
    logger.info('Matched a file to its note under another case of its path', {
      id: claimed.id
    })

    const rekeyed = getNoteCacheByPath(db, relativePath)
    if (fileType === 'markdown' && rekeyed) {
      await this.handleMarkdownFileChange(relativePath, rekeyed, db)
    }
  }

  /**
   * Sync ships rows, not directories, so a folder made outside the app needs
   * its folder_config row now, not at the next sync start's backfill (#2841).
   * Only folders getFolders lists get one, the same set the backfill records:
   * the journal folder, canvases and excluded roots stay out of folder_config.
   */
  private handleDirAdd(eventPath: string): void {
    if (!this.vaultPath) return
    const absolutePath = this.inDiskCase(eventPath)
    const relativePath = normalizeRelativePath(path.relative(this.vaultPath, absolutePath))
    try {
      if (!createTreeFolderFilter(getConfig())(relativePath)) return
      syncFolderConfigDiscovered(relativePath)
    } catch (err) {
      const error = err instanceof Error ? err : new Error(String(err))
      logger.error('Failed to record folder', { path: relativePath, error })
      this.onError?.(error)
    }
  }

  /**
   * A folder renamed or deleted outside the app keeps its folder_config row
   * otherwise, and another device that applies the row recreates it (#2850).
   * The app's own rename and delete own their rows (isAppFolderChange), and a
   * remote delete removes its row before it removes the directory, so only
   * outside removals reach the delete, once the folder stays gone.
   */
  private handleDirUnlink(absolutePath: string): void {
    const vaultPath = this.vaultPath
    if (!vaultPath) return
    if (!isVaultReachable(vaultPath)) {
      this.waitForVaultReturn()
      return
    }
    const relativePath = normalizeRelativePath(path.relative(vaultPath, absolutePath))
    if (!relativePath || !createTreeFolderFilter(getConfig())(relativePath)) return
    if (isAppFolderChange(relativePath)) return
    const timer = setTimeout(() => {
      this.dirUnlinkTimers.delete(timer)
      if (!isVaultReachable(vaultPath) || existsSync(absolutePath)) return
      if (isAppFolderChange(relativePath)) return
      try {
        syncFolderConfigDelete(relativePath)
      } catch (err) {
        const error = err instanceof Error ? err : new Error(String(err))
        logger.error('Failed to delete removed folder record', { path: relativePath, error })
        this.onError?.(error)
      }
    }, DIR_UNLINK_SETTLE_MS)
    this.dirUnlinkTimers.add(timer)
  }

  /**
   * An event's path as the disk spells it (see `diskCaseOf`). After a
   * case-only folder rename (`Supernotes` -> `SuperNotes`) on macOS or Windows,
   * chokidar keeps watching the folder under its old case and reports its files
   * and subfolders there too. No row has the old-case path, so each file was
   * indexed again as a new note, and each subfolder recorded again: the old
   * folder came back in the sidebar, and every copy synced as a create.
   */
  private inDiskCase(absolutePath: string): string {
    const vaultPath = this.vaultPath
    if (!vaultPath) return absolutePath
    const relativePath = normalizeRelativePath(path.relative(vaultPath, absolutePath))
    const onDisk = diskCaseOf(vaultPath, relativePath)
    return onDisk === null || onDisk === relativePath ? absolutePath : path.join(vaultPath, onDisk)
  }

  /**
   * Tier 0 of ingest: list the file from `stat`, the path and the filename.
   *
   * The file is not read. Everything a sidebar row needs is here, and reading
   * the body to get the rest cost a multi-hundred-megabyte allocation and a
   * main-process GC pause for a large paste. The idle backfill fills in word
   * count, snippet, tags and search, and decides whether the file may have a
   * CRDT doc — a decision that needs its largest block, which needs the body.
   */
  private async handleMarkdownFileAdd(
    absolutePath: string,
    relativePath: string,
    db: ReturnType<typeof getIndexDatabase>,
    claimed: CanonicalNoteRef | null
  ): Promise<string | null> {
    const vaultPath = this.vaultPath
    if (!vaultPath) return null
    const stats = await fs.stat(absolutePath).catch(() => null)
    if (!stats) {
      return null
    }

    const renameMatch = await this.matchPendingRename(absolutePath, relativePath, stats)
    if (renameMatch !== null) {
      if (this.renameKeepsJournalDate(db, relativePath, renameMatch)) {
        await this.applyMarkdownRename(db, relativePath, stats, renameMatch)
        return renameMatch.contentHash
      }
      // The move changes what the file is: a journal leaving the journal folder
      // (or its date), or a date-named note joining it. Notes and journals are
      // separate sync types keyed by id, so the same id must not cross over.
      // Finish the old item's delete — a journal delete or a note delete,
      // synced — and list the file below as a new item with a fresh id.
      logger.info('Move changes the file between note and journal; re-creating it', {
        from: renameMatch.oldPath,
        to: relativePath
      })
      await renameMatch.onRealDelete()
    }

    // Genuinely new external file: fresh internal id, fs-stat dates. A path the
    // vault already has a canonical row for keeps that row's id and created
    // date, and updates rather than inserts — a stat-only full save would erase
    // bookkeeping a `stat` cannot reconstruct.
    // No watcher path writes files.
    const noteId = claimed?.id ?? newMarkdownFileId(relativePath)
    const title = extractTitleFromPath(relativePath)
    const createdAt = claimed?.createdAt ?? stats.birthtime.toISOString()
    const modifiedAt = stats.mtime.toISOString()

    syncNoteStatToCache(
      db,
      {
        id: noteId,
        path: relativePath,
        title,
        createdAt,
        modifiedAt,
        fileSize: stats.size,
        ...(claimed
          ? { localOnly: claimed.localOnly, emoji: claimed.emoji, iconColor: claimed.iconColor }
          : {})
      },
      { isNew: claimed === null }
    )
    void flushProjectionEvents()

    const noteListItem: NoteListItem = {
      id: noteId,
      path: relativePath,
      title,
      created: new Date(createdAt),
      modified: new Date(modifiedAt),
      tags: [],
      // Null, not zero: the body has not been read, so the count is unknown
      // rather than empty. The backfill's UPDATED event replaces it.
      wordCount: null,
      emoji: claimed?.emoji ?? null,
      iconColor: claimed?.iconColor ?? null,
      localOnly: claimed?.localOnly ?? false
    }

    // No sync item and no Y.Doc here. Both are gated on the file's size class,
    // and the class is not known yet: it needs the largest block, which needs
    // the body, which this path deliberately never reads. The backfill measures
    // the file and makes both calls once the answer is in — so a large file is
    // never even transiently given a sync item to withdraw.

    // Emit event to renderer
    emitEvent(NotesChannels.events.CREATED, {
      note: noteListItem,
      properties: {},
      source: 'external'
    })

    enqueueIngestBackfill({
      noteId,
      vaultPath,
      absolutePath,
      relativePath,
      fileBytes: stats.size,
      adoptedNew: claimed === null
    })

    if (claimed === null) recordActivity({ kind: 'added', source: 'watcher', path: relativePath })
    return null
  }

  /**
   * Rename detection is the one thing on the add path that still needs the
   * file's content hash — chokidar reports a rename as `unlink` then `add`, and
   * the hash is what ties the two together.
   *
   * It is only computed while a delete is actually in flight, so an ordinary
   * paste pays nothing for it, and it is computed by streaming, so even a file
   * past V8's string ceiling is hashable. A pending delete whose own row was
   * never backfilled has no cached hash to compare against; that one matches on
   * size and mtime instead, which a rename leaves untouched. The match carries
   * the new file's hash, so the rename can tell an edit it carries along.
   */
  private async matchPendingRename(
    absolutePath: string,
    relativePath: string,
    stats: Stats
  ): Promise<(RenameMatch & { contentHash: string | null }) | null> {
    if (!hasPendingDeletes()) return null

    const scan = await scanMarkdownFile(absolutePath, 0)
    const contentHash = scan?.contentHash ?? null
    const statKeys = [
      buildAddedFileIdentityKey(stats),
      buildStatRenameKey(stats.size, stats.mtime.toISOString())
    ]

    const match = checkForRename(contentHash, relativePath, statKeys)
    return match && { ...match, contentHash }
  }

  /**
   * Whether a matched unlink + add is a plain rename: the file was a journal
   * for some date and still is, for the same date, or was a note and still is.
   * A journal that seems to leave because its whole folder was moved makes the
   * config follow the folder first (see `journal-folder-follow`).
   */
  private renameKeepsJournalDate(
    db: ReturnType<typeof getIndexDatabase>,
    relativePath: string,
    renameMatch: RenameMatch
  ): boolean {
    const oldDate = getNoteCacheById(db, renameMatch.id)?.date ?? null
    let newDate = extractDateFromPath(relativePath)

    if (oldDate !== null && newDate === null && this.vaultPath) {
      const { journalFolder } = getConfig()
      const movedTo = inferMovedJournalFolder(journalFolder, renameMatch.oldPath, relativePath)
      if (
        movedTo !== null &&
        !folderExistsExactCase(this.vaultPath, journalFolder) &&
        folderExistsExactCase(this.vaultPath, movedTo)
      ) {
        followJournalFolder(movedTo)
        newDate = extractDateFromPath(relativePath)
      }
    }

    return oldDate === newDate
  }

  private async applyMarkdownRename(
    db: ReturnType<typeof getIndexDatabase>,
    relativePath: string,
    stats: Stats,
    renameMatch: RenameMatch & { contentHash: string | null }
  ): Promise<void> {
    const { id, oldPath } = renameMatch
    const cached = getNoteCacheById(db, id)

    // A rename changes the path and the title and nothing else, so the row's
    // body-derived state stays valid and is left alone — a stat-only update
    // never writes nulls over it. The backfill re-measures at the new path,
    // which is what the journal date and the search row are keyed off.
    syncNoteStatToCache(
      db,
      {
        id,
        path: relativePath,
        title: extractTitleFromPath(relativePath),
        createdAt: cached?.createdAt ?? stats.birthtime.toISOString(),
        modifiedAt: stats.mtime.toISOString(),
        fileSize: stats.size,
        localOnly: cached?.localOnly ?? false,
        emoji: cached?.emoji ?? null,
        iconColor: cached?.iconColor ?? null
      },
      { isNew: false }
    )
    await flushProjectionEvents()

    processRename(id, oldPath, relativePath, { sync: !cached?.date })

    recordActivity({ kind: 'renamed', source: 'watcher', path: relativePath, oldPath })

    // An outside edit made just before the rename and not yet taken matched
    // by file identity, and its change may have found the file gone: the
    // renamed note takes the edit here, under its own id (#5518). A row the
    // index never read has no hash to differ from, and its body stays unread.
    const renamed = getNoteCacheById(db, id)
    if (
      renamed &&
      cached?.contentHash &&
      renameMatch.contentHash !== null &&
      cached.contentHash !== renameMatch.contentHash
    ) {
      await this.handleMarkdownFileChange(relativePath, renamed, db)
    }

    if (this.vaultPath) {
      enqueueIngestBackfill({
        noteId: id,
        vaultPath: this.vaultPath,
        absolutePath: path.join(this.vaultPath, relativePath),
        relativePath,
        fileBytes: stats.size,
        adoptedNew: false
      })
    }
  }

  /**
   * Handle non-markdown file creation (PDF, images, audio, video).
   * These files don't have frontmatter, so we generate an ID and cache basic metadata.
   */
  private async handleNonMarkdownFileAdd(
    absolutePath: string,
    relativePath: string,
    fileType: 'pdf' | 'image' | 'audio' | 'video',
    db: ReturnType<typeof getIndexDatabase>,
    claimedId: string | null
  ): Promise<void> {
    if (!this.vaultPath) return
    // Get file stats for metadata
    const stats = await fs.stat(absolutePath)
    // A claimed row's file may be a case twin's: its change is held, not pushed.
    const held = claimedId !== null && holdsBinaryChange(this.vaultPath, relativePath, claimedId)

    // Generate a new ID for this file, unless the path already has one
    const id = claimedId ?? generateNoteId()

    // Get MIME type
    const ext = getExtension(absolutePath)
    const mimeType = getMimeType(ext)

    // Derive title from filename (without extension)
    const title = path.basename(absolutePath, path.extname(absolutePath))

    // Sync to cache
    syncFileToCache(db, {
      id,
      path: relativePath,
      title,
      fileType,
      mimeType,
      fileSize: stats.size,
      createdAt: stats.birthtime,
      modifiedAt: stats.mtime
    })
    void flushProjectionEvents()

    // Create list item for event
    const fileListItem: NoteListItem = {
      id,
      path: relativePath,
      title,
      created: stats.birthtime,
      modified: stats.mtime,
      tags: [],
      wordCount: 0
    }

    if (!held) syncNoteCreate(id, title, [])

    // Emit event to renderer (using same channel for unified tree)
    emitEvent(NotesChannels.events.CREATED, {
      note: fileListItem,
      properties: {},
      source: 'external',
      fileType // Include file type so renderer knows this is not markdown
    })

    if (!held) attachmentEvents.emitSaved({ noteId: id, diskPath: absolutePath })

    if (claimedId === null) recordActivity({ kind: 'added', source: 'watcher', path: relativePath })
  }

  /**
   * Handle file modification.
   * Supports all file types: markdown, pdf, images, audio, video.
   */
  private async handleFileChange(eventPath: string): Promise<void> {
    if (!this.vaultPath) return
    const absolutePath = this.inDiskCase(eventPath)
    let echo = false

    try {
      // The echo of the app's own write (see `handleFileAdd`).
      echo = await this.isOwnWrite(absolutePath)
      if (echo) return

      const relativePath = normalizeRelativePath(path.relative(this.vaultPath, absolutePath))
      const fileType = getFileType(getExtension(absolutePath))

      if (!fileType || isAppMoveEcho(this.vaultPath, relativePath)) {
        return
      }

      const db = getIndexDatabase()

      // The event's own spelling holds the row of a change queued just before
      // an outside case-only rename: the disk already spells the new name, and
      // the row moves only when the rename's unlink + add match. Adding the new
      // spelling here listed the note under a fresh id, and the unmatched
      // unlink then deleted the original (#5247). Both spellings open the file.
      const cached =
        getNoteCacheByPath(db, relativePath) ??
        getNoteCacheByPath(db, normalizeRelativePath(path.relative(this.vaultPath, eventPath)))

      if (!cached) {
        await this.handleFileAdd(absolutePath)
        return
      }

      if (fileType === 'markdown') {
        await this.handleMarkdownFileChange(cached.path, cached, db)
      } else {
        await this.handleNonMarkdownFileChange(absolutePath, cached.path, fileType, cached, db)
      }
    } catch (err) {
      const error = err instanceof Error ? err : new Error(String(err))
      this.onError?.(error)
    } finally {
      // `atomic` reports a quick delete and recreate as a change.
      if (!echo) protectLockedFile(absolutePath)
    }
  }

  /**
   * Whether the file the event names holds the app's own write. A write is
   * recorded by the path it went to, and a case twin writes the file it shares
   * by its own spelling, which the event, spelled as the disk is, does not
   * carry (#5624).
   */
  private async isOwnWrite(absolutePath: string): Promise<boolean> {
    if (await fileHoldsAppWrite(absolutePath)) return true
    const vaultPath = this.vaultPath
    if (!vaultPath) return false
    const relativePath = normalizeRelativePath(path.relative(vaultPath, absolutePath))
    for (const twinPath of listCaseTwinPaths(vaultPath, relativePath)) {
      if (twinPath !== relativePath && (await fileHoldsAppWrite(path.join(vaultPath, twinPath)))) {
        return true
      }
    }
    return false
  }

  private async handleMarkdownFileChange(
    relativePath: string,
    cached: NonNullable<ReturnType<typeof getNoteCacheByPath>>,
    db: ReturnType<typeof getIndexDatabase>
  ): Promise<false | { headerPushed: boolean }> {
    if (!this.vaultPath) return false
    // A twin that leaves between the read and the check below leaves the file
    // unshared, holding bytes that may not be this note's (#5624).
    const sharedAtRead = listCaseTwinPaths(this.vaultPath, relativePath).length > 0
    const ownWrite = appWriteCheck(path.join(this.vaultPath, relativePath))
    const file = await openVaultFile(this.vaultPath, relativePath)
    if (file === null) return false
    let content: string
    let stats: Stats
    try {
      content = await file.readFile('utf-8')
      stats = await file.stat()
    } finally {
      await file.close()
    }
    if (!content) {
      return false
    }
    // Checked again on the bytes read here: a writer may have recorded them
    // after the event's own check, and only `writeWithBaseline` writers leave
    // a pending hash in the row for the check below.
    if (ownWrite?.(content)) return false

    const parsed = parseNote(content, relativePath, stats)

    // `cached` was read before the file. A write-back that recorded its bytes
    // since, or is recording them, wrote no edit to feed back (#5605).
    const indexed = getNoteCacheById(db, cached.id) ?? cached
    if (!isOutsideEdit(db, cached.id, indexed, content)) {
      return false
    }

    // A locked note's outside edit is kept as a version and its locked text
    // written back; it never reaches the index, the CRDT or the peers (#2606).
    if (
      isNoteLocked(cached.id, relativePath) &&
      (await restoreLockedNoteFile(cached.id, content))
    ) {
      return false
    }

    if (refusesCaseTwinFile(this.vaultPath, relativePath, cached.id)) return false
    if (sharedAtRead) {
      logger.warn('A case twin left the file during its read; the bytes stay out of the doc', {
        noteId: cached.id,
        path: relativePath
      })
      return false
    }

    const syncResult = syncNoteToCache(
      db,
      {
        id: cached.id,
        path: relativePath,
        fileContent: content,
        // The baseline moves to the edit only once the doc holds it.
        contentHash: baselineBeforeFeed(db, cached.id, content),
        frontmatter: parsed.frontmatter,
        parsedContent: parsed.content,
        title: cached.title,
        createdAt: cached.createdAt,
        modifiedAt: parsed.modified,
        localOnly: cached.localOnly ?? false,
        emoji: cached.emoji ?? null,
        iconColor: cached.iconColor ?? null
      },
      { isNew: false }
    )
    void flushProjectionEvents()
    queueEmbeddedVaultFiles(cached.id, parsed.content)
    // The header (cover, tags, aliases, properties) reaches peers only in the
    // note or journal record; the feed below carries the body alone (#6675).
    const headerPushed = pushOutsideHeaderEdit(
      { id: cached.id, date: syncResult.date },
      syncResult.frontmatterHash,
      indexed.frontmatterHash
    )

    const tags = syncResult.tags
    const properties = extractProperties(parsed.frontmatter)
    const title = cached.title

    if (tags.length > 0) {
      ensureTagDefinitions(getDatabase(), tags)
    }

    emitEvent(NotesChannels.events.UPDATED, {
      id: cached.id,
      changes: {
        title,
        content: parsed.content,
        tags,
        properties,
        modified: new Date(parsed.modified),
        wordCount: syncResult.wordCount,
        snippet: syncResult.snippet
      },
      source: 'external'
    })
    ingestOutsideEdit(db, cached.id, content, () =>
      feedExternalEditToCrdt(cached.id, parsed.content, writingFrontmatterOf(parsed.frontmatter))
    ).catch((err: unknown) => {
      logger.warn('Failed to feed external edit to CRDT', { noteId: cached.id, error: err })
    })

    // Markdown wins: a `- [x]`/`- [ ]` flipped outside the app is the user's
    // intent for that task, so the DB row follows the file. Only flipped lines:
    // `cached` still holds the state acknowledged before this edit, and a line
    // the edit did not touch can trail a task completed elsewhere.
    reconcileTaskCheckboxesFromMarkdown({
      markdown: parsed.content,
      acknowledged: cached.taskChecks,
      fileModifiedAt: stats.mtime
    }).catch((err: unknown) => {
      logger.warn('Failed to reconcile task checkboxes from external edit', {
        noteId: cached.id,
        error: err
      })
    })

    if (isJournalPath(relativePath)) {
      const journalDate = extractJournalDate(relativePath)
      emitEvent(JournalChannels.events.ENTRY_UPDATED, {
        date: journalDate,
        entry: externalJournalEntry({
          // The renderer caches this payload as the open entry, and the journal
          // editor passes its id to every task it creates. Omitting the id left
          // that entry id undefined after any on-disk edit, so a task created
          // in the day afterwards was linked to nothing (#2271).
          id: cached.id,
          date: journalDate,
          content: parsed.content,
          metadata: syncResult,
          modified: new Date(parsed.modified),
          created: new Date(cached.createdAt)
        }),
        source: 'external'
      })
    }
    return { headerPushed }
  }

  /**
   * Handle non-markdown file modification (PDF, images, audio, video).
   * For these files, we mainly update the modified timestamp and file size.
   */
  private async handleNonMarkdownFileChange(
    absolutePath: string,
    relativePath: string,
    fileType: 'pdf' | 'image' | 'audio' | 'video',
    cached: NonNullable<ReturnType<typeof getNoteCacheByPath>>,
    db: ReturnType<typeof getIndexDatabase>
  ): Promise<void> {
    if (!this.vaultPath) return
    // Pushed, bytes that may be a case twin's land on every device as this
    // row's attachment (#5522, #5560).
    if (holdsBinaryChange(this.vaultPath, relativePath, cached.id)) return
    // Get file stats for updated metadata
    const stats = await fs.stat(absolutePath)

    // Update cache with new metadata
    syncFileToCache(db, {
      id: cached.id,
      path: relativePath,
      title: cached.title,
      fileType,
      mimeType: cached.mimeType,
      fileSize: stats.size,
      createdAt: new Date(cached.createdAt),
      modifiedAt: stats.mtime
    })
    void flushProjectionEvents()

    syncNoteUpdate(cached.id)

    // Emit update event
    emitEvent(NotesChannels.events.UPDATED, {
      id: cached.id,
      changes: {
        modified: stats.mtime,
        fileSize: stats.size
      },
      source: 'external',
      fileType
    })

    attachmentEvents.emitSaved({ noteId: cached.id, diskPath: absolutePath })
  }

  /**
   * Handle file deletion.
   * Tracks as pending delete to detect renames (delete + add with same UUID).
   * `keepUnpaired` still lets a rename claim the row, but a removal that
   * pairs with nothing keeps its row and syncs no delete. `deferred` arms no
   * rename window; the rescan settles its batch after its last add.
   */
  private handleFileDelete(
    absolutePath: string,
    {
      keepUnpaired = false,
      deferred = null,
      renamedTo: caseRenamedTo = null
    }: {
      keepUnpaired?: boolean
      deferred?: DeferredDeletes | null
      /** The new spelling of a case-only rename (`recordRawEvent`). */
      renamedTo?: string | null
    } = {}
  ): void {
    const lastChangeKey = this.recentIdentities.take(absolutePath)
    const renamedTo = this.renameTargets.take(absolutePath) ?? caseRenamedTo
    this.addedFileKeys.forget(absolutePath)
    const vaultPath = this.vaultPath
    if (!vaultPath) return
    if (!isVaultReachable(vaultPath)) {
      this.waitForVaultReturn()
      return
    }

    try {
      const relativePath = normalizeRelativePath(path.relative(vaultPath, absolutePath))

      if (isCanvasFilePath(relativePath)) {
        // A moved canvas is re-pointed by the open's canvas reconcile, not here.
        if (keepUnpaired) return
        trackExternalCanvasRemoval(
          vaultPath,
          relativePath,
          () => this.isGoneFromVault(vaultPath, absolutePath, relativePath),
          deferred
        )
        return
      }

      const db = getIndexDatabase()

      // Get cached entry to get the UUID
      const cached = getNoteCacheByPath(db, relativePath)
      if (!cached) {
        // Not in cache, nothing to do
        return
      }

      // The row's own date, not the path read with today's config: a journal
      // folder or format change between the row's indexing and this unlink
      // must not turn a journal's delete into a note delete, or back.
      const journalDate = cached.date ?? null
      const isJournal = journalDate !== null

      // Track as pending delete - wait for potential rename (matching 'add'
      // event with the same content hash). A row the tier-1 backfill has not
      // reached yet has no hash, so it carries size + mtime instead; without
      // that, renaming a just-pasted file would read as a delete plus a new
      // note. A file whose outside change has not run yet carries that change's
      // identity key, since the row's hash and stat both trail the edit
      // (#5518). A row with neither never matches and degrades to a real
      // delete after the window.
      const statKey =
        lastChangeKey ??
        (cached.contentHash
          ? null
          : buildStatRenameKey(cached.fileSize ?? null, toIsoOrNull(cached.modifiedAt)))
      const renamedFile = this.renamedFileToAdd(vaultPath, renamedTo, db)
      const renamedPath =
        renamedFile && normalizeRelativePath(path.relative(vaultPath, renamedFile))

      trackPendingDelete(
        cached.id,
        cached.contentHash ?? '',
        relativePath,
        async () => {
          if (keepUnpaired) return
          // The note was moved, not deleted: a folder rename or a synced move
          // re-keyed its canonical row before the index followed.
          const canonicalPath = findCanonicalNotePath(cached.id)
          if (canonicalPath !== null && canonicalPath !== relativePath) return
          if (!(await this.isGoneFromVault(vaultPath, absolutePath, relativePath))) return
          // A locked note removed outside the app gets its locked text back
          // instead of a delete that would reach every device (#2606).
          if (
            isNoteLocked(cached.id, relativePath) &&
            (await restoreLockedNoteFile(cached.id, null))
          ) {
            return
          }
          // Before the note goes, so a crash before its whiteboards follow is resumed.
          markNoteCanvasesForRemoval(cached.id)
          // Enqueue sync delete BEFORE cache removal (enqueue reads cache for vector clock)
          if (isJournal && journalDate) {
            await enqueueJournalDelete(cached.id, journalDate)
          } else {
            await syncNoteDelete(cached.id)
          }

          deleteNoteFromCache(db, cached.id)
          void flushProjectionEvents()
          // A folder delete and a file removed outside the app both land here,
          // and neither goes through `deleteNoteCommand`.
          void unlinkTasksFromDeletedNote(cached.id)
          // Its whiteboards go with it, kept for a put-back from the Trash (#6668).
          await removeNoteCanvases(cached.id)

          recordActivity({ kind: 'removed', source: 'watcher', path: relativePath })

          // Emit delete event
          emitEvent(NotesChannels.events.DELETED, {
            id: cached.id,
            path: relativePath,
            source: 'external'
          })

          // Also emit journal event if this is a journal entry
          if (isJournal && journalDate) {
            emitEvent(JournalChannels.events.ENTRY_DELETED, {
              date: journalDate,
              source: 'external'
            })
          }

          await Promise.resolve()
        },
        statKey,
        deferred,
        renamedPath
      )
      if (renamedFile !== null && renamedPath !== null) {
        void this.addRenamedFile(cached.id, renamedFile, renamedPath)
      }
    } catch (error) {
      this.onError?.(error instanceof Error ? error : new Error(String(error)))
    }
  }

  /**
   * The file the unlinked file was renamed to, when the watcher would add it.
   * A file the index already lists is another note's: a move to another folder
   * names its new name in the old folder, and the add of that note's file fed
   * a body the index had not read to its doc.
   */
  private renamedFileToAdd(
    vaultPath: string,
    renamedTo: string | null,
    db: ReturnType<typeof getIndexDatabase>
  ): string | null {
    if (renamedTo === null) return null
    const relativePath = normalizeRelativePath(path.relative(vaultPath, renamedTo))
    if (getNoteCacheByPath(db, relativePath)) return null
    try {
      const stats = lstatSync(renamedTo, { throwIfNoEntry: false })
      return stats?.isFile() && !this.isIgnored(vaultPath, renamedTo, stats) ? renamedTo : null
    } catch (error) {
      logger.debug(`Not adding renamed file ${renamedTo}: ${String(error)}`)
      return null
    }
  }

  /**
   * The add of the file an unlinked file was renamed to, from the unlink and
   * not the folder's event (`RenameTargets`): on macOS that event can come
   * seconds after the rename window closed, or never. chokidar's own add of
   * the file, if it comes, waits for this one and finds its row. Only this add
   * may take the delete. One that does not take it shows the name was not
   * this file's, and the delete pairs with any add for the rest of its window.
   */
  private async addRenamedFile(
    id: string,
    renamedFile: string,
    renamedPath: string
  ): Promise<void> {
    try {
      await this.handleFileAdd(renamedFile, true)
    } finally {
      forgetRenameTarget(id, renamedPath)
    }
  }

  /**
   * Whether an unlinked file is really gone once its rename window closes.
   * Note and canvas removals both pass through here.
   */
  private async isGoneFromVault(
    vaultPath: string,
    absolutePath: string,
    relativePath: string
  ): Promise<boolean> {
    // The vault can leave inside the rename window: an unmount or a
    // recursive delete takes the files before the database.
    if (!isVaultReachable(vaultPath)) {
      this.waitForVaultReturn()
      return false
    }
    // chokidar reports a file it cannot open (chmod 000, an antivirus lock)
    // as unlinked (#2764), and iCloud evicts to a placeholder (#3004).
    const gone = await isGoneFromDisk(absolutePath)
    if (!gone) {
      logger.info('Unlinked file is still in the vault; keeping it', { path: relativePath })
    }
    return gone
  }
}

// ============================================================================
// Module-level Singleton
// ============================================================================

let watcherInstance: VaultWatcher | null = null

/**
 * Get the singleton watcher instance.
 */
export function getWatcher(): VaultWatcher {
  if (!watcherInstance) {
    watcherInstance = new VaultWatcher()
  }
  return watcherInstance
}

/**
 * Start the file watcher for a vault.
 * @param vaultPath - Absolute path to the vault
 * @param excludePatterns - Optional patterns to exclude from watching (defaults to config)
 */
// Watcher errors can burst per-file (e.g. a permission-denied subtree), so
// sample telemetry to one report per minute — same idea as trackIpcError's
// 60s throttle. Every error still reaches the local log.
let lastWatcherErrorTrackedAt = 0
const WATCHER_ERROR_TRACK_INTERVAL_MS = 60_000

export async function startWatcher(vaultPath: string, excludePatterns?: string[]): Promise<void> {
  const watcher = getWatcher()
  // Use provided patterns or fall back to config
  const patterns = excludePatterns ?? getConfig().excludePatterns ?? []
  await watcher.start({
    vaultPath,
    excludePatterns: patterns,
    onError: (error) => {
      // A locked or vanished single file is the machine's doing, not ours: the
      // watcher carries on watching everything else, so there is nothing to
      // report and nothing the user can act on. Marked rather than skipped
      // here so it also stays out of the throttle window below and cannot
      // crowd out a genuine watcher failure for a minute.
      if (isWatchEnvironmentError(error)) {
        markExpectedCondition(error)
        logger.warn('Watch failed for a locked or missing path:', error)
        return
      }

      logger.error('Error:', error)
      const now = Date.now()
      if (now - lastWatcherErrorTrackedAt >= WATCHER_ERROR_TRACK_INTERVAL_MS) {
        lastWatcherErrorTrackedAt = now
        trackMainError('vault', 'watcher', error)
      }
    }
  })
}

/**
 * Stop the file watcher.
 */
export async function stopWatcher(): Promise<void> {
  if (watcherInstance) {
    await watcherInstance.stop()
  }
}
