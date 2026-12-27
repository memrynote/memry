import { PACK_LIST_MAX_PACKS_PER_VAULT } from '@memry/contracts/sync-api'

import { createLogger } from '../lib/logger'
import { PACKED_KINDS, compactOneRange, type PackBuildOutcome } from './pack-compaction'
import { clearDirtyScope, deferDirtyScope, readDirtySeq } from './pack-dirty'
import type { PackKindName } from './pack-format'
import type { VaultScope } from './pack-index-write'
import type { PackBackfillStep, PackCompactionMessageBody } from './pack-queue'
import { withReplacedObjectPasses } from './pack-message-passes'
import { deleteReplacedPackObjects } from './pack-replaced-objects'
import { ROLLUP_SUBREQUESTS, rollupKind } from './pack-rollup'
import { MAX_PACKED_ITEM_BYTES } from './pack-selection'
import { healSnapshotRemainder } from './pack-snapshot-heal'
import { snapshotRemainderQuery } from './pack-snapshot-selection'
import {
  PACK_COUNT_BOUND_SQL,
  PACK_MIN_FILL_ROWS,
  PACK_SETTLE_SECONDS,
  PACK_TARGET_BYTES
} from './pack-sizing'

const logger = createLogger('PackBackfill')

/**
 * Backfill of historical items into packs (#1839), fanned out over the pack
 * queue (#5278) and driven by dirty-vault tracking (migration 0033).
 *
 * The 6-hourly cron builds nothing itself. It inspects only vaults marked in
 * `pack_backfill_dirty` whose `ready_at <= now` (plus rollup scopes from
 * `pack_index`), enqueues one backfill message per vault and kind with work
 * left, and clears or defers dirty rows that are already drained, unsettled,
 * or at the listing cap. Each message runs in its own consumer invocation with
 * its own subrequest budget, rolls up and builds until the kind is drained or
 * the budget is spent, and re-enqueues itself while work may remain.
 *
 * Bounds:
 * - Fan-out: at most BACKFILL_MESSAGES_PER_SOURCE messages per source (the
 *   rollup scopes and each kind's backlog), BACKFILL_MESSAGES_PER_TICK in all,
 *   one sendBatch (Queues takes at most 100 per call).
 * - Inspection: at most MAX_DIRTY_INSPECT_PER_KIND dirty rows inspected per
 *   kind per tick, in batched pages of DIRTY_INSPECT_PAGE.
 * - Chain: a message re-enqueues itself unless a build ended the chain
 *   (ENDS_CHAIN: below the fill, the listing cap, a held range), and at most
 *   BACKFILL_MAX_HOPS messages follow one cron message.
 * - Per message: SUBREQUEST_BUDGET_PER_MESSAGE, 3 builds or 12 rollups.
 */

// Each source (the rollup scopes, and each kind's build backlog) gets its own
// share, so one source's backlog cannot starve another's, and a tick sends
// at most 4 x 25 = 100 messages in one sendBatch.
export const BACKFILL_MESSAGES_PER_SOURCE = 25
export const BACKFILL_MESSAGES_PER_TICK = BACKFILL_MESSAGES_PER_SOURCE * (PACKED_KINDS.length + 1)
export const BACKFILL_MAX_HOPS = 64
// Delay before a chain's next message, so nudges and other vaults' messages
// interleave with a long chain instead of queueing behind it.
export const BACKFILL_HOP_DELAY_SECONDS = 10

const SUBREQUESTS_PER_PACK = 300
const SUBREQUEST_BUDGET_PER_MESSAGE = 900
const DIRTY_INSPECT_PAGE = 50
const MAX_DIRTY_INSPECT_PER_KIND = 200

interface DirtyScopeRow {
  user_id: string
  vault_id: string
  dirty_at: number
  dirty_seq: number
}

interface FirstPendingRow {
  pack_count: number
  wm_sort: number | null
  wm_tiebreak: string | null
  first_time: number | null
}

interface FillCheckRow {
  cnt: number
  min_time: number | null
  total_bytes: number
}

/**
 * One-time post-migration bootstrap: seeds `pack_backfill_dirty` with every
 * existing vault that already holds rows or a watermark, covering both
 * pre-migration vaults and any writes that landed during the migrate-then-deploy
 * window. Guarded by the single-row `pack_backfill_state` sentinel so every
 * subsequent cron tick pays a 1-row primary-key lookup and never globally scans
 * `sync_items`, `crdt_updates`, or `crdt_snapshots`.
 */
