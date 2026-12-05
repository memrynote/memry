import { describe, it, expect, vi, beforeEach } from 'vitest'
import { fireEvent, render, screen, within } from '@testing-library/react'
import type * as Bindings from '../../../../generated/bindings'
import { installPortedApi, type PortedApiHost } from '@/lib/ported-api'
import { formatBytes } from '@/lib/format'

const commands = vi.hoisted(() => ({
  syncGetStorageBreakdown: vi.fn(),
  syncGetLargeNotes: vi.fn()
}))

vi.mock('../../../../generated/bindings', async (importOriginal) => {
  const real = await importOriginal<typeof Bindings>()
  return { ...real, commands: { ...real.commands, ...commands } }
})
vi.mock('@memry/i18n/renderer', () => ({
  useT: () => ({
    t: (key: string, vars?: Record<string, string | number | undefined>) =>
      vars ? `${key} ${JSON.stringify(vars)}` : key
  })
}))
vi.mock('@/hooks/use-account-vaults', () => ({
  useAccountVaults: () => ({ accountVaults: [], refresh: vi.fn() })
}))
// The activity log has its own tests; it needs a query client this suite does not build.
vi.mock('@/components/settings/vault-activity', () => ({
  VaultActivitySettings: () => null
}))

import { VaultSettings } from './vault-section'

const breakdown = {
  used: 1536,
  limit: 4096,
  breakdown: { notes: 1024, attachments: 256, crdt: 128, other: 128 }
}

/** `window.api.syncOps` as the app installs it: the ported domain over the generated bindings. */
function installSyncOps(): void {
  const host: PortedApiHost = {}
  installPortedApi(host)
  window.api.syncOps = (host.api as typeof window.api).syncOps
}

describe('Settings > Vault storage', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    commands.syncGetLargeNotes.mockResolvedValue({ maxBytes: 3_826_189, notes: [] })
    window.api.vault.getStatus = vi.fn().mockResolvedValue({ path: '/vaults/Active' })
    window.api.vault.getAll = vi.fn().mockResolvedValue({ vaults: [], currentVault: null })
    installSyncOps()
  })

  it('shows the breakdown the storage command answers', async () => {
    commands.syncGetStorageBreakdown.mockResolvedValue(breakdown)
    render(<VaultSettings />)

    const storage = screen.getByTestId('vault-storage')
    const bar = await within(storage).findByRole('progressbar')
    expect(bar).toHaveAttribute('aria-valuenow', '1536')
    expect(bar).toHaveAttribute('aria-valuemax', '4096')
    expect(storage).toHaveTextContent(
      `vault.storage.used ${JSON.stringify({ used: formatBytes(1536), limit: formatBytes(4096) })}`
    )
    for (const key of ['notes', 'attachments', 'crdt', 'other']) {
      expect(
        within(storage).getByText(`vault.storage.categories.${key}`, { exact: false })
      ).toBeInTheDocument()
    }
    expect(commands.syncGetStorageBreakdown).toHaveBeenCalledOnce()
  })

  it('shows no bar when the command answers null', async () => {
    commands.syncGetStorageBreakdown.mockResolvedValue(null)
    render(<VaultSettings />)

    const storage = screen.getByTestId('vault-storage')
    await vi.waitFor(() => expect(commands.syncGetStorageBreakdown).toHaveBeenCalled())
    await vi.waitFor(() =>
      expect(within(storage).queryByText('vault.loadingStorage')).not.toBeInTheDocument()
    )
    expect(within(storage).queryByRole('progressbar')).not.toBeInTheDocument()
  })

  it('retries a failed fetch from the refresh button', async () => {
    commands.syncGetStorageBreakdown
      .mockRejectedValueOnce({ kind: 'network', code: 'offline', message: 'offline' })
      .mockResolvedValueOnce(breakdown)
    render(<VaultSettings />)

    const storage = screen.getByTestId('vault-storage')
    const refresh = await within(storage).findByRole('button', {
      name: 'vault.storage.refreshAria'
    })
    expect(within(storage).queryByRole('progressbar')).not.toBeInTheDocument()

    fireEvent.click(refresh)

    const bar = await within(storage).findByRole('progressbar')
    expect(bar).toHaveAttribute('aria-valuenow', '1536')
    expect(commands.syncGetStorageBreakdown).toHaveBeenCalledTimes(2)
  })
})
