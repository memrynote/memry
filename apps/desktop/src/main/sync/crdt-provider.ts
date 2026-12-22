import * as Y from 'yjs'
import type { FileHandle } from 'fs/promises'
import { BrowserWindow } from 'electron'
import {
  CRDT_EVENTS,
  CRDT_FRAGMENT_NAME,
  type CrdtDocWaitEvent,
  type CrdtRemoteBodyWait
} from '@memry/contracts/ipc-crdt'
import { createLogger } from '../lib/logger'
import { broadcastToAllWindows } from '../lib/window-broadcast'
import {
  getDatabase,
  getIndexDatabase,
  isDatabaseInitialized,
  type DataDb
} from '../database/client'
import { getOrCreateVaultUuid } from '../agent/storage/vault-id'
import type { DrizzleDb } from '@memry/sync-client/item-handlers/types'
import { crdtBodyDebtStore } from './engine/crdt-body-debts'
import { getNoteCacheById } from '@main/database/queries/notes'
import type { NoteBodyOutbox } from './note-body-outbox'
import { NOTE_BODY_FULL_STATE_PAYLOAD, SyncQueueManager } from '@memry/sync-client/queue'
import { MicrotaskBatchBroadcaster } from '@memry/sync-client/microtask-batch-broadcaster'
import { parallelWithLimit } from '@memry/sync-client/concurrency'
import { MAX_CRDT_SNAPSHOT_BATCH_ENTRIES } from '@memry/sync-client/crdt-payload'
import { isSyncDecided, isSyncEligible } from '@memry/sync-client/sync-eligibility'
import { crdtWriteback } from './crdt-writeback-port'
import { holdOpenRoots } from './crdt-root-guard'
import { recordNetworkUpdate } from './crdt-network-update'
import {
  openCrdtPersistence,
  readOnlyStore,
  type CrdtPersistence,
  type CrdtStoreReader,
  type LateCrdtStore
} from './crdt-persistence'
import { forksFrom, writeNote } from './crdt-late-store'
import {
  readSnapshotWatermark,
  writeSnapshotWatermark,
  SNAPSHOT_WATERMARK_META_KEY,
  type CrdtSnapshotWatermark
} from '@memry/sync-client/crdt-snapshot-watermark'
import { getCrdtInMemorySessions, recordCrdtPersistenceOutcome } from '../store'
import { prepareVaultCrdtStore } from './crdt-store-path'
import { reconcileCrdtStoreEpoch } from './crdt-store-epoch'
import { clearOwedFileBody, owesFileBody, recordOwedFileBody } from './crdt-owed-file-body'
import { getVaultRoot } from '../vault/notes-io'
import { refusesCaseTwinFile } from '../vault/note-sync'
import { openVaultFile } from '../lib/paths'
import { completeWithin, SHUTDOWN_CLOSE_VAULT_RESERVE_MS } from '../shutdown-sequence'
import { OutsideVaultError } from '../lib/errors'
import { parseNote } from '../vault/frontmatter'
import { holdsUnstoredFile, recordBaseline, takesUnstoredFile } from './writeback-baseline'
import { isBinaryNote } from './note-body-apply'
import { loadBlockNoteConverter } from './blocknote-converter-loader'
import { seedFragment } from './converter-worker-bridge'
import { repairEmptyBlockIds } from './repair-block-ids'
import { compactYDoc } from '@memry/sync-client/crdt-compact-utils'
import { isBinaryNoteRow } from '@memry/shared/file-types'
import { classifyMarkdownContent, classifyMarkdownStat } from '@memry/shared/markdown-class'
import {
  CRITIC_MARKUP_MARKS_ARRAY,
  CRITIC_UNDO_ANCHORS,
  LINK_REFERENCE_DEFINITIONS_ARRAY,
  LINK_REFERENCE_USAGES_ARRAY,
  MARKDOWN_SOURCE_MAP,
  WRITING_ALTERNATIVES_ARRAY,
  WRITING_GHOSTS_ARRAY,
  WRITING_OVERFLOW_ARRAY,
  writingFrontmatterOf
} from '@memry/shared'

const log = createLogger('CrdtProvider')

/** A reserved y-leveldb meta doc: never in the doc list, never opened (#2421). */
const OWED_COMPACTIONS_DOC = '__memry_owed_compactions__'
const OWED_COMPACTIONS_KEY = 'owedCompactions'

interface IpcOrigin {
  source: 'ipc'
  windowId: number
}

const ORIGIN_NETWORK = 'network'
export const ORIGIN_LOCAL = 'local'
/** The store's state of a note, applied to its live doc by a late store's switch (`adoptLateStore`). */
const ORIGIN_LATE_STORE = 'late-store'
/** This device's updates still queued for the server, applied to a stored doc (`applyQueuedUpdates`). */
const ORIGIN_OUTBOX = 'outbox'
/** Store meta key of the seed-duplicate repair's per-note marker (#5289). */
const SEED_REPAIR_META_KEY = 'seedDuplicateRepairedAt'
/**
 * An update this size or smaller holds no items and no deletes: an empty doc
 * encodes to 2 bytes, and any struct or delete adds more than 2.
 */
export const EMPTY_DOC_UPDATE_BYTES = 4
const SIZE_CHECK_INTERVAL_MS = 60_000
const ENCODED_SIZE_COMPACTION_THRESHOLD = 1024 * 1024
const ACCUMULATED_BYTES_RECHECK_THRESHOLD = 512 * 1024
const DEFAULT_INACTIVE_DOC_LIMIT = 32
/**
 * How long a vault close waits for one CRDT store call (#5698). A call past it
 * is stalled, not slow: a quit reserves this much for the provider's store
 * flush and the whole vault close behind it, and the close's other bounded
 * waits sit at the same scale (`HELD_WORK_CAP_MS`, 1,500 ms;
 * `FLUSH_WINDOW_TIMEOUT_MS`, 2,000 ms). Per call, so a close that stores many
 * docs is never cut short while the store makes progress.
 */
const STORE_CALL_CLOSE_WAIT_MS = SHUTDOWN_CLOSE_VAULT_RESERVE_MS
/** How long an editor open with no store waits for the server body merge to answer (#2544). */
export const EDITOR_OPEN_MERGE_TIMEOUT_MS = 3_000

/** What the sync coordinator knows about a note's server body; see `waitsForRemoteBody`. */
export interface RemoteBodyQuery {
  /** The server holds state for the note that this device has not merged. */
  hasUnmerged: (noteId: string) => boolean
  /** The note's pulls keep failing on a server answer, so merging may never finish. */
  isStuck: (noteId: string) => boolean
  /** The session ended: no pull runs as this user until they sign in again. */
  signedOut: () => boolean
  /** The last pull found no vault key (a locked keychain); signing in does not fix it. */
  vaultLocked: () => boolean
  /**
   * Durable proof that the server holds nothing of the note: created here,
   * never synced, and no sign of a server body (#5371).
   */
  neverSynced: (noteId: string) => boolean
}

/**
 * What a snapshot push may claim about the state it carries (#2299, protocol 07
 * §7.7). Read in the same synchronous step as the encode it describes: a
 * change-feed page can land bodies and move LAST_CURSOR during any later await,
 * and a cursor read after the encode would claim rows the state does not hold.
 */
export interface SnapshotCoverage {
  /** The note held tracked, unmerged server state at the encode: never the pruning route. */
  unmerged: boolean
  /** The feed cursor through which the state holds every note_body row; absent claims nothing. */
  coversThrough?: number
  /**
   * The server snapshot revision this doc had merged (or pushed) before the
   * encode. Read BEFORE the bytes: a revision merged after them is not in them.
   */
  baseRevision?: string
}

/**
 * The coverage of the next push of a note. `heldRevision` is the snapshot
 * revision the doc holds, read before the encode.
 */
export type SnapshotCoverageReader = (
  noteId: string,
  heldRevision: string | undefined
) => SnapshotCoverage

/** A snapshot push the server refused as not covering its stored snapshot (#2299). */
export interface SnapshotRefusal {
  /** The refusing snapshot's feed cursor, when the server named one. */
  cursor: number | null
  /** The refused push carried a claim. */
  claimed: boolean
  /** The held snapshot revision the refused push was encoded against. */
  baseRevision?: string
}

const NO_COVERAGE: SnapshotCoverageReader = () => ({ unmerged: false })
const NOT_PAUSED = (): boolean => false
const ALWAYS_ONLINE = (): boolean => true

/** The pre-encode read `encodeForPush` needs; only `readPushBase` makes one. */
interface PushBase {
  readonly noteId: string
  readonly revision: string | undefined
}

export type SnapshotPushFn = (
  noteId: string,
  state: Uint8Array,
  coverage: SnapshotCoverage
) => Promise<void>

/** One note's full document state, ready to be encrypted and sent. */
export interface SnapshotBatchEntry {
  noteId: string
  state: Uint8Array
  coverage: SnapshotCoverage
}

/**
 * Send several notes' full states in as few requests as the server allows.
 *
 * Total by contract: it never rejects, and the map it returns has an entry for
 * every noteId it was handed. `false` means "not on the server" — a per-note
 * rejection, a transport failure, an old server whose fallback also failed —
 * and the provider treats every one of them exactly as it treats a failed
 * single-note push: counters restored, note still pending.
 */
export type SnapshotBatchPushFn = (entries: SnapshotBatchEntry[]) => Promise<Map<string, boolean>>

/**
 * A note's snapshot bytes, captured and detached from the push that sends them.
 *
 * `pushSnapshotForNote` used to do both in one closure, which is what made
 * batching impossible: the send was inside the per-note bookkeeping. Producing
 * one of these performs every skip check and every "reset before push" step the
 * single-note path documents; `settle` performs the "restore on failure" and
 * "close a doc that was not already open" halves. Exactly one `settle` call per
 * prepared snapshot, whatever happened in between.
 */
interface PreparedSnapshot {
  noteId: string
  state: Uint8Array
  coverage: SnapshotCoverage
  settle: (pushed: boolean) => Promise<void>
}

export interface CrdtProviderOptions {
  inactiveDocLimit?: number
  now?: () => number
}

export interface CrdtDocSizeMetric {
  noteId: string
  encodedSizeBytes: number
  accumulatedBytes: number
  pendingSnapshotBytes: number
  windowCount: number
  lastTouchedAt: number
}

export interface CrdtOpenDocMetrics {
  count: number
  totalEncodedSizeBytes: number
  totalAccumulatedBytes: number
  docs: CrdtDocSizeMetric[]
}

interface ActiveDoc {
  doc: Y.Doc
  windowIds: Set<number>
  accumulatedBytes: number
  pendingSnapshotBytes: number
  lastEncodedSize: number
  lastSizeCheckAt: number
  lastTouchedAt: number
  /**
   * "This note never leaves the device", cached off the index row at doOpen.
   *
   * Cached rather than read per update because the only reader that matters is
   * `onDocUpdate`, which runs on every keystroke: a `getIndexDatabase()` lookup
   * there would put a synchronous SQLite round-trip on the typing path. Opening
   * a doc already pays an async store read plus (usually) a file stat, read and
   * markdown parse, so one more primary-key SELECT there is noise.
   *
   * Kept in step by `setNoteLocalOnly`, which the note runtime calls from the
   * same function that writes the flag to both databases. A doc that is closed
   * when the toggle happens needs nothing: its next doOpen re-reads the row.
   *
   * Every path that would send this doc's bytes to the server reads it, through
   * `sendsBody`: the update-queue branch of `onDocUpdate`, and the three
   * snapshot pushes in `close`, `pushAllSnapshots` and `compactDoc`.
   * `pushSnapshotForNote` is reached for notes with no open doc at all and
   * re-reads the row instead.
   */
  localOnly: boolean
  /**
   * A binary note's doc (`isBinaryNote`), cached at doOpen like `localOnly`.
   * Its file is the blob, so nothing written to the doc is the note's body,
   * and none of it may reach the server (#5607).
   */
  binary: boolean
  closing?: boolean
  /**
   * Set by `purge` before it awaits anything. `onDocUpdate` neither stores,
   * queues nor broadcasts an edit to a doc being purged, whatever its source
   * (an editor keystroke, a body save's feed): it would land an old-generation
   * row after the purge dropped the rest (#5359). A plain `close` leaves this
   * unset and keeps the edits that reach it, so the flush still persists them.
   */
  purging?: boolean
  /**
   * Opened unseeded with no store, and neither a remote update, a seed nor
   * `takeFileAfterMerge` has reached it yet. A body fed into such a doc shares
   * no Yjs items with the server body (#2536, #2646). With a store, loaded
   * older than a file a launch with no store wrote, until `takeFileAfterMerge`
   * decides that file (`takeOfflineEdit`). An editor bound to it shows its
   * loading state until it ends (`crdt:doc-loaded`, #5290).
   */
  awaitingMerge: boolean
  /**
   * Callers of `whenStored(noteId, doc)` for this entry's doc instance. A
   * caller names the instance it serialized, and is answered only by a store
   * of that instance: a doc reopened from the store may lack what this one
   * held, so a store of it says nothing about this one's bytes. A caller
   * naming another instance is never queued here. A close answers them once
   * a store of this doc's whole state lands, and drops them unanswered when
   * none does (`settleStoreBeforeDestroy`, `recordDocFile`, #5698).
   */
  storedWaiters: Array<() => void>
}

/** The store the open's probe timed out on, while the session waits for it (`adoptLateStore`). */
interface LateStoreWait {
  store: LateCrdtStore
  /** Resolves once the wait has switched the session, given up or been cancelled, and closed what it did not adopt. */
  settled: Promise<void>
  /** The last state of each doc closed meanwhile, for the switch to store. */
  closed: Map<string, Uint8Array>
  /** Notes purged meanwhile, for the switch to clear from the store. */
  purged: Set<string>
}

export class CrdtProvider {
  private docs = new Map<string, ActiveDoc>()
  /** See `holdDoc`. Keyed by note, so a hold taken before `open` covers the doc it opens. */
  private holds = new Map<string, number>()
  /**
   * Server time (ms) of the remote update `applyRemoteUpdate` is merging, for
   * the write-back its synchronous `update` event arms (#2515).
   */
  private applyingRemoteEditedAtMs: number | undefined
  private openLocks = new Map<string, Promise<Y.Doc>>()
  /** In-flight closes by note. An open of the note waits for its close (`close`). */
  private closeLocks = new Map<string, Promise<void>>()
  /** Docs whose close landed a store of their whole state before destroying them. */
  private storedAtClose = new WeakSet<Y.Doc>()
  private persistence: CrdtPersistence | null = null
  /** See `LateStoreWait`. Null once the session switched to it, gave up on it, or was destroyed. */
  private lateStore: LateStoreWait | null = null
  /** Counts `destroy()` calls, so an open that outlived one cancels its late store. */
  private destroys = 0
  /** See `storeId`. Minted on every successful open, dropped on `destroy()`. */
  private storeIdentity: string | null = null
  private persistenceReady = false
  private persistenceInitPromise: Promise<void> | null = null
  private updateQueue: NoteBodyOutbox | null = null
  private snapshotPushFn: SnapshotPushFn | null = null
  private snapshotBatchPushFn: SnapshotBatchPushFn | null = null
  /** See `setSyncPaused`. */
  private syncPaused: () => boolean = NOT_PAUSED
  /** See `setNetworkOnline`. */
  private networkOnline: () => boolean = ALWAYS_ONLINE
  private snapshotCoverage: SnapshotCoverageReader = NO_COVERAGE
  /** See `setSnapshotDeferral`. */
  private deferSnapshot: ((noteId: string) => void) | null = null
  /** Answers whether the owe is durable (#2421). */
  private oweRemoteMerge:
    | ((noteId: string, reason: 'local_only' | 'compaction' | 'unstored_file') => boolean)
    | null = null
  /** See `setRemoteMerge`. */
  private mergeRemote: ((noteId: string) => Promise<boolean>) | null = null
  /** See `setRemoteBodyQuery`. */
  private remoteBody: RemoteBodyQuery | null = null
  /** See `settleUnwiredEditorDocs`. */
  private syncStartFailed = false
  /** Notes whose file this session compared with the baseline at open (#5319). */
  private offlineEditChecked = new Set<string>()
  /**
   * The data DB handle and vault the open store belongs to, bound at init
   * (#2421): a detached compaction owes its debt there, and never to a vault
   * opened since.
   */
  private boundVault: { db: DataDb; vaultUuid: string } | null = null
  /**
   * Path of the vault this provider was initialized for, as named by the
   * PROVIDER_READY broadcast. Null when unknown: no vault yet, or a caller that
   * named none while the vault status was still unset.
   */
  private servedVaultPath: string | null = null
  /** Runs the owed-compactions marker's read-modify-writes one at a time. */
  private owedCompactions: Promise<void> = Promise.resolve()
  /**
   * Snapshot claims this session cannot vouch for (#2299, 07 §7.7.1): a claim
   * says the doc holds every body at or below LAST_CURSOR, which holds only for
   * a doc merged from this store. `storeUnreconciled` covers the whole store
   * (its epoch reconcile threw); `unvouchedNotes` holds notes whose doc was
   * created or seeded without persisted state (a new note or journal, a
   * markdown seed, a failed store read) or that the feed dropped as rowless,
   * until a whole-body pull of the note merges. In-memory mode vouches for
   * nothing. Session-only: the next open re-derives them.
   */
  private storeUnreconciled = false
  private unvouchedNotes = new Set<string>()
  /**
   * Notes already given a full-state row during the current queue-less stretch
   * — see `recordUnqueuedUpdate`. Purely a write-dedupe: the rows live in
   * sync_queue.
   */
  private recordedUnqueuedNotes = new Set<string>()
  private readonly inactiveDocLimit: number
  /** Bootstrap-only raise over `inactiveDocLimit`; see raiseInactiveDocCapacity. */
  private inactiveDocCapacityOverride: number | null = null
  private readonly now: () => number
  private compactingDocs = new Set<string>()
  private compactionBuffers = new Map<string, Uint8Array[]>()
  /** Each note's updates on their way to the store, chained in order (`whenPersisted`). */
  private persisting = new Map<string, Promise<void>>()
  /** Aborted when a vault close starts: `whenPersisted` stops waiting on a stalled store. */
  private closing = new AbortController()
  /**
   * Notes whose store missed an update: a later update alone leaves the gap,
   * so the next store writes the doc's whole state (`persistUpdate`).
   */
  private storeOwed = new Set<string>()
  private networkBatcher = new MicrotaskBatchBroadcaster((noteId, merged) => {
    this.broadcastToWindows(noteId, merged, ORIGIN_NETWORK, undefined)
  })