const ensureDirtyScopesBootstrapped = async (db: D1Database, now: number): Promise<void> => {
  const state = await db
    .prepare('SELECT bootstrapped_at FROM pack_backfill_state WHERE id = 1')
    .first<{ bootstrapped_at: number }>()
  if (state) return

  await db.batch([
    db.prepare(
      `INSERT OR IGNORE INTO pack_backfill_dirty (user_id, vault_id, item_kind, ready_at, dirty_at, dirty_seq)
       SELECT user_id, vault_id, 'record', 0, MIN(updated_at), 1
       FROM sync_items WHERE server_cursor IS NOT NULL
       GROUP BY user_id, vault_id`
    ),
    db.prepare(
      `INSERT OR IGNORE INTO pack_backfill_dirty (user_id, vault_id, item_kind, ready_at, dirty_at, dirty_seq)
       SELECT user_id, vault_id, 'crdt_update', 0, MIN(created_at), 1
       FROM crdt_updates WHERE server_cursor IS NOT NULL
       GROUP BY user_id, vault_id`
    ),
    db.prepare(
      `INSERT OR IGNORE INTO pack_backfill_dirty (user_id, vault_id, item_kind, ready_at, dirty_at, dirty_seq)
       SELECT user_id, vault_id, 'crdt_snapshot', 0, MIN(created_at), 1
       FROM crdt_snapshots WHERE created_at IS NOT NULL
       GROUP BY user_id, vault_id`
    ),
    db.prepare(
      `INSERT OR IGNORE INTO pack_backfill_dirty (user_id, vault_id, item_kind, ready_at, dirty_at, dirty_seq)
       SELECT user_id, vault_id, item_kind, 0, updated_at, 1
       FROM pack_watermarks`
    ),
    db
      .prepare('INSERT OR IGNORE INTO pack_backfill_state (id, bootstrapped_at) VALUES (1, ?)')
      .bind(now)
  ])
}

/**
 * Single-vault probe: pack count, watermark (for snapshots), and the first
 * unpacked row above the watermark (LIMIT 1). Reads at most 1 source row per
 * dirty vault; if that row is already older than PACK_SETTLE_SECONDS, the
 * vault is immediately ready without scanning its fill window.
 */
const firstPendingStatement = (
  db: D1Database,
  scope: VaultScope,
  kind: PackKindName
): D1PreparedStatement => {
  if (kind === 'crdt_snapshot') {
    return db
      .prepare(
        `SELECT
           (SELECT COUNT(*) FROM pack_index p WHERE p.user_id = ? AND p.vault_id = ?) AS pack_count,
           w.last_sort_value AS wm_sort,
           w.last_sort_tiebreak AS wm_tiebreak,
           (SELECT s.created_at FROM crdt_snapshots s
            WHERE s.user_id = ? AND s.vault_id = ?
              AND (s.created_at, s.note_id) > (COALESCE(w.last_sort_value, 0), COALESCE(w.last_sort_tiebreak, ''))
            ORDER BY s.created_at ASC, s.note_id ASC
            LIMIT 1) AS first_time
         FROM (SELECT 1) AS _
         LEFT JOIN pack_watermarks w
           ON w.user_id = ? AND w.vault_id = ? AND w.item_kind = 'crdt_snapshot'`
      )
      .bind(scope.userId, scope.vaultId, scope.userId, scope.vaultId, scope.userId, scope.vaultId)
  }
  const source = kind === 'record' ? 'sync_items' : 'crdt_updates'
  const timeCol = kind === 'record' ? 'updated_at' : 'created_at'
  const cursorNotNull = kind === 'crdt_update' ? 'AND si.server_cursor IS NOT NULL' : ''
  return db
    .prepare(
      `SELECT
         (SELECT COUNT(*) FROM pack_index p WHERE p.user_id = ? AND p.vault_id = ?) AS pack_count,
         NULL AS wm_sort,
         NULL AS wm_tiebreak,
         (SELECT si.${timeCol} FROM ${source} si
          WHERE si.user_id = ? AND si.vault_id = ?
            ${cursorNotNull}
            AND si.server_cursor > COALESCE(w.last_sort_value, 0)
          ORDER BY si.server_cursor ASC
          LIMIT 1) AS first_time
       FROM (SELECT 1) AS _
       LEFT JOIN pack_watermarks w
         ON w.user_id = ? AND w.vault_id = ? AND w.item_kind = ?`
    )
    .bind(
      scope.userId,
      scope.vaultId,
      scope.userId,
      scope.vaultId,
      scope.userId,
      scope.vaultId,
      kind
    )
}

