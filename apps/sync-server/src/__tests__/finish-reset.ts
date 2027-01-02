import { expect, vi } from 'vitest'
import { executeDueReset } from '../services/execute-encrypted-data-reset'

// #8722: resume the real worker at its final sweep, after signed URLs expired.
export async function finishReset(db: D1Database, storage: R2Bucket, userId: string) {
  await db
    .prepare(
      `INSERT INTO encrypted_data_resets (user_id, request_id, scheduled_at, delete_at, started_at)
       VALUES (?, 'due', 1, 86401, 86401)`
    )
    .bind(userId)
    .run()
  await executeDueReset({
    DB: db,
    STORAGE: storage,
    USER_SYNC_STATE: {
      idFromName: vi.fn(),
      get: () => ({ fetch: async () => new Response() })
    } as unknown as DurableObjectNamespace
  })
  expect(
    await db
      .prepare('SELECT sync_reset_at FROM users WHERE id = ?')
      .bind(userId)
      .first('sync_reset_at')
  ).toBeGreaterThan(0)
}
