// Port of apps/desktop/tests/e2e/sync-pack-bootstrap.e2e.ts (#1839 / #1840). Drives the real
// compaction pipeline inside Miniflare: device A seeds a vault whose note snapshots reach the
// server, the Worker's scheduled handler runs the pack backfill, and a fresh device B bootstraps
// against the result.
//
// What is covered here:
//   - packs are actually BUILT by the real Worker against the real D1 ledger, snapshot packs
//     among them;
//   - a fresh device asks `GET /sync/packs` and gets a well-formed listing;
//   - the vault converges either way: with packs present and with none at all, which is the
//     item-granular fallback.
//
// What is NOT covered here, deliberately: downloading and applying pack bytes. A pack is only
// fetchable through a presigned R2 GET, and Miniflare's R2 binding exposes no S3 endpoint to
// presign against, so this deployment shape is exactly the "presign unconfigured" one: the
// listing arrives without a url and the client falls back. Pack apply is covered by unit tests.
import { bootstrapSyncDevice, expect, test } from '../../fixtures/sync-proxy-fixtures'
import { waitForAppReady } from '../../harness/app-helpers'
import { createNote } from '../../harness/notes'
import type { Page } from '../../harness/pw-compat/page'
import type { SharedSyncBootstrap } from '../../harness/sync-backend'
import { invoke } from '../../harness/vault-commands'

const SEED_NOTE_COUNT = 40
/** Past the backfill's settle window (`PACK_SETTLE_SECONDS`, 24 h): 40 rows are below its minimum fill. */
const BACKDATE_SECONDS = 2 * 24 * 60 * 60

interface PackRow {
  item_kind: string
  min_cursor: number
  max_cursor: number
  item_count: number
}

type SyncD1 = Awaited<ReturnType<SharedSyncBootstrap['server']['getD1']>>

// Electron's `syncOps.triggerSync()`, whose answer the spec ignored as well.
const triggerSync = (page: Page): Promise<unknown> => invoke(page, 'sync_trigger')

async function seedAndPush(page: Page, db: SyncD1, email: string, prefix: string): Promise<void> {
  for (let i = 0; i < SEED_NOTE_COUNT; i++) {
    await createNote(page, {
      title: `${prefix}-${String(i).padStart(3, '0')}`,
      content: `pack seed body ${i} :: ${'the quick brown fox '.repeat(6)}${i}`
    })
  }

  // Snapshots are what packs are built from, so wait for them server-side rather than for the
  // note records.
  await expect
    .poll(
      async () => {
        await triggerSync(page)
        const row = await db
          .prepare(
            `SELECT COUNT(*) AS c FROM crdt_snapshots
              WHERE user_id = (SELECT id FROM users WHERE email = ?)`
          )
          .bind(email)
          .first<{ c: number }>()
        return row?.c ?? 0
      },
      { timeout: 420_000, intervals: [2_000] }
    )
    .toBeGreaterThanOrEqual(SEED_NOTE_COUNT)
}

// Electron's `notes.list({})`: the default page, filtered to this run's seed.
async function seededCount(page: Page, prefix: string): Promise<number> {
  await triggerSync(page)
  const result = await invoke<{ notes: { title: string }[] }>(page, 'notes_list', { options: {} })
  return result.notes.filter((note) => note.title.startsWith(prefix)).length
}

async function readyDevice(page: Page): Promise<void> {
  await page.reload()
  await page.waitForLoadState('domcontentloaded')
  await waitForAppReady(page)
}

test.describe('Pack bootstrap', () => {
  test('the Worker builds snapshot packs and a fresh device bootstraps against them', async ({
    app,
    appB,
    page,
    pageB,
    syncBootstrap,
    syncProxy
  }) => {
    test.setTimeout(900_000)

    await bootstrapSyncDevice(app, syncBootstrap.deviceA)
    await readyDevice(page)

    const db = await syncBootstrap.server.getD1()
    const prefix = `pack-${Date.now().toString(36)}`
    await seedAndPush(page, db, syncBootstrap.email, prefix)

    // ---- run the real compaction pipeline ---------------------------------
    await db.batch(
      [
        'UPDATE sync_items SET updated_at = updated_at - ?',
        'UPDATE crdt_updates SET created_at = created_at - ?',
        'UPDATE crdt_snapshots SET created_at = created_at - ?'
      ].map((sql) =>
        db
          .prepare(`${sql} WHERE user_id = (SELECT id FROM users WHERE email = ?)`)
          .bind(BACKDATE_SECONDS, syncBootstrap.email)
      )
    )
    await syncBootstrap.server.settlePackBackfill()

    const packs = await db
      .prepare(
        `SELECT item_kind, min_cursor, max_cursor, item_count FROM pack_index
          WHERE user_id = (SELECT id FROM users WHERE email = ?)
          ORDER BY min_cursor ASC`
      )
      .bind(syncBootstrap.email)
      .all<PackRow>()
    const packRows = packs.results ?? []

    // The backfill built at least one pack.
    expect(packRows.length).toBeGreaterThanOrEqual(1)
    const snapshotPacks = packRows.filter((row) => row.item_kind === 'crdt_snapshot')
    expect(snapshotPacks.reduce((sum, row) => sum + row.item_count, 0)).toBeGreaterThanOrEqual(
      SEED_NOTE_COUNT
    )
    for (const row of packRows) {
      expect(row.max_cursor).toBeGreaterThanOrEqual(row.min_cursor)
    }

    // ---- fresh device -----------------------------------------------------
    await bootstrapSyncDevice(appB, syncBootstrap.deviceB)
    await readyDevice(pageB)

    await expect
      .poll(() => seededCount(pageB, prefix), { timeout: 420_000, intervals: [2_000] })
      .toBe(SEED_NOTE_COUNT)

    // The fresh device asked for the pack listing, and the server answered it.
    const packListings = syncProxy.requests({ method: 'GET', pathPrefix: '/sync/packs' })
    expect(packListings.length).toBeGreaterThanOrEqual(1)
    expect([...new Set(packListings.map((entry) => entry.status))]).toEqual([200])
  })

  test('a vault with no packs falls back to the item-granular bootstrap', async ({
    app,
    appB,
    page,
    pageB,
    syncBootstrap,
    syncProxy
  }) => {
    test.setTimeout(900_000)

    await bootstrapSyncDevice(app, syncBootstrap.deviceA)
    await readyDevice(page)

    const db = await syncBootstrap.server.getD1()
    const prefix = `nopack-${Date.now().toString(36)}`
    await seedAndPush(page, db, syncBootstrap.email, prefix)

    // Deliberately NO scheduled run: this vault has never been compacted.
    const packCount = await db
      .prepare(
        `SELECT COUNT(*) AS c FROM pack_index
          WHERE user_id = (SELECT id FROM users WHERE email = ?)`
      )
      .bind(syncBootstrap.email)
      .first<{ c: number }>()
    expect(packCount?.c ?? 0).toBe(0)

    await bootstrapSyncDevice(appB, syncBootstrap.deviceB)
    await readyDevice(pageB)

    await expect
      .poll(() => seededCount(pageB, prefix), { timeout: 420_000, intervals: [2_000] })
      .toBe(SEED_NOTE_COUNT)

    // Asking is fine; every pack listing must have been an empty, healthy one.
    for (const entry of syncProxy.requests({ method: 'GET', pathPrefix: '/sync/packs' })) {
      expect(entry.status).toBe(200)
    }
  })
})