/**
 * Bounded fill-readiness probe for a dirty vault whose first unpacked row is
 * younger than PACK_SETTLE_SECONDS: checks at most PACK_MIN_FILL_ROWS rows
 * above the watermark for row count, byte target, and oldest timestamp.
 */
const fillCheckStatement = (
  db: D1Database,
  scope: VaultScope,
  kind: PackKindName
): D1PreparedStatement => {
  if (kind === 'crdt_snapshot') {
    return db
      .prepare(
        `SELECT COUNT(*) AS cnt, MIN(row_time) AS min_time, COALESCE(SUM(row_bytes), 0) AS total_bytes
         FROM (
           SELECT s.created_at AS row_time, s.size_bytes AS row_bytes
           FROM crdt_snapshots s
           WHERE s.user_id = ? AND s.vault_id = ?
             AND (s.created_at, s.note_id) > (
               COALESCE((SELECT last_sort_value FROM pack_watermarks WHERE user_id = ? AND vault_id = ? AND item_kind = 'crdt_snapshot'), 0),
               COALESCE((SELECT last_sort_tiebreak FROM pack_watermarks WHERE user_id = ? AND vault_id = ? AND item_kind = 'crdt_snapshot'), '')
             )
           ORDER BY s.created_at ASC, s.note_id ASC
           LIMIT ?
         )`
      )
      .bind(
        scope.userId,
        scope.vaultId,
        scope.userId,
        scope.vaultId,
        scope.userId,
        scope.vaultId,
        PACK_MIN_FILL_ROWS
      )
  }
  const source = kind === 'record' ? 'sync_items' : 'crdt_updates'
  const timeCol = kind === 'record' ? 'updated_at' : 'created_at'
  const bytesExpr = kind === 'record' ? 'size_bytes' : 'LENGTH(update_data)'
  const cursorNotNull = kind === 'crdt_update' ? 'AND server_cursor IS NOT NULL' : ''
  return db
    .prepare(
      `SELECT COUNT(*) AS cnt, MIN(row_time) AS min_time, COALESCE(SUM(row_bytes), 0) AS total_bytes
       FROM (
         SELECT ${timeCol} AS row_time, ${bytesExpr} AS row_bytes
         FROM ${source}
         WHERE user_id = ? AND vault_id = ?
           ${cursorNotNull}
           AND server_cursor > COALESCE(
             (SELECT last_sort_value FROM pack_watermarks WHERE user_id = ? AND vault_id = ? AND item_kind = ?),
             0
           )
         ORDER BY server_cursor ASC
         LIMIT ?
       )`
    )
    .bind(scope.userId, scope.vaultId, scope.userId, scope.vaultId, kind, PACK_MIN_FILL_ROWS)
}

/**
 * Dirty vaults for `kind` whose backlog or snapshot remainder is ready to pack,
 * oldest `dirty_at` first. Only touches rows in `pack_backfill_dirty` with
 * `ready_at <= now` via `idx_pack_backfill_dirty_kind_ready`, clearing drained
 * rows and deferring unsettled or capped rows with CAS on `dirty_seq`.
 */