  constructor(options: CrdtProviderOptions = {}) {
    this.inactiveDocLimit = Math.max(1, options.inactiveDocLimit ?? DEFAULT_INACTIVE_DOC_LIMIT)
    this.now = options.now ?? Date.now
  }

  /**
   * How many editor-less docs stay cached before the LRU starts closing them.
   *
   * A caller that holds several docs open across an await — sync's batch CRDT
   * pull is the one that does — must not open more than this in one pass, or
   * the docs it opened first are closed underneath it. See applyCrdtBatch.
   */
  get inactiveDocCapacity(): number {
    return this.inactiveDocCapacityOverride ?? this.inactiveDocLimit
  }

  /**
   * Temporarily hold more editor-less docs than the steady-state limit —
   * bootstrap bulk apply raises this so a cold CRDT batch is not forced into
   * limit-sized sub-chunks. Returns the restore function; calling it drops the
   * override and immediately evicts back down to the steady-state limit
   * through the normal close path, so every doc shed by the revert is flushed
   * to the store (and pushes its pending snapshot) exactly as an ordinary
   * eviction would.
   *
   * Never lowers the effective capacity: a second concurrent raise keeps the
   * larger of the two, and restore is idempotent. Callers must not hold more
   * docs open across an await than the capacity in force once they restore —
   * the same contract `inactiveDocCapacity` documents.
   */
  raiseInactiveDocCapacity(limit: number): () => Promise<void> {
    const requested = Math.max(this.inactiveDocLimit, Math.floor(limit))
    this.inactiveDocCapacityOverride = Math.max(requested, this.inactiveDocCapacityOverride ?? 0)
    let restored = false
    return async () => {
      if (restored) return
      restored = true
      this.inactiveDocCapacityOverride = null
      await this.evictInactiveDocsIfNeeded()
    }
  }

  /**
   * Wired by the sync runtime once its engine exists (#2299). Until then, and
   * after teardown, every push claims nothing and its fn routes it as before.
   */
  setSnapshotCoverage(reader: SnapshotCoverageReader | null): void {
    this.snapshotCoverage = reader ?? NO_COVERAGE
  }

  /**
   * Wired by the sync runtime to its snapshot scheduler. With it set, a doc the
   * LRU evicts hands its pending snapshot to the scheduler instead of pushing
   * it on the spot.
   *
   * Eviction is one doc per open, so a vault written in bulk (an import, a
   * seed) evicted, and pushed, one `POST /sync/crdt/snapshot` per note: 200
   * notes spent ~120 requests in ten seconds, on the same per-device budget as
   * `/sync/crdt/updates`, and drew 429s. The scheduler sends them together
   * through `/sync/crdt/snapshot/batch`. Nothing is weakened: the body already
   * reached the server through `/sync/crdt/updates`, the snapshot is only a
   * compaction point, and a close-time push that failed was dropped anyway.
   * A main-process edit to a closed note defers the same way (#2763): its
   * caller replies only after the close, and a push the server refuses spends
   * ~14 s in retries. A close an editor or teardown asks for still pushes
   * before it returns.
   */
  setSnapshotDeferral(defer: ((noteId: string) => void) | null): void {
    this.deferSnapshot = defer
  }

  /**
   * Wired by the sync runtime: owe a note a whole-body pull, which flags it
   * until that pull merges. A note leaving local-only needs it (#2299): the
   * change feed skipped its bodies without flagging it.
   */
  setOweRemoteMerge(
    owe: ((noteId: string, reason: 'local_only' | 'compaction' | 'unstored_file') => boolean) | null
  ): void {
    this.oweRemoteMerge = owe
    if (owe) void this.oweStoredCompactions(owe)
  }

  /**
   * Wired by the sync runtime: merge the server's whole body for a note into
   * its live doc. With no store, a seeded push (a create, the oversized-update
   * fallback) of a closed note merges first and seeds only a doc the server
   * left empty (#2594). See `openWithBody`.
   */
  setRemoteMerge(merge: ((noteId: string) => Promise<boolean>) | null): void {
    this.mergeRemote = merge
  }

  /**
   * Wired by the sync runtime: what the coordinator knows about a note's
   * server body, asked instead of reading it off a merge result (#5290).
   */
  setRemoteBodyQuery(query: RemoteBodyQuery | null): void {
    this.remoteBody = query
  }

  /**
   * With no store, whether an empty doc must wait for the server body instead
   * of seeding from the file (#5290). A seed beside a body the server holds
   * duplicates it once the body merges (#2536). So the doc waits while the
   * merge did not complete or left server state unmerged. It seeds only when
   * the server provably holds nothing this device lacks, or for a local-only
   * note. An editor open (`editorOpen`) also seeds a note created here that
   * provably never synced, which opens editable offline (#5371); a seeded
   * push of one keeps waiting, so the push stays owed. Every other offline or
   * stuck note keeps waiting, and its editors show the vault file read-only
   * (D-UNMERGED-OPEN-EXIT-2).
   *
   * Before the runtime wires its pull, nothing is known of the server body.
   * A launch restores its tabs while the runtime still starts, so the doc
   * waits for that start unless it settled that this install does not sync,
   * and no server body will ever merge.
   */
  private waitsForRemoteBody(noteId: string, merged: boolean, editorOpen = false): boolean {
    if (this.isNoteLocalOnly(noteId)) return false
    const query = this.remoteBody
    if (!query) return !merged && !(isSyncDecided() && !isSyncEligible())
    if (query.hasUnmerged(noteId)) return true
    return !merged && !(editorOpen && query.neverSynced(noteId))
  }

  /**
   * What an editor of `noteId` waits on (#5290): null when its doc is ready,
   * `signed-out` when the session ended, `vault-locked` when the last pull
   * found no vault key (#5342), `stuck` when the note's pulls keep failing on
   * a server answer or the runtime's start failed before it wired its pull,
   * else `merging`. The editor shows the vault file read-only for every
   * reason but `merging`, or while offline, and binds once the wait ends.
   */
  remoteBodyWait(noteId: string): CrdtRemoteBodyWait | null {
    if (!this.isAwaitingMerge(noteId)) return null
    const query = this.remoteBody
    if (!query) return this.syncStartFailed ? 'stuck' : 'merging'
    if (query.signedOut()) return 'signed-out'
    if (query.vaultLocked()) return 'vault-locked'
    return query.isStuck(noteId) ? 'stuck' : 'merging'
  }

  /**
   * Wired by the sync runtime to the user's pause (#3382), which holds note
   * bodies as well as records. While it is on, every snapshot path takes its
   * no-push branch, the one a provider with no runtime takes, and sends
   * nothing. No edit waits on a snapshot, which is only a compaction point:
   * the edits wait in the outbox, and each note its flush sends after the
   * pause requests a snapshot again.
   */
  setSyncPaused(isPaused: (() => boolean) | null): void {
    this.syncPaused = isPaused ?? NOT_PAUSED
  }

  /**
   * Wired by the sync runtime to its network monitor. While offline every
   * snapshot path takes the same no-push branch as the pause: the runtime's
   * push records `sent` before its request, so a send that can only fail
   * would make a note created here look synced and reopen read-only offline
   * (#5371). The edits wait in the outbox, which pauses offline, and its
   * flush once online requests the snapshot again.
   */
  setNetworkOnline(isOnline: (() => boolean) | null): void {
    this.networkOnline = isOnline ?? ALWAYS_ONLINE
  }

  /** True while every snapshot path sends nothing (sync paused or offline). */
  snapshotsHeld(): boolean {
    return this.syncPaused() || !this.networkOnline()
  }

  /** The snapshot push, or none while sync is paused or offline. */
  private snapshotSender(): SnapshotPushFn | null {
    return this.snapshotPushFn && !this.snapshotsHeld() ? this.snapshotPushFn : null
  }

  /** The batch snapshot push, or none while sync is paused or offline. */
  private snapshotBatchSender(): SnapshotBatchPushFn | null {
    return this.snapshotBatchPushFn && !this.snapshotsHeld() ? this.snapshotBatchPushFn : null
  }

  /**
   * Owe the compactions a detached provider could only record in its store
   * (#2421). The marker is cleared only once every owe was durable.
   */
  private oweStoredCompactions(
    owe: (noteId: string, reason: 'compaction') => boolean
  ): Promise<void> {
    return this.withOwedCompactions(async (persistence) => {
      const owed = await persistence.getMeta(OWED_COMPACTIONS_DOC, OWED_COMPACTIONS_KEY)
      if (!Array.isArray(owed) || owed.length === 0) return
      let durable = true
      for (const noteId of owed) {
        if (typeof noteId === 'string' && !owe(noteId, 'compaction')) durable = false
      }
      if (durable) await persistence.setMeta(OWED_COMPACTIONS_DOC, OWED_COMPACTIONS_KEY, [])
    }, 'Could not read the compactions owed while no sync runtime ran')
  }

  /** Chained after every earlier marker read-modify-write, so none loses another's ids. */
  private withOwedCompactions(
    fn: (persistence: CrdtPersistence) => Promise<void>,
    failure: string
  ): Promise<void> {
    const persistence = this.persistence
    if (!persistence) return Promise.resolve()
    const run = this.owedCompactions
      .then(() => fn(persistence))
      .catch((err: unknown) => log.error(failure, { error: err }))
    this.owedCompactions = run
    return run
  }

  private canVouchFor(noteId: string): boolean {
    return this.persistence !== null && !this.storeUnreconciled && !this.unvouchedNotes.has(noteId)
  }

  /** A whole-body pull of the note merged: its doc now holds the server state. */
  recordWholeBodyMerged(noteId: string): void {
    this.unvouchedNotes.delete(noteId)
  }

  /**
   * The feed dropped a body of this id because no row existed yet (#2299,
   * review B-L4): a note or journal created here later under the same id
   * lacks it, so it claims nothing until a whole-body pull merges.
   */
  withholdClaimUntilPulled(noteId: string): void {
    this.unvouchedNotes.add(noteId)
  }

  /** The first half of `encodeForPush`, awaited before the doc is encoded. */
  private async readPushBase(noteId: string): Promise<PushBase> {
    const watermark = await this.getSnapshotWatermark(noteId)
    return { noteId, revision: watermark?.snapshotRevision }
  }

  /**
   * The only way to produce snapshot push bytes (#2299): the claim is read in
   * the same synchronous step as the encode, after the base revision. A feed
   * page can land bodies and move LAST_CURSOR at any await, so a claim read
   * after the bytes could name rows they do not hold. A reader that throws
   * claims nothing and routes the push around the prune.
   */
  private encodeForPush(
    base: PushBase,
    encode: () => Uint8Array
  ): { state: Uint8Array; coverage: SnapshotCoverage } {
    let coverage: SnapshotCoverage
    try {
      coverage = this.snapshotCoverage(base.noteId, base.revision)
    } catch (err) {
      log.warn('Snapshot coverage could not be read; claiming nothing', {
        noteId: base.noteId,
        error: err
      })
      coverage = { unmerged: true }
    }
    if (coverage.coversThrough !== undefined && !this.canVouchFor(base.noteId)) {
      coverage = { unmerged: coverage.unmerged }
    }
    if (coverage.coversThrough !== undefined && base.revision !== undefined) {
      coverage = { ...coverage, baseRevision: base.revision }
    }
    return { state: encode(), coverage }
  }

  async init(
    queue?: NoteBodyOutbox,
    snapshotPush?: SnapshotPushFn,
    /**
     * Optional on purpose: every caller that does not wire one keeps the
     * per-note path exactly as it is, which is what the tests and the
     * no-session provider rely on.
     */
    snapshotBatchPush?: SnapshotBatchPushFn
  ): Promise<void> {
    await this.initPersistence()

    this.updateQueue = queue ?? null
    this.snapshotPushFn = snapshotPush ?? null
    this.snapshotBatchPushFn = snapshotBatchPush ?? null
    // Start the next queue-less stretch from a clean slate. Whatever was
    // recorded during the previous one is in sync_queue and is the outbox's
    // now; keeping the ids here would suppress the re-record if this provider
    // ever went queue-less again after the outbox pushed those rows.
    this.recordedUnqueuedNotes.clear()
    log.debug('CrdtProvider sync callbacks updated')
  }

  /**
   * Open this vault's CRDT store, if a vault is open.
   *
   * Safe — and expected — to call more than once: main calls it at bootstrap,
   * before any vault exists, and the vault open path calls it again once the
   * store can actually be scoped. A settled init is never redone; a *deferred*
   * one (no vault) is not settled and must be retried.
   */
  async initPersistence(vaultPath?: string): Promise<void> {
    // Never retry a settled init: a failed probe means the native binding is
    // broken for this process — re-probing would just re-pay the timeout. A
    // probe that only timed out keeps waiting in the background (`adoptLateStore`).
    if (this.persistenceReady) {
      return
    }

    if (!this.persistenceInitPromise) {
      this.persistenceInitPromise = this.doInitPersistence(vaultPath).finally(() => {
        this.persistenceInitPromise = null
      })
    }
    return this.persistenceInitPromise
  }

  /**
   * `vaultPath` is the vault being opened, when the caller knows it. openVault
   * must pass it: it runs this before it publishes the new path to the vault
   * status, so `getVaultRoot()` here throws (a switch has just cleared it) and
   * the ready broadcast went out naming no vault. Renderers then could not tell
   * which workspace's editors may rebind, and a doc kept for the vault the user
   * left re-opened its note in the new vault's store.
   */
  private async doInitPersistence(vaultPath?: string): Promise<void> {
    // Scoped to the open vault, not to the install. One store for every vault
    // was keyed by note id alone, and journal notes use deterministic
    // date-based ids (`j2026-08-13`), so two vaults' journals for the same day
    // shared a key — the collision sign-out used to "contain" by deleting the
    // whole store, and with it every note's merge history.
    // Captured before the awaits: the ready broadcast names the vault this
    // store was opened for, so an editor kept for another vault can ignore it.
    let readyVaultPath: string | null = vaultPath ?? null
    if (readyVaultPath === null) {
      try {
        readyVaultPath = getVaultRoot()
      } catch {
        readyVaultPath = null
      }
    }
    const target = await prepareVaultCrdtStore()
    if (!target) {
      // No vault is open: main initializes the provider before
      // autoOpenLastVault(), and the vault picker has no vault at all. Leaving
      // persistenceReady false is the point — this is a deferral, not a settled
      // init, so openVault's call runs it again for real.
      log.info('CRDT store init deferred until a vault is open')
      return
    }

    // Preflight, quarantine and probe live in crdt-persistence.ts; null means
    // the store could not be trusted and this provider runs in-memory. Taken at
    // once, so a destroy during the wait cancels it.
    const destroys = this.destroys
    this.persistence = await openCrdtPersistence(target.storagePath, (store) => {
      if (this.destroys !== destroys) return store.cancel()
      this.lateStore = { store, settled: Promise.resolve(), closed: new Map(), purged: new Set() }
    })
    if (!this.persistence && stalledStoreAtClose !== null) {
      log.warn('A store call stalled at the last vault close; this session runs in memory', {
        stalledFlushNoteId: stalledStoreAtClose
      })
    }
    if (this.persistence) stalledStoreAtClose = null
    this.boundVault = { db: getDatabase(), vaultUuid: target.vaultUuid }
    this.servedVaultPath = readyVaultPath
    if (this.persistence) {
      // Before anything can push from this store (#2299): a store without the
      // marker withholds snapshot claims until the vault is swept again.
      try {
        await reconcileCrdtStoreEpoch(this.persistence, getDatabase())
      } catch (err) {
        this.storeUnreconciled = true
        log.warn('Could not reconcile the CRDT store epoch; claims withheld until the next open', {
          error: err
        })
      }
    }
    // Minted per successful open, never derived from the path: two opens of the
    // same directory are still two store lifetimes, and anything holding state
    // that describes the first one must not carry it into the second. A store
    // that could not be opened leaves this null, which is what makes in-memory
    // mode read as "no store" rather than as "an empty one".
    this.storeIdentity = this.persistence ? crypto.randomUUID() : null
    this.persistenceReady = true
    recordSessionPersistenceOutcome(this.persistence !== null)

    // The readiness signal a stranded editor waits on, announced from the exact
    // assignment that makes crdt:open-doc stop rejecting — the IPC handler gates
    // on isInitialized(), which is this flag. Announcing anywhere earlier would
    // be optimistic: the store's preflight/probe is what the await above pays
    // for, and a window that re-opened before it settled would be rejected all
    // over again. Whatever else main attaches to a fresh provider (init()'s
    // body outbox and snapshot push) lands in the same microtask as this
    // resolve, so a renderer's IPC round-trip can never beat it.
    broadcastToAllWindows(CRDT_EVENTS.PROVIDER_READY, { vaultPath: readyVaultPath })
    log.info('CRDT provider ready, asked stranded editors to rebind')
    // After the in-memory init settled: the switch replaces what it set.
    const late = this.lateStore
    if (late) late.settled = this.settleLateStore(late)
  }

