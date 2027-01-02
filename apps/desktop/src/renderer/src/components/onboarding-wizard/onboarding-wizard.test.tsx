import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type * as ImportServiceModule from '@/services/import-service'
import type * as SettingsServiceModule from '@/services/settings-service'

vi.mock('@/lib/telemetry', () => ({ trackTelemetry: vi.fn() }))

const services = vi.hoisted(() => ({
  pickFiles: vi.fn(),
  setGeneralSettings: vi.fn(),
  setFeaturesSettings: vi.fn(),
  setAISettings: vi.fn()
}))
vi.mock('@/services/import-service', async (importOriginal) => {
  const real = await importOriginal<typeof ImportServiceModule>()
  return { ...real, importService: { ...real.importService, pickFiles: services.pickFiles } }
})
vi.mock('@/services/settings-service', async (importOriginal) => {
  const real = await importOriginal<typeof SettingsServiceModule>()
  const { setGeneralSettings, setFeaturesSettings, setAISettings } = services
  return {
    ...real,
    settingsService: {
      ...real.settingsService,
      setGeneralSettings,
      setFeaturesSettings,
      setAISettings
    }
  }
})

vi.mock('@memry/i18n/renderer', () => ({
  useT: () => ({
    t: (key: string) => key,
    i18n: { resolvedLanguage: 'en', language: 'en', changeLanguage: vi.fn() }
  })
}))

const linking = vi.hoisted(() => ({}) as Record<string, ReturnType<typeof vi.fn>>)
vi.mock('@/services/linking-service', () => ({ linkingService: linking }))

vi.mock('@/components/traffic-lights', () => ({
  TrafficLights: () => <div data-testid="traffic-lights" />
}))

const authState = vi.hoisted(() => ({
  status: 'unauthenticated',
  wizardStep: 'idle',
  wizardLinkingSessionId: 'approved',
  wizardVaults: [{ vaultUuid: 'home' }],
  email: '',
  encryptionState: 'not-required' as 'not-required' | 'setup-needed' | 'unlock-needed' | 'ready',
  billingPlan: null as string | null
}))

const authActions = vi.hoisted(() => ({
  setWizardError: vi.fn(),
  dismissEncryptionPrompt: vi.fn(),
  markEncryptionReady: vi.fn(),
  markEncryptionUnlockNeeded: vi.fn(),
  linkViaRecovery: vi.fn()
}))

vi.mock('@/contexts/auth-context', () => ({
  useAuth: () => ({ state: authState, ...authActions })
}))

import { trackTelemetry } from '@/lib/telemetry'
import { authService } from '@/services/auth-service'
import { commands, events, type ImporterMeta } from '../../../../generated/bindings'
import { FirstRunGate } from './first-run-gate'
import { finishFirstRunWizard } from './first-run-store'

// Some steps offer Continue twice (the header hint and an inline button); either moves on.
const press = async (name: RegExp | string): Promise<void> => {
  const [button] = await screen.findAllByRole('button', { name })
  await act(async () => {
    fireEvent.click(button)
  })
}

const toReady = async (): Promise<void> => {
  await press(/welcome\.getStarted/)
  await press(/keys\.continue/) // theme
  await press(/keys\.continue/) // modules
  await press(/keys\.continue/) // import
  await press(/keys\.continue/) // agent
  await press(/keys\.continue/) // storage
}

const importer = (id: string, name: string, label: string): ImporterMeta => ({
  id,
  name,
  descriptionKey: `import.sources.${id}`,
  fileSpec: { label, extensions: [], allowMultiple: true },
  supportsPreview: false,
  accountBased: false
})

const startedCalls = (): unknown[][] =>
  vi.mocked(trackTelemetry).mock.calls.filter(([name]) => name === 'onboarding_started')

const toggle = async (name: string): Promise<void> => {
  await act(async () => {
    fireEvent.click(screen.getByRole('checkbox', { name: new RegExp(name) }))
  })
}