const findDirtyBacklogVaults = async (
  db: D1Database,
  kind: PackKindName,
  limit: number,
  now: number
): Promise<Array<{ user_id: string; vault_id: string }>> => {
  const cutoff = now - PACK_SETTLE_SECONDS
  const ready: Array<{ user_id: string; vault_id: string }> = []
  let inspected = 0
  let cursor: { dirtyAt: number; userId: string; vaultId: string } | null = null

  while (ready.length < limit && inspected < MAX_DIRTY_INSPECT_PER_KIND) {
    const pageLimit = Math.min(DIRTY_INSPECT_PAGE, MAX_DIRTY_INSPECT_PER_KIND - inspected)
    const dirtyResult: D1Result<DirtyScopeRow> = await (
      cursor
        ? db
            .prepare(
              `SELECT user_id, vault_id, dirty_at, dirty_seq
             FROM pack_backfill_dirty
             WHERE item_kind = ? AND ready_at <= ?
               AND (dirty_at, user_id, vault_id) > (?, ?, ?)
             ORDER BY dirty_at ASC, user_id ASC, vault_id ASC
             LIMIT ?`
            )
            .bind(kind, now, cursor.dirtyAt, cursor.userId, cursor.vaultId, pageLimit)
        : db
            .prepare(
              `SELECT user_id, vault_id, dirty_at, dirty_seq
             FROM pack_backfill_dirty
             WHERE item_kind = ? AND ready_at <= ?
             ORDER BY dirty_at ASC, user_id ASC, vault_id ASC
             LIMIT ?`
            )
            .bind(kind, now, pageLimit)
    ).all<DirtyScopeRow>()

    const dirtyRows: DirtyScopeRow[] = dirtyResult.results ?? []
    if (dirtyRows.length === 0) break
    inspected += dirtyRows.length
    const lastDirty = dirtyRows[dirtyRows.length - 1]
    cursor = {
      dirtyAt: lastDirty.dirty_at,
      userId: lastDirty.user_id,
      vaultId: lastDirty.vault_id
    }

    const firstProbes = await db.batch<FirstPendingRow>(
      dirtyRows.map((row) =>
        firstPendingStatement(db, { userId: row.user_id, vaultId: row.vault_id }, kind)
      )
    )

    const mutations: D1PreparedStatement[] = []
    const secondaryStatements: D1PreparedStatement[] = []
    const secondaryTargets: Array<{
      row: DirtyScopeRow
      fillIdx: number | null
      remainderIdx: number | null
    }> = []

    for (let i = 0; i < dirtyRows.length; i++) {
      const row = dirtyRows[i]
      const scope: VaultScope = { userId: row.user_id, vaultId: row.vault_id }
      const probe = firstProbes[i]?.results?.[0]
      if (!probe) continue

      if (probe.pack_count >= PACK_LIST_MAX_PACKS_PER_VAULT) {
        mutations.push(deferDirtyScope(db, scope, kind, now + PACK_SETTLE_SECONDS, row.dirty_seq))
        continue
      }

      if (probe.first_time !== null && probe.first_time <= cutoff) {
        if (ready.length < limit) ready.push({ user_id: row.user_id, vault_id: row.vault_id })
        continue
      }

      const needsFill = probe.first_time !== null
      const needsRemainder = kind === 'crdt_snapshot' && probe.wm_sort !== null
      if (!needsFill && !needsRemainder) {
        mutations.push(clearDirtyScope(db, scope, kind, row.dirty_seq))
        continue
      }

      let fillIdx: number | null = null
      let remainderIdx: number | null = null
      if (needsFill) {
        fillIdx = secondaryStatements.length
        secondaryStatements.push(fillCheckStatement(db, scope, kind))
      }
      if (kind === 'crdt_snapshot' && probe.wm_sort !== null) {
        remainderIdx = secondaryStatements.length
        const rem = snapshotRemainderQuery(
          scope,
          { last_sort_value: probe.wm_sort, last_sort_tiebreak: probe.wm_tiebreak ?? '' },
          MAX_PACKED_ITEM_BYTES,
          1
        )
        secondaryStatements.push(db.prepare(rem.sql).bind(...rem.bind))
      }
      secondaryTargets.push({ row, fillIdx, remainderIdx })
    }

    if (secondaryStatements.length > 0) {
      const secondaryResults = await db.batch(secondaryStatements)
      for (const target of secondaryTargets) {
        const scope: VaultScope = { userId: target.row.user_id, vaultId: target.row.vault_id }
        const fill =
          target.fillIdx === null
            ? null
            : // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- D1 rows are untyped; shape is fixed by fillCheckStatement
              ((secondaryResults[target.fillIdx]?.results?.[0] as FillCheckRow | undefined) ?? null)
        const hasRemainder =
          target.remainderIdx !== null &&
          (secondaryResults[target.remainderIdx]?.results?.length ?? 0) > 0

        const fillReady =
          fill !== null &&
          (fill.cnt >= PACK_MIN_FILL_ROWS ||
            fill.total_bytes >= PACK_TARGET_BYTES ||
            (fill.min_time !== null && fill.min_time <= cutoff))

        if (fillReady || hasRemainder) {
          if (ready.length < limit) {
            ready.push({ user_id: target.row.user_id, vault_id: target.row.vault_id })
          }
        } else if (fill !== null && fill.cnt > 0 && fill.min_time !== null) {
          mutations.push(
            deferDirtyScope(
              db,
              scope,
              kind,
              fill.min_time + PACK_SETTLE_SECONDS,
              target.row.dirty_seq
            )
          )
        } else {
          mutations.push(clearDirtyScope(db, scope, kind, target.row.dirty_seq))
        }
      }
    }

    if (mutations.length > 0) {
      await db.batch(mutations)
    }

    if (dirtyRows.length < pageLimit) break
  }

  return ready
}