  /**
   * Switches the session to the store once it answers (`adoptLateStore`). A
   * store that answers after a destroy, or that the switch could not take, is
   * closed: a second handle on its directory would fight it for the lock.
   */
  private async settleLateStore(late: LateStoreWait): Promise<void> {
    const persistence = await late.store.ready
    try {
      if (!persistence) return
      if (this.lateStore === late && (await this.adoptLateStore(late, persistence))) return
      const closed = Promise.resolve()
        .then(() => persistence.destroy())
        .catch((err: unknown) => log.warn('Failed to close a late CRDT store', { error: err }))
      await completeWithin(closed, STORE_CALL_CLOSE_WAIT_MS)
    } finally {
      if (this.lateStore === late) this.lateStore = null
    }
  }

  /**
   * Switches this in-memory session to a store that opened late, without a
   * restart. Every note the session holds a doc of, open or closed since the
   * open, takes these steps:
   *  1. Its whole state is written into the store (`writeNote`). A stored copy
   *     that shares no history with it is cleared first: the session seeded
   *     the doc from the file, and merging the two would show the body twice.
   *  2. The store's state is applied to the live doc, which then holds what an
   *     open with the store would have loaded beside what this session wrote.
   *  3. Once every doc took 1 and 2, the store is attached in one synchronous
   *     step, which also stores what each doc took after its write.
   * Until 3 the session runs in memory as before and nothing else reaches the
   * store, so no doc is attached without its write. Opens and closes in flight
   * finish before 3, and a doc opened or closed meanwhile takes 1 and 2 too.
   * Resolves false, with nothing attached, after a destroy or a store failure.
   */
  private async adoptLateStore(
    late: LateStoreWait,
    persistence: CrdtPersistence
  ): Promise<boolean> {
    let unreconciled = false
    const written = new Map<string, { doc: Y.Doc; sv: Uint8Array }>()
    const replaced: string[] = []
    try {
      // Before anything can push from this store (#2299), as at open.
      try {
        await reconcileCrdtStoreEpoch(persistence, getDatabase())
      } catch (err) {
        unreconciled = true
        log.warn('Could not reconcile the CRDT store epoch; claims withheld until the next open', {
          error: err
        })
      }
      for (;;) {
        if (this.lateStore !== late) return false
        const busy = [...this.openLocks.values(), ...this.closeLocks.values()]
        if (busy.length > 0) {
          await Promise.allSettled(busy)
          continue
        }
        const [purged] = late.purged
        if (purged !== undefined) {
          late.purged.delete(purged)
          await persistence.clearDocument(purged)
          continue
        }
        const open = [...this.docs].find(
          ([noteId, entry]) => written.get(noteId)?.doc !== entry.doc
        )
        if (open) {
          const [noteId, { doc }] = open
          const note = await writeNote(persistence, noteId, doc)
          // A seed that landed after the write forks from the stored copy: the
          // next turn writes the doc again.
          if (this.docs.get(noteId)?.doc === doc && !forksFrom(note.stored, doc)) {
            Y.applyUpdate(doc, Y.encodeStateAsUpdate(note.stored), ORIGIN_LATE_STORE)
            holdOpenRoots(doc)
            written.set(noteId, { doc, sv: note.written })
            if (note.replaced) replaced.push(noteId)
          }
          note.stored.destroy()
          continue
        }
        const closed = [...late.closed].find(([noteId]) => !this.docs.has(noteId))
        if (closed) {
          const [noteId, state] = closed
          const doc = new Y.Doc()
          Y.applyUpdate(doc, state)
          const note = await writeNote(persistence, noteId, doc).finally(() => doc.destroy())
          note.stored.destroy()
          if (late.closed.get(noteId) === state) late.closed.delete(noteId)
          if (note.replaced) replaced.push(noteId)
          continue
        }
        break
      }
    } catch (err) {
      log.error(
        'A CRDT store opened late, but the switch to it failed; the session stays in memory',
        {
          error: err
        }
      )
      return false
    }

    // 3. No await since the loop's last check: every open doc is in `written`.
    this.persistence = persistence
    this.storeIdentity = crypto.randomUUID()
    this.storeUnreconciled = unreconciled
    for (const [noteId, { doc, sv }] of written) {
      const entry = this.docs.get(noteId)
      if (entry?.doc !== doc) continue
      // What the doc took after its write, while nothing stored its updates.
      this.persistUpdate(noteId, Y.encodeStateAsUpdate(doc, sv))
      // The store held its body: an open with the store would not have waited.
      if (doc.getXmlFragment(CRDT_FRAGMENT_NAME).length > 0) this.endAwaitingMerge(noteId, entry)
    }
    recordSessionPersistenceOutcome(true, true)
    if (this.oweRemoteMerge) void this.oweStoredCompactions(this.oweRemoteMerge)
    log.info('CRDT store opened late; the session now persists', {
      elapsedMs: Date.now() - late.store.openedAt,
      docs: written.size,
      replacedNoteIds: replaced
    })
    return true
  }

  isInitialized(): boolean {
    return this.persistenceReady
  }

  /**
   * Whether a doc a renderer holds for `vaultPath` may be opened here. False
   * only when both sides name a vault and they differ: note ids repeat across
   * vaults (journal ids are dates, a copied vault keeps every id), so opening
   * such a note would merge one vault's Y.Doc into the other vault's store.
   * Unknown on either side stays permitted, as before.
   */
  servesVault(vaultPath: string | undefined): boolean {
    if (vaultPath === undefined || this.servedVaultPath === null) return true
    return this.servedVaultPath === vaultPath
  }

  /**
   * Whether this provider is backed by the on-disk store. False means CRDT
   * state lives only in this process: notes are still read from and written
   * back to vault markdown, but edit history and the local state vector are
   * gone at quit. Only meaningful once `isInitialized()` is true.
   */
  hasPersistence(): boolean {
    return this.persistence !== null
  }

  /** The open store, for read-only scans. Null in in-memory mode. */
  readOnlyStore(): CrdtStoreReader | null {
    return this.persistence ? readOnlyStore(this.persistence) : null
  }

  /**
   * Whether the seed-duplicate repair (#5289) already removed a copy from this
   * note. Kept in the note's store meta, which a purge drops with the note.
   * True with no store, so an in-memory session never repairs.
   */
  async seedRepairDone(noteId: string): Promise<boolean> {
    if (!this.persistence) return true
    return (await this.persistence.getMeta(noteId, SEED_REPAIR_META_KEY)) !== undefined
  }

  async markSeedRepairDone(noteId: string): Promise<void> {
    await this.persistence?.setMeta(noteId, SEED_REPAIR_META_KEY, Date.now())
  }

  /**
   * `hasPersistence` for a caller that may ask before init settles. Joins an
   * init in flight, never starts one, so the caller is not what decides which
   * vault the store belongs to. Before this launch's verdict exists, the
   * persisted streak answers: it is what the previous launches decided.
   */
  async isPersistent(): Promise<boolean> {
    if (!this.persistenceReady) await this.awaitPendingInit()
    return this.persistenceReady ? this.persistence !== null : getCrdtInMemorySessions() === 0
  }

  /**
   * Opaque identity of the store this provider currently holds open, or `null`
   * when it holds none — no vault yet, in-memory mode, or after `destroy()`.
   *
   * It exists so that anything caching state *derived from* the store can tell
   * that the store underneath it changed. The durable snapshot watermarks live
   * inside the store and so cannot outlive it, but the sweep also keeps them in
   * memory for the length of a pass, and that copy has no such guarantee: a
   * vault switch, a quarantine-and-reopen or a re-path replaces the store while
   * the process keeps running. Comparing this value is how that copy gets
   * dropped in the same operation. A fresh id after a benign reopen costs
   * nothing — the watermarks are re-read from the store that just opened.
   */
  get storeId(): string | null {
    return this.persistence ? this.storeIdentity : null
  }

  /**
   * This note's persisted snapshot watermark, or `null` when there is none to
   * act on.
   *
   * Read through the store handle and nowhere else, which is the point: no
   * store, no watermark. `null` means *unknown*, and every caller must answer an
   * unknown with a fetch — a store written by a build that predates this key
   * lands here, and so does a read that failed.
   */
  async getSnapshotWatermark(noteId: string): Promise<CrdtSnapshotWatermark | null> {
    const persistence = this.persistence
    if (!persistence) return null
    try {
      return await readSnapshotWatermark(persistence, noteId)
    } catch (err) {
      // A watermark that cannot be read is a watermark that does not exist, and
      // that answer only ever costs one extra snapshot GET.
      log.warn('Could not read the persisted CRDT snapshot watermark', { noteId, error: err })
      return null
    }
  }

  /**
   * Record this note's snapshot watermark in the store.
   *
   * Called after the bytes it describes are already on their way into the same
   * LevelDB: `applyRemoteUpdate` hands the update to `storeUpdate` before this
   * runs, and y-leveldb serialises its transactions, so the document write is
   * queued ahead of the meta write. A crash between them loses the watermark and
   * keeps the document, which is the direction this whole feature must fail in.
   */
  async putSnapshotWatermark(noteId: string, watermark: CrdtSnapshotWatermark): Promise<void> {
    const persistence = this.persistence
    if (!persistence) return
    try {
      await writeSnapshotWatermark(persistence, noteId, watermark)
    } catch (err) {
      log.warn('Could not persist the CRDT snapshot watermark', { noteId, error: err })
    }
  }

  /**
   * Drop this note's watermark from the store: a record that does not decode
   * reads back as unknown, and unknown fetches. For a watermark shown to be
   * ahead of the doc (#2297 review B-H2).
   */
  async forgetSnapshotWatermark(noteId: string): Promise<void> {
    const persistence = this.persistence
    if (!persistence) return
    try {
      await persistence.setMeta(noteId, SNAPSHOT_WATERMARK_META_KEY, null)
    } catch (err) {
      log.warn('Could not drop the CRDT snapshot watermark', { noteId, error: err })
    }
  }

  /**
   * Wait for a store init that is ALREADY in flight, and do nothing when there
   * is none.
   *
   * The difference from `initPersistence()` matters: this never starts one. An
   * editor is no longer gated on a sync session, so `crdt:open-doc` can arrive
   * before the vault-open path's (deliberately un-awaited) init has settled,
   * and it needs to wait rather than reject — but it must not be the caller
   * that decides *which* vault the store belongs to. `closeVault` resets the
   * provider before it closes the databases, so a self-starting init in that
   * window would resolve the outgoing vault's uuid and the incoming vault would
   * then inherit a settled store pointing at its predecessor's history.
   *
   * A failed init resolves here rather than rejecting: the caller's next
   * question is `isInitialized()`, which is the honest answer either way.
   */
  async awaitPendingInit(): Promise<void> {
    await this.persistenceInitPromise?.catch(() => {})
  }

  async open(noteId: string, windowId?: number, options?: { skipSeed?: boolean }): Promise<Y.Doc> {
    // A close in flight first: it may still write the closing doc's file,
    // which this open must find marked to take in (`close`, #5698). Inside
    // the note's write-back turn the close may be waiting for that turn, so
    // the open goes ahead. A close stalled on its store is waited for as long
    // as a vault close waits for one store call, then the open goes ahead.
    // It still finds the mark of a file the close already wrote; a file the
    // close writes after it is not taken in by this doc.
    const closing = this.closeLocks.get(noteId)
    if (closing && !crdtWriteback().insideWritebackTurn(noteId)) {
      if (await completeWithin(closing, STORE_CALL_CLOSE_WAIT_MS)) {
        return this.open(noteId, windowId, options)
      }
      log.warn('An open stopped waiting for a close stalled on its store', { noteId })
    }
    // An open in flight first: its doc is in `docs` before the open takes in
    // an offline edit, and a remote update applied meanwhile would be
    // replaced by it (#5319).
    const pending = this.openLocks.get(noteId)
    const existing = pending ? undefined : this.docs.get(noteId)
    if (existing && !existing.closing) {
      if (windowId) existing.windowIds.add(windowId)
      this.touchDoc(existing)
      // With a store, a doc waits for its server body after a late store's
      // switch (`adoptLateStore`) or over a file a launch with no store wrote
      // (`takeOfflineEdit`), and the wait is what keeps a seed from landing
      // beside that body. It ends as it does with no store.
      if (!options?.skipSeed && !(this.persistence && existing.awaitingMerge)) {
        await this.seedFromMarkdown(noteId, existing.doc)
      }
      await this.evictInactiveDocsIfNeeded()
      return existing.doc
    }

    if (pending) {
      const doc = await pending
      const entry = this.docs.get(noteId)
      if (entry) {
        if (windowId) entry.windowIds.add(windowId)
        this.touchDoc(entry)
      }
      if (!options?.skipSeed && !(this.persistence && entry?.awaitingMerge)) {
        await this.seedFromMarkdown(noteId, doc)
      }
      await this.evictInactiveDocsIfNeeded()
      return doc
    }

    const promise = this.doOpen(noteId, windowId, options)
    this.openLocks.set(noteId, promise)
    try {
      return await promise
    } finally {
      this.openLocks.delete(noteId)
    }
  }

  /**
   * Open a note for an editor window.
   *
   * With a store this is `open()`: the doc reloads from the store, and the seed
   * only fills a note the store never held. With no store (#2544) every open
   * starts from an empty doc, and a seed from the vault file shares no Yjs
   * items with the server body. When the sync pull later merges that body,
   * the fragment holds two block groups, the editor shows whichever Yjs orders
   * first, and a close after typing pushes the fork as a snapshot.
   *
   * So with no store the doc opens unseeded, the server state is merged first,
   * and the file seeds only a doc that is still empty. The pull seeds on its
   * own when the server holds nothing. A merge that fails, outlasts the timeout
   * (offline), or leaves server state unmerged opens the doc empty and waiting
   * (#5290, `waitsForRemoteBody`): the IPC handler tells the editor, which
   * shows its loading state, or the vault file read-only once the note is
   * stuck or the device is offline, until `crdt:doc-loaded`. The pull that
   * later merges, or the seed when it proves the server empty, ends the wait.
   * A reconnect retries the merge (`resumeWaitingEditorDocs`).
   *
   * A launch restores its tabs before the sync runtime wires its merge, so an
   * open with no merge (`mergeRemote` null, none wired yet) waits the same
   * way, and seeds only once the runtime's start settled that this install
   * does not sync. The runtime settles the waiting docs once its start ends
   * (`resumeWaitingEditorDocs`, `settleUnwiredEditorDocs`).
   *
   * A note that owes its file body (#2646) takes the file on top of the
   * merged server body (`takeFileAfterMerge`), and only after a merge that
   * completed. A failed or late merge leaves the file and the marker to the
   * note's full-state flush.
   */
  async openForEditor(
    noteId: string,
    windowId: number | undefined,
    mergeRemote: ((noteId: string) => Promise<boolean>) | null,
    timeoutMs: number = EDITOR_OPEN_MERGE_TIMEOUT_MS
  ): Promise<Y.Doc> {
    if (this.persistence) {
      const stored = await this.open(noteId, windowId)
      // A stored doc older than its file merges first (`takeOfflineEdit`).
      if (this.isAwaitingMerge(noteId)) {
        await this.settleEditorDoc(noteId, stored, mergeRemote ?? this.mergeRemote, timeoutMs)
      }
      return stored
    }

    const doc = await this.open(noteId, windowId, { skipSeed: true })
    if (doc.getXmlFragment(CRDT_FRAGMENT_NAME).length > 0) return doc
    // Read after the open: the runtime may have wired its merge meanwhile.
    await this.settleEditorDoc(noteId, doc, mergeRemote ?? this.mergeRemote, timeoutMs)
    return doc
  }

  /**
   * Merges the server body into an editor's empty doc, then waits, takes the
   * owed file, or seeds; see `openForEditor`.
   */
  private async settleEditorDoc(
    noteId: string,
    doc: Y.Doc,
    mergeRemote: ((noteId: string) => Promise<boolean>) | null,
    timeoutMs: number
  ): Promise<void> {
    let timer: ReturnType<typeof setTimeout> | undefined
    let merged = false
    try {
      if (mergeRemote) {
        merged = await Promise.race([
          mergeRemote(noteId),
          new Promise<boolean>((resolve) => {
            timer = setTimeout(() => resolve(false), timeoutMs)
          })
        ])
      }
    } catch (err) {
      log.warn('Server CRDT merge failed before editor open', { noteId, error: err })
    } finally {
      clearTimeout(timer)
    }

    // The window may have closed the doc while the merge ran.
    const entry = this.docs.get(noteId)
    if (entry?.doc !== doc) return
    const empty = doc.getXmlFragment(CRDT_FRAGMENT_NAME).length === 0
    // A stored body older than its file (`takeOfflineEdit`) waits until a merge completes.
    const stale = this.persistence !== null && !empty
    if ((empty || (stale && !merged)) && this.waitsForRemoteBody(noteId, merged, true)) {
      // Still waiting even if something ended the wait without filling the doc.
      entry.awaitingMerge = true
      log.info('Editor opened until the server body merges', { noteId, merged, empty })
      return
    }
    // Unmerged, a stored body takes its file now: the server holds none of it.
    if (merged || stale) await this.takeFileAfterMerge(noteId, doc)
    else if (empty) await this.seedFromMarkdownPublic(noteId)
  }

