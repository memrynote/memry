import { act, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { commands, events } from '../../generated/bindings'

vi.mock('@memry/i18n/renderer', () => ({ useT: () => ({ t: (key: string) => key }) }))
const vaultMock = vi.hoisted(() => ({ listAccount: vi.fn(), downloadVault: vi.fn() }))
vi.mock('@/hooks/use-vault', () => ({
  useVault: () => ({ downloadVault: vaultMock.downloadVault })
}))
vi.mock('@/services/vault-service', () => ({
  vaultService: { listAccount: vaultMock.listAccount }
}))

const authState = vi.hoisted(() => ({
  status: 'authenticated' as 'unauthenticated' | 'authenticated',
  encryptionState: 'setup-needed' as 'not-required' | 'setup-needed' | 'unlock-needed' | 'ready',
  encryptionPromptOpen: true
}))

vi.mock('./App', () => ({
  default: () => <div data-testid="app-stub" />
}))

vi.mock('./contexts/auth-context', () => ({
  AuthProvider: ({ children }: { children: ReactNode }) => <>{children}</>,
  useAuth: () => ({ state: authState })
}))

vi.mock('./contexts/sync-context', () => ({
  SyncProvider: ({ children }: { children: ReactNode }) => (
    <div data-testid="sync-provider-stub">{children}</div>
  )
}))

vi.mock('./components/sync/encryption-setup-modal', () => ({
  EncryptionSetupModal: () => <div data-testid="encryption-setup-modal-stub" />
}))

vi.mock('./components/writeback-failure-notice', () => ({
  WritebackFailureNotice: () => null
}))

vi.mock('./components/option-rename-unfinished-notice', () => ({
  OptionRenameUnfinishedNotice: () => null
}))

import {
  finishFirstRunWizard,
  startFirstRunWizard
} from './components/onboarding-wizard/first-run-store'
import { MainWindowRoot } from './main-window-root'

describe('MainWindowRoot', () => {
  beforeEach(() => {
    authState.status = 'authenticated'
    authState.encryptionState = 'setup-needed'
    authState.encryptionPromptOpen = true
  })

  afterEach(() => {
    vi.restoreAllMocks()
    act(() => finishFirstRunWizard())
  })

  async function failedResetCheck(signedIn: boolean) {
    const scheduled = { state: 'scheduled' as const, requestId: 'pending', deleteAt: 1 }
    vi.spyOn(commands, 'cloudResetStatus')
      .mockResolvedValueOnce(scheduled)
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce({ state: 'deleting' })
    vi.spyOn(commands, 'accountGetInfo').mockResolvedValue({
      signedIn,
      email: null,
      deviceId: 'registered',
      needsRecoveryConfirmation: false,
      encryptionState: 'ready',
      plan: null
    })
    render(<MainWindowRoot />)
    await userEvent.click(await screen.findByRole('button', { name: 'setup.cloudReset.check' }))
    expect(await screen.findByRole('alert')).toHaveTextContent(
      signedIn ? 'setup.cloudReset.statusError' : 'setup.cloudReset.checkError'
    )
    return screen.queryByRole('button', { name: 'setup.steps.signIn' })
  }

  it('keeps a registered device signed in after an offline reset check', async () => {
    expect(await failedResetCheck(true)).not.toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'setup.cloudReset.check' }))
    expect(await screen.findByText('setup.cloudReset.progress')).toBeVisible()
  })

  it('offers sign-in after a failed check outside a registered session', async () => {
    expect(await failedResetCheck(false)).toBeVisible()
    await userEvent.click(screen.getByRole('button', { name: 'setup.cloudReset.check' }))
    expect(await screen.findByText('setup.cloudReset.progress')).toBeVisible()
  })

  it('keeps the cancellation warning when the reset service cannot be reached', async () => {
    vi.spyOn(commands, 'cloudResetStatus').mockResolvedValue({
      state: 'scheduled',
      requestId: 'pending',
      deleteAt: 1
    })
    vi.spyOn(commands, 'cancelCloudReset').mockRejectedValue(new Error('offline'))
    vi.spyOn(commands, 'accountGetInfo').mockResolvedValue({
      signedIn: false,
      email: null,
      deviceId: null,
      needsRecoveryConfirmation: false,
      encryptionState: 'unlock-needed',
      plan: null
    })
    render(<MainWindowRoot />)
    await userEvent.click(await screen.findByRole('button', { name: 'setup.cloudReset.cancel' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('setup.cloudReset.cancelError')
    expect(screen.getByRole('button', { name: 'setup.steps.signIn' })).toBeVisible()
  })

  it('still offers cancellation after the paid plan expires without opening sync setup', async () => {
    authState.encryptionPromptOpen = false
    authState.encryptionState = 'not-required'
    vi.spyOn(commands, 'cloudResetStatus').mockResolvedValue({
      state: 'scheduled',
      requestId: 'pending',
      deleteAt: Math.floor(Date.now() / 1000) + 3600
    })
    const cancel = vi
      .spyOn(commands, 'cancelCloudReset')
      .mockResolvedValueOnce({ state: 'deleting' })
    render(<MainWindowRoot />)
    await userEvent.click(await screen.findByRole('button', { name: 'setup.cloudReset.cancel' }))
    expect(cancel).toHaveBeenCalledWith('pending')
    expect(await screen.findByText('setup.cloudReset.progress')).toBeVisible()
    expect(screen.queryByText('setup.cloudReset.canceled')).not.toBeInTheDocument()
    expect(screen.queryByTestId('encryption-setup-modal-stub')).not.toBeInTheDocument()
  })

  it('offers a status check and retries cancellation even during first-run recovery', async () => {
    act(() => startFirstRunWizard())
    authState.status = 'unauthenticated'
    const listen = vi
      .spyOn(events.resetCancellationUnconfirmedEvent, 'listen')
      .mockResolvedValue(() => {})
    const pending = {
      state: 'scheduled' as const,
      requestId: 'pending',
      deleteAt: Math.floor(Date.now() / 1000) + 3600
    }
    vi.spyOn(commands, 'cloudResetStatus').mockResolvedValue(pending)
    const cancel = vi
      .spyOn(commands, 'cancelCloudReset')
      .mockResolvedValueOnce(pending)
      .mockResolvedValueOnce({ state: 'none' })
    render(<MainWindowRoot />)
    const message = 'Your key is saved, but cloud deletion may still be scheduled.'
    act(() => {
      for (const [receive] of listen.mock.calls)
        receive({ event: 'reset-cancellation-unconfirmed-event', id: 1, payload: { message } })
    })
    expect(screen.getByRole('alert')).toHaveTextContent(message)
    await userEvent.click(screen.getByRole('button', { name: 'setup.cloudReset.check' }))
    await userEvent.click(await screen.findByRole('button', { name: 'setup.cloudReset.cancel' }))
    expect(cancel).toHaveBeenCalledWith('pending')
    expect(screen.queryByText('setup.cloudReset.canceled')).not.toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'setup.cloudReset.cancel' }))
    expect(await screen.findByText('setup.cloudReset.canceled')).toBeVisible()
  })

  it('lets a signed-in user cancel during onboarding even when the local clock is ahead', async () => {
    act(() => startFirstRunWizard())
    vi.spyOn(commands, 'cloudResetStatus').mockResolvedValue({
      state: 'scheduled',
      requestId: 'first-run',
      deleteAt: Math.floor(Date.now() / 1000) - 600
    })
    const cancel = vi.spyOn(commands, 'cancelCloudReset').mockResolvedValue({ state: 'none' })
    render(<MainWindowRoot />)
    await userEvent.click(await screen.findByRole('button', { name: 'setup.cloudReset.cancel' }))
    expect(cancel).toHaveBeenCalledWith('first-run')
    expect(await screen.findByText('setup.cloudReset.canceled')).toBeVisible()
    expect(screen.queryByTestId('encryption-setup-modal-stub')).not.toBeInTheDocument()
  })

  it('discovers another device’s reset on native resume without a focus change', async () => {
    authState.encryptionPromptOpen = false
    authState.encryptionState = 'not-required'
    const resume = vi.spyOn(events.accountResumedEvent, 'listen').mockResolvedValue(() => {})
    vi.spyOn(commands, 'cloudResetStatus')
      .mockResolvedValueOnce({ state: 'none' })
      .mockResolvedValue({
        state: 'scheduled',
        requestId: 'other-device',
        deleteAt: Math.floor(Date.now() / 1000) + 3600
      })
    render(<MainWindowRoot />)
    await act(async () => {
      for (const [receive] of resume.mock.calls)
        receive({ event: 'account-resumed-event', id: 1, payload: {} })
    })
    expect(await screen.findByRole('button', { name: 'setup.cloudReset.cancel' })).toBeVisible()
  })

  it('offers a fresh vault after key setup without another sign-in or focus change', async () => {
    vi.spyOn(commands, 'cloudResetStatus')
      .mockResolvedValueOnce({ state: 'completed' })
      .mockResolvedValue({ state: 'needsVault' })
    const { rerender } = render(<MainWindowRoot />)
    expect(await screen.findByTestId('encryption-setup-modal-stub')).toBeVisible()
    expect(screen.queryByText('setup.cloudReset.completeDetail')).not.toBeInTheDocument()

    authState.encryptionState = 'ready'
    authState.encryptionPromptOpen = false
    rerender(<MainWindowRoot />)
    expect(screen.queryByText('setup.cloudReset.completeDetail')).not.toBeInTheDocument()
    const create = vi.spyOn(commands, 'createFreshVault').mockResolvedValue('fresh-server-id')
    const fresh = { vaultUuid: 'fresh-server-id', suggestedPath: '/vaults/new' }
    vaultMock.listAccount.mockResolvedValue([{ vaultUuid: 'old' }, fresh])
    vaultMock.downloadVault.mockResolvedValue({ success: true })
    const button = await screen.findByRole('button', {
      name: 'phaseF.componentsVaultOnboarding.createNewVault'
    })
    expect(button).toBeVisible()
    expect(create).not.toHaveBeenCalled()
    await userEvent.click(button)
    expect(create).toHaveBeenCalledWith()
    expect(vaultMock.downloadVault).toHaveBeenCalledWith(fresh)
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  it('mounts EncryptionSetupModal inside SyncProvider and suppresses it during first-run onboarding', () => {
    const { rerender } = render(<MainWindowRoot />)

    const syncProvider = screen.getByTestId('sync-provider-stub')
    const modal = screen.getByTestId('encryption-setup-modal-stub')
    expect(syncProvider).toContainElement(modal)

    act(() => startFirstRunWizard())
    rerender(<MainWindowRoot />)
    expect(screen.queryByTestId('encryption-setup-modal-stub')).not.toBeInTheDocument()

    act(() => finishFirstRunWizard())
    rerender(<MainWindowRoot />)
    expect(screen.getByTestId('encryption-setup-modal-stub')).toBeInTheDocument()

    authState.encryptionPromptOpen = false
    rerender(<MainWindowRoot />)
    expect(screen.queryByTestId('encryption-setup-modal-stub')).not.toBeInTheDocument()
  })
})