/** Kinds that list more packs than their bound (pack-sizing.ts), most packs first. */
const findRollupScopes = async (
  db: D1Database,
  limit: number
): Promise<Array<{ user_id: string; vault_id: string; item_kind: PackKindName }>> => {
  const result = await db
    .prepare(
      `SELECT user_id, vault_id, item_kind, COUNT(*) AS packs FROM pack_index
       GROUP BY user_id, vault_id, item_kind
       HAVING COUNT(*) > ${PACK_COUNT_BOUND_SQL}
       ORDER BY packs DESC
       LIMIT ?`
    )
    .bind(limit)
    .all<{ user_id: string; vault_id: string; item_kind: PackKindName }>()
  return result.results ?? []
}

/**
 * The cron tick: delete replaced pack objects past their grace, then enqueue
 * one backfill message per vault and kind with work, rollups first. Builds
 * nothing in-line, so it spends a few subrequests of the sweep's invocation.
 */
export const runPackBackfill = async (
  db: D1Database,
  storage: R2Bucket,
  queue: Queue<PackCompactionMessageBody> | undefined
): Promise<{ enqueued: number }> => {
  try {
    await deleteReplacedPackObjects(db, storage)
  } catch (error) {
    logger.error('replaced pack object deletion failed', {
      error: error instanceof Error ? error.message : String(error)
    })
  }
  const now = Math.floor(Date.now() / 1000)
  await ensureDirtyScopesBootstrapped(db, now)

  const bodies = new Map<string, PackCompactionMessageBody>()
  const add = (userId: string, vaultId: string, kind: PackKindName): void => {
    bodies.set(JSON.stringify([userId, vaultId, kind]), {
      userId,
      vaultId,
      backfill: { kind, hop: 0 }
    })
  }
  for (const row of await findRollupScopes(db, BACKFILL_MESSAGES_PER_SOURCE)) {
    add(row.user_id, row.vault_id, row.item_kind)
  }
  for (const kind of PACKED_KINDS) {
    const vaults = await findDirtyBacklogVaults(db, kind, BACKFILL_MESSAGES_PER_SOURCE, now)
    for (const row of vaults) add(row.user_id, row.vault_id, kind)
  }
  if (!queue) {
    logger.warn('no pack queue bound; pack backfill not enqueued', { scopes: bodies.size })
    return { enqueued: 0 }
  }
  if (bodies.size > 0) await queue.sendBatch([...bodies.values()].map((body) => ({ body })))
  return { enqueued: bodies.size }
}

export interface BackfillMessageResult {
  rollups: number
  packsBuilt: number
  /** True when a build ended the chain (ENDS_CHAIN): nothing more to list now. */
  drained: boolean
  /** True when it enqueued the chain's next message. */
  continued: boolean
}

/** A rollup failure leaves the listing as it was; the build still runs. */
const rolledUp = async (
  db: D1Database,
  storage: R2Bucket,
  scope: VaultScope,
  kind: PackKindName
): Promise<boolean> => {
  try {
    return (await rollupKind(db, storage, scope, kind)) !== null
  } catch (error) {
    logger.error('backfill rollup failed', {
      vaultId: scope.vaultId,
      kind,
      error: error instanceof Error ? error.message : String(error)
    })
    return false
  }
}

// Outcomes a further build of the kind cannot change within the chain: below
// the fill (an empty scan included), the listing cap after the message's own
// rollups, a range collision that holds the watermark, and a range abandoned
// for a record row the shed empties, which the next build meets again until
// the daily shed runs (VERIFY-5279 V5). Any other noop moved the watermark or
// lost a race, so the next build may still list.
const ENDS_CHAIN: ReadonlySet<PackBuildOutcome> = new Set(['not_ready', 'cap', 'held', 'abandoned'])