  /**
   * Retries the merge of every editor doc still waiting for its server body,
   * for the sync runtime once it wires its merge and once the network is back
   * (#5290). A note the server never saw seeds here, since no pull would ever
   * name it. With no merge wired, a doc seeds only once the runtime's start
   * settled that this install does not sync (`waitsForRemoteBody`). With a
   * store, a late store's switch (`adoptLateStore`) and a file a launch with
   * no store wrote (`takeOfflineEdit`) leave a doc waiting.
   */
  async resumeWaitingEditorDocs(): Promise<void> {
    const merge = this.mergeRemote
    const waiting = [...this.docs].filter(
      ([, entry]) => entry.awaitingMerge && !entry.closing && entry.windowIds.size > 0
    )
    for (const [noteId, entry] of waiting) {
      await this.settleEditorDoc(noteId, entry.doc, merge, EDITOR_OPEN_MERGE_TIMEOUT_MS)
    }
  }

  /**
   * Tells a waiting note's editors what they now wait on (`remoteBodyWait`):
   * for the coordinator once its pulls are stuck (#5290). Each reason but
   * `merging` switches them to the vault file, read-only. The doc is never
   * seeded here: a seed beside the server body would duplicate it once the
   * body merges (D-UNMERGED-OPEN-EXIT-2).
   */
  reportEditorWait(noteId: string): void {
    const entry = this.docs.get(noteId)
    if (!entry || entry.closing || entry.windowIds.size === 0) return
    const wait = this.remoteBodyWait(noteId)
    if (!wait) return
    log.warn('A waiting editor shows its file read-only', { noteId, wait })
    broadcastToAllWindows(CRDT_EVENTS.DOC_WAIT, { noteId, wait } satisfies CrdtDocWaitEvent)
  }

  /** `reportEditorWait` for every waiting doc, for the runtime once the session ends (#5342). */
  reportEditorWaits(): void {
    for (const noteId of this.docs.keys()) this.reportEditorWait(noteId)
  }

  /**
   * For the sync runtime once a start ends without wiring its merge. A start
   * that settled that this install does not sync seeds the waiting editor
   * docs (`resumeWaitingEditorDocs`). One that failed (a vault key it cannot
   * read, an account it cannot reach) leaves them waiting, and their editors
   * show the vault file read-only (`stuck`) until a later start wires the
   * merge.
   */
  async settleUnwiredEditorDocs(): Promise<void> {
    if (isSyncDecided() && !isSyncEligible()) return this.resumeWaitingEditorDocs()
    this.syncStartFailed = true
    this.reportEditorWaits()
  }

  /**
   * For the sync runtime as a start begins: a failure an earlier start settled
   * (`settleUnwiredEditorDocs`) no longer holds, so an editor that opens
   * meanwhile waits for this start (`merging`). An editor already showing the
   * file read-only keeps it until this start merges its doc or fails again.
   */
  clearSyncStartFailure(): void {
    this.syncStartFailed = false
  }

  /** Ends a doc's wait for the server body, and tells its editors (#5290). */
  private endAwaitingMerge(noteId: string, entry: ActiveDoc): void {
    if (!entry.awaitingMerge) return
    entry.awaitingMerge = false
    holdOpenRoots(entry.doc)
    if (entry.windowIds.size > 0) broadcastToAllWindows(CRDT_EVENTS.DOC_LOADED, { noteId })
  }

  /**
   * The doc of a closed note that main-process work reads or encodes: a seeded
   * push (#2594), or a search portal's blocks. With no store, a closed note
   * opens empty, and a seed from the vault file shares no Yjs items with the
   * server's body: pushed, it hides the server's history, peer edits included,
   * on every device. So the server body is merged first, and only a doc it
   * leaves empty (a note the server has never seen) seeds from the file. When
   * the file differs from the merged body, the write-back that the merge
   * schedules keeps the file as a version before it replaces it, so neither
   * side is lost.
   *
   * A merge that fails, throws, or leaves server state unmerged pushes nothing
   * (#5290): the doc stays empty and the caller keeps the push owed. So does an
   * open before the runtime wires its merge. The seed is taken only where
   * `waitsForRemoteBody` allows it, and never into a fresh doc after a merge
   * landed in one closed under it.
   *
   * The caller holds the doc (`holdDoc`) from before this open to after its
   * encode: with no store, a doc closed in between drops the merged body.
   */
  async openWithBody(noteId: string): Promise<Y.Doc> {
    if (this.persistence) return this.open(noteId)
    const merge = this.mergeRemote

    const doc = await this.open(noteId, undefined, { skipSeed: true })
    if (doc.getXmlFragment(CRDT_FRAGMENT_NAME).length > 0) return doc
    let merged = false
    try {
      if (merge) merged = await merge(noteId)
    } catch (err) {
      log.warn('Server CRDT merge failed before a main-process open', { noteId, error: err })
    }
    if (this.waitsForRemoteBody(noteId, merged)) {
      const entry = this.docs.get(noteId)
      if (entry?.doc === doc) entry.awaitingMerge = true
      return doc
    }
    if (!merged) return this.open(noteId)
    await this.takeFileAfterMerge(noteId, doc)
    return doc
  }

  /**
   * Finish a doc the server body was just completely merged into: a doc still
   * empty seeds from the vault file, and a note that owes its file body
   * (#2646) takes the file on top of the merged body. The only place the file
   * is taken. Every other pass leaves it alone while the marker stands. A
   * file that no longer exists leaves nothing to owe, so its marker is cleared.
   *
   * Resolves false, touching neither the doc nor the marker, when `doc` is no
   * longer the note's live doc: the merge landed in a doc that was closed
   * under it, and a seed there would clear the marker with nothing pushed.
   */
  async takeFileAfterMerge(noteId: string, doc: Y.Doc): Promise<boolean> {
    const live = this.docs.get(noteId)
    if (live?.doc !== doc || live.closing) return false
    try {
      if (doc.getXmlFragment(CRDT_FRAGMENT_NAME).length === 0) {
        await this.seedFromMarkdown(noteId, doc)
        return true
      }
      if (!owesFileBody(noteId)) return true
      const cached = getNoteCacheById(getIndexDatabase(), noteId)
      if (!cached) return true
      // A binary note owes no body: its file is the blob (#5412).
      if (isBinaryNoteRow(cached)) {
        clearOwedFileBody(noteId)
        return true
      }
      const file = await openNoteFile(noteId, cached.path)
      if (file === REFUSED) return true
      const raw = file === null ? null : await readAndClose(file)
      if (raw === null) {
        clearOwedFileBody(noteId)
        log.warn('The vault file a note owes does not exist; nothing is left to take', { noteId })
        return true
      }
      // A file a launch with no store wrote (`takeOfflineEdit`): the merged
      // doc already holds what of it reached the server. Taken whole only when
      // it holds more.
      if (
        holdsUnstoredFile(cached) &&
        !takesUnstoredFile(getIndexDatabase(), noteId, cached, raw, doc)
      ) {
        clearOwedFileBody(noteId)
        return true
      }
      // Loaded on first use: the external feed reads this provider back, so a
      // static import is a cycle. This path is already async I/O.
      const { takeOwedFile } = await import('./crdt-external-feed')
      await takeOwedFile(noteId, doc, { path: cached.path, raw, title: cached.title })
      return true
    } finally {
      const entry = this.docs.get(noteId)
      if (entry?.doc === doc) this.endAwaitingMerge(noteId, entry)
    }
  }

  private async doOpen(
    noteId: string,
    windowId?: number,
    options?: { skipSeed?: boolean }
  ): Promise<Y.Doc> {
    const doc = new Y.Doc({ guid: noteId })
    this.initDocStructure(doc)

    // y-leveldb answers an empty doc for a note it never stored.
    let loaded = false
    if (this.persistence) {
      try {
        const persisted = await this.persistence.getYDoc(noteId)
        if (persisted) {
          loaded = Y.encodeStateVector(persisted).length > 1
          const update = Y.encodeStateAsUpdate(persisted)
          Y.applyUpdate(doc, update)
          persisted.destroy()
          // Heal notes previously persisted with empty block ids, which crash the
          // editor with "Block doesn't have id" on mount.
          let repaired = 0
          doc.transact(() => {
            repaired = repairEmptyBlockIds(doc.getXmlFragment(CRDT_FRAGMENT_NAME))
          }, ORIGIN_LOCAL)
          if (repaired > 0) {
            log.info('Repaired empty block ids in persisted note', { noteId, count: repaired })
            await this.persistence.storeUpdate(noteId, Y.encodeStateAsUpdate(doc))
          }
        } else {
          log.warn('CRDT persistence returned empty doc; continuing in-memory', { noteId })
        }
      } catch (err) {
        // A failing store must not block the note from opening — fall through
        // to the markdown seed below so content stays visible.
        log.error('Failed to load persisted CRDT doc; seeding from vault file', {
          noteId,
          error: err
        })
      }
    }

    if (!loaded) this.unvouchedNotes.add(noteId)
    if (!options?.skipSeed) {
      await this.seedFromMarkdown(noteId, doc)
    }
    holdOpenRoots(doc)

    const entry: ActiveDoc = {
      doc,
      windowIds: new Set(windowId ? [windowId] : []),
      accumulatedBytes: 0,
      pendingSnapshotBytes: 0,
      lastEncodedSize: 0,
      lastSizeCheckAt: 0,
      lastTouchedAt: this.now(),
      localOnly: this.isNoteLocalOnly(noteId),
      binary: this.isBinary(noteId),
      awaitingMerge: !this.persistence && options?.skipSeed === true,
      storedWaiters: []
    }
    this.docs.set(noteId, entry)

    doc.on('update', (update: Uint8Array, origin: unknown) => {
      this.onDocUpdate(noteId, update, origin)
    })

    if (loaded) await this.takeOfflineEdit(noteId, doc, entry)

    await this.evictInactiveDocsIfNeeded()

    return doc
  }

  /**
   * A file edited outside Memry while the app was closed raised no watcher
   * event (`ignoreInitial`), so its first open this session feeds it into the
   * stored doc, before any remote update lands (#5319). Taken after one, the
   * full-body replace would delete that edit. The write-back's outside-edit
   * ingest decides and feeds, against the baseline (`writeback-baseline.ts`).
   * A failure leaves the file to that same check on the next write-back.
   *
   * A file marked unstored (`holdsUnstoredFile`) is taken in at every open,
   * not only the first: the store this doc was read from may lack the file's
   * bytes, in this session too, once an earlier doc of the note closed with
   * a store that failed (#5698).
   *
   * A launch with no store marks every file it writes (`holdsDoc`), and its
   * edits are in the file, in the outbox until pushed, and on the server once
   * pushed, but never in the store. The doc first takes the outbox's updates
   * (`applyQueuedUpdates`). When it still lacks the file's text and the server
   * may hold that text as Yjs items, taking the file in now would add it a
   * second time, which every device shows once both merge. The file is then
   * owed (no write-back writes over it), the note owes a pull, and the doc
   * waits (`awaitingMerge`) until `takeFileAfterMerge` decides the file
   * against the merged doc. A note the server never held, or an install that
   * does not sync, takes the file in now (`waitsForRemoteBody`).
   */
  private async takeOfflineEdit(noteId: string, doc: Y.Doc, entry: ActiveDoc): Promise<void> {
    if (this.offlineEditChecked.has(noteId) && !this.holdsUnstoredFile(noteId)) return
    if (doc.getXmlFragment(CRDT_FRAGMENT_NAME).length === 0) return
    this.offlineEditChecked.add(noteId)
    try {
      const queued = this.holdsUnstoredFile(noteId) && this.applyQueuedUpdates(noteId, doc)
      const waits = await crdtWriteback().ingestOfflineEdit(noteId, doc, () =>
        this.waitsForRemoteBody(noteId, false, true)
      )
      if (waits) {
        recordOwedFileBody(noteId)
        entry.awaitingMerge = true
        this.oweRemoteMerge?.(noteId, 'unstored_file')
        log.info('A file written with no store waits for the server body', { noteId })
      } else if (queued) {
        // The outbox's updates may run ahead of the file.
        crdtWriteback().scheduleWriteback(noteId, doc, 'local')
      }
    } catch (err) {
      log.warn('Could not check the file for an edit made while the app was closed', {
        noteId,
        error: err
      })
    }
  }

  /**
   * Applies the note's updates queued in the outbox to `doc`, read from the
   * store; true when the doc took any. A launch with no store queued them
   * without storing them, and a store that holds them takes nothing new. The
   * origin keeps them out of the outbox a second time.
   */
  private applyQueuedUpdates(noteId: string, doc: Y.Doc): boolean {
    const rows = new SyncQueueManager(getDatabase()).takeNoteBodyRows(
      noteId,
      Number.MAX_SAFE_INTEGER
    )
    const updates = rows
      .filter((row) => row.payload !== NOTE_BODY_FULL_STATE_PAYLOAD)
      .map((row) => Buffer.from(row.payload, 'base64'))
    if (updates.length === 0) return false
    const before = Y.encodeStateVector(doc)
    Y.applyUpdate(doc, Y.mergeUpdates(updates), ORIGIN_OUTBOX)
    return !Buffer.from(before).equals(Y.encodeStateVector(doc))
  }

  /**
   * Read the note's "never leaves this device" flag off the index row.
   *
   * Falls back to "not local-only" when the row cannot be read at all — an
   * index database that is closed or missing, which `doOpen` can hit on the
   * `skipSeed` path that otherwise never touches it. That is the behaviour this
   * provider has always had, so an unreadable row costs sync nothing; the
   * authoritative check for the payload that actually carries a body — the
   * snapshot — re-reads the row live in `pushSnapshotForNote`.
   *
   * Public because the flag is not only a push-side concern: `CrdtSyncCoordinator`
   * asks the same question before it pulls, and the note-body outbox asks it
   * before it pushes a full-state row at all. Both want the live row rather
   * than a doc's cached copy — neither is guaranteed to have the doc open.
   */
  isNoteLocalOnly(noteId: string): boolean {
    try {
      return getNoteCacheById(getIndexDatabase(), noteId)?.localOnly === true
    } catch (err) {
      log.warn('Could not read the local-only flag for a note; treating it as syncable', {
        noteId,
        error: err
      })
      return false
    }
  }

  /** `isBinaryNote`; false when the row cannot be read, as `isNoteLocalOnly` falls back. */
  private isBinary(noteId: string): boolean {
    try {
      return isBinaryNote(getDatabase(), noteId)
    } catch (err) {
      log.warn('Could not read whether a note is binary; treating it as markdown', {
        noteId,
        error: err
      })
      return false
    }
  }

  /** May this doc's bytes leave the device? Never a local-only note's, nor a binary note's. */
  private sendsBody(entry: ActiveDoc): boolean {
    return !entry.localOnly && !entry.binary
  }

  /**
   * Point the open doc's cached flag at the value both databases now hold.
   *
   * Called by `setNoteLocalOnlyState` — the single place the toggle is written
   * — immediately after the two writes, so a doc opened concurrently and this
   * doc agree. A note with no open doc needs nothing: `doOpen` re-reads.
   *
   * Either direction also hands the doc's snapshot debt to the note-body
   * outbox, by clearing it here. Clearing it going ON is obvious. Going OFF
   * matters more: nothing else pushes the body written while the note was
   * local-only, so this queues a full-state row, which the outbox pushes after
   * merging the server's state. A note that has just stopped being local-only
   * is precisely the population most likely to have diverged from a peer, and
   * leaving the debt would let the next `close()` fire a *blind* snapshot first
   * — a snapshot asserts completeness, so the server prunes the peer edits it
   * does not contain.
   *
   * Going ON also drops the note's queued body rows, and that is not the same
   * window as the flag above. `onDocUpdate` reads the flag at *enqueue* time,
   * but the outbox flushes on a ~1s window, so every update typed in the second
   * before the toggle is already queued and would still be pushed. The drop
   * happens ahead of the `docs` lookup: a doc the LRU has since evicted still
   * leaves rows behind.
   */
  setNoteLocalOnly(noteId: string, localOnly: boolean): void {
    if (localOnly) {
      this.dropOwedBody(noteId)
    } else {
      this.recordOwedFullState(noteId)
      this.oweRemoteMerge?.(noteId, 'local_only')
    }

    const entry = this.docs.get(noteId)
    if (!entry) return
    entry.localOnly = localOnly
    entry.pendingSnapshotBytes = 0
  }

  async close(
    noteId: string,
    windowId?: number,
    options: { deferSnapshot?: boolean } = {}
  ): Promise<void> {
    const entry = this.docs.get(noteId)
    if (!entry || entry.closing) return

    if (windowId) {
      entry.windowIds.delete(windowId)
      if (entry.windowIds.size > 0) return
    }

    entry.closing = true
    const closed = this.closeDoc(noteId, entry, options)
    this.closeLocks.set(noteId, closed)
    try {
      await closed
    } finally {
      if (this.closeLocks.get(noteId) === closed) this.closeLocks.delete(noteId)
    }
  }

