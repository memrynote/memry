// Evaluated against the users row. Bind the target vault ID.
export const RETIRED_VAULT_SQL = `(
       EXISTS (SELECT 1 FROM encrypted_data_resets WHERE user_id = users.id AND started_at IS NOT NULL AND completed_at IS NULL)
       OR (sync_reset_at IS NOT NULL AND NOT EXISTS (SELECT 1 FROM sync_vaults WHERE user_id = users.id AND vault_id = ?))
     )`

/** A write that outlived the final R2 sweep must not restore a retired namespace. */
export async function isRetiredVault(
  db: D1Database,
  userId: string,
  vaultId: string
): Promise<boolean> {
  const retired = await db
    .prepare(`SELECT 1 AS retired FROM users WHERE id = ? AND ${RETIRED_VAULT_SQL}`)
    .bind(userId, vaultId)
    .first<{ retired: number }>()
  return retired?.retired === 1
}
