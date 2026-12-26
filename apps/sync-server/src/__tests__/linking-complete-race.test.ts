import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { createSqliteD1, type SqliteD1 } from './d1-sqlite'
import { ErrorCodes } from '../lib/errors'
import { transitionToApproved, transitionToCompleted } from '../services/linking'

/**
 * #7426: the new device polls `complete` every few seconds, so a poll can arrive while the
 * approver's `approve` is in flight. Whatever the interleaving, a `complete` that spends the
 * session hands over the key block the approve stored; a poll before the approve is told to
 * keep polling.
 */

const USER_ID = 'user-linking-race'
const DEVICE_ID = 'device-linking-race'
const SESSION_ID = 'session-linking-race'

let harness: SqliteD1

const now = (): number => Math.floor(Date.now() / 1000)

beforeEach(() => {
  harness = createSqliteD1()
  harness.raw
    .prepare(
      `INSERT INTO users (id, email, email_verified, auth_method, storage_used, storage_limit, created_at, updated_at)
       VALUES (?, 'race@example.com', 1, 'otp', 0, 0, ?, ?)`
    )
    .run(USER_ID, now(), now())
  harness.raw
    .prepare(
      `INSERT INTO devices (id, user_id, name, platform, app_version, auth_public_key, created_at, updated_at)
       VALUES (?, ?, 'Desktop', 'desktop', '1.0.0', 'pk', ?, ?)`
    )
    .run(DEVICE_ID, USER_ID, now(), now())
  harness.raw
    .prepare(
      `INSERT INTO linking_sessions (id, user_id, initiator_device_id, ephemeral_public_key, linking_secret_hash,
         new_device_public_key, new_device_confirm, status, expires_at, created_at)
       VALUES (?, ?, ?, 'eph', 'hash', 'new-pk', 'new-confirm', 'scanned', ?, ?)`
    )
    .run(SESSION_ID, USER_ID, DEVICE_ID, now() + 300, now())
})

afterEach(() => harness.close())

const approve = (db: D1Database): Promise<void> =>
  transitionToApproved(db, SESSION_ID, USER_ID, 'enc-mk', 'enc-nonce', 'key-confirm', undefined, {
    encryptedVaultTransfer: 'vt',
    encryptedVaultTransferNonce: 'vt-nonce',
    vaultTransferConfirm: 'vt-confirm',
    vaultTransferVersion: 1
  })

/** `db`, with the approve run right after `complete`'s read of the session row returns. */
const approveAfterFirstRead = (db: D1Database): D1Database => {
  let fired = false
  return {
    prepare: (sql: string) => {
      const statement = db.prepare(sql)
      if (fired || !sql.startsWith('SELECT * FROM linking_sessions')) return statement
      fired = true
      return {
        bind: (...values: unknown[]) => {
          statement.bind(...values)
          return {
            first: async () => {
              const row = await statement.first()
              await approve(db)
              return row
            }
          }
        }
      }
    }
  } as unknown as D1Database
}

describe('linking complete during approve (#7426)', () => {
  it('hands over the key block when the approve lands between the read and the CAS', async () => {
    const completed = await transitionToCompleted(approveAfterFirstRead(harness.db), SESSION_ID)

    expect(completed).toMatchObject({
      encryptedMasterKey: 'enc-mk',
      encryptedKeyNonce: 'enc-nonce',
      keyConfirm: 'key-confirm',
      encryptedVaultTransfer: 'vt',
      encryptedVaultTransferNonce: 'vt-nonce',
      vaultTransferConfirm: 'vt-confirm',
      vaultTransferVersion: 1
    })
  })

  it('tells a poll before the approve to keep polling, then completes once', async () => {
    await expect(transitionToCompleted(harness.db, SESSION_ID)).rejects.toMatchObject({
      code: ErrorCodes.LINKING_INVALID_TRANSITION,
      statusCode: 409
    })

    await approve(harness.db)
    await expect(transitionToCompleted(harness.db, SESSION_ID)).resolves.toMatchObject({
      encryptedMasterKey: 'enc-mk',
      keyConfirm: 'key-confirm'
    })
    await expect(transitionToCompleted(harness.db, SESSION_ID)).rejects.toMatchObject({
      code: ErrorCodes.LINKING_CONCURRENT_ATTEMPT,
      statusCode: 409
    })
  })
})
