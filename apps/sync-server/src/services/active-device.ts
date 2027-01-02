// Bind the authenticated device ID in the mutation itself. A cloud reset
// removes that device even if the request already passed auth middleware.
export const ACTIVE_DEVICE_USER_SQL =
  '(SELECT user_id FROM devices WHERE id = ? AND revoked_at IS NULL)'

export async function revokeAllDevices(db: D1Database, userId: string, deviceId: string) {
  const now = Math.floor(Date.now() / 1000)
  await db.batch([
    db
      .prepare(
        `UPDATE refresh_tokens SET revoked = 1 WHERE user_id = ? AND revoked = 0 AND user_id = ${ACTIVE_DEVICE_USER_SQL}`
      )
      .bind(userId, deviceId),
    db
      .prepare(
        `UPDATE devices SET revoked_at = ?, updated_at = ?
       WHERE user_id = ? AND revoked_at IS NULL AND user_id = ${ACTIVE_DEVICE_USER_SQL}`
      )
      .bind(now, now, userId, deviceId)
  ])
}
