import { commands } from '../../../generated/bindings'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  selectVault: vi.fn(),
  switchVault: vi.fn(),
  moveVault: vi.fn(),
  error: null as string | null,
  status: null as { notMoved?: string } | null,
  vaults: [] as { name: string; path: string }[],
  auth: {
    status: 'unauthenticated',
    email: 'kaan@example.com'
  }
}))

vi.mock('@/lib/telemetry', () => ({ trackTelemetry: vi.fn() }))

vi.mock('@memry/i18n/renderer', () => ({
  useT: () => ({
    t: (key: string) => key,
    i18n: { resolvedLanguage: 'en', language: 'en', changeLanguage: vi.fn() }
  })
}))

vi.mock('@/hooks/use-vault', () => ({
  useVault: () => ({
    selectVault: mocks.selectVault,
    switchVault: mocks.switchVault,
    moveVault: mocks.moveVault,
    isLoading: false,
    error: mocks.error,
    status: mocks.status
  }),
  useVaultList: () => ({ vaults: mocks.vaults, currentVault: null })
}))

vi.mock('@/components/traffic-lights', () => ({
  TrafficLights: () => <div data-testid="traffic-lights" />
}))

vi.mock('@/contexts/auth-context', () => ({
  useAuth: () => ({ state: mocks.auth })
}))

vi.mock('@/pages/settings/setup-wizard', () => ({
  SetupWizard: () => <div data-testid="setup-wizard" />
}))

import { VaultOnboarding } from './vault-onboarding'

const openView = async (name: RegExp): Promise<void> => {
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name }))
  })
}