  /**
   * The body of `close`, while `closeLocks` holds the note: an open of the
   * note waits for it, so the doc stays the note's until it is destroyed.
   * Before destroying the doc it waits for the note's running write-back
   * turn, and when the store does not hold the doc it runs the note's armed
   * pass against it inside that turn: the doc is then the only holder of what
   * the store missed, and the write-back marks its file for the next open to
   * take in (`recordDocFile`, #5698).
   */
  private async closeDoc(
    noteId: string,
    entry: ActiveDoc,
    options: { deferSnapshot?: boolean }
  ): Promise<void> {
    this.flushNetworkBroadcast(noteId)

    const push = this.snapshotSender()
    const defer = options.deferSnapshot ? this.deferSnapshot : null
    if (push && entry.pendingSnapshotBytes > 0 && this.sendsBody(entry)) {
      if (defer) {
        // Pushed later from the store, which flushDoc below brings up to date.
        defer(noteId)
      } else {
        const pushed = this.readPushBase(noteId).then((base) => {
          const { state, coverage } = this.encodeForPush(base, () =>
            Y.encodeStateAsUpdate(entry.doc)
          )
          return push(noteId, state, coverage)
        })
        await pushed.catch((err: unknown) => {
          log.warn('Failed to push snapshot on close', { noteId, error: err })
        })
      }
      entry.pendingSnapshotBytes = 0
    }

    await this.flushDoc(noteId).catch((err: unknown) => {
      log.error('Failed to flush doc on close', { noteId, error: err })
    })
    const stored = await this.settleStoreBeforeDestroy(noteId, entry)
    await crdtWriteback().writeBackBeforeClose(noteId, entry.doc, !stored)
    // A pass that ran meanwhile may have fed the doc; it is stored only once
    // nothing of it is storing.
    if (stored && this.holdsDoc(noteId, entry.doc)) this.storedAtClose.add(entry.doc)
    // Its file holds what it held, and a late store's switch stores that too.
    if (this.lateStore && !this.persistence && !entry.purging) {
      this.lateStore.closed.set(noteId, Y.encodeStateAsUpdate(entry.doc))
    }

    entry.doc.destroy()
    // An open inside the note's write-back turn replaced the entry meanwhile,
    // or a vault close dropped it.
    if (this.docs.get(noteId) === entry) this.docs.delete(noteId)
    log.debug('Doc closed', { noteId })
  }

  /**
   * Close a doc this code opened for itself, unless a window has bound to it
   * since or a `holdDoc` holds it. Paths that open a doc only to read or push
   * it must close through here, never `close(noteId)`: an editor that opened
   * the note in between would lose its doc, and every edit after it (#2448).
   */
  async closeIfInactive(
    noteId: string,
    options: { deferSnapshot?: boolean } = {}
  ): Promise<boolean> {
    const entry = this.docs.get(noteId)
    if (!entry || entry.closing || entry.windowIds.size > 0 || this.holds.has(noteId)) return false

    await this.close(noteId, undefined, options)
    return !this.docs.has(noteId)
  }

  /**
   * Keep the note's doc open across a merge, a take and a read that must all
   * reach the same doc. Take the hold before `open`: neither `closeIfInactive`
   * nor the LRU closes a held doc. The returned release drops the hold, and the
   * last release closes the doc unless a window holds it.
   */
  holdDoc(noteId: string): () => Promise<void> {
    this.holds.set(noteId, (this.holds.get(noteId) ?? 0) + 1)
    let released = false
    return async () => {
      if (released) return
      released = true
      const left = (this.holds.get(noteId) ?? 1) - 1
      if (left > 0) {
        this.holds.set(noteId, left)
        return
      }
      this.holds.delete(noteId)
      await this.closeIfInactive(noteId)
    }
  }

  /**
   * Write the note's doc to its vault file now. For a doc that took its
   * server state before the note had a row: that apply's write-back found
   * no row and wrote nothing, and merging the same state again fires no
   * update, so nothing else would ever write this body.
   *
   * `false`, and nothing written, when the doc holds no state: serializing it
   * would put an empty body over the file the record wrote.
   */
  async materialize(noteId: string): Promise<boolean> {
    const wasOpen = this.docs.has(noteId)
    const doc = await this.open(noteId, undefined, { skipSeed: true })
    try {
      // An empty doc's state vector is the single varint 0; two bytes is the
      // threshold the pack applier and the CRDT pull use too.
      if (Y.encodeStateVector(doc).length <= 2) return false
      await crdtWriteback().writebackNow(noteId, doc)
      return true
    } finally {
      if (!wasOpen) await this.closeIfInactive(noteId)
    }
  }

  /**
   * Release every doc reference held by a window that no longer exists.
   *
   * The CLOSE_DOC invoke, sent from the renderer's React cleanup, is the only
   * other path that clears a windowId — and ⌘W, a reload, or a renderer crash
   * tears the process down without running it. BrowserWindow ids are monotonic
   * and never recycled, so the stale id pins the doc for the rest of the
   * session: close() early-returns, eviction skips it (windowIds.size === 0)
   * and compaction bails, leaving the update log to grow unbounded.
   *
   * Call this ONLY for a window that has actually been destroyed. A hidden,
   * minimised or background window is still live and must keep its docs
   * pinned. Docs another live window still holds are left untouched, and the
   * release goes through the same closeIfInactive path the sync engine uses,
   * so the doc is flushed to persistence before it is destroyed.
   */
  async forgetWindow(windowId: number): Promise<void> {
    const orphaned: string[] = []
    for (const [noteId, entry] of this.docs) {
      if (!entry.windowIds.delete(windowId)) continue
      if (entry.windowIds.size === 0) orphaned.push(noteId)
    }

    for (const noteId of orphaned) {
      await this.closeIfInactive(noteId)
    }

    if (orphaned.length > 0) {
      log.debug('Released docs held by a closed window', { windowId, count: orphaned.length })
    }
  }

  /**
   * Erase every trace of one note's CRDT state: the caller's guarantee that
   * nothing downstream can rebuild the note out of its doc.
   *
   * Each line ahead of `close()` closes a route that survives the doc itself.
   * The armed write-back keeps its own reference to the Y.Doc and could write
   * the file back after the delete unlinks it.
   * The note's queued body rows are not reachable from the doc at all. And the
   * snapshot debt would make `close()` push the body of a note that no longer
   * exists — a snapshot asserts completeness, so that push is what puts the
   * deleted note back on the server.
   *
   * Safe to repeat: every step converges on the same absence.
   */
  async purge(noteId: string): Promise<void> {
    crdtWriteback().cancelWriteback(noteId)
    this.dropOwedBody(noteId)
    clearOwedFileBody(noteId)

    const entry = this.docs.get(noteId)
    if (entry) {
      entry.purging = true
      entry.pendingSnapshotBytes = 0
    }

    await this.close(noteId)
    if (this.lateStore && !this.persistence) {
      this.lateStore.closed.delete(noteId)
      this.lateStore.purged.add(noteId)
    }
    await this.persistence?.clearDocument(noteId).catch((err: unknown) => {
      log.warn('Failed to clear persisted CRDT doc during purge', { noteId, error: err })
    })
  }

  getDoc(noteId: string): Y.Doc | undefined {
    return this.docs.get(noteId)?.doc
  }

  /** See `ActiveDoc.awaitingMerge`. False for a note with no open doc. */
  isAwaitingMerge(noteId: string): boolean {
    return this.docs.get(noteId)?.awaitingMerge === true
  }

  /**
   * `false` when the update was dropped (no open doc, or one closing): the
   * caller must not record it as merged (#2297 round 2 b-M3). An update
   * buffered by a compaction is merged when the compaction ends, so `true`.
   *
   * `editedAtMs` is the server time of an incremental update, the edit time
   * the write-back stamps on the note. A snapshot or pack passes none, and
   * the note keeps its time (#2515).
   */
  applyRemoteUpdate(noteId: string, update: Uint8Array, editedAtMs?: number): boolean {
    const entry = this.docs.get(noteId)
    if (!entry) {
      log.warn('Received remote update for unopened doc', { noteId })
      return false
    }

    if (entry.closing) {
      log.debug('Ignoring remote update for closing doc', { noteId })
      return false
    }

    this.touchDoc(entry)

    log.debug('applyRemoteUpdate', {
      noteId,
      bytes: update.byteLength,
      windows: entry.windowIds.size
    })

    if (this.compactingDocs.has(noteId)) {
      const buf = this.compactionBuffers.get(noteId)
      if (buf) {
        buf.push(update)
        log.debug('Buffered remote update during compaction', {
          noteId,
          updateBytes: update.byteLength
        })
        return true
      }
    }

    this.applyingRemoteEditedAtMs = editedAtMs
    try {
      Y.applyUpdate(entry.doc, update, ORIGIN_NETWORK)
    } finally {
      this.applyingRemoteEditedAtMs = undefined
    }
    // An update Yjs parks as pending structs fills nothing, and an editor
    // bound to the empty doc would type a second body beside the server's
    // (#5290). With nothing pending, an empty fragment is the server's body.
    const { pendingStructs } = entry.doc.store
    // A stored doc older than its file waits for `takeFileAfterMerge`.
    const decidesFile = this.persistence !== null && entry.awaitingMerge && owesFileBody(noteId)
    if (
      !decidesFile &&
      (entry.doc.getXmlFragment(CRDT_FRAGMENT_NAME).length > 0 || pendingStructs === null)
    ) {
      this.endAwaitingMerge(noteId, entry)
    }
    return true
  }

  /**
   * Merge a remote update into the note's open doc, like `applyRemoteUpdate`,
   * then store it explicitly and resolve on that write (#2297). The doc's own
   * `onDocUpdate` write is fire-and-forget and swallows its error, so it cannot
   * tell the change-feed landing whether the bytes reached the store; the
   * duplicate append is cheap, and y-leveldb merges it on the next flush. An
   * update that changed nothing (this device's own echo) is not stored again:
   * Yjs emits `update` only for a change, deletions included.
   *
   * Rejects with no store, and with no open doc: bytes stored without a live
   * merge make every later merge of the same state a no-op, so the write-back
   * that writes the vault file would never run.
   *
   * Resolves `false` while the doc is compacting (#2299, review B-M4): the
   * update is only buffered, in neither the doc nor the store, and a failed or
   * abandoned compaction can drop it, so the caller must owe the note.
   */
  async mergeRemoteUpdate(
    noteId: string,
    update: Uint8Array,
    editedAtMs?: number
  ): Promise<boolean> {
    if (!this.persistence) throw new Error('No CRDT store to hold a change-feed body')
    const entry = this.docs.get(noteId)
    if (!entry || entry.closing) throw new Error('No open doc to merge a change-feed body into')
    if (this.compactingDocs.has(noteId)) {
      this.applyRemoteUpdate(noteId, update, editedAtMs)
      return false
    }
    let changed = false
    const onUpdate = (): void => {
      changed = true
    }
    entry.doc.on('update', onUpdate)
    try {
      this.applyRemoteUpdate(noteId, update, editedAtMs)
    } finally {
      entry.doc.off('update', onUpdate)
    }
    if (changed) await this.persistence.storeUpdate(noteId, update)
    return true
  }

  /**
   * Record the snapshot this device just pushed as merged into its doc (#2297):
   * the pushed state came from the doc, so it holds that blob and everything
   * the push asserted up to `sequenceNum`. The change feed then skips this
   * device's own snapshot instead of downloading it back. Ordered after the
   * doc's own writes on the store, like `putSnapshotWatermark`.
   */
  async recordPushedSnapshot(
    noteId: string,
    pushed: { sequenceNum?: number; revision?: string }
  ): Promise<void> {
    if (!pushed.revision || typeof pushed.sequenceNum !== 'number') return
    const held = await this.getSnapshotWatermark(noteId)
    await this.putSnapshotWatermark(noteId, {
      appliedSequence: Math.max(held?.appliedSequence ?? 0, pushed.sequenceNum),
      snapshotRevision: pushed.revision
    })
  }

  getStateVector(noteId: string): Uint8Array | null {
    const entry = this.docs.get(noteId)
    if (!entry) return null
    this.touchDoc(entry)
    return Y.encodeStateVector(entry.doc)
  }

  /**
   * Runs `enqueue` with `noteId`'s doc loaded, unseeded, so the delete it
   * raises can read the doc's state vector into its tombstone (chapter 05
   * §5.8, #3037). A doc that cannot load leaves the tombstone without one.
   */
  async withDocLoaded(noteId: string, enqueue: () => void): Promise<void> {
    const release = this.holdDoc(noteId)
    try {
      await this.open(noteId, undefined, { skipSeed: true })
    } catch (error) {
      log.warn('Could not load a doc before its delete; the tombstone carries no body vector', {
        noteId,
        error
      })
    }
    try {
      enqueue()
    } finally {
      await release()
    }
  }

  getDiff(noteId: string, remoteStateVector: Uint8Array): Uint8Array | null {
    const entry = this.docs.get(noteId)
    if (!entry) return null
    this.touchDoc(entry)
    return Y.encodeStateAsUpdate(entry.doc, remoteStateVector)
  }

  /**
   * Open docs an editor window is currently attached to — measured live, or as
   * of `destroy()` once the map has been emptied.
   *
   * Every one of these is an editor whose renderer-side provider is bound to a
   * doc this instance owns. When the instance is dropped, that binding is dead
   * and the editor cannot know: main goes on applying remote updates, to the
   * new instance's docs, and broadcasts them to a window set the editor is no
   * longer in. So this is the number a provider reset has to bring back — see
   * `resetCrdtProvider`.
   */
  get strandedEditorDocCount(): number {
    if (this.docs.size === 0) return this.attachedDocsAtDestroy
    let count = 0
    for (const entry of this.docs.values()) {
      if (entry.windowIds.size > 0) count++
    }
    return count
  }

  private attachedDocsAtDestroy = 0

  async destroy(): Promise<void> {
    // Read before the map is cleared below: after that the count is gone, and
    // the reset that follows destroy() is where it has to be reported.
    this.attachedDocsAtDestroy = this.strandedEditorDocCount
    this.destroys++
    const late = this.lateStore
    this.lateStore = null
    if (late) {
      late.store.cancel()
      // Its handle closes first, so the next open finds the directory unlocked.
      if (!(await completeWithin(late.settled, STORE_CALL_CLOSE_WAIT_MS))) {
        log.warn('A late CRDT store did not close before the vault closed')
      }
    }
    this.beginClose()
    // The note whose store call stalled. y-leveldb runs every store call
    // through one queue, so each later call waits behind it: the close stops
    // asking the store, and the write-back puts the edits in this vault's files.
    let stalledOn: string | null = null
    // An editor update that lands while the docs are stored arms another
    // write-back pass, which belongs to this vault's file.
    do {
      await crdtWriteback().flushPendingWritebacks()
      this.networkBatcher.flushAll()

      if (stalledOn === null) {
        stalledOn = await this.storeOpenDocsForClose()
        // A debounce that fired during the wait started a pass the flush above
        // never saw. This flush awaits it, so no pass outlives the close.
        if (stalledOn !== null) await crdtWriteback().flushPendingWritebacks()
      }
    } while (crdtWriteback().hasArmedWritebacks())
    // No await from the check above to the clear below: an update after the
    // clear finds no doc and cannot arm a pass.
    for (const [, entry] of this.docs) {
      entry.doc.destroy()
    }
    this.docs.clear()

    if (this.persistence) {
      const persistence = this.persistence
      // Queued behind every write still in the store, which lands first if
      // the store recovers.
      const closing = Promise.resolve()
        .then(() => persistence.destroy())
        .catch((err: unknown) => {
          log.warn('Failed to close CRDT persistence on destroy', { error: err })
        })
      // A store that stalled already holds its close behind the stalled call,
      // so the log goes out first: a quit's budget can end during the wait.
      const closed = stalledOn === null && (await completeWithin(closing, STORE_CALL_CLOSE_WAIT_MS))
      if (!closed) this.reportStalledStore(stalledOn)
      this.persistence = null
    }
    this.closing = new AbortController()
    // Dropped with the store, in the same operation. Anything still holding
    // watermarks read out of that store now sees a different `storeId` and has
    // to throw its copy away — see the getter.
    this.storeIdentity = null
    this.boundVault = null
    this.servedVaultPath = null
    this.persistenceReady = false

    this.openLocks.clear()
    this.updateQueue = null
    this.snapshotPushFn = null
    this.snapshotBatchPushFn = null
    this.syncPaused = NOT_PAUSED
    this.networkOnline = ALWAYS_ONLINE
    this.snapshotCoverage = NO_COVERAGE
    this.deferSnapshot = null
    this.oweRemoteMerge = null
    this.mergeRemote = null
    this.storeUnreconciled = false
    this.unvouchedNotes.clear()
    this.storeOwed.clear()

    // Write-back keeps its own module-level per-note maps, keyed by ids and
    // absolute paths belonging to the vault being torn down here.
    crdtWriteback().resetWritebackState()

    log.info('CrdtProvider destroyed')
  }

  /**
   * Every doc the provider holds, which is not the same as every doc an editor
   * has open: the LRU keeps up to inactiveDocLimit docs cached after their
   * editors closed. Pass `{ active: true }` for the strict subset that still has
   * a window attached — what a caller wants when it must bound per-doc work to
   * what the user is actually looking at.
   */
  getOpenNoteIds({ active = false } = {}): string[] {
    return [...this.docs].filter(([, doc]) => !active || doc.windowIds.size > 0).map(([id]) => id)
  }

  getDocSizeMetrics(): CrdtDocSizeMetric[] {
    return Array.from(this.docs.entries()).map(([noteId, entry]) =>
      this.measureDocSize(noteId, entry)
    )
  }

  getOpenDocMetrics(): CrdtOpenDocMetrics {
    const docs = this.getDocSizeMetrics()
    return {
      count: docs.length,
      totalEncodedSizeBytes: docs.reduce((total, doc) => total + doc.encodedSizeBytes, 0),
      totalAccumulatedBytes: docs.reduce((total, doc) => total + doc.accumulatedBytes, 0),
      docs
    }
  }

  /**
   * Push every open doc's pending snapshot, one note at a time. `signal` stops
   * the walk before the next note; the push already in flight is not cut.
   */
  async pushAllSnapshots(signal?: AbortSignal): Promise<number> {
    const push = this.snapshotSender()
    if (!push) {
      log.debug('No snapshot push available (no runtime, or sync paused), skipping server push')
      return 0
    }

    let pushed = 0
    for (const [noteId, entry] of this.docs) {
      if (signal?.aborted) break
      if (!this.sendsBody(entry)) continue
      if (entry.pendingSnapshotBytes <= 0) continue
      try {
        const base = await this.readPushBase(noteId)
        const { state, coverage } = this.encodeForPush(base, () => Y.encodeStateAsUpdate(entry.doc))
        await push(noteId, state, coverage)
        entry.accumulatedBytes = 0
        entry.pendingSnapshotBytes = 0
        pushed++
        log.info('Pushed server snapshot', { noteId, size: state.byteLength })
      } catch (err) {
        log.warn('Failed to push server snapshot', { noteId, error: err })
      }
    }
    return pushed
  }

