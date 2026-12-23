import { describe, expect, it, vi } from 'vitest'
import { SYNC_ITEM_TYPES } from '@memry/contracts/sync-api'
import {
  BASE_RATE_LIMIT_BACKOFF_MS,
  CORRUPT_ITEM_COOLDOWN_MS,
  MAX_PUSH_ITERATIONS,
  MAX_RATE_LIMIT_BACKOFF_MS,
  PULL_PAGE_LIMIT,
  PULL_REQUEST_MAX_IDS,
  PUSH_BATCH_SIZE,
  QUARANTINE_ENTRY_TTL_MS,
  QUARANTINE_MAX_ATTEMPTS,
  SYNC_STATE_KEYS,
  YIELD_EVERY_N_ITEMS,
  itemRefKey,
  yieldToEventLoop
} from './sync-context'

// sync-context.ts is mostly type declarations, which carry no runtime
// behaviour worth asserting. What IS runtime, and what the coordinators all
// depend on, is: the (type, id) key function, the persisted state key strings
// (a data contract with every already-installed copy of the app), the
// relationships between the tuning constants, and the event-loop yield.

describe('itemRefKey', () => {
  describe('#given the same id used by different item types #when keyed', () => {
    it('#then the keys differ', () => {
      // 2026-07-18 incident: ids are NOT unique across types (project 'inbox'
      // vs tag 'inbox', folder_config ids are folder paths). An id-only key
      // made two unrelated items share one piece of sync bookkeeping.
      expect(itemRefKey('project', 'inbox')).not.toBe(itemRefKey('tag_definition', 'inbox'))
      expect(itemRefKey('note', 'inbox')).not.toBe(itemRefKey('journal', 'inbox'))
    })
  })

  describe('#given every known sync item type #when keyed with one shared id', () => {
    it('#then every key is unique', () => {
      const keys = SYNC_ITEM_TYPES.map((type) => itemRefKey(type, 'shared-id'))

      expect(new Set(keys).size).toBe(SYNC_ITEM_TYPES.length)
    })

    it('#then no item type contains the separator, so the key stays unambiguous', () => {
      // ids can legitimately contain ':' (folder_config ids are folder paths).
      // The key only stays injective while no TYPE contains ':'.
      for (const type of SYNC_ITEM_TYPES) {
        expect(type).not.toContain(':')
      }
    })
  })

  describe('#given ids that contain the separator #when keyed', () => {
    it('#then distinct ids still produce distinct keys', () => {
      expect(itemRefKey('folder_config', 'Work/Q3: plans')).toBe('folder_config:Work/Q3: plans')
      expect(itemRefKey('folder_config', 'a:b')).not.toBe(itemRefKey('folder_config', 'a:c'))
    })
  })

  describe('#given the same (type, id) #when keyed twice', () => {
    it('#then the key is stable', () => {
      expect(itemRefKey('task', 't-1')).toBe(itemRefKey('task', 't-1'))
    })
  })
})

describe('SYNC_STATE_KEYS', () => {
  describe('#given an existing install #when the app upgrades', () => {
    it('#then the persisted key strings are unchanged', () => {
      // These are literal primary keys in the sync_state table of every
      // shipped install. Renaming one orphans its row: a lost cursor forces a
      // full re-pull, a lost quarantine list re-processes poisoned items.
      expect(SYNC_STATE_KEYS).toEqual({
        LAST_CURSOR: 'lastCursor',
        LAST_SYNC_AT: 'lastSyncAt',
        SYNC_PAUSED: 'syncPaused',
        INITIAL_SEED_DONE: 'initialSeedDone',
        QUARANTINED_ITEMS: 'quarantinedItems',
        LAST_MANIFEST_CHECK_AT: 'lastManifestCheckAt',
        // `lastCrdtSweepAt` is retired (#2421), its row left for older builds.
        // Additive too: absent reads as '0' — "the last session ended with
        // every note merged" — which is both what an older build's install
        // means and the answer that changes nothing.
        CRDT_UNMERGED_DEBT: 'crdtUnmergedDebt',
        // #2297: absent on older installs; a `crdtUnmergedDebt = '1'` without it
        // is converted into per-note debts once.
        CRDT_BODY_DEBT_MIRROR_AT: 'crdtBodyDebtMirrorAt',
        // Additive again (#1840): absent reads as 0 — "no pack coverage" —
        // which is what every install written before packs existed means, and
        // the answer that leaves the item-granular bootstrap untouched.
        PACKS_APPLIED_THROUGH_CURSOR: 'packsAppliedThroughCursor',
        // Additive: absent means no pack-seeded doc owes a settle.
        PACK_SEED_SETTLE_PENDING: 'packSeedSettlePending',
        // Additive (#5390): absent means no record-pack phase row is on record.
        RECORD_PACKS_APPLIED: 'recordPacksApplied',
        // Additive (#5390): absent means rule 2 kept no row.
        RECORD_PACKS_UNRESOLVED: 'recordPacksUnresolved',
        CURSOR_SKIP_REPAIR: 'cursorSkipRepair',
        SCHEMA_INVALID_ITEMS: 'schemaInvalidItems',
        // #2297: absent, `pending` or `done`; an install without it has not
        // been served bodies by the feed yet.
        NOTE_BODY_LEGACY_SWEEP: 'noteBodyLegacySweep',
        // #2421: absent reads as this build's first run and is recorded.
        NOTE_BODY_FEED_CURSOR: 'noteBodyFeedCursor',
        // #2299: absent reads as a mismatch with the CRDT store's epoch, so an
        // install from before it runs the vault sweep once.
        CRDT_STORE_EPOCH: 'crdtStoreEpoch',
        // Additive (#5415): absent means no server blob was found to be text.
        BINARY_NOTE_TEXT_BLOBS: 'binaryNoteTextBlobs',
        // Additive (#5522, #5560): absent means no held change and no hold.
        CASE_TWIN_HELD_CHANGES: 'caseTwinHeldChanges',
        CASE_TWIN_FOREIGN_BYTES: 'caseTwinForeignBytes',
        // Additive (#5585): absent means no landing recorded on a shared file.
        CASE_TWIN_LANDED_HASHES: 'caseTwinLandedHashes',
        // Additive (#5606): absent means no upload refusal is remembered, so
        // each refused file is offered and refused once more.
        ATTACHMENT_UPLOAD_REFUSALS: 'attachmentUploadRefusals',
        // Additive (REVIEW-5602): absent means no conflict copy kept from a shared file.
        CASE_TWIN_KEPT_COPIES: 'caseTwinKeptCopies',
        // Additive: absent means no account-key change is waiting on a republish.
        BODY_REPUBLISH_PENDING: 'bodyRepublishPending',
        // Additive: absent means no account-key change is waiting on an attachment recheck.
        ATTACHMENT_RECHECK_PENDING: 'attachmentRecheckPending'
      })
    })

    it('#then no two logical keys collide on the same row', () => {
      const values = Object.values(SYNC_STATE_KEYS)

      expect(new Set(values).size).toBe(values.length)
    })
  })
})

