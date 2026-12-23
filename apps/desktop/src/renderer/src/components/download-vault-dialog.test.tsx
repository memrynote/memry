import { commands, type AccountVaultInfo } from '../../../generated/bindings'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { DownloadVaultDialog } from './download-vault-dialog'
import { registerPendingSave, unregisterPendingSave } from '@/lib/save-registry'
import { getVaultSwitchState, resetVaultSwitchState } from '@/lib/vault-switch-state'

const linking = vi.hoisted(() => ({}) as Record<string, ReturnType<typeof vi.fn>>)
vi.mock('@/services/linking-service', () => ({ linkingService: linking }))

vi.mock('@memry/i18n/renderer', () => ({
  useT: () => ({
    t: (key: string) => key
  })
}))

const vault: AccountVaultInfo = {
  vaultUuid: 'uuid-b',
  name: 'Beta',
  itemCount: 42,
  createdAt: 1000,
  localPath: null,
  suggestedPath: '/home/user/Memry/beta'
}

const downloadedVault = (path: string) => ({
  path,
  name: 'Vault',
  noteCount: 0,
  taskCount: 0,
  lastOpened: '2026-09-01T00:00:00.000Z',
  isDefault: false
})

describe('DownloadVaultDialog', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    Object.assign(linking, {
      pickVaultFolder: vi.fn().mockResolvedValue({ path: '/picked/parent' })
    })
    vi.mocked(commands.vaultDownloadRemote).mockResolvedValue({
      success: true,
      vault: downloadedVault('/x')
    })
  })

  it('renders nothing without a vault', () => {
    const { container } = render(<DownloadVaultDialog vault={null} onClose={vi.fn()} />)
    expect(container).toBeEmptyDOMElement()
  })

  it('shows the suggested destination path', () => {
    render(<DownloadVaultDialog vault={vault} onClose={vi.fn()} />)
    expect(screen.getByText('/home/user/Memry/beta')).toBeInTheDocument()
  })

  it('updates the displayed path after choosing a new parent folder', async () => {
    render(<DownloadVaultDialog vault={vault} onClose={vi.fn()} />)

    fireEvent.click(
      screen.getByRole('button', { name: 'phaseF.componentsVaultSwitcher.changeLocation' })
    )

    expect(await screen.findByText('/picked/parent/beta')).toBeInTheDocument()
  })

  it('joins the folder name of a Windows suggested path to the picked parent', async () => {
    render(
      <DownloadVaultDialog
        vault={{ ...vault, suggestedPath: 'C:\\Users\\a\\Vault' }}
        onClose={vi.fn()}
      />
    )

    fireEvent.click(
      screen.getByRole('button', { name: 'phaseF.componentsVaultSwitcher.changeLocation' })
    )

    expect(await screen.findByText('/picked/parent/Vault')).toBeInTheDocument()
  })

  it('joins a Windows picked parent and the folder name with a backslash', async () => {
    linking.pickVaultFolder = vi.fn().mockResolvedValue({ path: 'D:\\Picked' })
    render(
      <DownloadVaultDialog
        vault={{ ...vault, suggestedPath: 'C:\\Users\\a\\Vault' }}
        onClose={vi.fn()}
      />
    )

    fireEvent.click(
      screen.getByRole('button', { name: 'phaseF.componentsVaultSwitcher.changeLocation' })
    )

    expect(await screen.findByText('D:\\Picked\\Vault')).toBeInTheDocument()
  })

  it('falls back to the vault id when the suggested path ends in a separator', async () => {
    render(
      <DownloadVaultDialog vault={{ ...vault, suggestedPath: '/home/user/' }} onClose={vi.fn()} />
    )

    fireEvent.click(
      screen.getByRole('button', { name: 'phaseF.componentsVaultSwitcher.changeLocation' })
    )

    expect(await screen.findByText('/picked/parent/uuid-b')).toBeInTheDocument()
  })

  it('downloads with the default location and closes on success', async () => {
    const onClose = vi.fn()
    render(<DownloadVaultDialog vault={vault} onClose={onClose} />)

    fireEvent.click(screen.getByRole('button', { name: 'phaseF.componentsVaultSwitcher.download' }))

    await waitFor(() => expect(commands.vaultDownloadRemote).toHaveBeenCalledWith('uuid-b', null))
    await waitFor(() => expect(onClose).toHaveBeenCalled())
  })

  it('downloads into the picked parent folder', async () => {
    render(<DownloadVaultDialog vault={vault} onClose={vi.fn()} />)

    fireEvent.click(
      screen.getByRole('button', { name: 'phaseF.componentsVaultSwitcher.changeLocation' })
    )
    await screen.findByText('/picked/parent/beta')

    fireEvent.click(screen.getByRole('button', { name: 'phaseF.componentsVaultSwitcher.download' }))

    await waitFor(() =>
      expect(commands.vaultDownloadRemote).toHaveBeenCalledWith('uuid-b', '/picked/parent')
    )
  })

  // The download closes the open vault: edits still in their debounce belong to it, and the
  // in-between screen must hold, as for any switch.
  it('writes pending edits and starts a switch before the download closes the vault', async () => {
    resetVaultSwitchState()
    const order: string[] = []
    registerPendingSave('note-1', () => {
      order.push('flush')
    })
    vi.mocked(commands.vaultDownloadRemote).mockImplementation(async () => {
      order.push(`download while switching to ${getVaultSwitchState().pending?.path}`)
      return {
        success: true,
        vault: downloadedVault('/home/user/Memry/beta')
      }
    })
    render(<DownloadVaultDialog vault={vault} onClose={vi.fn()} />)

    fireEvent.click(screen.getByRole('button', { name: 'phaseF.componentsVaultSwitcher.download' }))

    await waitFor(() => expect(order).toHaveLength(2))
    unregisterPendingSave('note-1')
    expect(order).toEqual(['flush', 'download while switching to /home/user/Memry/beta'])
    expect(getVaultSwitchState().pending).toBeNull()
  })

  // A stale suggestion can name the open vault's folder; main then makes another one. A switch to
  // the open path would not mark the open vault as left, so none starts.
  it('starts no switch when the suggested folder is the open vault', async () => {
    resetVaultSwitchState()
    vi.mocked(commands.vaultGetStatus).mockResolvedValue({
      isOpen: true,
      path: '/home/user/Memry/beta',
      revision: 100,
      isIndexing: false,
      indexProgress: 0,
      error: null
    })
    const pending: unknown[] = []
    vi.mocked(commands.vaultDownloadRemote).mockImplementation(async () => {
      pending.push(getVaultSwitchState().pending)
      return {
        success: true,
        vault: downloadedVault('/home/user/Memry/beta-2')
      }
    })
    const onClose = vi.fn()
    render(<DownloadVaultDialog vault={vault} onClose={onClose} />)
    await waitFor(() => expect(commands.vaultGetStatus).toHaveBeenCalled())
    await new Promise((resolve) => setTimeout(resolve, 0))

    fireEvent.click(screen.getByRole('button', { name: 'phaseF.componentsVaultSwitcher.download' }))

    await waitFor(() => expect(onClose).toHaveBeenCalled())
    expect(pending).toEqual([null])
  })

  it('shows the error and stays open when the download fails', async () => {
    const onClose = vi.fn()
    vi.mocked(commands.vaultDownloadRemote).mockResolvedValue({
      success: false,
      vault: null,
      error: 'disk full'
    })
    render(<DownloadVaultDialog vault={vault} onClose={onClose} />)

    fireEvent.click(screen.getByRole('button', { name: 'phaseF.componentsVaultSwitcher.download' }))

    await screen.findByText('disk full')
    expect(onClose).not.toHaveBeenCalled()
  })
})