  /** Notes whose snapshot bytes no push has sent yet. */
  unpushedSnapshotNoteIds(): string[] {
    const ids: string[] = []
    for (const [noteId, entry] of this.docs) {
      if (entry.pendingSnapshotBytes > 0 && this.sendsBody(entry)) ids.push(noteId)
    }
    return ids
  }

  /**
   * Everything `pushSnapshotForNote` does EXCEPT the send.
   *
   * `null` means "nothing to push" — and it means it for all three of the
   * reasons the single-note path refuses: a binary note, a local-only note, and
   * an empty document. It is also what an open that threw returns, in which
   * case the counters are already back where they were.
   *
   * A prepared snapshot has already had its counters zeroed, so a `close()`
   * racing the send — the LRU's eviction, an editor closing the tab — will not
   * fire a second push for the same bytes. `settle` is what puts them back if
   * the send did not land, and it is the caller's obligation.
   */
  private async prepareSnapshotForNote(
    noteId: string,
    skipSeed = false
  ): Promise<PreparedSnapshot | null> {
    const indexDb = getIndexDatabase()
    const cached = getNoteCacheById(indexDb, noteId)
    if (cached && isBinaryNoteRow(cached)) {
      log.debug('Skipping CRDT snapshot push for binary note', {
        noteId,
        fileType: cached.fileType
      })
      return null
    }

    // The row is already in hand, so the authoritative read costs nothing here
    // — and this is the one push path that is reached for a note with no open
    // doc (the push coordinator's create, the oversized-update fallback), so it
    // cannot lean on the per-doc cached flag.
    //
    // `false` is honest to both callers: the replay reads it as "not settled"
    // and keeps the id, which is what a note that may be un-toggled later wants
    // — a `true` here would be the provider claiming a push it refused to make.
    if (cached?.localOnly) {
      log.debug('Skipping CRDT snapshot push for a local-only note', { noteId })
      return null
    }

    const wasOpen = this.docs.has(noteId)
    let clearedAccumulated = 0
    let clearedPending = 0
    const release = skipSeed || this.persistence || !this.mergeRemote ? null : this.holdDoc(noteId)
    try {
      const doc = skipSeed
        ? await this.open(noteId, undefined, { skipSeed: true })
        : await this.openWithBody(noteId)
      const entry = this.docs.get(noteId)
      const base = await this.readPushBase(noteId)
      const { state, coverage } = this.encodeForPush(base, () => Y.encodeStateAsUpdate(doc))
      if (state.length <= EMPTY_DOC_UPDATE_BYTES) {
        if (!wasOpen) await this.closeIfInactive(noteId)
        return null
      }

      // Reset accumulatedBytes BEFORE push so close() won't fire a duplicate push
      if (entry) {
        clearedAccumulated = entry.accumulatedBytes
        clearedPending = entry.pendingSnapshotBytes
        entry.accumulatedBytes = 0
        entry.pendingSnapshotBytes = 0
      }

      return {
        noteId,
        state,
        coverage,
        settle: async (pushed: boolean): Promise<void> => {
          if (!pushed) {
            // Restore the pre-push counters (additive: updates may have landed
            // mid-push) so pushAllSnapshots and close() still retry this note.
            // Re-read rather than closing over `entry`: a batch holds its
            // prepared notes across one network round trip, long enough for the
            // LRU to evict a doc or for doOpen to have put a replacement in the
            // map, and the debt belongs to whatever entry is live now.
            const live = this.docs.get(noteId)
            if (live) {
              live.accumulatedBytes += clearedAccumulated
              live.pendingSnapshotBytes += clearedPending
            }
          }
          if (!wasOpen) await this.closeIfInactive(noteId)
        }
      }
    } catch (err) {
      log.warn('Preparing a CRDT snapshot failed', { noteId, error: err })
      const live = this.docs.get(noteId)
      if (live) {
        live.accumulatedBytes += clearedAccumulated
        live.pendingSnapshotBytes += clearedPending
      }
      if (!wasOpen) await this.closeIfInactive(noteId)
      return null
    } finally {
      await release?.()
    }
  }

  /**
   * The note's whole doc state for a full-state outbox row, or `null` when the
   * note no longer syncs (deleted, binary, local-only) or is empty. A doc that
   * was not open is closed again afterwards.
   *
   * Never seeded: the flush merged the server state just before this read, and
   * with no store that merge's doc is already gone. A seed then would push a
   * second copy of the body (#2536).
   */
  async readSyncableState(noteId: string): Promise<Uint8Array | null> {
    if (!this.isNoteSyncable(noteId)) return null
    const wasOpen = this.docs.has(noteId)
    try {
      const state = Y.encodeStateAsUpdate(await this.open(noteId, undefined, { skipSeed: true }))
      return state.length <= EMPTY_DOC_UPDATE_BYTES ? null : state
    } finally {
      if (!wasOpen) await this.closeIfInactive(noteId)
    }
  }

  /** Whether `noteId`'s local doc holds any Yjs state. Never seeded. */
  async hasDocState(noteId: string): Promise<boolean> {
    const wasOpen = this.docs.has(noteId)
    try {
      const doc = await this.open(noteId, undefined, { skipSeed: true })
      return Y.encodeStateAsUpdate(doc).length > EMPTY_DOC_UPDATE_BYTES
    } finally {
      if (!wasOpen) await this.closeIfInactive(noteId)
    }
  }

  /**
   * Fold `foreignId`'s whole doc into `targetId`'s as a local edit, so it is
   * stored, written back and pushed (#2939). Repeating it, here or on another
   * device, changes nothing: the foreign Yjs items are already present. Resolves
   * false when the foreign doc holds nothing.
   *
   * The day is opened unseeded: a seed from its file would mint a second copy
   * of text the fold carries. An empty foreign doc is first built from
   * `fallbackMarkdown`, the text only this device holds, under `buildClientId`.
   * That id is fixed per foreign id and device, so a rebuild after a crash
   * mints the same items and the fold adds nothing twice. The built state is
   * stored as the foreign doc's own, never pushed under that id.
   */
  async absorbForeignDoc(
    targetId: string,
    foreignId: string,
    fallbackMarkdown: string | null,
    buildClientId: number
  ): Promise<boolean> {
    const wasOpen = this.docs.has(foreignId)
    let state: Uint8Array
    try {
      const foreign = await this.open(foreignId, undefined, { skipSeed: true })
      if (foreign.getXmlFragment(CRDT_FRAGMENT_NAME).length === 0 && fallbackMarkdown?.trim()) {
        const built = new Y.Doc()
        built.clientID = buildClientId
        const { markdownToYFragment } = await loadBlockNoteConverter()
        const path = getNoteCacheById(getIndexDatabase(), targetId)?.path
        await markdownToYFragment(fallbackMarkdown, built.getXmlFragment(CRDT_FRAGMENT_NAME), path)
        // Network origin: persisted, not queued for the server. Stored before
        // the fold, so a retry after a crash reuses these items instead of
        // building again from text that may have changed since.
        const builtState = Y.encodeStateAsUpdate(built)
        Y.applyUpdate(foreign, builtState, ORIGIN_NETWORK)
        await this.persistence?.storeUpdate(foreignId, builtState)
      }
      state = Y.encodeStateAsUpdate(foreign)
    } finally {
      if (!wasOpen) await this.closeIfInactive(foreignId)
    }
    if (state.length <= EMPTY_DOC_UPDATE_BYTES) return false

    const doc = await this.open(targetId, undefined, { skipSeed: true })
    Y.applyUpdate(doc, state, ORIGIN_LOCAL)
    crdtWriteback().scheduleWriteback(targetId, doc, 'local')
    return true
  }

  async pushSnapshotForNote(
    noteId: string,
    options: { skipSeed?: boolean } = {}
  ): Promise<boolean> {
    const push = this.snapshotSender()
    if (!push) return false

    const prepared = await this.prepareSnapshotForNote(noteId, options.skipSeed)
    if (!prepared) return false

    try {
      await push(noteId, prepared.state, prepared.coverage)
      log.info('Pushed snapshot for note', { noteId, size: prepared.state.byteLength })
      await prepared.settle(true)
      return true
    } catch (err) {
      log.warn('pushSnapshotForNote failed', { noteId, error: err })
      await prepared.settle(false)
      return false
    }
  }

  /**
   * Push several notes' snapshots, in as few requests as the server allows.
   *
   * The whole point of the method: one seeded vault used to cost one
   * `POST /sync/crdt/snapshot` per note (~750ms each, ~600ms of it server-side),
   * so 100 bodies took 15 seconds. Every note is still prepared and settled
   * individually — the skips, the counter reset, the restore-on-failure and the
   * `close()` of a doc nothing else had open are per note and unchanged — only
   * the send is shared.
   *
   * Returns one entry per DISTINCT id, so a caller can tell which notes reached
   * the server. Duplicate ids are collapsed rather than prepared twice: the
   * batch endpoint rejects a request that repeats a noteId, and preparing the
   * same note twice would zero its counters, hand the second prepare nothing to
   * restore, and lose the debt.
   *
   * With no batch fn wired this is exactly the old behaviour — N single pushes
   * at the same concurrency — which is what keeps every non-runtime caller and
   * the sign-out path working unchanged.
   *
   * `skipSeed` is for the snapshot scheduler. A note it names already has its
   * edits on the server or in the store, so a doc that is no longer open must
   * not be rebuilt from the vault file. With no store, that seed is a second
   * copy of the body, and the push replaces the server's (#2536).
   */
  async pushSnapshotsForNotes(
    noteIds: string[],
    options: { concurrency?: number; signal?: AbortSignal; skipSeed?: boolean } = {}
  ): Promise<Map<string, boolean>> {
    const results = new Map<string, boolean>()
    const unique = [...new Set(noteIds)]
    if (unique.length === 0) return results

    const concurrency = Math.max(1, options.concurrency ?? 1)
    const batchPush = this.snapshotBatchSender()

    if (!batchPush) {
      const tasks = unique.map((noteId) => async () => {
        results.set(noteId, await this.pushSnapshotForNote(noteId, { skipSeed: options.skipSeed }))
      })
      await parallelWithLimit(tasks, concurrency, options.signal)
      // A task that threw left no entry; the caller reads a missing id the same
      // way it reads `false`, but spelling it out keeps the "one entry per id"
      // contract literally true.
      for (const noteId of unique) if (!results.has(noteId)) results.set(noteId, false)
      return results
    }

    const chunks: string[][] = []
    for (let i = 0; i < unique.length; i += MAX_CRDT_SNAPSHOT_BATCH_ENTRIES) {
      chunks.push(unique.slice(i, i + MAX_CRDT_SNAPSHOT_BATCH_ENTRIES))
    }

    const tasks = chunks.map((chunk) => async () => {
      await this.pushSnapshotChunk(chunk, batchPush, results, options.skipSeed)
    })
    await parallelWithLimit(tasks, concurrency, options.signal)

    for (const noteId of unique) if (!results.has(noteId)) results.set(noteId, false)
    return results
  }

  private async pushSnapshotChunk(
    noteIds: string[],
    batchPush: SnapshotBatchPushFn,
    results: Map<string, boolean>,
    skipSeed = false
  ): Promise<void> {
    const prepared: PreparedSnapshot[] = []
    for (const noteId of noteIds) {
      const entry = await this.prepareSnapshotForNote(noteId, skipSeed)
      if (!entry) {
        results.set(noteId, false)
        continue
      }
      prepared.push(entry)
    }
    if (prepared.length === 0) return

    let outcome: Map<string, boolean>
    try {
      outcome = await batchPush(
        prepared.map(({ noteId, state, coverage }) => ({ noteId, state, coverage }))
      )
    } catch (err) {
      // SnapshotBatchPushFn is documented as total, so this is a bug rather
      // than a transport failure — treat it as one anyway: a thrown batch means
      // nothing landed, and every note has to stay retryable.
      log.warn('Batched CRDT snapshot push threw', { count: prepared.length, error: err })
      outcome = new Map()
    }

    let pushedCount = 0
    for (const entry of prepared) {
      const pushed = outcome.get(entry.noteId) === true
      if (pushed) pushedCount++
      results.set(entry.noteId, pushed)
      await entry.settle(pushed)
    }

    log.info('Pushed snapshots in a batch', {
      requested: prepared.length,
      pushed: pushedCount
    })
  }

  private initDocStructure(doc: Y.Doc): void {
    doc.getXmlFragment(CRDT_FRAGMENT_NAME)
    doc.getMap('meta')
    doc.getArray('tags')
    doc.getArray(CRITIC_MARKUP_MARKS_ARRAY)
    doc.getMap(CRITIC_UNDO_ANCHORS)
    // Typed here, before any persisted update is applied, so these roots are
    // never left as bare `AbstractType` placeholders. compactYDoc refuses to
    // compact a doc holding one, and write-back (the only other thing that
    // types them) is debounced 500 ms — an editor-less doc would otherwise
    // never compact.
    doc.getMap(MARKDOWN_SOURCE_MAP)
    doc.getArray(LINK_REFERENCE_DEFINITIONS_ARRAY)
    doc.getArray(LINK_REFERENCE_USAGES_ARRAY)
    // Writing tools side data (alternatives, ghosted ranges, overflow). Written
    // by the renderer; typed here for the same compaction reason as above.
    doc.getArray(WRITING_ALTERNATIVES_ARRAY)
    doc.getArray(WRITING_GHOSTS_ARRAY)
    doc.getArray(WRITING_OVERFLOW_ARRAY)
  }

  private async seedFromMarkdown(noteId: string, doc: Y.Doc): Promise<void> {
    const fragment = doc.getXmlFragment(CRDT_FRAGMENT_NAME)
    if (fragment.length > 0) return

    const indexDb = getIndexDatabase()
    const cached = getNoteCacheById(indexDb, noteId)
    if (!cached) return
    if (isBinaryNoteRow(cached)) return
    const file = await openNoteFile(noteId, cached.path)
    if (file === REFUSED) return

    // Classify from `stat` before reading. The byte ceiling settles a large
    // file on its own, and the vault-wide sweep reaches every note on every
    // pass — reading 17 MB into the main process each time only to refuse it
    // is the read this guard exists to avoid. Same order as `getNoteById`.
    const stats = file === null ? null : await file.stat().catch(() => null)
    const bySize = stats ? classifyMarkdownStat(stats.size) : null
    if (bySize) {
      await file?.close()
      log.warn('Refusing to seed a large-file-class note into CRDT', {
        noteId,
        reason: bySize.reason,
        fileBytes: bySize.fileBytes
      })
      return
    }

    const raw = file === null ? null : await readAndClose(file)
    if (!raw) {
      // An empty file seeds nothing, but its zero bytes WERE read and the empty
      // doc represents them faithfully. Recording the hash is what lets the
      // first keystroke into an empty foreign note reach the file — without it
      // the write-back's never-read guard would refuse that save forever,
      // since nothing else fills the column in (#1909).
      if (raw === '') this.recordSeedRead(indexDb, noteId, raw)
      return
    }

    // Before gray-matter, before BlockNote. The parse is what freezes the main
    // process — cost tracks single-block size, not file size — so a large-file
    // class note never gets a Y.Doc body. Under the byte ceiling the file is
    // cheap to read, and the block bound still has to be measured: a
    // sub-ceiling log dump is one enormous block and parses quadratically.
    const classification = classifyMarkdownContent(raw)
    if (classification.sizeClass === 'large-file') {
      log.warn('Refusing to seed a large-file-class note into CRDT', {
        noteId,
        reason: classification.reason,
        fileBytes: classification.fileBytes,
        largestBlockBytes: classification.largestBlockBytes
      })
      return
    }

    const parsed = parseNote(raw, cached.path)
    if (!parsed.content?.trim()) {
      // Frontmatter-only or whitespace-only: nothing to seed, but the bytes
      // WERE read and the empty doc represents the empty body faithfully, so
      // the same recording applies as for an empty file above.
      this.recordSeedRead(indexDb, noteId, raw)
      return
    }

    // Pass the note's path so embed targets are written relative to it — this
    // fragment is what gets serialized back to the vault file.
    // Parsed on the converter worker, so a first open does not freeze the
    // window while BlockNote and jsdom load (converter-worker-bridge.ts).
    const ok = await seedFragment(
      parsed.content,
      fragment,
      cached.path,
      writingFrontmatterOf(parsed.frontmatter)
    )

    // Record what this doc was built from, so the write-back's external-edit
    // guard has something to compare against (#1909).
    //
    // A row listed from `stat` alone carries no `contentHash`, and until now
    // the guard treated "no hash" as "nothing to check" and wrote anyway —
    // straight over a file nobody had read. Refusing outright would be worse
    // for the user who opens such a note and edits it, because nothing else
    // ever fills that column in: `indexVault` skips a path that already has a
    // row. The bytes ARE read here, and the doc is built from them, so this is
    // the honest place to say so.
    if (ok) {
      this.recordSeedRead(indexDb, noteId, raw)
      holdOpenRoots(doc)
    }

    if (ok && this.persistence) {
      await this.persistence
        .storeUpdate(noteId, Y.encodeStateAsUpdate(doc))
        .catch((err: unknown) => {
          log.error('Failed to persist markdown-seeded CRDT doc', { noteId, error: err })
        })
    }
  }

