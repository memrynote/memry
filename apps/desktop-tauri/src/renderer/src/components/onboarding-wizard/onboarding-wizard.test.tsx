import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type * as ImportServiceModule from '@/services/import-service'
import type * as SettingsServiceModule from '@/services/settings-service'

vi.mock('@/lib/telemetry', () => ({ trackTelemetry: vi.fn() }))

/** The picker and the wizard's settings writes go through the services, never `window.api`. */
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
  email: '',
  encryptionState: 'not-required' as 'not-required' | 'setup-needed' | 'unlock-needed' | 'ready',
  billingPlan: null as string | null
}))

const authActions = vi.hoisted(() => ({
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
import { commands, type ImporterMeta } from '../../../../generated/bindings'
import { FirstRunGate } from './first-run-gate'
import { finishFirstRunWizard } from './first-run-store'

type Mocked = Record<string, ReturnType<typeof vi.fn>>
const api = window.api as unknown as Record<string, Mocked>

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
    api.vault.getAll = vi.fn().mockResolvedValue({ vaults: [], currentVault: null })
    api.vault.getDefaultParent = vi.fn().mockResolvedValue('/Users/k/Documents/Memry')
    api.vault.create = vi.fn().mockResolvedValue({ success: true, vault: { path: '/x' } })
    // The import list, the picker, the import runs and agent detection go through the services and
    // bindings, never the not-ported `window.api`: a call there would throw and crash the boundary.
    delete api.import
    delete api.onboarding
    services.pickFiles.mockResolvedValue({ canceled: true, filePaths: [] })
    services.setGeneralSettings.mockResolvedValue({ success: true })
    services.setFeaturesSettings.mockResolvedValue({ success: true })
    services.setAISettings.mockResolvedValue({ success: true })
    delete api.settings
  })

  it.each(['rejected', 'unsuccessful'])(
    'shows the native adapter diagnostic when a returning user download is %s',
    async (failure) => {
      authState.status = 'authenticated'
      authState.email = 'user@example.test'
      api.vault.listAccount = vi.fn().mockResolvedValue([
        {
          vaultUuid: 'cloud-vault',
          name: 'My Notes',
          itemCount: 12,
          createdAt: 1,
          localPath: null,
          suggestedPath: '/home/user/Memry/my-notes'
        }
      ])
      api.vault.getDefaultParent.mockResolvedValue('/home/user/Memry')
      const diagnostic = 'This build cannot load SQLite: GLIBC_2.38 not found.'
      api.vault.downloadRemote =
        failure === 'rejected'
          ? vi.fn().mockRejectedValue(new Error(diagnostic))
          : vi.fn().mockResolvedValue({ success: false, vault: null, error: diagnostic })

      render(<FirstRunGate />)
      await press(/welcome\.signIn/)

      expect(await screen.findByRole('alert')).toHaveTextContent(diagnostic)
      expect(api.vault.downloadRemote).toHaveBeenCalledWith('cloud-vault', '/home/user/Memry')
      expect(localStorage.getItem('memry:onboarding:tour:v1')).toBeNull()
    }
  )

  it('shows why the account vaults could not load', async () => {
    authState.status = 'authenticated'
    authState.email = 'user@example.test'
    api.vault.listAccount = vi.fn().mockRejectedValue(new Error('The sync server did not answer.'))

    render(<FirstRunGate />)
    await press(/welcome\.signIn/)

    expect(await screen.findByRole('alert')).toHaveTextContent('The sync server did not answer.')
  })

  it('shows the selected Linux destination and preserves its permission error', async () => {
    authState.status = 'authenticated'
    authState.email = 'user@example.test'
    api.vault.listAccount = vi.fn().mockResolvedValue([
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
    api.vault.getDefaultParent.mockResolvedValue('/home/domain/user/Memry')
    linking.pickVaultFolder = vi.fn().mockResolvedValue({ path: '/mnt/work/notes' })
    const diagnostic = 'Cannot create /mnt/work/notes. Choose a folder you can write to.'
    api.vault.downloadRemote = vi
      .fn()
      .mockResolvedValue({ success: false, vault: null, error: diagnostic })
    render(<FirstRunGate />)
    await press(/welcome\.signIn/)

    expect(await screen.findByText('/home/domain/user/Memry')).toBeInTheDocument()
    await press(/flow\.change/)
    expect(await screen.findByText('/mnt/work/notes')).toBeInTheDocument()
    await press(/keys\.continue/)

    expect(api.vault.downloadRemote).toHaveBeenCalledWith('cloud-a', '/mnt/work/notes')
    expect(await screen.findByRole('alert')).toHaveTextContent(diagnostic)
  })

  it('lists the account vaults once a QR link finalizes, after an empty first read', async () => {
    authState.status = 'authenticated'
    authState.email = 'user@example.test'
    // The link answers before its finalize stores the device's keys: the first read is the
    // empty cache, and the list exists only after `sync:linking-finalized` (#7420).
    let finalized: ((payload?: unknown) => void) | null = null
    const events = window.api as unknown as Record<string, unknown>
    events.onLinkingFinalized = (handler: (payload?: unknown) => void) => {
      finalized = handler
      return () => undefined
    }
    const cloud = (vaultUuid: string, name: string) => ({
      vaultUuid,
      name,
      itemCount: 3,
      createdAt: 1,
      localPath: null,
      suggestedPath: `/home/user/Memry/${name}`
    })
    api.vault.listAccount = vi
      .fn()
      .mockResolvedValueOnce([])
      .mockResolvedValue([cloud('cloud-a', 'Alpha'), cloud('cloud-b', 'Beta')])
    render(<FirstRunGate />)
    await press(/welcome\.signIn/)
    expect(await screen.findByText(/vault\.noVaults/)).toBeInTheDocument()

    await act(async () => {
      finalized?.({ deviceId: 'device-b' })
    })

    expect(await screen.findByText('Alpha')).toBeInTheDocument()
    expect(screen.getByText('Beta')).toBeInTheDocument()
    expect(screen.queryByText(/vault\.noVaults/)).not.toBeInTheDocument()
    delete events.onLinkingFinalized
  })

  it('reads the account vaults again from the empty state', async () => {
    authState.status = 'authenticated'
    authState.email = 'user@example.test'
    api.vault.listAccount = vi.fn().mockResolvedValue([])
    render(<FirstRunGate />)
    await press(/welcome\.signIn/)
    expect(await screen.findByText(/vault\.noVaults/)).toBeInTheDocument()

    await press(/vault\.retry/)

    expect(api.vault.listAccount).toHaveBeenCalledTimes(2)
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

  it('imports the chosen Obsidian vault through the bindings once the vault opens', async () => {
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

    await waitFor(() =>
      expect(commands.importStart).toHaveBeenCalledWith({
        importId: expect.any(String),
        importerId: 'markdown',
        sourcePaths: ['/Users/k/Research'],
        options: null
      })
    )
    const [openAt] = api.vault.create.mock.invocationCallOrder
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
    const [consentAt] = api.telemetry.setEnabled.mock.invocationCallOrder
    const [openAt] = api.vault.create.mock.invocationCallOrder
    const startedAt = vi
      .mocked(trackTelemetry)
      .mock.calls.findIndex(([name]) => name === 'onboarding_started')
    expect(api.telemetry.setEnabled).toHaveBeenCalledWith(true)
    expect(vi.mocked(trackTelemetry).mock.invocationCallOrder[startedAt]).toBeGreaterThan(
      Math.max(consentAt, openAt)
    )
  })

  it('stores the metrics choice before the vault opens, and marks onboarding complete', async () => {
    render(<FirstRunGate />)
    await toReady()
    await act(async () => {
      fireEvent.click(screen.getByRole('switch', { name: /ready\.metrics/ }))
    })
    await press(/ready\.open/)

    await waitFor(() =>
      expect(services.setGeneralSettings).toHaveBeenCalledWith({ onboardingCompleted: true })
    )
    expect(api.telemetry.setEnabled).toHaveBeenCalledWith(false)
    const [consentAt] = api.telemetry.setEnabled.mock.invocationCallOrder
    const [openAt] = api.vault.create.mock.invocationCallOrder
    expect(consentAt).toBeLessThan(openAt)
    expect(localStorage.getItem('memry:onboarding:star:v1')).toBe('pending')
    // Metrics off: the wizard never says it started.
    expect(startedCalls()).toEqual([])
  })

  it('shows the vault picker, not the wizard, when this computer already knows a vault', async () => {
    api.vault.getAll.mockResolvedValue({
      vaults: [{ path: '/Users/k/Notes', name: 'Notes' }],
      currentVault: null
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

    expect(api.vault.create).toHaveBeenCalledWith(
      '/Users/k/Documents/Memry',
      'onboardingWizard.preview.notesName'
    )
    await waitFor(() =>
      expect(services.setFeaturesSettings).toHaveBeenCalledWith(
        expect.objectContaining({ tasks: false, journal: true })
      )
    )
    expect(services.setAISettings).toHaveBeenCalledWith({ enabled: false })
    expect(services.setGeneralSettings).toHaveBeenCalledWith(
      expect.objectContaining({ theme: expect.anything() })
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
    api.vault.select = vi.fn().mockResolvedValue({ success: true, vault: { path: '/Users/k/Old' } })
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

    await waitFor(() => expect(api.vault.select).toHaveBeenCalledWith('/Users/k/Old'))
    expect(commands.onboardingIsMemryVault).toHaveBeenCalledWith('/Users/k/Old')
    expect(services.setFeaturesSettings).not.toHaveBeenCalled()
    expect(services.setAISettings).not.toHaveBeenCalled()
    expect(services.setGeneralSettings.mock.calls).toEqual([[{ onboardingCompleted: true }]])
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