describe('sync tuning constants', () => {
  describe('#given the rate limit backoff #when it escalates', () => {
    it('#then the base is below the ceiling', () => {
      // base >= max would clamp the very first retry to the ceiling and turn
      // exponential backoff into a flat 5-minute stall.
      expect(BASE_RATE_LIMIT_BACKOFF_MS).toBeGreaterThan(0)
      expect(BASE_RATE_LIMIT_BACKOFF_MS).toBeLessThan(MAX_RATE_LIMIT_BACKOFF_MS)
    })
  })

  describe('#given a quarantined item #when its cooldown and TTL interact', () => {
    it('#then the entry outlives the retry cooldown', () => {
      // A TTL shorter than the cooldown expires the bookkeeping before the
      // item is eligible again, so it is retried (and re-quarantined) forever.
      expect(QUARANTINE_ENTRY_TTL_MS).toBeGreaterThan(CORRUPT_ITEM_COOLDOWN_MS)
      expect(QUARANTINE_MAX_ATTEMPTS).toBeGreaterThan(0)
    })
  })

  describe('#given a large push backlog #when it is drained in batches', () => {
    it('#then batch size and iteration cap can clear a realistic vault', () => {
      expect(PUSH_BATCH_SIZE).toBeGreaterThan(0)
      expect(MAX_PUSH_ITERATIONS).toBeGreaterThan(1)
      expect(PUSH_BATCH_SIZE * MAX_PUSH_ITERATIONS).toBeGreaterThanOrEqual(1000)
    })
  })

  describe('#given a pull page #when it is applied', () => {
    it('#then the apply loop yields at least once per page', () => {
      // YIELD_EVERY_N_ITEMS >= PULL_PAGE_LIMIT would let a full page block the
      // main process without ever yielding, freezing the UI mid-sync.
      expect(YIELD_EVERY_N_ITEMS).toBeGreaterThan(0)
      expect(YIELD_EVERY_N_ITEMS).toBeLessThan(PULL_PAGE_LIMIT)
    })
  })

  describe('#given the changes page and pull slice sizes #when they meet the server caps', () => {
    it('#then the page uses the full server changes limit and slices fit PullRequestSchema', () => {
      // The server's MAX_CHANGES_LIMIT is 500 — anything above is silently
      // clamped (wasted intent), anything below spends extra requests on the
      // 60/min sync_changes bucket for nothing.
      expect(PULL_PAGE_LIMIT).toBe(500)
      // PullRequestSchema caps itemIds at 100 per POST /sync/pull; a bigger
      // slice is a 400 that drops the whole page.
      expect(PULL_REQUEST_MAX_IDS).toBe(100)
      expect(PULL_REQUEST_MAX_IDS).toBeLessThanOrEqual(PULL_PAGE_LIMIT)
    })
  })
})

describe('yieldToEventLoop', () => {
  describe('#given work queued on the event loop #when awaited', () => {
    it('#then it resolves and lets pending callbacks run first', async () => {
      const ran: string[] = []
      setImmediate(() => ran.push('queued-callback'))

      await yieldToEventLoop()

      expect(ran).toEqual(['queued-callback'])
    })

    it('#then it resolves without a value and can be awaited repeatedly', async () => {
      const spy = vi.fn()

      await yieldToEventLoop()
      spy()
      await expect(yieldToEventLoop()).resolves.toBeUndefined()

      expect(spy).toHaveBeenCalledTimes(1)
    })
  })
})
