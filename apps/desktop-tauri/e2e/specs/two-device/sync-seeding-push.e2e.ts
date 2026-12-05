// Port of apps/desktop/tests/e2e/sync-seeding-push.e2e.ts (#1833). The push stages a wave and
// commits its cursor range in one atomic `db.batch`, so a wave lands whole or rejects whole. This
// spec pins what D1 shows end to end: a seeding-sized push (past the 100-item request cap, so
// several waves) lands every item, and no two items share a cursor.
//
// Record rows alone no longer form a gap-free range: since #2295 CRDT updates and snapshots take
// cursors from the same per-user sequence, and a replaced snapshot or a deduplicated retry leaves
// its reserved cursor unused. Wave contiguity is pinned on the real D1 schema instead
// (`push-batch-pipeline.test.ts`).
//
// Compat matrix: the same server still accepts the one-item batches an older client produces.
// Device B, a separate client, issues them.
//
// Electron's `window.api` calls are the commands its renderer port invokes: `notes_create`,
// `notes_list`, `sync_trigger`. Electron created the seed in one renderer script; here each
// `notes_create` is its own call, so no single WebDriver script outlives its timeout.
import { bootstrapSyncDevice, expect, test } from '../../fixtures/sync-auth-fixtures'
import { waitForAppReady } from '../../harness/app-helpers'
import { triggerSync } from '../../harness/network-control'
import { createNote } from '../../harness/notes'
import type { SharedSyncBootstrap } from '../../harness/sync-backend'
import { invoke } from '../../harness/vault-commands'

/** `notes_list` pages at 100 by default; the seed is larger than that. */
const NOTE_LIST_LIMIT = 1000

/** Past the 100-item `PushRequestSchema` cap, so the seed spans several waves. */
const SEED_NOTE_COUNT = 130

interface CursorShape {
  count: number
  distinctCursors: number
}

type SyncD1 = Awaited<ReturnType<SharedSyncBootstrap['server']['getD1']>>

async function readCursorShape(db: SyncD1, email: string): Promise<CursorShape> {
  const row = await db
    .prepare(
      `SELECT COUNT(*) AS count,
              COUNT(DISTINCT server_cursor) AS distinctCursors
         FROM sync_items
        WHERE user_id = (SELECT id FROM users WHERE email = ?)`
    )
    .bind(email)
    .first<CursorShape>()
  if (!row) throw new Error('no sync_items rows for the test account')
  return row
}

async function liveNoteCount(db: SyncD1, email: string): Promise<number> {
  const row = await db
    .prepare(
      `SELECT COUNT(*) AS c FROM sync_items
        WHERE user_id = (SELECT id FROM users WHERE email = ?)
          AND item_type = 'note' AND deleted_at IS NULL`
    )
    .bind(email)
    .first<{ c: number }>()
  return row?.c ?? 0
}

test.describe('Seeding push', () => {
  test('a seeding-sized push lands every item on distinct cursors and small batches still land', async ({
    app,
    appB,
    page,
    pageB,
    syncBootstrap
  }) => {
    // 10 min, as in Electron: the seed converges in ~2 min; past 10 on CI is a failure.
    test.setTimeout(600_000)

    await bootstrapSyncDevice(app, syncBootstrap.deviceA)
    await page.reload()
    await page.waitForLoadState('domcontentloaded')
    await waitForAppReady(page)

    const prefix = `seed-${Date.now().toString(36)}`
    const created: string[] = []
    for (let i = 0; i < SEED_NOTE_COUNT; i++) {
      const note = await createNote(page, {
        title: `${prefix}-${String(i).padStart(4, '0')}`,
        content: `seeding push body ${i}`
      })
      created.push(note.id)
    }
    expect(created).toHaveLength(SEED_NOTE_COUNT)

    const db = await syncBootstrap.server.getD1()
    await expect
      .poll(
        async () => {
          await triggerSync(page)
          return liveNoteCount(db, syncBootstrap.email)
        },
        { timeout: 240_000, intervals: [2_000] }
      )
      .toBeGreaterThanOrEqual(SEED_NOTE_COUNT)

    const afterSeed = await readCursorShape(db, syncBootstrap.email)
    // No two items share a cursor.
    expect(afterSeed.distinctCursors).toBe(afterSeed.count)

    // ---- compat: one-item batches from a second client --------------------
    await bootstrapSyncDevice(appB, syncBootstrap.deviceB)
    await pageB.reload()
    await pageB.waitForLoadState('domcontentloaded')
    await waitForAppReady(pageB)

    // Sync B down to the seeded state first, so its own pushes are the only new items and the
    // range stays attributable.
    await expect
      .poll(
        async () => {
          await triggerSync(pageB)
          const result = await invoke<{ notes: { title: string }[] }>(pageB, 'notes_list', {
            options: { limit: NOTE_LIST_LIMIT }
          })
          return result.notes.filter((note) => note.title.startsWith(prefix)).length
        },
        { timeout: 240_000, intervals: [2_000] }
      )
      .toBe(SEED_NOTE_COUNT)

    const smallBatchTitles: string[] = []
    for (let i = 0; i < 3; i++) {
      const title = `${prefix}-small-${i}`
      smallBatchTitles.push(title)
      await createNote(pageB, { title, content: `small batch body ${title}` })
      // One create, one sync: the smallest wave an old client ever produces.
      await triggerSync(pageB)
    }

    await expect
      .poll(
        async () => {
          await triggerSync(pageB)
          return liveNoteCount(db, syncBootstrap.email)
        },
        { timeout: 120_000, intervals: [2_000] }
      )
      .toBeGreaterThanOrEqual(SEED_NOTE_COUNT + smallBatchTitles.length)

    const afterSmall = await readCursorShape(db, syncBootstrap.email)
    // No two items share a cursor, and B's small batches added items.
    expect(afterSmall.distinctCursors).toBe(afterSmall.count)
    expect(afterSmall.count).toBeGreaterThan(afterSeed.count)
  })
})