describe('VaultOnboarding flows', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.auth.status = 'unauthenticated'
    mocks.error = null
    mocks.status = null
    mocks.vaults = []
    mocks.moveVault.mockResolvedValue({ success: true, vault: { path: '/v/Stray' } })
    mocks.selectVault.mockResolvedValue({ success: true, vault: { path: '/x' } })
    const opened = {
      success: true,
      vault: {
        path: '/x',
        name: 'Vault',
        noteCount: 0,
        taskCount: 0,
        lastOpened: '2026-09-01T00:00:00.000Z',
        isDefault: false
      }
    }
    vi.mocked(commands.vaultGetDefaultParent).mockResolvedValue('/Users/k/Documents/Memry')
    vi.mocked(commands.vaultCreate).mockResolvedValue(opened)
    vi.mocked(commands.vaultListAccount).mockResolvedValue([])
    vi.mocked(commands.vaultDownloadRemote).mockResolvedValue(opened)
    vi.mocked(commands.vaultSwitch).mockResolvedValue(opened)
  })

  // #5140: the open refused a folder holding the previous app's data that was never moved.
  describe('a vault whose data was not moved', () => {
    it('offers Move this vault now for the refused folder and moves it', async () => {
      mocks.error = 'not moved yet'
      mocks.status = { notMoved: '/v/Stray' }
      render(<VaultOnboarding />)

      expect(screen.getByRole('alert')).toHaveTextContent('not moved yet')
      expect(screen.getByText('/v/Stray')).toBeInTheDocument()
      await openView(/flow\.moveVaultNow/)

      expect(mocks.moveVault).toHaveBeenCalledWith('/v/Stray')
      expect(mocks.switchVault).not.toHaveBeenCalled()
    })

    it('offers no move for any other refused open', () => {
      mocks.error = 'the previous app is running'
      render(<VaultOnboarding />)

      expect(screen.getByRole('alert')).toHaveTextContent('the previous app is running')
      expect(screen.queryByRole('button', { name: /flow\.moveVaultNow/ })).toBeNull()
    })
  })

  // In Arabic the path's leading "/" is a neutral character and would move to the far end.
  it('lays out a recent vault path left to right whatever the UI direction', () => {
    mocks.vaults = [{ name: 'Personal', path: '/Users/k/Personal' }]
    render(<VaultOnboarding />)

    expect(screen.getByText('/Users/k/Personal')).toHaveAttribute('dir', 'ltr')
  })

  describe('create new vault', () => {
    it('creates <parent>/<name> from the form instead of opening a folder picker', async () => {
      render(<VaultOnboarding />)
      await openView(/createNewVault/)

      const input = await screen.findByPlaceholderText(
        'phaseF.componentsVaultOnboarding.flow.namePlaceholder'
      )
      fireEvent.change(input, { target: { value: 'Personal' } })
      expect(await screen.findByText('/Users/k/Documents/Memry/Personal')).toBeInTheDocument()

      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: /flow\.createVault/ }))
      })

      expect(commands.vaultCreate).toHaveBeenCalledWith('/Users/k/Documents/Memry', 'Personal')
      expect(mocks.selectVault).not.toHaveBeenCalled()
    })

    it('offers to open an existing folder when the name is taken', async () => {
      vi.mocked(commands.vaultCreate).mockResolvedValue({
        success: false,
        vault: null,
        error: 'exists',
        errorCode: 'already-exists'
      })
      render(<VaultOnboarding />)
      await openView(/createNewVault/)

      const input = await screen.findByPlaceholderText(
        'phaseF.componentsVaultOnboarding.flow.namePlaceholder'
      )
      fireEvent.change(input, { target: { value: 'Work' } })
      await waitFor(() =>
        expect(screen.getByRole('button', { name: /flow\.createVault/ })).toBeEnabled()
      )
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: /flow\.createVault/ }))
      })

      expect(screen.getByText(/flow\.errorExists/)).toBeInTheDocument()
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: /flow\.openInstead/ }))
      })
      expect(mocks.selectVault).toHaveBeenCalledWith('/Users/k/Documents/Memry/Work')
    })

    it('blocks names that cannot be a folder before calling main', async () => {
      render(<VaultOnboarding />)
      await openView(/createNewVault/)

      const input = await screen.findByPlaceholderText(
        'phaseF.componentsVaultOnboarding.flow.namePlaceholder'
      )
      fireEvent.change(input, { target: { value: '../escape' } })

      expect(screen.getByText(/flow\.errorInvalidName/)).toBeInTheDocument()
      expect(screen.getByRole('button', { name: /flow\.createVault/ })).toBeDisabled()
    })
  })

  describe('open from sync', () => {
    it('shows the sign-in wizard until the account is unlocked', async () => {
      render(<VaultOnboarding />)
      await openView(/flow\.openFromSync/)

      expect(screen.getByTestId('setup-wizard')).toBeInTheDocument()
      expect(commands.vaultListAccount).not.toHaveBeenCalled()
    })

    it('lists account vaults once signed in and downloads the single chosen one', async () => {
      mocks.auth.status = 'authenticated'
      vi.mocked(commands.vaultListAccount).mockResolvedValue([
        {
          vaultUuid: 'uuid-personal',
          name: 'Personal',
          itemCount: 12,
          createdAt: null,
          localPath: null,
          suggestedPath: '/Users/k/Documents/Memry/personal'
        },
        {
          vaultUuid: 'uuid-work',
          name: 'Work',
          itemCount: 3,
          createdAt: null,
          localPath: null,
          suggestedPath: '/Users/k/Documents/Memry/work'
        }
      ])
      render(<VaultOnboarding />)
      await openView(/flow\.openFromSync/)

      const work = await screen.findByRole('radio', { name: /Work/ })
      expect(screen.getByRole('radio', { name: /Personal/ })).toHaveAttribute(
        'aria-checked',
        'true'
      )
      fireEvent.click(work)
      expect(work).toHaveAttribute('aria-checked', 'true')

      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: /flow\.openVault/ }))
      })

      expect(commands.vaultDownloadRemote).toHaveBeenCalledTimes(1)
      expect(commands.vaultDownloadRemote).toHaveBeenCalledWith(
        'uuid-work',
        '/Users/k/Documents/Memry'
      )
    })

    it('opens the local copy of a vault already on this computer', async () => {
      mocks.auth.status = 'authenticated'
      vi.mocked(commands.vaultListAccount).mockResolvedValue([
        {
          vaultUuid: 'uuid-research',
          name: 'Research',
          itemCount: 5,
          createdAt: null,
          localPath: '/Users/k/Research',
          suggestedPath: '/Users/k/Documents/Memry/research'
        }
      ])
      render(<VaultOnboarding />)
      await openView(/flow\.openFromSync/)

      expect(await screen.findByText(/flow\.onThisComputer/)).toBeInTheDocument()
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: /flow\.openVault/ }))
      })

      expect(commands.vaultSwitch).toHaveBeenCalledWith('/Users/k/Research')
      expect(commands.vaultDownloadRemote).not.toHaveBeenCalled()
    })

    it('sends a fresh account with no vaults to the create form', async () => {
      mocks.auth.status = 'authenticated'
      render(<VaultOnboarding />)
      await openView(/flow\.openFromSync/)

      await act(async () => {
        fireEvent.click(await screen.findByRole('button', { name: /flow\.createCta/ }))
      })

      expect(
        await screen.findByPlaceholderText('phaseF.componentsVaultOnboarding.flow.namePlaceholder')
      ).toBeInTheDocument()
    })
  })
})
