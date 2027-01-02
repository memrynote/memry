import { AppError, ErrorCodes } from '../lib/errors'
import { sendEmail } from './email'
import { checkEmailRateLimit, generateOtp, hmacOtp } from './otp'
import type { Bindings } from '../types'

const DAY = 24 * 60 * 60
const CODE_LIFETIME = 10 * 60
const MAX_ATTEMPTS = 5

type ResetEnv = Pick<Bindings, 'DB' | 'OTP_HMAC_KEY' | 'RESEND_API_KEY'>

export async function requestResetCode(env: ResetEnv, userId: string) {
  const user = await env.DB.prepare(
    'SELECT email FROM users WHERE id = ? AND kdf_salt IS NOT NULL AND email_verified = 1'
  )
    .bind(userId)
    .first<{ email: string }>()
  if (!user) throw new AppError(ErrorCodes.VALIDATION_ERROR, 'No verified account to reset', 409)
  await checkEmailRateLimit(env.DB, user.email)
  const challengeId = crypto.randomUUID()
  const code = generateOtp()
  const digest = await hmacOtp(`reset:${challengeId}:${user.email}:${code}`, env.OTP_HMAC_KEY)
  const expiresAt = Math.floor(Date.now() / 1000) + CODE_LIFETIME
  await env.DB.prepare(
    `INSERT INTO encrypted_data_reset_challenges (user_id, challenge_id, digest, expires_at)
     VALUES (?, ?, ?, ?)
     ON CONFLICT(user_id) DO UPDATE SET challenge_id = excluded.challenge_id,
       digest = excluded.digest, expires_at = excluded.expires_at, attempts = 0`
  )
    .bind(userId, challengeId, digest, expiresAt)
    .run()
  await sendEmail(
    user.email,
    'Confirm your MemryNote cloud data reset',
    `<p>Your reset code is <strong>${code}</strong>. It expires in 10 minutes.</p>
     <p>This code is only for permanently deleting your encrypted cloud data. Never share it.
     If you didn’t request a reset, ignore this email. Nothing has been scheduled.</p>`,
    env.RESEND_API_KEY
  )
  return { challengeId, expiresAt }
}

export async function scheduleReset(
  env: ResetEnv,
  userId: string,
  challengeId: string,
  code: string
) {
  const user = await env.DB.prepare('SELECT email FROM users WHERE id = ?')
    .bind(userId)
    .first<{ email: string }>()
  if (!user) throw new AppError(ErrorCodes.AUTH_INVALID_TOKEN, 'Account unavailable', 401)
  const digest = await hmacOtp(`reset:${challengeId}:${user.email}:${code}`, env.OTP_HMAC_KEY)
  const db = env.DB
  const requestId = crypto.randomUUID()
  // Consume the code without creating an executable reset. A new code supersedes
  // this reservation, even if the previous Worker resumes after sending mail.
  const [claimed] = await db.batch([
    db
      .prepare(
        `UPDATE encrypted_data_reset_challenges SET challenge_id = ?, attempts = ?
       WHERE user_id = ? AND challenge_id = ? AND digest = ? AND expires_at > ? AND attempts < ?
       AND EXISTS (SELECT 1 FROM users WHERE id = ? AND email = ? AND email_verified = 1 AND kdf_salt IS NOT NULL)
       AND NOT EXISTS (SELECT 1 FROM encrypted_data_resets WHERE user_id = ? AND completed_at IS NULL)`
      )
      .bind(
        requestId,
        MAX_ATTEMPTS,
        userId,
        challengeId,
        digest,
        Math.floor(Date.now() / 1000),
        MAX_ATTEMPTS,
        userId,
        user.email,
        userId
      ),
    db
      .prepare(
        'UPDATE encrypted_data_reset_challenges SET attempts = attempts + 1 WHERE user_id = ? AND challenge_id = ?'
      )
      .bind(userId, challengeId)
  ])
  if (!claimed.meta.changes) {
    throw new AppError(
      ErrorCodes.AUTH_INVALID_OTP,
      'Invalid or expired reset code, or reset already pending',
      409
    )
  }

  await sendEmail(
    user.email,
    'Your MemryNote cloud data reset was requested',
    `<p>A reset of your encrypted cloud data was requested. Deletion cannot start for at least 24 hours.</p>
     <p>Open MemryNote to check the exact deadline and choose Cancel reset to stop deletion.
     Your account, subscription and local files will be kept.</p>`,
    env.RESEND_API_KEY
  )
  const now = Math.floor(Date.now() / 1000)
  const deleteAt = now + DAY
  const [scheduled] = await db.batch([
    db
      .prepare(
        `INSERT INTO encrypted_data_resets (user_id, request_id, scheduled_at, delete_at)
       SELECT c.user_id, c.challenge_id, ?, ? FROM encrypted_data_reset_challenges c
       JOIN users u ON u.id = c.user_id
       WHERE c.user_id = ? AND c.challenge_id = ? AND c.expires_at > ?
         AND u.email = ? AND u.email_verified = 1 AND u.kdf_salt IS NOT NULL
       ON CONFLICT(user_id) DO UPDATE SET request_id = excluded.request_id,
         scheduled_at = excluded.scheduled_at, delete_at = excluded.delete_at,
         started_at = NULL, completed_at = NULL
       WHERE encrypted_data_resets.completed_at IS NOT NULL`
      )
      .bind(now, deleteAt, userId, requestId, now, user.email),
    db
      .prepare('DELETE FROM encrypted_data_reset_challenges WHERE user_id = ? AND challenge_id = ?')
      .bind(userId, requestId)
  ])
  if (!scheduled.meta.changes) {
    throw new AppError(
      ErrorCodes.AUTH_INVALID_OTP,
      'Reset request expired or replaced. Request a new code.',
      409
    )
  }
  return { requestId, deleteAt }
}

export async function cancelAndNotify(env: ResetEnv, userId: string, requestId: string) {
  await cancelReset(env.DB, userId, requestId)
  try {
    const user = await env.DB.prepare('SELECT email FROM users WHERE id = ?')
      .bind(userId)
      .first<{ email: string }>()
    if (!user) return
    await sendEmail(
      user.email,
      'Your MemryNote cloud data reset was canceled',
      '<p>Your scheduled reset was canceled. Your encrypted cloud data was not deleted.</p>' +
        '<p>Restoring access with your recovery phrase or linking another device automatically cancels a pending reset.</p>',
      env.RESEND_API_KEY
    )
  } catch {
    // A notification failure must not turn a committed cancellation into a failed recovery.
    console.warn('Could not deliver the cloud reset cancellation email')
  }
}

export async function cancelReset(db: D1Database, userId: string, requestId: string) {
  const now = Math.floor(Date.now() / 1000)
  const result = await db
    .prepare(
      `DELETE FROM encrypted_data_resets WHERE user_id = ? AND request_id = ?
     AND delete_at > ? AND started_at IS NULL`
    )
    .bind(userId, requestId, now)
    .run()
  if (!result.meta.changes) {
    throw new AppError(ErrorCodes.VALIDATION_ERROR, 'This reset can no longer be canceled', 409)
  }
}