describe('first-run wizard', () => {
  afterEach(() => {
    act(() => finishFirstRunWizard())
  })

  beforeEach(() => {
    vi.clearAllMocks()
    localStorage.clear()
    authState.status = 'unauthenticated'
    authState.wizardStep = 'idle'
    authState.email = ''
    authState.encryptionState = 'not-required'
    authState.billingPlan = null
    vi.mocked(commands.vaultList).mockResolvedValue({
      vaults: [],
      currentVault: null,
      sandbox: { path: '/userData/Sandbox', exists: false }
    })
    vi.mocked(commands.vaultGetDefaultParent).mockResolvedValue('/Users/k/Documents/Memry')
    vi.mocked(commands.vaultCreate).mockResolvedValue({
      success: true,
      vault: {
        path: '/x',
        name: 'Vault',
        noteCount: 0,
        taskCount: 0,
        lastOpened: '2026-09-01T00:00:00.000Z',
        isDefault: false
      }
    })
    services.pickFiles.mockResolvedValue({ canceled: true, filePaths: [] })
    services.setGeneralSettings.mockResolvedValue({ success: true })
    services.setFeaturesSettings.mockResolvedValue({ success: true })
    services.setAISettings.mockResolvedValue({ success: true })
  })

  it.each(['rejected', 'unsuccessful'])(
    'shows the native adapter diagnostic when a returning user download is %s',
    async (failure) => {
      authState.status = 'authenticated'
      authState.email = 'user@example.test'
      vi.mocked(commands.vaultListAccount).mockResolvedValue([
        {
          vaultUuid: 'cloud-vault',
          name: 'My Notes',
          itemCount: 12,
          createdAt: 1,
          localPath: null,
          suggestedPath: '/home/user/Memry/my-notes'
        }
      ])
      vi.mocked(commands.vaultGetDefaultParent).mockResolvedValue('/home/user/Memry')
      const diagnostic = 'This build cannot load SQLite: GLIBC_2.38 not found.'
      if (failure === 'rejected')
        vi.mocked(commands.vaultDownloadRemote).mockRejectedValue(new Error(diagnostic))
      else
        vi.mocked(commands.vaultDownloadRemote).mockResolvedValue({
          success: false,
          vault: null,
          error: diagnostic
        })

      render(<FirstRunGate />)
      await press(/welcome\.signIn/)

      expect(await screen.findByRole('alert')).toHaveTextContent(diagnostic)
      expect(commands.vaultDownloadRemote).toHaveBeenCalledWith('cloud-vault', '/home/user/Memry')
      expect(localStorage.getItem('memry:onboarding:tour:v1')).toBeNull()
    }
  )

  it('retries a returning user’s completion without opening the vault twice', async () => {
    authState.status = 'authenticated'
    vi.mocked(commands.vaultListAccount).mockResolvedValue([
      {
        vaultUuid: 'cloud-vault',
        name: 'Notes',
        itemCount: 12,
        createdAt: 1,
        localPath: '/notes',
        suggestedPath: '/notes'
      }
    ])
    vi.mocked(commands.vaultSwitch).mockResolvedValue({
      success: true,
      vault: {
        path: '/notes',
        name: 'Notes',
        noteCount: 12,
        taskCount: 0,
        lastOpened: '2026-09-01T00:00:00.000Z',
        isDefault: false
      }
    })
    services.setGeneralSettings.mockResolvedValueOnce({ success: false })
    render(<FirstRunGate />)
    await press(/welcome\.signIn/)
    expect(localStorage.getItem('memry:onboarding:tour:v1')).toBeNull()
    expect(await screen.findByRole('alert')).toBeInTheDocument()
    vi.mocked(commands.vaultGetStatus).mockResolvedValue({
      isOpen: true,
      path: '/notes',
      isIndexing: false,
      indexProgress: 100,
      error: null,
      revision: 1
    })
    await press(/button\.retry/)
    expect(localStorage.getItem('memry:onboarding:tour:v1')).toBe('1')
    expect(commands.vaultSwitch).toHaveBeenCalledTimes(1)
    expect(services.setGeneralSettings).toHaveBeenCalledWith({
      onboardingCompleted: true,
      expectedVaultPath: '/notes'
    })
    expect(services.setFeaturesSettings).not.toHaveBeenCalled()
  })

  it('shows why the account vaults could not load', async () => {
    authState.status = 'authenticated'
    authState.email = 'user@example.test'
    vi.mocked(commands.vaultListAccount).mockRejectedValue(
      new Error('The sync server did not answer.')
    )

    render(<FirstRunGate />)
    await press(/welcome\.signIn/)

    expect(await screen.findByRole('alert')).toHaveTextContent('The sync server did not answer.')
  })

  it('shows the selected Linux destination and preserves its permission error', async () => {
    authState.status = 'authenticated'
    authState.email = 'user@example.test'
    vi.mocked(commands.vaultListAccount).mockResolvedValue([
      {
        vaultUuid: 'cloud-a',
        name: 'Alpha',
        itemCount: 1,
        createdAt: 1,
        localPath: null,
        suggestedPath: '/home/domain/user/Memry/alpha'
      },
      {
        vaultUuid: 'cloud-b',
        name: 'Beta',
        itemCount: 1,
        createdAt: 1,
        localPath: null,
        suggestedPath: '/home/domain/user/Memry/beta'
      }
    ])
    vi.mocked(commands.vaultGetDefaultParent).mockResolvedValue('/home/domain/user/Memry')
    linking.pickVaultFolder = vi.fn().mockResolvedValue({ path: '/mnt/work/notes' })
    const diagnostic = 'Cannot create /mnt/work/notes. Choose a folder you can write to.'
    vi.mocked(commands.vaultDownloadRemote).mockResolvedValue({
      success: false,
      vault: null,
      error: diagnostic
    })
    render(<FirstRunGate />)
    await press(/welcome\.signIn/)

    expect(await screen.findByText('/home/domain/user/Memry')).toBeInTheDocument()
    await press(/flow\.change/)
    expect(await screen.findByText('/mnt/work/notes')).toBeInTheDocument()
    await press(/keys\.continue/)

    expect(commands.vaultDownloadRemote).toHaveBeenCalledWith('cloud-a', '/mnt/work/notes')
    expect(await screen.findByRole('alert')).toHaveTextContent(diagnostic)
  })

  it.each(['linking-pending', 'linking-vault-picker'])(
    'keeps the first-run account step open during %s finalization, but allows Back after failure',
    async (step) => {
      authState.wizardStep = step
      const native = Promise.withResolvers<never>()
      linking.completeLinkingQr = vi.fn().mockResolvedValue({ success: true })
      linking.finalizeLinkingQr = vi.fn().mockReturnValue(native.promise)
      linking.pickVaultFolder = vi.fn().mockResolvedValue({ path: '/chosen' })
      linking.finalizeVaultChoice = vi.fn().mockReturnValue(native.promise)
      render(<FirstRunGate />)
      await press(/welcome\.signIn/)
      if (step === 'linking-vault-picker') {
        await press(/vaultPickerChooseFolder/)
        await press(/vaultPickerConfirm/)
      }
      expect(await screen.findByText('setup.linking.finishing')).toBeVisible()
      fireEvent.keyDown(window, { key: 'Escape' })
      expect(screen.getByText('setup.linking.finishing')).toBeVisible()
      expect(screen.queryByRole('button', { name: /keys\.back/ })).not.toBeInTheDocument()

      await act(async () => native.reject(new Error('Link failed')))
      await press(/keys\.back/)
      expect(screen.getByRole('button', { name: /welcome\.signIn/ })).toBeVisible()
    }
  )

  it('lists the account vaults once a QR link finalizes, after an empty first read', async () => {
    authState.status = 'authenticated'
    authState.email = 'user@example.test'
    // The link answers before its finalize stores the device's keys: the first read is the
    // empty cache, and the list exists only after `sync:linking-finalized` (#7420).

    const cloud = (vaultUuid: string, name: string) => ({
      vaultUuid,
      name,
      itemCount: 3,
      createdAt: 1,
      localPath: null,
      suggestedPath: `/home/user/Memry/${name}`
    })
    vi.mocked(commands.vaultListAccount)
      .mockResolvedValueOnce([])
      .mockResolvedValue([cloud('cloud-a', 'Alpha'), cloud('cloud-b', 'Beta')])
    render(<FirstRunGate />)
    await press(/welcome\.signIn/)
    expect(await screen.findByText(/vault\.noVaults/)).toBeInTheDocument()

    await act(async () => {
      const [[finalized]] = vi.mocked(events.syncLinkingFinalizedEvent.listen).mock.calls
      finalized({
        event: 'sync-linking-finalized-event',
        id: 1,
        payload: { deviceId: 'device-b', error: null }
      })
    })

    expect(await screen.findByText('Alpha')).toBeInTheDocument()
    expect(screen.getByText('Beta')).toBeInTheDocument()
    expect(screen.queryByText(/vault\.noVaults/)).not.toBeInTheDocument()
  })

  it('reads the account vaults again from the empty state', async () => {
    authState.status = 'authenticated'
    authState.email = 'user@example.test'
    vi.mocked(commands.vaultListAccount).mockResolvedValue([])
    render(<FirstRunGate />)
    await press(/welcome\.signIn/)
    expect(await screen.findByText(/vault\.noVaults/)).toBeInTheDocument()

    await press(/vault\.retry/)

    expect(commands.vaultListAccount).toHaveBeenCalledTimes(2)
  })

  it('offers the Obsidian vaults and installed apps this computer has', async () => {
    vi.mocked(commands.onboardingDetectSources).mockResolvedValue({
      obsidianVaults: [{ name: 'Research', path: '/Users/k/Research' }],
      installedApps: ['bear']
    })
    vi.mocked(commands.importList).mockResolvedValue([
      importer('bear', 'Bear', 'Bear export'),
      importer('evernote', 'Evernote', 'Evernote export')
    ])
    render(<FirstRunGate />)
    await press(/welcome\.getStarted/)
    await press(/keys\.continue/) // theme
    await press(/keys\.continue/) // modules

    expect(await screen.findByText('/Users/k/Research')).toBeInTheDocument()
    // Installed apps are featured; the rest wait under "Other apps".
    expect(screen.getByRole('checkbox', { name: /Bear/ })).toBeInTheDocument()
    expect(screen.queryByRole('checkbox', { name: /Evernote/ })).not.toBeInTheDocument()
  })

  it('picks an app export through the import service and imports it once the vault opens', async () => {
    vi.mocked(commands.onboardingDetectSources).mockResolvedValue({
      obsidianVaults: [],
      installedApps: ['bear']
    })
    vi.mocked(commands.importList).mockResolvedValue([importer('bear', 'Bear', 'Bear export')])
    services.pickFiles.mockResolvedValue({ canceled: false, filePaths: ['/Users/k/bear.zip'] })
    render(<FirstRunGate />)
    await press(/welcome\.getStarted/)
    await press(/keys\.continue/) // theme
    await press(/keys\.continue/) // modules
    await act(async () => {
      fireEvent.click(await screen.findByRole('checkbox', { name: /Bear/ }))
    })

    expect(services.pickFiles).toHaveBeenCalledWith(
      expect.objectContaining({ label: 'Bear export', extensions: [], allowMultiple: true })
    )
    await press(/keys\.continue/) // import
    await press(/keys\.continue/) // agent
    await press(/keys\.continue/) // storage
    await press(/ready\.open/)

    await waitFor(() =>
      expect(commands.importStart).toHaveBeenCalledWith(
        expect.objectContaining({ importerId: 'bear', sourcePaths: ['/Users/k/bear.zip'] })
      )
    )
  })

  it('preselects the agent the bindings found ready', async () => {
    vi.mocked(commands.onboardingDetectAgents).mockResolvedValue([
      { backend: 'claude_cli', state: 'missing', version: null },
      { backend: 'codex_cli', state: 'found', version: '0.130.0' },
      { backend: 'antigravity_cli', state: 'outdated', version: '1.0.0' },
      { backend: 'local_openai_compatible', state: 'not_running', version: null }
    ])
    render(<FirstRunGate />)
    await press(/welcome\.getStarted/)
    await press(/keys\.continue/) // theme
    await press(/keys\.continue/) // modules
    await press(/keys\.continue/) // import

    await waitFor(() =>
      expect(screen.getByRole('radio', { name: /codex_cli/ })).toHaveAttribute(
        'aria-checked',
        'true'
      )
    )
    expect(screen.getByRole('radio', { name: /claude_cli/ })).toHaveAttribute(
      'aria-checked',
      'false'
    )
  })

  it('keeps the chosen Obsidian import for A when a switch interrupts Retry', async () => {
    let current = '/x'
    const pending = Promise.withResolvers<{ success: boolean }>()
    services.setFeaturesSettings
      .mockResolvedValueOnce({ success: false })
      .mockReturnValueOnce(pending.promise)
    services.setGeneralSettings.mockImplementation(async ({ expectedVaultPath }) => ({
      success: !expectedVaultPath || expectedVaultPath === current
    }))
    vi.mocked(commands.vaultGetStatus).mockImplementation(async () => ({
      isOpen: true,
      path: current,
      isIndexing: false,
      indexProgress: 100,
      error: null,
      revision: 1
    }))
    vi.mocked(commands.onboardingDetectSources).mockResolvedValue({
      obsidianVaults: [{ name: 'Research', path: '/Users/k/Research' }],
      installedApps: []
    })
    render(<FirstRunGate />)
    await press(/welcome\.getStarted/)
    await press(/keys\.continue/) // theme
    await press(/keys\.continue/) // modules
    await act(async () => {
      fireEvent.click(await screen.findByRole('checkbox', { name: /Research/ }))
    })
    await press(/keys\.continue/) // import
    await press(/keys\.continue/) // agent
    await press(/keys\.continue/) // storage
    await press(/ready\.open/)

    await press(/button\.retry/)
    current = '/other'
    await act(async () => pending.resolve({ success: true }))
    expect(localStorage.getItem('memry:onboarding:tour:v1')).toBeNull()
    expect(commands.importStart).not.toHaveBeenCalled()
    expect(screen.getByRole('alert')).toBeInTheDocument()

    current = '/x'
    await press(/button\.retry/)
    expect(commands.importStart).toHaveBeenCalledTimes(1)
    expect(localStorage.getItem('memry:onboarding:tour:v1')).toBe('1')
    await waitFor(() =>
      expect(commands.importStart).toHaveBeenCalledWith({
        expectedVaultPath: '/x',
        importId: expect.any(String),
        importerId: 'markdown',
        sourcePaths: ['/Users/k/Research'],
        options: null
      })
    )
    const [openAt] = vi.mocked(commands.vaultCreate).mock.invocationCallOrder
    expect(vi.mocked(commands.importStart).mock.invocationCallOrder[0]).toBeGreaterThan(openAt)
  })

  it('sends no onboarding event while the wizard shows, before the metrics choice', async () => {
    render(<FirstRunGate />)
    await toReady()

    expect(screen.getByRole('switch', { name: /ready\.metrics/ })).toBeInTheDocument()
    expect(trackTelemetry).not.toHaveBeenCalled()
  })

  it('sends onboarding_started once, after metrics are turned on and the vault opens', async () => {
    render(<FirstRunGate />)
    await toReady()
    await press(/ready\.open/)

    await waitFor(() =>
      expect(trackTelemetry).toHaveBeenCalledWith('onboarding_completed', expect.anything())
    )
    expect(startedCalls()).toEqual([
      ['onboarding_started', { surface: 'onboarding', action: 'wizard' }]
    ])
    const [consentAt] = vi.mocked(commands.telemetrySetEnabled).mock.invocationCallOrder
    const [openAt] = vi.mocked(commands.vaultCreate).mock.invocationCallOrder
    const startedAt = vi
      .mocked(trackTelemetry)
      .mock.calls.findIndex(([name]) => name === 'onboarding_started')
    expect(commands.telemetrySetEnabled).toHaveBeenCalledWith(true)
    expect(vi.mocked(trackTelemetry).mock.invocationCallOrder[startedAt]).toBeGreaterThan(
      Math.max(consentAt, openAt)
    )
  })

  it('keeps the draft after a failed save and retries only in the vault it created', async () => {
    services.setFeaturesSettings.mockResolvedValueOnce({ success: false })
    render(<FirstRunGate />)
    await toReady()
    await press(/ready\.open/)

    expect(localStorage.getItem('memry:onboarding:tour:v1')).toBeNull()
    expect(screen.getByRole('alert')).toBeInTheDocument()
    expect(trackTelemetry).not.toHaveBeenCalled()
    const status = { isOpen: true, isIndexing: false, indexProgress: 100, error: null }
    vi.mocked(commands.vaultGetStatus)
      .mockResolvedValueOnce({ ...status, path: '/other', revision: 1 })
      .mockResolvedValue({ ...status, path: '/x', revision: 2 })
    await press(/button\.retry/)
    expect(services.setFeaturesSettings).toHaveBeenCalledTimes(1)
    expect(localStorage.getItem('memry:onboarding:tour:v1')).toBeNull()

    await press(/button\.retry/)
    expect(commands.vaultCreate).toHaveBeenCalledTimes(1)
    expect(services.setFeaturesSettings).toHaveBeenCalledTimes(2)
    expect(localStorage.getItem('memry:onboarding:tour:v1')).toBe('1')
    expect(startedCalls()).toHaveLength(1)
  })

  it('stores the metrics choice before the vault opens, and marks onboarding complete', async () => {
    render(<FirstRunGate />)
    await toReady()
    await act(async () => {
      fireEvent.click(screen.getByRole('switch', { name: /ready\.metrics/ }))
    })
    await press(/ready\.open/)

    await waitFor(() =>
      expect(services.setGeneralSettings).toHaveBeenCalledWith({
        onboardingCompleted: true,
        expectedVaultPath: '/x'
      })
    )
    expect(commands.telemetrySetEnabled).toHaveBeenCalledWith(false)
    const [consentAt] = vi.mocked(commands.telemetrySetEnabled).mock.invocationCallOrder
    const [openAt] = vi.mocked(commands.vaultCreate).mock.invocationCallOrder
    expect(consentAt).toBeLessThan(openAt)
    expect(localStorage.getItem('memry:onboarding:star:v1')).toBe('pending')
    // Metrics off: the wizard never says it started.
    expect(startedCalls()).toEqual([])
  })

  it('shows the vault picker, not the wizard, when this computer already knows a vault', async () => {
    vi.mocked(commands.vaultList).mockResolvedValue({
      vaults: [
        {
          path: '/Users/k/Notes',
          name: 'Notes',
          noteCount: 0,
          taskCount: 0,
          lastOpened: '2026-09-01T00:00:00.000Z',
          isDefault: false
        }
      ],
      currentVault: null,
      sandbox: { path: '/userData/Sandbox', exists: false }
    })
    render(<FirstRunGate />)
    expect(await screen.findByRole('button', { name: /createNewVault/ })).toBeInTheDocument()
    expect(screen.queryByText('onboardingWizard.welcome.getStarted')).not.toBeInTheDocument()
  })

  it('writes the chosen modules into the new vault and skips AI setup when AI is off', async () => {
    render(<FirstRunGate />)

    await press(/welcome\.getStarted/)
    await press(/keys\.continue/) // theme
    await toggle('modules\\.tasks')
    await toggle('modules\\.ai')
    await press(/keys\.continue/) // modules
    await press(/keys\.continue/) // import: nothing picked
    // AI off: no agent step, straight to storage.
    expect(screen.getByText('onboardingWizard.storage.title')).toBeInTheDocument()
    await press(/keys\.continue/)

    await screen.findByText('/Users/k/Documents/Memry/onboardingWizard.preview.notesName')
    expect(screen.queryByText('onboardingWizard.ready.modelTitle')).not.toBeInTheDocument()
    await press(/ready\.open/)

    expect(commands.vaultCreate).toHaveBeenCalledWith(
      '/Users/k/Documents/Memry',
      'onboardingWizard.preview.notesName'
    )
    await waitFor(() =>
      expect(services.setFeaturesSettings).toHaveBeenCalledWith(
        expect.objectContaining({ tasks: false, journal: true, expectedVaultPath: '/x' })
      )
    )
    expect(services.setAISettings).toHaveBeenCalledWith({ enabled: false, expectedVaultPath: '/x' })
    expect(services.setGeneralSettings).toHaveBeenCalledWith(
      expect.objectContaining({ theme: expect.anything(), expectedVaultPath: '/x' })
    )
    expect(commands.aiLoadModel).not.toHaveBeenCalled()
    // The wizard replaces the sidebar tour.
    expect(localStorage.getItem('memry:onboarding:tour:v1')).toBe('1')
  })

  it('shows the focused module in the stage window, and Home once that module is off', async () => {
    render(<FirstRunGate />)
    await press(/welcome\.getStarted/)
    await press(/keys\.continue/) // theme

    await act(async () => {
      fireEvent.focus(screen.getByRole('checkbox', { name: /modules\.calendar/ }))
    })
    expect(screen.getByText('onboardingWizard.preview.allDay')).toBeInTheDocument()

    await toggle('modules\\.calendar') // focuses the row and turns it off
    expect(screen.queryByText('onboardingWizard.preview.allDay')).not.toBeInTheDocument()
    expect(screen.getByText('onboardingWizard.preview.homeGreeting')).toBeInTheDocument()
  })

  it('applies a theme picked from More themes even when the Light card is selected', async () => {
    render(<FirstRunGate />)
    await press(/welcome\.getStarted/)
    await act(async () => {
      fireEvent.click(screen.getByRole('radio', { name: /theme\.light/ }))
    })

    const trigger = screen.getByRole('button', { name: /theme\.moreNone/ })
    await act(async () => {
      fireEvent.pointerDown(trigger, { button: 0, ctrlKey: false, pointerType: 'mouse' })
    })
    await act(async () => {
      fireEvent.click(await screen.findByRole('menuitem', { name: /Nord/ }))
    })

    expect(document.documentElement.getAttribute('data-color-theme')).toBe('nord')
    // Nord has no Warm side, so the light choice moves to White.
    expect(screen.getByRole('radio', { name: /theme\.white/ })).toHaveAttribute(
      'aria-checked',
      'true'
    )
  })

  it('keeps an existing Memry vault’s own settings when the user opens that folder', async () => {
    linking.pickVaultFolder = vi.fn().mockResolvedValue({ path: '/Users/k/Old' })
    vi.mocked(commands.onboardingIsMemryVault).mockResolvedValue(true)
    vi.mocked(commands.vaultSelect).mockResolvedValue({
      success: true,
      vault: {
        path: '/Users/k/Old',
        name: 'Vault',
        noteCount: 0,
        taskCount: 0,
        lastOpened: '2026-09-01T00:00:00.000Z',
        isDefault: false
      }
    })
    render(<FirstRunGate />)

    await press(/welcome\.getStarted/)
    await press(/keys\.continue/)
    await press(/keys\.continue/)
    await press(/keys\.continue/)
    await press(/keys\.continue/) // agent
    await press(/keys\.continue/) // storage
    await press(/ready\.useExisting/)
    await screen.findByText('onboardingWizard.ready.existingFolderHint')
    await press(/ready\.open/)

    await waitFor(() => expect(commands.vaultSelect).toHaveBeenCalledWith('/Users/k/Old'))
    expect(commands.onboardingIsMemryVault).toHaveBeenCalledWith('/Users/k/Old')
    expect(services.setFeaturesSettings).not.toHaveBeenCalled()
    expect(services.setAISettings).not.toHaveBeenCalled()
    expect(services.setGeneralSettings.mock.calls).toEqual([
      [{ onboardingCompleted: true, expectedVaultPath: '/Users/k/Old' }]
    ])
  })

  it('keeps the user on RecoveryStep when pressing Escape instead of looping back into PlanStep', async () => {
    const words = Array.from({ length: 24 }, (_, i) => `word${i + 1}`)
    authState.status = 'authenticated'
    authState.email = 'paid@example.test'
    authState.encryptionState = 'setup-needed'
    authState.billingPlan = 'pro'
    const beginSpy = vi
      .spyOn(authService, 'beginEncryptionSetup')
      .mockResolvedValue({ success: true, phrase: words.join(' ') })
    const cancelSpy = vi
      .spyOn(authService, 'cancelEncryptionSetup')
      .mockResolvedValue({ success: true })

    try {
      render(<FirstRunGate />)
      await press(/welcome\.getStarted/)
      await press(/keys\.continue/) // theme
      await press(/keys\.continue/) // modules
      await press(/keys\.continue/) // import
      await press(/keys\.continue/) // agent
      await act(async () => {
        fireEvent.click(screen.getByRole('radio', { name: /storage\.sync/ }))
      })
      await press(/keys\.continue/) // storage -> account -> recovery

      expect(await screen.findByTestId('onboarding-recovery-step')).toBeInTheDocument()
      await waitFor(() => expect(beginSpy).toHaveBeenCalledTimes(1))
      expect(screen.queryByRole('button', { name: /keys\.back/ })).not.toBeInTheDocument()

      await act(async () => {
        fireEvent.keyDown(window, { key: 'Escape' })
      })

      expect(screen.getByTestId('onboarding-recovery-step')).toBeInTheDocument()
      expect(beginSpy).toHaveBeenCalledTimes(1)
      expect(cancelSpy).not.toHaveBeenCalled()
    } finally {
      beginSpy.mockRestore()
      cancelSpy.mockRestore()
    }
  })
})
