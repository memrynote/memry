import { describe, it, expect, vi, beforeEach } from 'vitest'
import { fireEvent, render, screen, within } from '@testing-library/react'
import { commands } from '../../../../generated/bindings'
import { formatBytes } from '@/lib/format'

vi.mock('../../../../generated/bindings', async () => {
  const shared = await import('@tests/utils/binding-mocks')
  return {
    ...shared,
    commands: { ...shared.commands, syncGetStorageBreakdown: vi.fn(), syncGetLargeNotes: vi.fn() }
  }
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

describe('Settings > Vault storage', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(commands.syncGetLargeNotes).mockResolvedValue({ maxBytes: 3_826_189, notes: [] })
    vi.mocked(commands.vaultGetStatus).mockResolvedValue({
      isOpen: true,
      path: '/vaults/Active',
      revision: 1,
      isIndexing: false,
      indexProgress: 100,
      error: null
    })
    vi.mocked(commands.vaultList).mockResolvedValue({
      vaults: [],
      currentVault: null,
      sandbox: { path: '/sandbox', exists: false }
    })
  })

  it('shows the breakdown the storage command answers', async () => {
    vi.mocked(commands.syncGetStorageBreakdown).mockResolvedValue(breakdown)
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
    vi.mocked(commands.syncGetStorageBreakdown).mockResolvedValue(null)
    render(<VaultSettings />)

    const storage = screen.getByTestId('vault-storage')
    await vi.waitFor(() => expect(commands.syncGetStorageBreakdown).toHaveBeenCalled())
    await vi.waitFor(() =>
      expect(within(storage).queryByText('vault.loadingStorage')).not.toBeInTheDocument()
    )
    expect(within(storage).queryByRole('progressbar')).not.toBeInTheDocument()
  })

  it('retries a failed fetch from the refresh button', async () => {
    vi.mocked(commands.syncGetStorageBreakdown)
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
