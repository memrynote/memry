import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react'
import { commands, type SelectVaultResponse } from '../../../../generated/bindings'
import { getVaultSwitchState, resetVaultSwitchState } from '@/lib/vault-switch-state'

const mocks = vi.hoisted(() => ({
  accountVaults: [
    {
      vaultUuid: 'uuid-active',
      name: 'Active',
      itemCount: 3,
      localPath: '/vaults/Active',
      createdAt: null
    },
    { vaultUuid: 'uuid-old', name: 'Old', itemCount: 9, localPath: null, createdAt: null }
  ],
  refresh: vi.fn(),
  storage: { data: null, loading: false, error: null as string | null, refresh: vi.fn() }
}))

vi.mock('@memry/i18n/renderer', () => ({
  useT: () => ({
    t: (key: string, vars?: Record<string, string | number | undefined>) =>
      vars?.name ? `${key}:${vars.name}` : key
  })
}))
vi.mock('@/hooks/use-storage-usage', () => ({
  useStorageUsage: () => mocks.storage
}))
vi.mock('@/hooks/use-account-vaults', () => ({
  useAccountVaults: () => ({ accountVaults: mocks.accountVaults, refresh: mocks.refresh })
}))

// The activity log has its own tests; it needs a query client this suite does not build.
vi.mock('@/services/sync-service', () => ({
  syncService: { getLargeNotes: vi.fn().mockResolvedValue({ maxBytes: 3_826_189, notes: [] }) }
}))
vi.mock('@/components/settings/vault-activity', () => ({
  VaultActivitySettings: () => null
}))

import { VaultSettings } from './vault-section'
import { vaultService } from '@/services/vault-service'