  // The doc now represents the file: a note that owed its file body owes it no
  // longer (#2646), and the bytes the seed read are the write-back's baseline,
  // over any hash measured before an edit made while the app was closed (#5296).
  private recordSeedRead(
    indexDb: ReturnType<typeof getIndexDatabase>,
    noteId: string,
    raw: string
  ): void {
    clearOwedFileBody(noteId)
    const entry = this.docs.get(noteId)
    if (entry) this.endAwaitingMerge(noteId, entry)
    try {
      recordBaseline(indexDb, noteId, raw)
    } catch (err) {
      log.warn('Failed to record the seeded content hash', { noteId, error: err })
    }
  }

  /**
   * Seeds an empty doc from its file and ends its wait for the server body,
   * also when the file gave nothing to seed (missing, large-file class).
   */
  async seedFromMarkdownPublic(noteId: string): Promise<void> {
    const entry = this.docs.get(noteId)
    if (!entry) return
    await this.seedFromMarkdown(noteId, entry.doc)
    if (this.docs.get(noteId) === entry) this.endAwaitingMerge(noteId, entry)
  }

  /** Null for a binary note, which gets no doc (#5607). */
  async initForNote(
    noteId: string,
    meta: { title?: string; date?: string },
    tags?: string[]
  ): Promise<Y.Doc | null> {
    if (this.isBinary(noteId)) return null
    const doc = await this.open(noteId)

    doc.transact(() => {
      const metaMap = doc.getMap('meta')
      if (meta.title && !metaMap.get('title')) metaMap.set('title', meta.title)
      if (meta.date && !metaMap.get('date')) metaMap.set('date', meta.date)

      if (tags?.length) {
        const tagArray = doc.getArray('tags')
        if (tagArray.length === 0) {
          tagArray.push(tags)
        }
      }
    }, ORIGIN_LOCAL)

    return doc
  }

  updateMeta(noteId: string, meta: { title?: string; date?: string }): void {
    const entry = this.docs.get(noteId)
    if (!entry) return
    this.touchDoc(entry)

    entry.doc.transact(() => {
      const metaMap = entry.doc.getMap('meta')
      if (meta.title !== undefined) metaMap.set('title', meta.title)
      if (meta.date !== undefined) metaMap.set('date', meta.date)
    }, ORIGIN_LOCAL)
  }

  async seedExistingDocs(
    entries: Array<{ id: string; title?: string; date?: string; tags?: string[] }>,
    onProgress?: (done: number, total: number) => void,
    signal?: AbortSignal
  ): Promise<number> {
    // With no store, every launch would seed every note again and push the
    // seed over the server's body (#2536).
    if (!this.persistence) return 0

    const BATCH_SIZE = 50
    let seeded = 0

    for (let i = 0; i < entries.length; i += BATCH_SIZE) {
      if (signal?.aborted) {
        log.info('CRDT seed aborted', { seeded, total: entries.length })
        return seeded
      }

      const batch = entries.slice(i, i + BATCH_SIZE)

      for (const entry of batch) {
        if (this.docs.has(entry.id)) continue
        if (this.persistence) {
          try {
            const existing = await this.persistence.getYDoc(entry.id)
            const hasContent = Y.encodeStateAsUpdate(existing).length > EMPTY_DOC_UPDATE_BYTES
            existing.destroy()
            if (hasContent) continue
          } catch (err) {
            log.warn('Failed to read persisted doc during seeding; skipping', {
              noteId: entry.id,
              error: err
            })
            continue
          }
        }

        await this.initForNote(entry.id, { title: entry.title, date: entry.date }, entry.tags)
        await this.closeIfInactive(entry.id)
        seeded++
      }

      onProgress?.(Math.min(i + BATCH_SIZE, entries.length), entries.length)

      if (i + BATCH_SIZE < entries.length) {
        await new Promise((resolve) => setImmediate(resolve))
      }
    }

    log.info('Seeded existing docs', { seeded, total: entries.length })
    return seeded
  }

  private onDocUpdate(noteId: string, update: Uint8Array, origin: unknown): void {
    const entry = this.docs.get(noteId)
    if (!entry) return
    if (entry.purging) {
      log.warn('Dropping an update to a doc being purged', {
        noteId,
        origin: isIpcOrigin(origin) ? `ipc:${origin.windowId}` : String(origin),
        bytes: update.byteLength
      })
      return
    }

    this.touchDoc(entry)
    // Both counters stay honest for a local-only note. accumulatedBytes drives
    // local compaction, which a local-only doc needs like any other; and
    // pendingSnapshotBytes means "written locally, not yet on the server", which
    // is exactly true here. Suppressing the debt would make the guards below
    // read as redundant when they are the only thing holding the body back.
    entry.accumulatedBytes += update.byteLength
    // Neither a remote update, the state a late store's switch applies, nor
    // the outbox's own updates is a local edit the server is owed again.
    const local =
      origin !== ORIGIN_NETWORK && origin !== ORIGIN_LATE_STORE && origin !== ORIGIN_OUTBOX
    if (local) {
      entry.pendingSnapshotBytes += update.byteLength
    }

    if (isIpcOrigin(origin)) {
      this.broadcastToWindows(noteId, update, 'ipc', origin.windowId)
    } else if (origin === ORIGIN_NETWORK) {
      this.queueNetworkBroadcast(noteId, update)
    } else {
      this.broadcastToWindows(noteId, update, ORIGIN_LOCAL, undefined)
    }

    this.persistUpdate(noteId, update)
    this.maybeCompact(noteId)

    // Everything above this line is local — the doc, the local CRDT store, the
    // window broadcast, the markdown write-back scheduled below — and stays
    // exactly the same for a local-only note. This is the only branch that
    // sends bytes off the machine, and it is the one the record feed already
    // refuses for the same notes (`seedUnclockedNotes`, `offline-clock`).
    // Recording a full-state row is skipped for the same reason the push is:
    // that row exists to get a body to the server.
    if (local && this.sendsBody(entry)) {
      if (this.updateQueue) {
        this.updateQueue.enqueue(noteId, update)
      } else {
        this.recordUnqueuedUpdate(noteId)
      }
    }

    if (origin === ORIGIN_NETWORK) {
      recordNetworkUpdate(noteId)
    }

    if (origin === ORIGIN_NETWORK) {
      crdtWriteback().scheduleWriteback(noteId, entry.doc, 'remote', this.applyingRemoteEditedAtMs)
    } else if (isIpcOrigin(origin)) {
      crdtWriteback().scheduleWriteback(noteId, entry.doc, 'local')
    }
  }

  /**
   * Remember a local edit that had no outbox to hand it to.
   *
   * `init(outbox, ...)` runs from `startSyncRuntime` and nowhere else, and
   * `destroy()` nulls it again, so with no session — signed out, not on a paid
   * plan — there is no outbox. The update still reaches the doc and the local
   * CRDT store; what the server is owed is recorded as one full-state row in
   * this vault's sync_queue, which the next runtime's outbox pushes. Full state
   * rather than one row per update: an install that never syncs would
   * otherwise grow sync_queue by every keystroke it ever makes.
   *
   * Deduped per note for the queue-less stretch, so this is one small
   * synchronous write per *note touched*. The mark goes up before the write so
   * a database that cannot be written does not turn every later keystroke into
   * another failing write.
   */
  private recordUnqueuedUpdate(noteId: string): void {
    if (this.recordedUnqueuedNotes.has(noteId)) return
    this.recordedUnqueuedNotes.add(noteId)
    this.recordOwedFullState(noteId)
    log.debug('Recorded a local CRDT edit made with no outbox', { noteId })
  }

  /** Owe the server this note's whole doc state: one full-state outbox row, pushed after a merge. */
  recordOwedFullState(noteId: string): void {
    if (this.updateQueue) return this.updateQueue.enqueueFullState(noteId)
    this.writeWithoutRuntime(noteId, (queue) =>
      queue.enqueueNoteBody(noteId, NOTE_BODY_FULL_STATE_PAYLOAD)
    )
  }

  private dropOwedBody(noteId: string): void {
    if (this.updateQueue) return this.updateQueue.dropNote(noteId)
    this.writeWithoutRuntime(noteId, (queue) => queue.removeNoteBody(noteId))
  }

  /**
   * With no sync runtime the rows still go to this vault's sync_queue, where
   * the next runtime's outbox finds them. A failed write is logged, not
   * thrown: this runs on the edit path, and the edit itself is already safe in
   * the local doc and store.
   */
  private writeWithoutRuntime(noteId: string, write: (queue: SyncQueueManager) => void): void {
    try {
      write(new SyncQueueManager(getDatabase()))
    } catch (err) {
      log.error('Could not write the CRDT body outbox with no sync runtime', {
        noteId,
        error: err
      })
    }
  }

  private broadcastToWindows(
    noteId: string,
    update: Uint8Array,
    origin: string,
    sourceWindowId: number | undefined
  ): void {
    const entry = this.docs.get(noteId)
    if (!entry) return

    if (entry.windowIds.size === 0) {
      log.debug('No windows to broadcast CRDT update', { noteId, origin })
      return
    }

    for (const windowId of entry.windowIds) {
      if (windowId === sourceWindowId) continue

      const win = BrowserWindow.fromId(windowId)
      if (win && !win.isDestroyed()) {
        win.webContents.send(CRDT_EVENTS.STATE_CHANGED, {
          noteId,
          update,
          origin
        })
      } else {
        // Backstop for a window whose 'closed' hook never ran (opened the note
        // before the hook was registered, or the provider was replaced by a
        // vault switch): drop the id so it stops pinning the doc. A hidden or
        // minimised window still resolves here, so this only ever sheds ids
        // whose window is genuinely gone. Deliberately does not close the doc —
        // this runs inside the doc's own 'update' handler — it just makes the
        // doc eligible for the normal inactive-doc eviction pass.
        entry.windowIds.delete(windowId)
        log.debug('Dropped CRDT broadcast target for a window that is gone', { noteId, windowId })
      }
    }
  }

  private queueNetworkBroadcast(noteId: string, update: Uint8Array): void {
    this.networkBatcher.enqueue(noteId, update)
  }

  private flushNetworkBroadcast(noteId: string): void {
    this.networkBatcher.flush(noteId)
  }

  private persistUpdate(noteId: string, update: Uint8Array): void {
    if (!this.persistence) return
    const owedDoc = this.storeOwed.delete(noteId) ? this.docs.get(noteId)?.doc : undefined
    const stored = this.persistence
      .storeUpdate(noteId, owedDoc ? Y.encodeStateAsUpdate(owedDoc) : update)
      .catch((err: unknown) => {
        this.storeOwed.add(noteId)
        log.error('Failed to persist CRDT update; the next store writes the whole doc', {
          noteId,
          error: err
        })
        throw err
      })
    // An earlier failure is `storeOwed`'s to report, not every later store's.
    const previous = this.persisting.get(noteId)?.catch(() => {}) ?? Promise.resolve()
    const chained = previous.then(() => stored)
    this.persisting.set(noteId, chained)
    chained
      .catch(() => {})
      .finally(() => {
        if (this.persisting.get(noteId) === chained) this.persisting.delete(noteId)
        const entry = this.docs.get(noteId)
        if (entry && this.persistence && !this.isStoring(noteId)) answerStored(entry)
      })
  }

  /**
   * Whether the store holds every update `doc`, an instance of the note's doc,
   * has made so far: it is the open doc and nothing of it is storing, or its
   * close landed a store of its whole state. Any other instance is unknown to
   * the store's side, so a store of the note says nothing about it. With no
   * store, none: the next launch with one reads an older doc, so every file
   * this session writes carries the unstored mark (`takeOfflineEdit`).
   */
  holdsDoc(noteId: string, doc: Y.Doc): boolean {
    if (!this.persistence) return false
    if (this.storedAtClose.has(doc)) return true
    return this.docs.get(noteId)?.doc === doc && !this.isStoring(noteId)
  }

  /**
   * Resolves once the store holds every update `doc` had when it was called,
   * however late: after a failed store, once a store of its whole state
   * lands. Tied to the instance, never to the note: a doc that is not the
   * note's open doc (closed, or replaced by a later instance read from a
   * store that missed this one's updates) never answers unless its close
   * stored it. Never rejects. Never resolves while the store keeps failing or
   * after the store is torn down (`ActiveDoc.storedWaiters`, `recordDocFile`,
   * #5698). With no store it is never answered and never queued, so a session
   * of write-backs keeps no waiter: a late store's switch stores the whole
   * doc, and the next write-back or open clears the mark.
   */
  whenStored(noteId: string, doc: Y.Doc): Promise<void> {
    if (this.holdsDoc(noteId, doc)) return Promise.resolve()
    const entry = this.docs.get(noteId)
    if (!this.persistence || entry?.doc !== doc) return new Promise(() => {})
    return new Promise((resolve) => entry.storedWaiters.push(resolve))
  }

  /**
   * Before a closing doc is destroyed: waits for its stores, stores its whole
   * state again when the store missed an update, then answers its `whenStored`
   * callers if the store holds it, or drops them unanswered. The doc is the
   * only holder of what the store missed; once destroyed, nothing stores it.
   * Resolves whether the store holds the doc.
   */
  private async settleStoreBeforeDestroy(noteId: string, entry: ActiveDoc): Promise<boolean> {
    const landed = (stored: Promise<void> | undefined): Promise<boolean> =>
      this.untilStoredOrClose(noteId, stored).then(
        () => true,
        () => false
      )
    let stored = await landed(this.persisting.get(noteId))
    if (this.persistence && this.storeOwed.delete(noteId)) {
      this.persistUpdate(noteId, Y.encodeStateAsUpdate(entry.doc))
      stored = await landed(this.persisting.get(noteId))
    }
    const holds = stored && !this.storeOwed.has(noteId)
    if (holds) answerStored(entry)
    entry.storedWaiters = []
    return holds
  }

  /** Whether the note's file holds bytes its store may lack (`holdsUnstoredFile`). */
  private holdsUnstoredFile(noteId: string): boolean {
    try {
      return holdsUnstoredFile(getNoteCacheById(getIndexDatabase(), noteId))
    } catch (err) {
      log.warn('Could not read whether the file holds unstored bytes; taking it in', {
        noteId,
        error: err
      })
      return true
    }
  }

  /**
   * Resolves once the store holds every update of the note handed to it so
   * far, and rejects when one failed. After a failure it resolves only once a
   * store of the doc's whole state lands. A writer that feeds the doc before
   * it writes the file, or moves the baseline, waits here, so neither runs
   * ahead of what a restart's doc holds (sync/writeback-baseline.ts).
   */
  async whenPersisted(noteId: string): Promise<void> {
    await this.untilStoredOrClose(noteId, this.persisting.get(noteId))
    // A closed doc reopens from the store, so only a live doc holds the gap.
    const doc = this.docs.get(noteId)?.doc
    if (doc && this.storeOwed.delete(noteId)) {
      this.persistUpdate(noteId, Y.encodeStateAsUpdate(doc))
    }
    await this.untilStoredOrClose(noteId, this.persisting.get(noteId))
  }

  /**
   * Whether an update of the note is still on its way to the store, or the
   * store missed one: a restart's doc may lack what the live doc holds
   * (`recordDocFile`, sync/writeback-baseline.ts).
   */
  private isStoring(noteId: string): boolean {
    return this.persistence !== null && (this.persisting.has(noteId) || this.storeOwed.has(noteId))
  }

  /**
   * Starts a close: from here every `whenPersisted` wait gives up after
   * `STORE_CALL_CLOSE_WAIT_MS` and logs its note. A quit calls it before it
   * flushes the write-backs, whose passes wait on the store, so a stalled
   * store cannot eat the quit's budget (#5698); `destroy` calls it too.
   */
  beginClose(): void {
    this.closing.abort()
  }

  /**
   * `stored`, or a rejection once a close has waited
   * `STORE_CALL_CLOSE_WAIT_MS` for it: a write-back pass that took in an
   * outside edit waited here behind a stalled store, and held the close
   * forever (#5698). The note stays unstored, and its baseline says so.
   */
  private async untilStoredOrClose(
    noteId: string,
    stored: Promise<void> | undefined
  ): Promise<void> {
    if (!stored) return
    const closing = this.closing.signal
    let timer: ReturnType<typeof setTimeout> | undefined
    let giveUp!: () => void
    const gaveUp = new Promise<never>((_, reject) => {
      giveUp = () => {
        timer = setTimeout(() => {
          log.warn('A store wait gave up: the CRDT store stalled while the vault closed', {
            noteId,
            waitMs: STORE_CALL_CLOSE_WAIT_MS
          })
          reject(new Error('The CRDT store stalled while the vault closed'))
        }, STORE_CALL_CLOSE_WAIT_MS)
      }
      if (closing.aborted) giveUp()
      else closing.addEventListener('abort', giveUp, { once: true })
    })
    try {
      await Promise.race([stored, gaveUp])
    } finally {
      clearTimeout(timer)
      closing.removeEventListener('abort', giveUp)
    }
  }

  private maybeCompact(noteId: string): void {
    const entry = this.docs.get(noteId)
    if (!entry) return
    if (entry.accumulatedBytes < ACCUMULATED_BYTES_RECHECK_THRESHOLD) return
    if (this.compactingDocs.has(noteId)) return

    const now = Date.now()
    if (now - entry.lastSizeCheckAt < SIZE_CHECK_INTERVAL_MS) return

    setImmediate(() => this.checkAndCompact(noteId))
  }