const settleDrainedDirtyScope = async (
  db: D1Database,
  scope: VaultScope,
  kind: PackKindName,
  dirtySeq: number,
  lastOutcome: PackBuildOutcome | null,
  lastHealOutcome: PackBuildOutcome | null,
  now: number
): Promise<void> => {
  // Snapshots whose heal ran out of budget before checking remainder, or hit a
  // hole-only remainder ('skipped'), stay ready for the next cron tick.
  if (kind === 'crdt_snapshot' && (lastHealOutcome === 'skipped' || lastHealOutcome === null)) {
    return
  }
  if (
    lastOutcome === 'cap' ||
    lastOutcome === 'held' ||
    lastOutcome === 'abandoned' ||
    lastHealOutcome === 'cap'
  ) {
    await deferDirtyScope(db, scope, kind, now + PACK_SETTLE_SECONDS, dirtySeq).run()
    return
  }
  const tail = await fillCheckStatement(db, scope, kind).first<FillCheckRow>()
  if (!tail || tail.cnt === 0) {
    await clearDirtyScope(db, scope, kind, dirtySeq).run()
    return
  }
  if (tail.min_time !== null && tail.min_time > now - PACK_SETTLE_SECONDS) {
    await deferDirtyScope(db, scope, kind, tail.min_time + PACK_SETTLE_SECONDS, dirtySeq).run()
  }
}

/**
 * One backfill message: roll the kind up while it is above its bound and build
 * while its backlog meets the minimum fill, within one invocation's budget,
 * after the purge rewrite pass and between the replaced-object passes of
 * withReplacedObjectPasses. Throws on a
 * build failure or replaced objects still due, so Queues redelivers; a
 * redelivery finds committed builds' watermarks moved.
 */
export const runBackfillMessage = async (
  db: D1Database,
  storage: R2Bucket,
  queue: Queue<PackCompactionMessageBody> | undefined,
  scope: VaultScope,
  step: PackBackfillStep
): Promise<BackfillMessageResult> => {
  let rollups = 0
  let packsBuilt = 0
  let drained = false
  let healing = false
  let lastOutcome: PackBuildOutcome | null = null
  let lastHealOutcome: PackBuildOutcome | null = null
  const dirtySeq = await readDirtySeq(db, scope, step.kind)
  // Pending purge rewrites do not fail a backfill message: the purge's own
  // delayed message owns the deadline (pack-replaced-objects.ts), and a
  // redelivery here would drop the chain (VERIFY-5283 V2).
  const passes = { rewritesFatal: false }
  await withReplacedObjectPasses(db, storage, scope, 'backfill message', passes, async () => {
    let budget = SUBREQUEST_BUDGET_PER_MESSAGE
    for (;;) {
      if (budget >= ROLLUP_SUBREQUESTS && (await rolledUp(db, storage, scope, step.kind))) {
        rollups++
        budget -= ROLLUP_SUBREQUESTS
        continue
      }
      if (budget < SUBREQUESTS_PER_PACK) return
      const result = await compactOneRange(db, storage, scope, step.kind)
      lastOutcome = result.reason
      budget -= SUBREQUESTS_PER_PACK
      if (result.built) packsBuilt++
      else if (ENDS_CHAIN.has(result.reason)) {
        // Snapshots: with nothing left above the watermark, pack what a build
        // left below it (D-TIE-REMAINDER). A lost race retries; anything else
        // means no remainder is left that a build can pack. Without the budget
        // for it, a message that healed hands the rest to the next hop, so a
        // remainder of several packs drains in one chain instead of one pack
        // per cron tick (REVIEW-5315 L2); any other message ends the chain and
        // the cron's next message heals.
        if (step.kind !== 'crdt_snapshot' || result.reason !== 'not_ready') {
          drained = true
          return
        }
        if (budget < SUBREQUESTS_PER_PACK) {
          drained = !healing
          return
        }
        const healed = await healSnapshotRemainder(db, storage, scope)
        lastHealOutcome = healed.reason
        budget -= SUBREQUESTS_PER_PACK
        if (healed.built) {
          packsBuilt++
          healing = true
        } else if (healed.reason !== 'unlisted') {
          drained = true
          return
        }
      }
    }
  })

  if (drained && dirtySeq !== null) {
    await settleDrainedDirtyScope(
      db,
      scope,
      step.kind,
      dirtySeq,
      lastOutcome,
      lastHealOutcome,
      Math.floor(Date.now() / 1000)
    )
  }

  const hop = step.hop + 1
  const continued = !drained && hop < BACKFILL_MAX_HOPS && queue !== undefined
  if (continued) {
    await queue.send(
      { userId: scope.userId, vaultId: scope.vaultId, backfill: { kind: step.kind, hop } },
      { delaySeconds: BACKFILL_HOP_DELAY_SECONDS }
    )
  } else if (!drained) {
    logger.warn('pack backfill chain stopped with work left; the next tick resumes it', {
      vaultId: scope.vaultId,
      kind: step.kind,
      hop
    })
  }
  return { rollups, packsBuilt, drained, continued }
}