const deleteFromAccount = vi.spyOn(vaultService, 'deleteFromAccount')
function mockVaultList(name: string, vaultUuid: string) {
  const path = '/vaults/' + name
  vi.mocked(commands.vaultList).mockResolvedValue({
    vaults: [
      {
        path,
        name,
        vaultUuid,
        noteCount: 0,
        taskCount: 0,
        lastOpened: '2026-01-01T00:00:00Z',
        isDefault: true
      }
    ],
    currentVault: path,
    sandbox: { path: '/sandbox', exists: false }
  })
}
describe('VaultSettings account vaults', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    resetVaultSwitchState()
    mocks.storage = { data: null, loading: false, error: null, refresh: vi.fn() }
    deleteFromAccount.mockResolvedValue(undefined)
    mocks.accountVaults = [
      {
        vaultUuid: 'uuid-active',
        name: 'Active',
        itemCount: 3,
        localPath: '/vaults/Active',
        createdAt: null
      },
      { vaultUuid: 'uuid-old', name: 'Old', itemCount: 9, localPath: null, createdAt: null }
    ]
    vi.mocked(commands.vaultGetStatus).mockResolvedValue({
      isOpen: true,
      path: '/vaults/Active',
      revision: 1,
      isIndexing: false,
      indexProgress: 100,
      error: null
    })
    mockVaultList('Active', 'uuid-active')
    vi.mocked(commands.vaultSwitch).mockResolvedValue({ success: true, vault: null })
  })

  it('lists every vault in the account', async () => {
    render(<VaultSettings />)
    expect(await screen.findByText('Active')).toBeInTheDocument()
    expect(screen.getByText('Old')).toBeInTheDocument()
  })

  it('tells account vaults with one name apart by their short ids, in the list and the download dialog', async () => {
    const cloud = (vaultUuid: string, name: string) => ({
      vaultUuid,
      name,
      itemCount: 1,
      localPath: null,
      createdAt: null,
      suggestedPath: `/Users/k/Memry/${name}`
    })
    // The ids share their first 8 characters, so a fixed cut would label both rows alike.
    mocks.accountVaults = [
      cloud('5f0c2a91-aaaa-4000-8000-000000000001', 'iPhone'),
      cloud('5f0c2a91-bbbb-4000-8000-000000000002', 'iPhone'),
      cloud('77d1e0f3-cccc-4000-8000-000000000003', 'Work')
    ] as typeof mocks.accountVaults
    mockVaultList('Unregistered', 'uuid-unregistered')

    render(<VaultSettings />)

    fireEvent.click(await screen.findByText('vault.accountVaults.unsyncedDownload'))
    expect(screen.getByText('iPhone · 5f0c2a91-a')).toBeInTheDocument()
    expect(screen.getByText('iPhone · 5f0c2a91-b')).toBeInTheDocument()
    expect(screen.getByText('Work')).toBeInTheDocument()
    expect(await screen.findByRole('alertdialog')).toHaveTextContent('5f0c2a91-a')
  })

  it('deletes a non-active vault after confirmation', async () => {
    render(<VaultSettings />)
    fireEvent.click(await screen.findByLabelText('Delete Old from account'))
    fireEvent.click(screen.getByText('vault.accountVaults.deleteConfirm'))
    await waitFor(() => expect(deleteFromAccount).toHaveBeenCalledWith('uuid-old'))
  })

  it('disables delete for the active vault', async () => {
    render(<VaultSettings />)
    await screen.findByText('Active')
    expect(screen.getByLabelText('Delete Active from account')).toBeDisabled()
  })

  it('does not delete when cancelled', async () => {
    render(<VaultSettings />)
    fireEvent.click(await screen.findByLabelText('Delete Old from account'))
    fireEvent.click(screen.getByText('button.cancel'))
    expect(deleteFromAccount).not.toHaveBeenCalled()
  })

  it('shows a failed storage fetch instead of the sign-in prompt', async () => {
    mocks.storage = { data: null, loading: false, error: 'boom', refresh: vi.fn() }
    render(<VaultSettings />)
    const storage = screen.getByTestId('vault-storage')
    expect(await within(storage).findByRole('alert')).toHaveTextContent('boom')
    expect(within(storage).queryByText('vault.signInStorage')).not.toBeInTheDocument()
    expect(within(storage).getByRole('button', { name: 'vault.storage.refreshAria' })).toBeEnabled()
  })

  it('loads the account vault list on mount', async () => {
    render(<VaultSettings />)
    await waitFor(() => expect(mocks.refresh).toHaveBeenCalled())
  })

  it('stays quiet when the open vault is in the account', async () => {
    render(<VaultSettings />)
    await screen.findByText('Active')
    expect(screen.queryByText('vault.accountVaults.unsyncedTitle')).not.toBeInTheDocument()
  })

  it('warns and offers to open the account vault when the open vault is not synced', async () => {
    mocks.accountVaults = [
      {
        vaultUuid: 'uuid-account',
        name: 'Memry Note Vault',
        itemCount: 798,
        localPath: '/vaults/Memry Note Vault',
        createdAt: null
      }
    ]
    mockVaultList('Unregistered', 'uuid-unregistered')
    let finishSwitch: (result: SelectVaultResponse) => void = () => {}
    vi.mocked(commands.vaultSwitch).mockImplementation(
      () =>
        new Promise<SelectVaultResponse>((resolve) => {
          finishSwitch = resolve
        })
    )

    render(<VaultSettings />)

    expect(await screen.findByText('vault.accountVaults.unsyncedTitle')).toBeInTheDocument()
    expect(
      screen.getByText('vault.accountVaults.unsyncedBodyOne:Memry Note Vault')
    ).toBeInTheDocument()
    fireEvent.click(screen.getByText('vault.accountVaults.unsyncedOpen'))
    await waitFor(() =>
      expect(commands.vaultSwitch).toHaveBeenCalledWith('/vaults/Memry Note Vault')
    )
    // An in-app switch, so the app keeps its shell up and fences the leaving
    // vault's reads while main swaps vaults.
    expect(getVaultSwitchState().pending?.path).toBe('/vaults/Memry Note Vault')

    finishSwitch({ success: true, vault: null })
    await waitFor(() => expect(getVaultSwitchState().pending).toBeNull())
  })

  it('offers download when the account vault is not on this device', async () => {
    mocks.accountVaults = [
      {
        vaultUuid: 'uuid-account',
        name: 'Cloud',
        itemCount: 12,
        localPath: null,
        createdAt: null
      }
    ]
    mockVaultList('Unregistered', 'uuid-unregistered')

    render(<VaultSettings />)

    expect(await screen.findByText('vault.accountVaults.unsyncedDownload')).toBeInTheDocument()
    expect(screen.queryByText('vault.accountVaults.unsyncedOpen')).not.toBeInTheDocument()
  })
})