  private checkAndCompact(noteId: string): void {
    const entry = this.docs.get(noteId)
    if (!entry) return

    entry.lastSizeCheckAt = Date.now()
    const encoded = Y.encodeStateAsUpdate(entry.doc)
    entry.lastEncodedSize = encoded.byteLength

    if (entry.lastEncodedSize > ENCODED_SIZE_COMPACTION_THRESHOLD && entry.windowIds.size === 0) {
      entry.accumulatedBytes = 0
      this.compactDoc(noteId).catch((err: unknown) => {
        log.error('Failed to compact doc', { noteId, error: err })
      })
    } else if (entry.accumulatedBytes > ENCODED_SIZE_COMPACTION_THRESHOLD) {
      entry.accumulatedBytes = 0
      this.flushDoc(noteId).catch((err: unknown) => {
        log.error('Failed to flush doc', { noteId, error: err })
      })
    }
  }

  /**
   * Logs the notes whose writes a stalled store never confirmed. Their files
   * already say so: the write-back records a file as stored only once the
   * store holds its bytes (`recordDocFile`, sync/writeback-baseline.ts).
   */
  private reportStalledStore(stalledOn: string | null): void {
    const unstoredNoteIds = [...new Set([...this.persisting.keys(), ...this.storeOwed])]
    log.error('CRDT store stalled; the vault closed without waiting for it', {
      stalledFlushNoteId: stalledOn ?? undefined,
      unstoredNoteIds,
      waitMs: STORE_CALL_CLOSE_WAIT_MS
    })
    stalledStoreAtClose = stalledOn ?? unstoredNoteIds[0] ?? null
  }

  /**
   * Stores each open doc for a close, one call at a time. Resolves the note
   * whose call outlived `STORE_CALL_CLOSE_WAIT_MS`, or null.
   */
  private async storeOpenDocsForClose(): Promise<string | null> {
    for (const [noteId, entry] of this.docs) {
      const flushed = this.flushDoc(noteId)
        .catch((err: unknown) => {
          log.warn('Failed to flush doc during CRDT destroy', { noteId, error: err })
        })
        .then(() => this.settleStoreBeforeDestroy(noteId, entry))
      if (!(await completeWithin(flushed, STORE_CALL_CLOSE_WAIT_MS))) return noteId
    }
    return null
  }

  private async flushDoc(noteId: string): Promise<void> {
    if (!this.persistence) return
    await this.persistence.flushDocument(noteId)
  }

  private touchDoc(entry: ActiveDoc): void {
    entry.lastTouchedAt = this.now()
  }

  private measureDocSize(noteId: string, entry: ActiveDoc): CrdtDocSizeMetric {
    const encodedSizeBytes = Y.encodeStateAsUpdate(entry.doc).byteLength
    entry.lastEncodedSize = encodedSizeBytes
    return {
      noteId,
      encodedSizeBytes,
      accumulatedBytes: entry.accumulatedBytes,
      pendingSnapshotBytes: entry.pendingSnapshotBytes,
      windowCount: entry.windowIds.size,
      lastTouchedAt: entry.lastTouchedAt
    }
  }

  private async evictInactiveDocsIfNeeded(): Promise<void> {
    const inactiveDocs = Array.from(this.docs.entries()).filter(
      ([noteId, entry]) => entry.windowIds.size === 0 && !entry.closing && !this.holds.has(noteId)
    )
    const overflow = inactiveDocs.length - this.inactiveDocCapacity
    if (overflow <= 0) return

    inactiveDocs.sort(([, left], [, right]) => left.lastTouchedAt - right.lastTouchedAt)

    for (const [noteId] of inactiveDocs.slice(0, overflow)) {
      await this.closeIfInactive(noteId, { deferSnapshot: true })
    }
  }

  async compactDoc(noteId: string): Promise<void> {
    const entry = this.docs.get(noteId)
    if (!entry) return

    if (entry.closing) {
      log.debug('Skipping compaction: doc is closing', { noteId })
      return
    }

    if (entry.windowIds.size > 0) {
      log.debug('Skipping compaction: editors open', { noteId, windowCount: entry.windowIds.size })
      return
    }

    if (this.compactingDocs.has(noteId)) return

    // The base is read up front; the claim and the compaction still share one
    // synchronous step after it (the checks above are re-run after the await).
    const base = await this.readPushBase(noteId)
    if (entry.closing || entry.windowIds.size > 0 || this.compactingDocs.has(noteId)) return
    if (this.docs.get(noteId) !== entry) return
    const compaction: { result: ReturnType<typeof compactYDoc> } = { result: null }
    const { coverage } = this.encodeForPush(base, () => {
      compaction.result = compactYDoc(entry.doc, CRDT_FRAGMENT_NAME)
      return compaction.result?.compacted ?? new Uint8Array()
    })
    const result = compaction.result
    if (!result) return

    const beforeSize = entry.lastEncodedSize
    log.info('Compacting doc', {
      noteId,
      beforeSize,
      afterSize: result.compacted.byteLength,
      savedBytes: result.savedBytes
    })

    this.compactingDocs.add(noteId)
    this.compactionBuffers.set(noteId, [])

    try {
      const push = this.snapshotSender()
      if (push && entry.pendingSnapshotBytes > 0 && this.sendsBody(entry)) {
        // Credit only the bytes this payload actually covers. result.compacted
        // was encoded before the await, and applyIpcUpdate writes straight to
        // entry.doc with no compaction guard (only remote updates are
        // buffered), so a local edit landing during the push is genuinely
        // unpushed. Zeroing wiped it, and every path that re-pushes a note —
        // close() and pushAllSnapshots — is gated on this counter, so the note
        // read as pushed and stayed unpushed until a later edit re-armed it.
        // Clamped: close() may have zeroed the counter mid-push.
        const pushedBytes = entry.pendingSnapshotBytes
        await push(noteId, result.compacted, coverage)
        entry.pendingSnapshotBytes = Math.max(0, entry.pendingSnapshotBytes - pushedBytes)
      }

      if (this.persistence) {
        await this.persistence.storeUpdate(noteId, result.compacted)
        await this.persistence.flushDocument(noteId)
      }

      // close() only flips `entry.closing` and then deletes (or lets doOpen
      // replace) the map entry — it never consults compaction state, so the
      // entry captured above can be retired, and the note reopened onto a
      // fresh entry, while the pushes above are in flight. Comparing entry
      // identity is what catches that: swapping `entry.doc` on a detached
      // entry would drop the compaction into an object nothing reads, and
      // strand the remote updates buffered for it.
      const live = this.docs.get(noteId)
      if (live !== entry || live?.closing || entry.windowIds.size > 0) {
        log.info('Compaction abandoned: the doc was reopened, closed or replaced mid-compaction', {
          noteId,
          replaced: live !== entry,
          closing: live?.closing === true,
          windowCount: entry.windowIds.size
        })
        this.drainCompactionBuffer(noteId, live)
        return
      }

      const oldDoc = entry.doc
      const newDoc = new Y.Doc()
      // Seeded before the handler is attached on purpose: result.compacted was
      // already pushed and persisted above, so routing it through onDocUpdate
      // would store and broadcast the whole snapshot a second time.
      Y.applyUpdate(newDoc, result.compacted)

      newDoc.on('update', (update: Uint8Array, origin: unknown) => {
        this.onDocUpdate(noteId, update, origin)
      })

      entry.doc = newDoc
      entry.accumulatedBytes = 0
      entry.lastEncodedSize = result.compacted.byteLength
      entry.lastSizeCheckAt = Date.now()

      oldDoc.destroy()

      // Replay the buffer only after the swap, so the updates land on the doc
      // this.docs points at and go through the handler. onDocUpdate is the
      // single funnel for persistUpdate, queueNetworkBroadcast and
      // scheduleWriteback; replaying ahead of it left the compaction window's
      // remote updates in memory only — dropped from the CRDT store, from the
      // vault markdown file and from the broadcast — on every successful
      // compaction that buffered at least one update. Still inside the try, so
      // compactingDocs holds noteId and onDocUpdate's maybeCompact cannot
      // re-enter.
      this.drainCompactionBuffer(noteId, entry)

      log.info('Doc compacted', { noteId, beforeSize, afterSize: result.compacted.byteLength })
    } finally {
      this.compactingDocs.delete(noteId)
      // Still here only when the push or the store write threw.
      if (this.compactionBuffers.get(noteId)?.length) this.oweDroppedRemoteUpdates(noteId)
      this.compactionBuffers.delete(noteId)
    }
  }

  /**
   * Remote updates buffered for a compaction were dropped: their sequences are
   * already recorded as applied and the feed cursor may be past them, so the
   * note is owed its whole server body and flagged until that merges (#2299).
   * The watermark is dropped either way, or a probe would call the note merged
   * (#2297 review B-H2). With no runtime the debt is written straight to the
   * data DB of this store's vault, which the next engine start hydrates; with
   * that DB closed or unusable it is kept in this store until a runtime
   * attaches (#2421).
   */
  private oweDroppedRemoteUpdates(noteId: string): void {
    void this.forgetSnapshotWatermark(noteId)
    if (!this.oweRemoteMerge) {
      log.warn('Dropped remote updates buffered during compaction with no sync runtime', {
        noteId
      })
      void this.oweDetachedCompaction(noteId)
      return
    }
    log.warn('Dropped remote updates buffered during compaction; owing the note a pull', {
      noteId
    })
    this.oweRemoteMerge(noteId, 'compaction')
  }

  private oweDetachedCompaction(noteId: string): Promise<void> {
    try {
      const db = this.boundVaultDatabase()
      const debts = db && crdtBodyDebtStore(db)
      if (debts?.durable()) {
        debts.owe([noteId], 'compaction', { needsWalk: true })
        return Promise.resolve()
      }
    } catch (err) {
      log.error('Could not owe a compaction in the data DB; keeping it in the store', {
        noteId,
        error: err
      })
    }
    return this.withOwedCompactions(async (persistence) => {
      const owed = await persistence.getMeta(OWED_COMPACTIONS_DOC, OWED_COMPACTIONS_KEY)
      const noteIds = new Set(Array.isArray(owed) ? owed : [])
      noteIds.add(noteId)
      await persistence.setMeta(OWED_COMPACTIONS_DOC, OWED_COMPACTIONS_KEY, [...noteIds])
    }, 'Could not record a compaction owed with no sync runtime')
  }

  /** The bound data DB, while it is the open one and still this store's vault. */
  private boundVaultDatabase(): DrizzleDb | null {
    const bound = this.boundVault
    if (!bound || !isDatabaseInitialized() || getDatabase() !== bound.db) return null
    if (getOrCreateVaultUuid(bound.db) !== bound.vaultUuid) return null
    return bound.db
  }

  /**
   * Hand the updates buffered for a finished compaction to whatever doc is live
   * now — the compacted replacement on the happy path, or the doc that took its
   * place when the compaction was abandoned. applyRemoteUpdate diverts remote
   * updates into this buffer for the whole compaction window and reports
   * nothing back to the sync coordinator, which has already recorded those
   * sequence numbers as applied — so a buffer that is discarded, or replayed
   * into a doc with no 'update' handler, is a silently lost remote update, not
   * a retried one.
   *
   * Always call this with the entry `this.docs` currently holds: applying to a
   * detached entry would resurrect the update into a doc nothing reads.
   */
  private drainCompactionBuffer(noteId: string, target: ActiveDoc | undefined): void {
    const buffered = this.compactionBuffers.get(noteId)
    this.compactionBuffers.delete(noteId)
    if (!buffered?.length) return
    if (!target || target.doc.isDestroyed) {
      this.oweDroppedRemoteUpdates(noteId)
      return
    }

    for (const update of buffered) {
      Y.applyUpdate(target.doc, update, ORIGIN_NETWORK)
    }
    log.debug('Replayed remote updates buffered for an abandoned compaction', {
      noteId,
      count: buffered.length
    })
  }

  /**
   * Validate that a note exists and is eligible for CRDT (non-binary).
   * Routed through the provider so IPC handlers stay decoupled from the
   * database query layer (architecture boundary).
   */
  validateNoteForCrdt(noteId: string): { ok: true } | { ok: false; error: string } {
    const indexDb = getIndexDatabase()
    const cached = getNoteCacheById(indexDb, noteId)
    if (!cached) return { ok: false, error: `Note not found: ${noteId}` }
    if (isBinaryNoteRow(cached)) {
      return { ok: false, error: `Binary notes do not use CRDT: ${noteId}` }
    }
    return { ok: true }
  }

  /**
   * May the CRDT feed still carry this note's body to the server?
   *
   * The union of both refusals, for the note-body outbox — which has to decide
   * whether a full-state row is still owed a push at all. The
   * two halves stay separate because `validateNoteForCrdt` also gates the
   * renderer's editor handshake, and a local-only note opens and edits there
   * like any other; only its *sync* is off.
   */
  isNoteSyncable(noteId: string): boolean {
    return this.validateNoteForCrdt(noteId).ok && !this.isNoteLocalOnly(noteId)
  }

  applyIpcUpdate(noteId: string, update: Uint8Array, sourceWindowId: number): void {
    const entry = this.docs.get(noteId)
    if (!entry) return
    this.touchDoc(entry)

    const origin: IpcOrigin = { source: 'ipc', windowId: sourceWindowId }
    Y.applyUpdate(entry.doc, update, origin)
  }

  applyIpcSyncStep2(noteId: string, diff: Uint8Array): void {
    const entry = this.docs.get(noteId)
    if (!entry) return
    this.touchDoc(entry)
    Y.applyUpdate(entry.doc, diff, { source: 'ipc', windowId: -1 } satisfies IpcOrigin)
  }
}

const REFUSED = Symbol('refused')

/**
 * The note file opened for reading, or null when it is missing. A file linked
 * outside the vault gives the doc nothing: refuse, never follow (#2804). So
 * does a file shared with a case twin (#5297).
 */
async function openNoteFile(
  noteId: string,
  relativePath: string
): Promise<FileHandle | null | typeof REFUSED> {
  const vaultRoot = getVaultRoot()
  if (refusesCaseTwinFile(vaultRoot, relativePath, noteId)) return REFUSED
  try {
    return await openVaultFile(vaultRoot, relativePath)
  } catch (err) {
    if (!(err instanceof OutsideVaultError)) throw err
    log.warn('Refusing a note file that links outside the vault', { noteId })
    return REFUSED
  }
}

async function readAndClose(file: FileHandle): Promise<string> {
  try {
    return await file.readFile('utf-8')
  } finally {
    await file.close()
  }
}

function answerStored(entry: ActiveDoc): void {
  const waiters = entry.storedWaiters
  entry.storedWaiters = []
  for (const resolve of waiters) resolve()
}

function isIpcOrigin(origin: unknown): origin is IpcOrigin {
  return (
    typeof origin === 'object' &&
    origin !== null &&
    'source' in origin &&
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- loosely typed value (unknown, column or error) named as its contract type; a runtime guard would change behavior
    (origin as IpcOrigin).source === 'ipc'
  )
}

/**
 * The note a vault close's stalled store call was on. Its LevelDB lock stays
 * held until that call returns, so a reopen of the vault meanwhile runs in
 * memory, and says why.
 */
let stalledStoreAtClose: string | null = null

let sessionOutcomeRecorded = false

/**
 * Count this LAUNCH once, not each store this launch opens.
 *
 * A vault switch brings up a second provider, and a user who switches five
 * times would otherwise look like five degraded launches — which is the number
 * the user-facing notice is thresholded on. The first verdict of the process is
 * the honest one; the rest of the session is the same binary and the same
 * machine.
 *
 * There is deliberately no bounded retry behind this. The failure it counts is
 * a native abort in the binding, which issue #1583 shows is deterministic per
 * machine (19/19 win32 installs, every launch, six releases) rather than
 * transient, and every retry costs a multi-second child process on the launch
 * path. The one transient-shaped cause — a utility process that cannot boot —
 * already gets its retry inside a single `openCrdtPersistence` call, on the
 * Chromium-free transport.
 *
 * `lateStore` records a store that opened after this launch was counted in
 * memory (`adoptLateStore`): the launch has a store after all.
 */
function recordSessionPersistenceOutcome(healthy: boolean, lateStore = false): void {
  if (sessionOutcomeRecorded && !lateStore) return
  sessionOutcomeRecorded = true
  try {
    const sessions = recordCrdtPersistenceOutcome(healthy)
    if (sessions > 0) {
      log.warn('CRDT persistence has been unavailable for consecutive launches', { sessions })
    }
  } catch (err) {
    // Bookkeeping for a notice must never be what stops the store from opening.
    log.warn('Could not record the CRDT persistence outcome', { error: err })
  }
}

/** Test seam for the once-per-launch latch above. */
export function _resetCrdtSessionOutcomeForTests(): void {
  sessionOutcomeRecorded = false
}

let instance: CrdtProvider | null = null

export function getCrdtProvider(): CrdtProvider {
  if (!instance) {
    instance = new CrdtProvider()
  }
  return instance
}

export function resetCrdtProvider(): void {
  const previous = instance
  instance = null
  if (!previous) return

  // Renderer providers hold a note open against the instance just dropped, and
  // nothing else tells them it is gone: the next remote update is applied to a
  // doc in the fresh instance and broadcast to a window set that no longer
  // contains the editor, so the note silently goes stale until it is closed and
  // reopened. Tell every window its binding is dead.
  //
  // Dead, not retryable-now. This runs mid-teardown — sign-out calls it with the
  // old provider destroyed and no replacement initialized — so a window that
  // answered by re-opening got 'CRDT provider not initialized' every single
  // time. The re-open is driven by PROVIDER_READY instead, emitted when a
  // provider can actually serve it.
  broadcastToAllWindows(CRDT_EVENTS.PROVIDER_RESET)
  log.info('CRDT provider reset, marked window editors stale', {
    strandedEditorDocs: previous.strandedEditorDocCount
  })
}
