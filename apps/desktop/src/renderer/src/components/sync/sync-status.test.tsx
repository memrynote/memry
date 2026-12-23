import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { toast } from 'sonner'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { VaultBindingState } from '@memry/contracts/ipc-sync-ops'

import { Cloud } from '@/lib/icons'
import { SyncStatus } from './sync-status'

const sync = vi.hoisted(() => ({
  vaultBinding: { status: 'bound' } as VaultBindingState,
  resolveVaultBinding: vi.fn(async () => {}),
  openVaultBindingPrompt: vi.fn()
}))

const status = vi.hoisted(() => ({ overrides: {} as Record<string, unknown> }))
const auth = vi.hoisted(() => {
  const state: { status: string; encryptionState: string } = {
    status: 'authenticated',
    encryptionState: 'ready'
  }
  return {
    state,
    resetAuthState: vi.fn(),
    openEncryptionPrompt: vi.fn()
  }
})
const repairDeviceKeys = vi.hoisted(() => vi.fn())

vi.mock('sonner', () => ({ toast: { info: vi.fn(), error: vi.fn() } }))

vi.mock('@/services/sync-account-service', () => ({
  syncAccountService: { repairDeviceKeys }
}))

vi.mock('@/contexts/auth-context', () => ({
  useAuth: () => auth
}))

vi.mock('@memry/i18n/renderer', () => ({
  useT: () => ({ t: (key: string) => key })
}))

vi.mock('@/contexts/sync-context', () => ({
  useSyncOptional: () => sync
}))

vi.mock('@/hooks/use-sync-status', () => ({
  useSyncStatus: () => ({
    status: 'idle',
    label: 'Synced',
    lastSyncLabel: 'now',
    dotColor: 'bg-green-500',
    IconComponent: Cloud,
    isAnimating: false,
    hasIssues: false,
    pendingCount: 0,
    localOnlyCount: 0,
    error: null,
    sessionExpired: false,
    clockSkewDetected: false,
    initialSyncProgress: null,
    syncActivity: { pushCount: 0, pullCount: 0 },
    triggerSync: vi.fn(),
    pause: vi.fn(),
    resume: vi.fn(),
    clearError: vi.fn(),
    deviceKeysMissing: false,
    encryptionState: 'ready',
    ...status.overrides
  })
}))

async function openPopover(
  onOpenSettings: () => void = vi.fn()
): Promise<ReturnType<typeof userEvent.setup>> {
  const user = userEvent.setup()
  render(<SyncStatus onOpenSettings={onOpenSettings} iconOnly />)
  await user.click(
    screen.getByRole('button', { name: 'phaseF.componentsSyncSyncStatus.statusLabel' })
  )
  return user
}

describe('SyncStatus vault binding', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    auth.state.encryptionState = 'ready'
    status.overrides = {}
  })

  it('offers to start syncing a vault kept on this device', async () => {
    sync.vaultBinding = { status: 'local-only' }
    const user = await openPopover()

    expect(screen.getByText('vault.binding.status.localOnly')).toBeTruthy()
    expect(screen.queryByText('Sync Now')).toBeNull()
    await user.click(screen.getByRole('button', { name: 'vault.binding.status.startSync' }))
    expect(sync.resolveVaultBinding).toHaveBeenCalledWith('sync')
  })

  it('reopens the prompt for a vault still waiting on a decision', async () => {
    sync.vaultBinding = { status: 'needs-decision', accountVaultCount: 0, mergeTarget: null }
    const user = await openPopover()

    await user.click(screen.getByRole('button', { name: 'vault.binding.status.choose' }))
    expect(sync.openVaultBindingPrompt).toHaveBeenCalled()
  })

  it('explains another account’s vault and offers no action', async () => {
    sync.vaultBinding = { status: 'foreign' }
    await openPopover()

    expect(screen.getByText('vault.binding.status.foreign')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'vault.binding.status.startSync' })).toBeNull()
    expect(screen.queryByText('Sync Now')).toBeNull()
  })

  it('keeps the regular actions for a bound vault', async () => {
    sync.vaultBinding = { status: 'bound' }
    await openPopover()

    expect(screen.getByText('Sync Now')).toBeTruthy()
  })
})

