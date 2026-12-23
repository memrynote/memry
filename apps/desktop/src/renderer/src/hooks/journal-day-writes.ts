/** The pieces of `useJournalEntry`'s day writes that hold no React state. */

import type { VaultWorkspaceLifecycle } from '@/lib/vault-workspace-lifecycle'
import { getVaultSwitchState } from '@/lib/vault-switch-state'
import { getCachedVaultStatus } from '@/lib/vault-status-cache'

/** How long a write of a day waits for the day's write before it, which may never answer. */
export const DAY_WRITE_WAIT_MS = 10_000

export type DayWriteWaiter = 'next write' | 'read' | 'save flag'

/** Each day's writes sent, the text of the last one that carried text, and those not answered. */
export interface DaySends {
  sent: number
  text: string | null
  unanswered: Set<Promise<unknown>>
}

/**
 * Whether `write` answered within `DAY_WRITE_WAIT_MS` (its failure rejects): a write that never
 * answers would otherwise hold the day's later writes, its reread, and the save flag every day's
 * saves wait on. `timedOut` runs when the wait ends without it (#4138).
 */
export function answeredInTime(write: Promise<unknown>, timedOut: () => void): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const waited = new Promise<false>((resolve) => {
    timer = setTimeout(() => {
      timedOut()
      resolve(false)
    }, DAY_WRITE_WAIT_MS)
  })
  return Promise.race([write.then(() => true as const), waited]).finally(() => clearTimeout(timer))
}

/**
 * Whether two texts of a day are the same once trimmed, line ends aside: a save of one over the
 * other keeps the file's bytes (`journal/update.rs`, `FileChange::text`).
 */
export function sameText(a: string, b: string): boolean {
  return a.replaceAll('\r\n', '\n').trim() === b.replaceAll('\r\n', '\n').trim()
}

/**
 * Whether the vault this journal renders is no longer the open one. Saves are
 * addressed by date only, so a save issued from a hidden workspace's cleanup
 * (which runs after main has opened the next vault) would overwrite that
 * vault's entry for the same day. Outside any workspace (scope null) the
 * journal always belongs to the open vault.
 */
export function hasLeftVault(lifecycle: VaultWorkspaceLifecycle | null, vaultScope: string | null) {
  if (lifecycle?.hidden) return true
  if (vaultScope === null) return false
  const pending = getVaultSwitchState().pending
  if (pending && pending.path !== vaultScope) return true
  const openPath = getCachedVaultStatus()?.path ?? null
  return openPath !== null && openPath !== vaultScope
}