// #2866: pushes aborted for want of device keys while the popover said Synced.
describe('SyncStatus with device keys missing', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    sync.vaultBinding = { status: 'bound' }
    status.overrides = {
      status: 'error',
      label: 'account.sync.statuses.deviceKeysMissing',
      hasIssues: true,
      error: 'Changes on this device are not uploading.',
      deviceKeysMissing: true
    }
  })

  it('repairs in place and keeps the session when the keys are restored', async () => {
    repairDeviceKeys.mockResolvedValue({ status: 'repaired' })
    const onOpenSettings = vi.fn()
    const user = await openPopover(onOpenSettings)

    expect(screen.getAllByText('account.sync.statuses.deviceKeysMissing').length).toBeGreaterThan(0)
    expect(screen.queryByText('Retry')).toBeNull()
    await user.click(
      screen.getByRole('button', { name: 'phaseF.componentsSyncSyncStatus.repairDeviceKeys' })
    )

    expect(repairDeviceKeys).toHaveBeenCalled()
    expect(auth.resetAuthState).not.toHaveBeenCalled()
    expect(onOpenSettings).not.toHaveBeenCalled()
  })

  it('disables Repair while a repair runs', async () => {
    let finish: (value: { status: 'repaired' }) => void = () => {}
    repairDeviceKeys.mockReturnValue(new Promise((resolve) => (finish = resolve)))
    const user = await openPopover()
    const button = screen.getByRole('button', {
      name: 'phaseF.componentsSyncSyncStatus.repairDeviceKeys'
    })

    await user.click(button)
    expect((button as HTMLButtonElement).disabled).toBe(true)
    await user.click(button)
    expect(repairDeviceKeys).toHaveBeenCalledTimes(1)

    finish({ status: 'repaired' })
    await vi.waitFor(() => expect((button as HTMLButtonElement).disabled).toBe(false))
  })

  it('keeps the session and explains why sync did not start', async () => {
    repairDeviceKeys.mockResolvedValue({ status: 'sync-not-started', reason: 'entitlement' })
    const onOpenSettings = vi.fn()
    const user = await openPopover(onOpenSettings)

    await user.click(
      screen.getByRole('button', { name: 'phaseF.componentsSyncSyncStatus.repairDeviceKeys' })
    )

    expect(toast.info).toHaveBeenCalledWith(
      'phaseF.componentsSyncSyncStatus.syncNotStarted.entitlement',
      expect.anything()
    )
    expect(auth.resetAuthState).not.toHaveBeenCalled()
    expect(onOpenSettings).not.toHaveBeenCalled()
  })

  it('tells the user to restart when sync could not start after the repair', async () => {
    repairDeviceKeys.mockResolvedValue({ status: 'sync-not-started', reason: 'unavailable' })
    const user = await openPopover()

    await user.click(
      screen.getByRole('button', { name: 'phaseF.componentsSyncSyncStatus.repairDeviceKeys' })
    )

    expect(toast.info).toHaveBeenCalledWith(
      'phaseF.componentsSyncSyncStatus.syncNotStarted.unavailable-restart',
      expect.anything()
    )
  })

  it('sends the user to sign in when main signed the device out', async () => {
    repairDeviceKeys.mockResolvedValue({ status: 'sign-in-required' })
    const onOpenSettings = vi.fn()
    const user = await openPopover(onOpenSettings)

    await user.click(
      screen.getByRole('button', { name: 'phaseF.componentsSyncSyncStatus.repairDeviceKeys' })
    )

    expect(auth.resetAuthState).toHaveBeenCalled()
    expect(onOpenSettings).toHaveBeenCalled()
  })

  it('opens the encryption setup prompt when repair reports encryption-setup-required', async () => {
    repairDeviceKeys.mockResolvedValue({
      status: 'sync-not-started',
      reason: 'encryption-setup-required'
    })
    const user = await openPopover()

    await user.click(
      screen.getByRole('button', { name: 'phaseF.componentsSyncSyncStatus.repairDeviceKeys' })
    )

    expect(auth.openEncryptionPrompt).toHaveBeenCalledTimes(1)
    expect(toast.info).toHaveBeenCalledWith(
      'phaseF.componentsSyncSyncStatus.syncNotStarted.encryption-setup-required',
      expect.anything()
    )
  })
})

describe('SyncStatus encryption setup states', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    sync.vaultBinding = { status: 'bound' }
    status.overrides = {
      status: 'local_only',
      label: 'account.sync.statuses.setupRequired',
      dotColor: 'bg-amber-500'
    }
  })

  it('renders warning badge and EncryptionSetupPanel for setup-needed and opens the setup modal', async () => {
    auth.state.encryptionState = 'setup-needed'
    const user = await openPopover()

    expect(screen.getByTestId('dock-badge')).toHaveAttribute('data-tone', 'warning')
    expect(screen.getByTestId('sync-popover-encryption-setup')).toBeInTheDocument()
    expect(screen.getByText('encryptionSetup.popover.setupDescription')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'encryptionSetup.popover.setupAction' }))
    expect(auth.openEncryptionPrompt).toHaveBeenCalledTimes(1)
  })

  it('renders unlock copy and opens the setup modal for unlock-needed', async () => {
    auth.state.encryptionState = 'unlock-needed'
    status.overrides = {
      status: 'local_only',
      label: 'account.sync.statuses.unlockRequired',
      dotColor: 'bg-amber-500'
    }
    const user = await openPopover()

    expect(screen.getByTestId('dock-badge')).toHaveAttribute('data-tone', 'warning')
    expect(screen.getByText('encryptionSetup.popover.unlockDescription')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'encryptionSetup.popover.unlockAction' }))
    expect(auth.openEncryptionPrompt).toHaveBeenCalledTimes(1)
  })

  it('shows unpaid upsell instead of vault binding panel for free accounts', async () => {
    auth.state.encryptionState = 'not-required'
    sync.vaultBinding = { status: 'needs-decision', accountVaultCount: 0, mergeTarget: null }
    status.overrides = { status: 'idle', label: 'account.sync.statuses.localOnly' }
    await openPopover()

    expect(screen.queryByTestId('dock-badge')).not.toBeInTheDocument()
    expect(screen.getByText('account.sync.upsell.description')).toBeInTheDocument()
    expect(screen.queryByText('vault.binding.status.needsDecision')).not.toBeInTheDocument()
  })
})
