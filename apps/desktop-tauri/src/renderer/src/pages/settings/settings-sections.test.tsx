import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { AccountSettings } from './account-section'
import { AgentProvidersSection } from './agent-providers-section'
import { AppearanceSettings } from './appearance-section'
import { CalendarSettingsSection } from './calendar-section'
import { CommandLineSettings } from './command-line-section'
import { EditorSettings } from './editor-section'
import { JournalSettings } from './journal-section'
import { toast } from 'sonner'
import type * as Bindings from '../../../../generated/bindings'
import { installPortedApi, type PortedApiHost } from '@/lib/ported-api'
import type * as SyncServiceModule from '@/services/sync-service'

const localProvider = vi.hoisted(() => ({
  agentGetLocalProviderSettings: vi.fn(),
  agentSetLocalProviderSettings: vi.fn(),
  agentListLocalModels: vi.fn(),
  agentTestLocalProvider: vi.fn(),
  agentGetToolGrants: vi.fn(),
  agentEditTrustList: vi.fn(),
  agentGetPreferences: vi.fn(),
  agentSetPreferences: vi.fn(),
  agentGetBackendStatuses: vi.fn(),
  agentClearMemory: vi.fn()
}))
const billing = vi.hoisted(() => ({
  accountGetBillingStatus: vi.fn(),
  accountRefreshBillingStatus: vi.fn(),
  accountStartCheckout: vi.fn(),
  accountOpenBillingPortal: vi.fn(),
  accountPreviewPlanChange: vi.fn(),
  accountChangePlan: vi.fn()
}))
const terminal = vi.hoisted(() => ({
  settingsGetTerminalCommandStatus: vi.fn(),
  settingsInstallTerminalCommand: vi.fn(),
  settingsUninstallTerminalCommand: vi.fn(),
  settingsSetTerminalCommandDefaultVault: vi.fn()
}))
const storage = vi.hoisted(() => ({ syncGetStorageBreakdown: vi.fn() }))
const billingEvents = vi.hoisted(() => ({
  listeners: new Set<(event: { payload: unknown }) => void>()
}))
vi.mock('../../../../generated/bindings', async (importOriginal) => {
  const actual = await importOriginal<typeof Bindings>()
  return {
    ...actual,
    commands: { ...actual.commands, ...localProvider, ...billing, ...terminal, ...storage },
    events: {
      ...actual.events,
      billingStatusChangedEvent: {
        listen: (handler: (event: { payload: unknown }) => void) => {
          billingEvents.listeners.add(handler)
          return Promise.resolve(() => billingEvents.listeners.delete(handler))
        }
      }
    }
  }
})

const mocks = vi.hoisted(() => ({
  pickerOpenChange: null as null | ((open: boolean) => void),
  pickerValueChange: null as null | ((value: string) => void),
  authState: {
    status: 'authenticated',
    email: 'kaan@example.com',
    encryptionState: 'ready'
  } as Record<string, unknown>,
  logout: vi.fn(),
  openEncryptionPrompt: vi.fn(),
  refreshAccountEncryptionState: vi.fn().mockResolvedValue(null),
  syncContext: { triggerSync: vi.fn() },
  syncStatus: {
    status: 'idle',
    dotColor: 'bg-green-500',
    label: 'Synced',
    lastSyncLabel: 'now',
    pendingCount: 2,
    pause: vi.fn(),
    resume: vi.fn()
  },
  generalSettings: {
    settings: {
      theme: 'system',
      accentColor: '#6366f1',
      fontSize: 'medium',
      fontSizePx: 16,
      fontFamily: 'system',
      customFontFamily: '',
      colorTheme: 'memrynote',
      useThemeAccent: true,
      backgroundLight: '',
      foregroundLight: '',
      backgroundDark: '',
      foregroundDark: '',
      reduceMotion: 'system',
      pointerCursors: false,
      fontSmoothing: false
    },
    isLoading: false,
    updateSettings: vi.fn()
  },
  calendarPreferences: {
    settings: {
      dayCellClickBehavior: 'journal',
      calendarPageClickOverride: 'inherit'
    },
    isLoading: false,
    updateSettings: vi.fn()
  },
  editorSettings: {
    settings: {
      width: 'normal',
      toolbarMode: 'floating',
      spellCheck: false,
      pdfDisplayMode: 'embed',
      convertChecklistsToTasks: true,
      convertAgentChecklistsToTasks: false
    },
    isLoading: false,
    updateSettings: vi.fn()
  },
  templates: {
    templates: [{ id: 'daily', name: 'Daily template', icon: 'D', isBuiltIn: true }],
    isLoading: false
  },
  journalSettings: {
    settings: {
      defaultTemplate: null,
      showSchedule: true,
      showTasks: true,
      showAIConnections: false,
      showStatsFooter: true,
      showOnThisDay: true,
      allYearsView: false
    },
    updateSettings: vi.fn(),
    setDefaultTemplate: vi.fn(),
    isLoading: false
  }
}))

vi.mock('@memry/i18n/renderer', () => ({
  useT: () => ({
    t: (key: string, values?: Record<string, unknown>) =>
      values ? `${key} ${JSON.stringify(values)}` : key
  }),
  useDirection: () => 'ltr'
}))

vi.mock('sonner', () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
    info: vi.fn()
  }
}))

vi.mock('@/lib/logger', () => ({
  createLogger: () => ({
    error: vi.fn(),
    warn: vi.fn()
  })
}))

vi.mock('@/components/ui/select', async () => {
  const React = await import('react')
  const SelectContext = React.createContext<{ onValueChange?: (value: string) => void } | null>(
    null
  )
  return {
    Select: ({
      children,
      onValueChange,
      value
    }: {
      children: React.ReactNode
      onValueChange?: (value: string) => void
      value?: string
    }) => (
      // oxlint-disable-next-line react/jsx-no-constructed-context-values -- test mock; the provider value is rebuilt per render on purpose
      <SelectContext.Provider value={{ onValueChange }}>
        <div data-select-value={value}>{children}</div>
      </SelectContext.Provider>
    ),
    SelectTrigger: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
    SelectValue: ({
      children,
      placeholder
    }: {
      children?: React.ReactNode
      placeholder?: string
    }) => <span>{children ?? placeholder}</span>,
    SelectContent: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
    SelectItem: ({ children, value }: { children: React.ReactNode; value: string }) => {
      const ctx = React.useContext(SelectContext)
      return (
        <button type="button" onClick={() => ctx?.onValueChange?.(value)}>
          {children}
        </button>
      )
    }
  }
})

// The font picker is a Radix popover; jsdom gets a flat stand-in that always
// renders its content, the same shape the other picker suites use.
vi.mock('@/components/ui/picker', () => {
  const PickerRoot = ({
    children,
    onOpenChange,
    onValueChange,
    value,
    modal
  }: {
    children: React.ReactNode
    onOpenChange?: (open: boolean) => void
    onValueChange?: (value: string) => void
    value?: string | string[] | null
    modal?: boolean
  }) => {
    // oxlint-disable-next-line react/immutability -- test mock captures the latest handler so the test can invoke it
    mocks.pickerOpenChange = onOpenChange ?? null
    // oxlint-disable-next-line react/immutability -- test mock captures the latest handler so the test can invoke it
    mocks.pickerValueChange = onValueChange ?? null
    return (
      <div data-picker-value={value} data-picker-modal={modal ? 'true' : 'false'}>
        {children}
      </div>
    )
  }

  return {
    Picker: Object.assign(PickerRoot, {
      Trigger: ({ children, ...props }: { children: React.ReactNode }) => (
        <button type="button" onClick={() => mocks.pickerOpenChange?.(true)} {...props}>
          {children}
        </button>
      ),
      Content: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
      Search: ({ placeholder }: { placeholder?: string }) => (
        <input aria-label="picker-search" placeholder={placeholder} />
      ),
      List: ({ children, className }: { children: React.ReactNode; className?: string }) => (
        <div data-testid="picker-list" className={className}>
          {children}
        </div>
      ),
      Empty: ({ message }: { message: string }) => <p>{message}</p>,
      Item: ({
        label,
        value,
        description
      }: {
        label: string
        value: string
        description?: string
      }) => (
        <div>
          <button type="button" onClick={() => mocks.pickerValueChange?.(value)}>
            {label}
          </button>
          {description && <span>{description}</span>}
        </div>
      ),
      Separator: () => <hr />,
      Section: ({ label, children }: { label: string; children: React.ReactNode }) => (
        <section aria-label={label}>{children}</section>
      )
    }),
    usePickerContext: () => ({ searchQuery: '' }),
    usePickerSearch: <T,>(items: T[]) => items
  }
})

vi.mock('@/components/ui/switch', () => ({
  Switch: ({
    checked,
    disabled,
    onCheckedChange,
    'aria-label': ariaLabel
  }: {
    checked?: boolean
    disabled?: boolean
    onCheckedChange?: (checked: boolean) => void
    'aria-label'?: string
  }) => (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={ariaLabel}
      disabled={disabled}
      onClick={() => onCheckedChange?.(!checked)}
    >
      switch
    </button>
  )
}))

vi.mock('@/components/ui/slider', () => ({
  Slider: ({ onValueChange }: { onValueChange?: (value: number[]) => void }) => (
    <button type="button" onClick={() => onValueChange?.([12000])}>
      slider
    </button>
  )
}))

vi.mock('@/components/ui/dialog', () => ({
  Dialog: ({ children, open }: { children: React.ReactNode; open?: boolean }) =>
    open ? <div>{children}</div> : null,
  DialogContent: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  DialogTitle: ({ children }: { children: React.ReactNode }) => <h2>{children}</h2>,
  DialogDescription: ({ children }: { children: React.ReactNode }) => <p>{children}</p>
}))

vi.mock('@/components/ui/alert-dialog', () => ({
  AlertDialog: ({ children, open }: { children: React.ReactNode; open?: boolean }) =>
    open ? <div>{children}</div> : null,
  AlertDialogContent: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  AlertDialogHeader: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  AlertDialogTitle: ({ children }: { children: React.ReactNode }) => <h2>{children}</h2>,
  AlertDialogDescription: ({ children }: { children: React.ReactNode }) => <p>{children}</p>,
  AlertDialogFooter: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  AlertDialogCancel: ({ children }: { children: React.ReactNode }) => <button>{children}</button>,
  AlertDialogAction: ({
    children,
    onClick
  }: {
    children: React.ReactNode
    onClick?: () => void
  }) => <button onClick={onClick}>{children}</button>
}))

vi.mock('@/contexts/auth-context', () => ({
  useAuth: () => ({
    state: mocks.authState,
    logout: mocks.logout,
    openEncryptionPrompt: mocks.openEncryptionPrompt,
    refreshAccountEncryptionState: mocks.refreshAccountEncryptionState
  })
}))

vi.mock('@/services/sync-service', async (importOriginal) => {
  const actual = await importOriginal<typeof SyncServiceModule>()
  return {
    ...actual,
    syncService: {
      ...actual.syncService,
      getUnsentNotes: vi.fn().mockResolvedValue({ total: 0, notes: [] })
    }
  }
})

vi.mock('@/contexts/sync-context', () => ({
  useSync: () => mocks.syncContext
}))

vi.mock('@/hooks/use-sync-status', () => ({
  useSyncStatus: () => mocks.syncStatus
}))

vi.mock('@/hooks/use-general-settings', () => ({
  useGeneralSettings: () => mocks.generalSettings
}))

vi.mock('@/hooks/use-calendar-preferences', () => ({
  useCalendarPreferences: () => mocks.calendarPreferences,
  // Journal settings reads this for the per-day template row order. A partial
  // mock of this module would fail the whole Journal section, not just the rows.
  useWeekStartsOn: () =>
    (mocks.calendarPreferences.settings as { weekStartDay?: string }).weekStartDay === 'sunday'
      ? 0
      : 1
}))

// The Google connection card lives in Calendar settings but owns its own React
// Query + calendar-service stack. This suite covers the preference controls, so
// stub it out rather than stand up a QueryClientProvider for it here — it has
// its own test in google-calendar-connection.test.tsx.
vi.mock('@/components/settings/ics-calendar-subscriptions', () => ({
  IcsCalendarSubscriptions: () => null
}))

vi.mock('@/components/settings/google-calendar-connection', () => ({
  GoogleCalendarConnection: () => null
}))

vi.mock('@/components/note/content-area/callout-types-store', () => ({
  useCalloutTypes: () => []
}))

vi.mock('@/hooks/use-editor-settings', () => ({
  useEditorSettings: () => mocks.editorSettings
}))

vi.mock('@/hooks/use-templates', () => ({
  useTemplates: () => mocks.templates
}))

vi.mock('@/hooks/use-journal-settings', () => ({
  useJournalSettings: () => mocks.journalSettings
}))

vi.mock('./setup-wizard', () => ({
  SetupWizard: () => <div>setup wizard</div>
}))

vi.mock('@/components/sync/qr-linking', () => ({
  QrLinking: ({ onCancel }: { onCancel: () => void }) => (
    <button type="button" onClick={onCancel}>
      qr linking
    </button>
  )
}))

vi.mock('@/components/sync/device-list', () => ({
  DeviceList: ({ onLinkDevice }: { onLinkDevice: () => void }) => (
    <button type="button" onClick={onLinkDevice}>
      link device
    </button>
  )
}))

function installBillingCommands() {
  const free = {
    plan: 'free',
    cadence: null,
    status: 'inactive',
    email: null,
    limits: { storageLimit: 0, maxFileSize: 0, maxVaults: 0, versionHistoryDays: 0 },
    usage: { storageUsed: 0 },
    expiresAt: null,
    canManageBilling: false
  }
  billing.accountGetBillingStatus.mockReset().mockResolvedValue(free)
  billing.accountRefreshBillingStatus.mockReset().mockResolvedValue(PRO_MONTHLY)
  billing.accountStartCheckout
    .mockReset()
    .mockResolvedValue({ success: true, checkoutUrl: 'https://checkout' })
  billing.accountOpenBillingPortal
    .mockReset()
    .mockResolvedValue({ success: true, portalUrl: 'https://paddle.test/portal' })
  billing.accountPreviewPlanChange.mockReset()
  billing.accountChangePlan.mockReset()
}

const PRO_MONTHLY = {
  plan: 'pro',
  cadence: 'monthly',
  status: 'active',
  email: 'kaan@example.com',
  limits: {
    storageLimit: 10 * 1024 * 1024 * 1024,
    maxFileSize: 200 * 1024 * 1024,
    maxVaults: 10,
    versionHistoryDays: 365
  },
  usage: { storageUsed: 1536 },
  expiresAt: null,
  canManageBilling: true
}

function installLocalProviderCommands() {
  localProvider.agentGetLocalProviderSettings.mockResolvedValue({
    preset: 'ollama',
    baseUrl: 'http://localhost:11434/v1',
    model: 'llama3',
    apiKeyConfigured: false,
    allowNonLoopback: false,
    thinking: 'default'
  })
  localProvider.agentSetLocalProviderSettings.mockImplementation(async (input) => ({
    preset: input.preset,
    baseUrl: input.baseUrl,
    model: input.model,
    apiKeyConfigured: Boolean(input.apiKey),
    allowNonLoopback: input.allowNonLoopback,
    thinking: input.thinking ?? 'default'
  }))
  localProvider.agentListLocalModels.mockResolvedValue({ models: ['llama3', 'qwen2.5'] })
  localProvider.agentGetToolGrants.mockResolvedValue({ tools: [] })
  localProvider.agentTestLocalProvider.mockResolvedValue({
    connected: true,
    modelAvailable: true,
    streamingSupported: true,
    toolCallingSupported: false,
    toolContinuationSupported: false,
    toolsEnabled: false,
    detail: null
  })
}

function portedSyncOps(): typeof window.api.syncOps {
  storage.syncGetStorageBreakdown.mockResolvedValue({
    used: 1536,
    limit: 4096,
    breakdown: { notes: 1024, attachments: 256, crdt: 128, other: 128 }
  })
  const host: PortedApiHost = {}
  installPortedApi(host)
  return (host.api as typeof window.api).syncOps
}

function installWindowApi() {
  installLocalProviderCommands()
  const agentPreferences = {
    accessMode: 'vault_only',
    toolApprovalMode: 'always_accept'
  } as const
  localProvider.agentGetPreferences.mockResolvedValue(agentPreferences)
  localProvider.agentSetPreferences.mockImplementation(async (input) => ({
    ...agentPreferences,
    ...input
  }))
  localProvider.agentGetBackendStatuses.mockResolvedValue({
    claude_cli: { backend: 'claude_cli', available: true, version: '2.3.0' },
    codex_cli: {
      backend: 'codex_cli',
      available: false,
      reason: 'missing_binary',
      detail: 'Install Codex CLI.',
      version: null,
      minimumRequired: '0.130.0'
    },
    local_openai_compatible: { backend: 'local_openai_compatible', available: true }
  })
  window.api = {
    ...window.api,
    agent: {
      // #2317 made the section read standing tool grants on mount; without it
      // here the whole section throws before it renders.
      getToolGrants: vi.fn().mockResolvedValue({ tools: [] })
    } as unknown as typeof window.api.agent,
    // As the app installs it: the ported domain over the generated bindings.
    syncOps: portedSyncOps(),
    settings: {
      ...window.api.settings,
      getSyncSettings: vi.fn().mockResolvedValue({
        enabled: true,
        autoSync: true,
        attachmentAutoDownload: true
      }),
      setSyncSettings: vi.fn().mockResolvedValue({ success: true })
    }
  }
}

function terminalStatus(
  overrides: Partial<Bindings.TerminalCommandStatus> = {}
): Bindings.TerminalCommandStatus {
  return {
    supported: true,
    installed: false,
    command: 'memrynote',
    platform: 'darwin',
    shimPath: '/Users/kaan/.local/bin/memrynote',
    binDir: '/Users/kaan/.local/bin',
    targetPath: '/Applications/MemryNote.app/Contents/MacOS/MemryNote',
    inPath: true,
    pathHint: null,
    defaultVaultPath: '/vaults/personal',
    vaults: [
      { path: '/vaults/personal', name: 'personal', isDefault: true },
      { path: '/vaults/work', name: 'work', isDefault: false }
    ],
    ...overrides
  }
}

function installTerminalCommands(): void {
  terminal.settingsGetTerminalCommandStatus.mockReset().mockResolvedValue(terminalStatus())
  terminal.settingsInstallTerminalCommand
    .mockReset()
    .mockResolvedValue({ success: true, status: terminalStatus({ installed: true }) })
  terminal.settingsUninstallTerminalCommand
    .mockReset()
    .mockResolvedValue({ success: true, status: terminalStatus() })
  terminal.settingsSetTerminalCommandDefaultVault.mockReset().mockResolvedValue({
    success: true,
    status: terminalStatus({
      defaultVaultPath: '/vaults/work',
      vaults: [
        { path: '/vaults/personal', name: 'personal', isDefault: false },
        { path: '/vaults/work', name: 'work', isDefault: true }
      ]
    })
  })
}

describe('settings section coverage', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    installWindowApi()
    installTerminalCommands()
    installBillingCommands()
    mocks.authState = {
      status: 'authenticated',
      email: 'kaan@example.com',
      encryptionState: 'ready'
    }
    mocks.refreshAccountEncryptionState.mockReset().mockResolvedValue(null)
    mocks.syncStatus.status = 'idle'
    mocks.syncContext.triggerSync.mockResolvedValue(undefined)
    mocks.generalSettings.isLoading = false
    mocks.generalSettings.settings.fontSizePx = 16
    Reflect.deleteProperty(document, 'fonts')
    mocks.generalSettings.settings.fontFamily = 'system'
    mocks.generalSettings.settings.customFontFamily = ''
    mocks.generalSettings.settings.colorTheme = 'memrynote'
    mocks.generalSettings.settings.theme = 'system'
    for (const attr of ['data-color-theme', 'data-light-palette', 'style']) {
      document.documentElement.removeAttribute(attr)
    }
    mocks.generalSettings.updateSettings.mockResolvedValue(true)
    mocks.calendarPreferences.isLoading = false
    mocks.calendarPreferences.updateSettings.mockResolvedValue(true)
    mocks.editorSettings.isLoading = false
    mocks.editorSettings.updateSettings.mockResolvedValue(true)
    mocks.templates.isLoading = false
    mocks.journalSettings.isLoading = false
    mocks.journalSettings.updateSettings.mockResolvedValue(true)
    mocks.journalSettings.setDefaultTemplate.mockResolvedValue(true)
  })

  it('renders account loading, setup, authenticated, storage, device, and linking states', async () => {
    mocks.authState = { status: 'checking' }
    const { rerender } = render(<AccountSettings />)
    expect(screen.getByText('account.header.loading')).toBeInTheDocument()

    mocks.authState = { status: 'unauthenticated' }
    rerender(<AccountSettings />)
    expect(screen.getByText('setup wizard')).toBeInTheDocument()
    expect(screen.getByText('account.community.prompt')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'account.community.star' })).toBeInTheDocument()

    mocks.authState = {
      status: 'authenticated',
      email: 'kaan@example.com',
      encryptionState: 'not-required'
    }
    rerender(<AccountSettings />)
    expect(await screen.findByText('kaan@example.com')).toBeInTheDocument()
    expect((await screen.findAllByText('account.billing.plans.free')).length).toBeGreaterThan(0)
    expect(
      screen.getByText(
        `account.storage.used ${JSON.stringify({ used: '1.5 KB', limit: '4.0 KB' })}`
      )
    ).toBeInTheDocument()
    expect(storage.syncGetStorageBreakdown).toHaveBeenCalled()
    expect(screen.getByText('account.community.prompt')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'account.community.star' })).toHaveAttribute(
      'href',
      'https://github.com/memrynote/memry'
    )
    expect(screen.getByRole('link', { name: 'account.community.feedback' })).toHaveAttribute(
      'href',
      'https://github.com/memrynote/memry/issues?q=sort%3Aupdated-desc+is%3Aissue+is%3Aopen+'
    )

    // Free plan: the sync toggle is replaced by the upgrade upsell.
    expect(screen.queryByRole('switch')).not.toBeInTheDocument()
    expect(screen.getByText('account.sync.upsell.title')).toBeInTheDocument()

    expect(screen.getByTestId('account-stats-strip')).toHaveTextContent('account.v2.stats.plan')

    // Free plan has no encryption key yet, so Link new device is hidden until encryption is ready.
    expect(screen.queryByRole('button', { name: 'devices.linkNew' })).not.toBeInTheDocument()
  })

  it('closes the issuer QR when switching accounts and never reopens it after sign-in', async () => {
    billing.accountGetBillingStatus.mockResolvedValue(PRO_MONTHLY)
    mocks.authState = {
      status: 'authenticated',
      email: 'first@example.test',
      deviceId: 'first',
      encryptionState: 'ready'
    }
    const { rerender } = render(<AccountSettings />)
    await screen.findAllByText('account.billing.plans.pro')
    fireEvent.click(screen.getByRole('button', { name: 'devices.linkNew' }))
    expect(screen.getByText('qr linking')).toBeInTheDocument()

    mocks.authState = {
      status: 'authenticated',
      email: 'second@example.test',
      deviceId: 'second',
      encryptionState: 'ready'
    }
    rerender(<AccountSettings />)
    expect(screen.queryByText('qr linking')).not.toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'devices.linkNew' }))
    expect(screen.getByText('qr linking')).toBeInTheDocument()
    mocks.authState = { status: 'unauthenticated' }
    rerender(<AccountSettings />)
    mocks.authState = {
      status: 'authenticated',
      email: 'second@example.test',
      deviceId: 'second',
      encryptionState: 'ready'
    }
    rerender(<AccountSettings />)
    expect(screen.queryByText('qr linking')).not.toBeInTheDocument()
  })

  it('shows EncryptionSetupCard and hides device linking while recovery key setup or unlock is needed', async () => {
    billing.accountGetBillingStatus.mockResolvedValue(PRO_MONTHLY)
    mocks.authState = {
      status: 'authenticated',
      email: 'kaan@example.com',
      encryptionState: 'setup-needed'
    }
    const { rerender } = render(<AccountSettings />)
    await screen.findAllByText('account.billing.plans.pro')

    expect(screen.getByTestId('encryption-setup-card')).toBeInTheDocument()
    expect(screen.getByText('encryptionSetup.card.setupTitle')).toBeInTheDocument()
    expect(screen.queryByRole('switch')).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'devices.linkNew' })).not.toBeInTheDocument()

    fireEvent.click(screen.getByTestId('encryption-setup-card-action'))
    expect(mocks.openEncryptionPrompt).toHaveBeenCalledTimes(1)

    mocks.authState = {
      status: 'authenticated',
      email: 'kaan@example.com',
      encryptionState: 'unlock-needed'
    }
    rerender(<AccountSettings />)
    expect(screen.getByText('encryptionSetup.card.unlockTitle')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'devices.linkNew' })).not.toBeInTheDocument()
  })

  it('opens the encryption prompt instead of triggering sync when refreshing billing reveals setup-needed', async () => {
    mocks.authState = {
      status: 'authenticated',
      email: 'kaan@example.com',
      encryptionState: 'not-required'
    }
    billing.accountRefreshBillingStatus.mockResolvedValueOnce({
      ...PRO_MONTHLY,
      encryptionKeyState: 'unconfigured'
    })
    mocks.refreshAccountEncryptionState.mockResolvedValueOnce('setup-needed')
    render(<AccountSettings />)
    await screen.findAllByText('account.billing.plans.free')

    fireEvent.click(screen.getByText('account.billing.actions.refresh'))
    await waitFor(() => expect(mocks.openEncryptionPrompt).toHaveBeenCalledTimes(1))
    expect(mocks.syncContext.triggerSync).not.toHaveBeenCalled()
  })

  it('starts checkout, refreshes billing, and opens Paddle portal from account settings', async () => {
    render(<AccountSettings />)
    expect((await screen.findAllByText('account.billing.plans.free')).length).toBeGreaterThan(0)

    // Free plan renders the marketing CTA in both the sync upsell and billing.
    fireEvent.click(screen.getAllByText('account.billing.actions.unlockSync')[0])
    await waitFor(() => expect(billing.accountStartCheckout).toHaveBeenCalledWith(null))

    fireEvent.click(screen.getByText('account.billing.actions.refresh'))
    await waitFor(() =>
      expect(screen.getAllByText('account.billing.plans.pro').length).toBeGreaterThan(0)
    )
    expect(mocks.syncContext.triggerSync).toHaveBeenCalled()

    fireEvent.click(screen.getByText('account.billing.actions.manage'))
    await waitFor(() => expect(billing.accountOpenBillingPortal).toHaveBeenCalled())
  })

  it('shows the plan a billing/complete reconcile pushes without remounting the pane (#7155)', async () => {
    billing.accountStartCheckout.mockResolvedValue({
      success: true,
      checkoutUrl: 'https://checkout'
    })
    render(<AccountSettings />)
    expect(await screen.findByText('account.sync.upsell.title')).toBeInTheDocument()
    fireEvent.click(screen.getAllByText('account.billing.actions.unlockSync')[0])
    await waitFor(() => expect(billing.accountStartCheckout).toHaveBeenCalledWith(null))
    expect(screen.getByText(/account\.billing\.activationPendingPrefix/)).toBeInTheDocument()
    const statusReads = billing.accountGetBillingStatus.mock.calls.length

    await act(async () => {
      for (const listener of billingEvents.listeners) listener({ payload: PRO_MONTHLY })
    })

    expect(screen.queryByText('account.sync.upsell.title')).not.toBeInTheDocument()
    expect(screen.queryByText(/account\.billing\.activationPendingPrefix/)).not.toBeInTheDocument()
    expect(screen.getAllByText('account.billing.plans.pro').length).toBeGreaterThan(0)
    expect(billing.accountGetBillingStatus).toHaveBeenCalledTimes(statusReads)
  })

  it('keeps the pushed paid plan when the mount read that started before it answers Free (#7155)', async () => {
    let answerMountRead: (value: unknown) => void = () => {}
    billing.accountGetBillingStatus.mockReturnValueOnce(
      new Promise((resolve) => {
        answerMountRead = resolve
      })
    )
    render(<AccountSettings />)
    await waitFor(() => expect(billingEvents.listeners.size).toBe(1))

    await act(async () => {
      for (const listener of billingEvents.listeners) listener({ payload: PRO_MONTHLY })
    })
    await act(async () => {
      answerMountRead({ ...PRO_MONTHLY, plan: 'free', cadence: null, status: 'inactive' })
    })

    expect(screen.getAllByText('account.billing.plans.pro').length).toBeGreaterThan(0)
    expect(screen.queryByText('account.sync.upsell.title')).not.toBeInTheDocument()
  })

  it('shows the sync toggle for a paid plan and pauses sync on toggle', async () => {
    billing.accountGetBillingStatus.mockResolvedValueOnce(PRO_MONTHLY)
    render(<AccountSettings />)
    expect((await screen.findAllByText('account.billing.plans.pro')).length).toBeGreaterThan(0)
    expect(screen.queryByText('account.sync.upsell.title')).not.toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'devices.linkNew' }))
    expect(screen.getByText('qr linking')).toBeInTheDocument()
    fireEvent.click(screen.getByText('qr linking'))

    // The account section now has a second switch (attachment auto-download);
    // the sync toggle is the first one in the group.
    fireEvent.click(screen.getAllByRole('switch')[0])
    expect(mocks.syncStatus.pause).toHaveBeenCalledWith('settings')
  })

  it('reads a sync-settings blob without attachmentAutoDownload as on', async () => {
    billing.accountGetBillingStatus.mockResolvedValueOnce(PRO_MONTHLY)
    // Blobs written by builds before the setting existed have no key.
    // SAFETY: setup() installs vi.fn() for getSyncSettings; the untyped mock lets the test
    // return the legacy shape the current type no longer describes.
    const getSyncSettings = window.api.settings.getSyncSettings as ReturnType<typeof vi.fn>
    getSyncSettings.mockResolvedValueOnce({ enabled: true, autoSync: true })
    render(<AccountSettings />)
    await screen.findAllByText('account.billing.plans.pro')
    await waitFor(() => {
      expect(getSyncSettings).toHaveBeenCalled()
    })
    await act(async () => {
      await Promise.resolve()
    })

    expect(screen.getAllByRole('switch')[1]).toHaveAttribute('aria-checked', 'true')
  })

  it('sells sync to an unpaid account with benefits and the guarantee, not an error', async () => {
    mocks.syncStatus.status = 'local_only'
    render(<AccountSettings />)
    await screen.findByText('account.sync.upsell.title')

    expect(screen.getByText('account.sync.upsell.benefits.devices')).toBeInTheDocument()
    expect(screen.getByText('account.sync.upsell.benefits.encrypted')).toBeInTheDocument()
    expect(screen.getByText('account.sync.upsell.benefits.backup')).toBeInTheDocument()
    expect(screen.getByText('account.sync.upsell.guarantee')).toBeInTheDocument()
    expect(screen.queryByText('account.sync.activating.title')).not.toBeInTheDocument()
  })

  it('offers linking to a paid account whose open vault does not sync', async () => {
    // A local-only, undecided or foreign vault all reach the renderer as `local_only`
    // (crates/memry-desktop-kernel/src/sync/status.rs: every NotStarted reason but Unavailable).
    billing.accountGetBillingStatus.mockResolvedValueOnce(PRO_MONTHLY)
    mocks.syncStatus.status = 'local_only'
    render(<AccountSettings />)
    await screen.findAllByText('account.billing.plans.pro')

    fireEvent.click(screen.getByRole('button', { name: 'devices.linkNew' }))
    expect(screen.getByText('qr linking')).toBeInTheDocument()
    expect(screen.queryByText('devices.linkNeedsPlan.title')).not.toBeInTheDocument()
  })

  it('shows the paid Sync group, never a sync card, to an active plan whose vault reports local_only', async () => {
    // Tauri reports `local_only` for a local-only, undecided or foreign vault too, so the
    // plan decides. #2201 still holds: a paying account is never sold a second checkout.
    billing.accountGetBillingStatus.mockResolvedValueOnce(PRO_MONTHLY)
    mocks.syncStatus.status = 'local_only'

    render(<AccountSettings />)
    await screen.findAllByText('account.billing.plans.pro')

    expect(screen.queryByText('account.sync.activating.title')).not.toBeInTheDocument()
    expect(screen.queryByText('account.sync.upsell.title')).not.toBeInTheDocument()
    expect(screen.queryByText('account.billing.actions.unlockSync')).not.toBeInTheDocument()
    expect(screen.getAllByRole('switch')).toHaveLength(2)
    expect(screen.getByText('account.sync.attachmentAutoDownload.label')).toBeInTheDocument()

    fireEvent.click(screen.getByText('account.billing.actions.refresh'))
    await waitFor(() => expect(billing.accountRefreshBillingStatus).toHaveBeenCalled())
    expect(billing.accountStartCheckout).not.toHaveBeenCalled()
  })

  it('offers a refresh, never a second checkout or a link QR, when an active plan has expired', async () => {
    // #2201: Rust `is_paid` (billing/entitlement.rs) and the server's isPaidSyncEntitlementActive
    // treat a passed `expiresAt` as unpaid, so sync reports local_only while billing still
    // says `active`. The money is paid; the renewal has not landed yet.
    billing.accountGetBillingStatus.mockResolvedValueOnce({
      ...PRO_MONTHLY,
      expiresAt: Math.floor(Date.now() / 1000) - 60
    })
    mocks.syncStatus.status = 'local_only'

    render(<AccountSettings />)

    expect(await screen.findByText('account.sync.activating.title')).toBeInTheDocument()
    expect(screen.queryByText('account.sync.upsell.title')).not.toBeInTheDocument()
    expect(screen.queryByText('account.sync.upsell.guarantee')).not.toBeInTheDocument()
    expect(screen.queryByText('account.sync.attachmentAutoDownload.label')).not.toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'devices.linkNew' }))
    expect(screen.getByText('devices.linkNeedsPlan.title')).toBeInTheDocument()
    expect(screen.queryByText('qr linking')).not.toBeInTheDocument()

    // Two refresh buttons now (sync card + billing actions); either must refresh.
    fireEvent.click(screen.getAllByText('account.billing.actions.refresh')[0])
    await waitFor(() => expect(billing.accountRefreshBillingStatus).toHaveBeenCalled())
    expect(billing.accountStartCheckout).not.toHaveBeenCalled()
  })

  it('sells sync to a paid plan that is not active even before sync reports local_only', async () => {
    billing.accountGetBillingStatus.mockResolvedValueOnce({ ...PRO_MONTHLY, status: 'past_due' })

    render(<AccountSettings />)

    expect(await screen.findByText('account.sync.upsell.title')).toBeInTheDocument()
    expect(screen.queryByText('account.sync.attachmentAutoDownload.label')).not.toBeInTheDocument()
  })

  it('decides on the sync status while billing is unknown, as Electron does', async () => {
    // Guards the unknown-billing branch of isSyncLocked: unlocking or locking it regardless of
    // the sync status fails one half. The base behaved the same here by design.
    billing.accountGetBillingStatus.mockReturnValue(new Promise(() => {}))
    mocks.syncStatus.status = 'local_only'
    const { rerender } = render(<AccountSettings />)

    expect(screen.getAllByText('account.billing.checking').length).toBeGreaterThan(0)
    expect(screen.getByText('account.sync.upsell.title')).toBeInTheDocument()

    mocks.syncStatus.status = 'idle'
    rerender(<AccountSettings />)
    expect(screen.queryByText('account.sync.upsell.title')).not.toBeInTheDocument()
    expect(screen.getAllByRole('switch')).toHaveLength(2)
  })

  it('prices the yearly switch first and applies it on the second click', async () => {
    billing.accountGetBillingStatus.mockResolvedValueOnce(PRO_MONTHLY)
    billing.accountPreviewPlanChange.mockResolvedValue({
      plan: 'pro',
      cadence: 'annual',
      isUpgrade: true,
      effective: 'immediate',
      immediateChargeAmount: '4349',
      recurringAmount: '9600',
      currencyCode: 'USD',
      nextBilledAt: null
    })
    billing.accountChangePlan.mockResolvedValue({ ...PRO_MONTHLY, cadence: 'annual' })
    render(<AccountSettings />)

    fireEvent.click(await screen.findByText('account.billing.annualSwitch.action'))
    await screen.findByText('account.billing.annualSwitch.confirm')
    expect(billing.accountPreviewPlanChange).toHaveBeenCalledWith({
      plan: 'pro',
      cadence: 'annual'
    })
    expect(billing.accountChangePlan).not.toHaveBeenCalled()

    fireEvent.click(screen.getByText('account.billing.annualSwitch.confirm'))
    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith('account.billing.annualSwitch.success')
    )
    expect(billing.accountChangePlan).toHaveBeenCalledWith({ plan: 'pro', cadence: 'annual' })
    expect(screen.queryByText('account.billing.annualSwitch.title')).not.toBeInTheDocument()
  })

  it('says there is no billing account when the portal answers no-billing-customer', async () => {
    billing.accountGetBillingStatus.mockResolvedValueOnce(PRO_MONTHLY)
    billing.accountOpenBillingPortal.mockResolvedValue({
      success: false,
      reason: 'no-billing-customer'
    })
    render(<AccountSettings />)

    fireEvent.click(await screen.findByText('account.billing.actions.manage'))
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith('account.billing.toasts.portalNoCustomer')
    )
  })

  it('shows the signed-out envelope as the billing error', async () => {
    billing.accountGetBillingStatus.mockResolvedValueOnce({ success: false, error: 'Sign in' })
    render(<AccountSettings />)

    expect(await screen.findByText('Sign in')).toBeInTheDocument()
  })

  it('renders setup while recovery confirmation is still pending', () => {
    mocks.authState = {
      status: 'authenticating',
      email: 'kaan@example.com',
      needsRecoverySetup: true,
      wizardStep: 'recovery-display'
    }

    render(<AccountSettings />)

    expect(screen.getByText('setup wizard')).toBeInTheDocument()
    expect(screen.queryByText('kaan@example.com')).not.toBeInTheDocument()
  })

  it('signs out authenticated accounts and reports failures', async () => {
    mocks.logout.mockRejectedValueOnce(new Error('nope')).mockResolvedValueOnce(undefined)
    render(<AccountSettings />)
    await screen.findByText('kaan@example.com')

    fireEvent.click(screen.getByText('account.security.signOut.action'))
    fireEvent.click(screen.getByText('account.signOutDialog.confirm'))
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('nope'))

    fireEvent.click(screen.getByText('account.security.signOut.action'))
    fireEvent.click(screen.getByText('account.signOutDialog.confirm'))
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('account.toasts.signedOut'))
  })

  it('updates appearance controls and reports failed saves', async () => {
    mocks.generalSettings.updateSettings.mockResolvedValueOnce(false).mockResolvedValue(true)
    // Off the default, or the reset button has nothing to write. Both fields,
    // because every save writes the pair together and resolveFontSizePx reads a
    // pair that disagrees as an older device having moved the bucket alone.
    mocks.generalSettings.settings.fontSizePx = 22
    mocks.generalSettings.settings.fontSize = 'large'
    render(<AppearanceSettings />)

    fireEvent.click(screen.getByLabelText('appearance.theme.options.dark'))
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('appearance.theme.error'))

    fireEvent.pointerDown(screen.getByLabelText('appearance.accent.aria'), {
      button: 0,
      ctrlKey: false
    })
    fireEvent.click(await screen.findByText('appearance.accent.presets.amber'))
    await waitFor(() =>
      expect(mocks.generalSettings.updateSettings).toHaveBeenCalledWith({
        accentColor: '#f59e0b',
        useThemeAccent: false
      })
    )

    fireEvent.click(screen.getByLabelText('appearance.typography.fontSize.reset'))
    await waitFor(() =>
      expect(mocks.generalSettings.updateSettings).toHaveBeenCalledWith({
        fontSizePx: 16,
        fontSize: 'medium'
      })
    )

    // Picking a built-in preset also clears any custom family behind it, so the
    // preset is what actually renders.
    fireEvent.click(screen.getByText('appearance.typography.fontFamily.options.monospace'))
    await waitFor(() =>
      expect(mocks.generalSettings.updateSettings).toHaveBeenCalledWith({
        fontFamily: 'monospace',
        customFontFamily: ''
      })
    )
  })

  it('shows three color modes, with a saved white on the light card', () => {
    mocks.generalSettings.settings.theme = 'white'
    render(<AppearanceSettings />)

    expect(screen.queryByLabelText('appearance.theme.options.white')).not.toBeInTheDocument()
    expect(screen.getByLabelText('appearance.theme.options.light')).toHaveAttribute(
      'aria-pressed',
      'true'
    )
    expect(screen.getByRole('button', { name: 'appearance.v2.colorTheme' })).toHaveTextContent(
      'appearance.colorTheme.default'
    )
    mocks.generalSettings.settings.theme = 'system'
  })

  it('stores the light card as the mode an older build renders closest to the theme', async () => {
    mocks.generalSettings.settings.colorTheme = 'warm'
    render(<AppearanceSettings />)

    fireEvent.click(screen.getByLabelText('appearance.theme.options.light'))
    await waitFor(() =>
      expect(mocks.generalSettings.updateSettings).toHaveBeenCalledWith({ theme: 'light' })
    )
  })

  it('moves a light mode along when the theme switches to warm', async () => {
    mocks.generalSettings.settings.theme = 'white'
    render(<AppearanceSettings />)

    fireEvent.pointerDown(screen.getByRole('button', { name: 'appearance.v2.colorTheme' }), {
      button: 0,
      ctrlKey: false
    })
    fireEvent.click(await screen.findByText('appearance.colorTheme.warm'))
    await waitFor(() =>
      expect(mocks.generalSettings.updateSettings).toHaveBeenCalledWith(
        expect.objectContaining({ colorTheme: 'warm', theme: 'light' })
      )
    )
    mocks.generalSettings.settings.theme = 'system'
  })

  it('shows the theme accent option only for a community theme', () => {
    mocks.generalSettings.settings.colorTheme = 'dracula'
    render(<AppearanceSettings />)
    expect(screen.getByRole('button', { name: 'appearance.v2.colorTheme' })).toHaveTextContent(
      'Dracula'
    )
    expect(screen.getByLabelText('appearance.accent.aria')).toHaveTextContent(
      'appearance.accent.options.theme'
    )
  })

  it('saves a background override for the mode on screen and clears it on reset', async () => {
    render(<AppearanceSettings />)

    const input = screen.getByRole('textbox', { name: 'appearance.colors.background' })
    fireEvent.change(input, { target: { value: '#111111' } })
    fireEvent.blur(input)
    await waitFor(() =>
      expect(mocks.generalSettings.updateSettings).toHaveBeenCalledWith({
        backgroundLight: '#111111'
      })
    )
  })

  it('saves a picker color once the picker settles, not on every drag step', async () => {
    render(<AppearanceSettings />)

    const [accentPicker] = screen.getAllByLabelText('appearance.colors.pick')
    fireEvent.input(accentPicker, { target: { value: '#123456' } })
    expect(mocks.generalSettings.updateSettings).not.toHaveBeenCalled()
    // Painted on the live interface while the picker is still open.
    const root = document.documentElement
    expect(root.style.getPropertyValue('--user-accent-color')).toBe('#123456')

    fireEvent.change(accentPicker, { target: { value: '#123456' } })
    await waitFor(() =>
      expect(mocks.generalSettings.updateSettings).toHaveBeenCalledWith({
        accentColor: '#123456',
        useThemeAccent: false
      })
    )
    root.removeAttribute('data-color-theme')
    root.removeAttribute('style')
  })

  it('puts the saved colors back when a picker try-out is abandoned', () => {
    render(<AppearanceSettings />)

    const input = screen.getByRole('textbox', { name: 'appearance.colors.background' })
    fireEvent.change(input, { target: { value: '#101010' } })
    const root = document.documentElement
    expect(root.style.getPropertyValue('--ct-light-bg')).toBe('#101010')

    fireEvent.keyDown(input, { key: 'Escape' })
    expect(root.hasAttribute('data-color-theme')).toBe(false)
    expect(root.style.getPropertyValue('--ct-light-bg')).toBe('')
    expect(mocks.generalSettings.updateSettings).not.toHaveBeenCalled()
  })

  it('writes the advanced options and resets them', async () => {
    render(<AppearanceSettings />)

    fireEvent.click(screen.getByText('appearance.advanced.title'))
    fireEvent.click(
      screen.getByRole('switch', { name: 'appearance.advanced.pointerCursors.label' })
    )
    await waitFor(() =>
      expect(mocks.generalSettings.updateSettings).toHaveBeenCalledWith({ pointerCursors: true })
    )

    fireEvent.click(screen.getByText('appearance.advanced.reset'))
    await waitFor(() =>
      expect(mocks.generalSettings.updateSettings).toHaveBeenCalledWith({
        reduceMotion: 'system',
        pointerCursors: false,
        fontSmoothing: false
      })
    )
  })

  it('saves a color theme picked from the themes submenu', async () => {
    render(<AppearanceSettings />)

    fireEvent.pointerDown(screen.getByRole('button', { name: 'appearance.v2.colorTheme' }), {
      button: 0,
      ctrlKey: false
    })
    fireEvent.click(await screen.findByText('appearance.colorTheme.themes'))
    fireEvent.click(await screen.findByText('Nord'))

    await waitFor(() =>
      expect(mocks.generalSettings.updateSettings).toHaveBeenCalledWith({
        colorTheme: 'nord',
        useThemeAccent: true,
        backgroundLight: '',
        foregroundLight: '',
        backgroundDark: '',
        foregroundDark: ''
      })
    )
  })

  it('reports that installed fonts cannot be enumerated but still offers the presets', async () => {
    render(<AppearanceSettings />)

    // jsdom has no Local Font Access API, so opening the picker resolves to the
    // unavailable branch.
    fireEvent.click(screen.getByLabelText('appearance.typography.fontFamily.label'))

    await screen.findByText('appearance.typography.fontFamily.unavailable')
    expect(screen.getByText('appearance.typography.fontFamily.options.gelasio')).toBeInTheDocument()
  })

  it('gives the font picker its own scroll lock so the wheel reaches the list', () => {
    // Settings is a modal dialog, and Radix portals popover content to `body`,
    // outside the scroll lock that dialog installs. Without the popover's own
    // lock, react-remove-scroll cancels every wheel event over the font list
    // and a 200-row list cannot be scrolled with a mouse at all.
    render(<AppearanceSettings />)

    expect(screen.getByTestId('picker-list').closest('[data-picker-modal]')).toHaveAttribute(
      'data-picker-modal',
      'true'
    )
  })

  it('bounds the font list to a readable height', () => {
    render(<AppearanceSettings />)

    const list = screen.getByTestId('picker-list')
    expect(list.className).toContain('max-h-72')
    expect(list.className).toContain('overflow-y-auto')
  })

  it('keeps a saved font family that this machine cannot render selectable', async () => {
    mocks.generalSettings.settings.fontFamily = 'serif'
    mocks.generalSettings.settings.customFontFamily = 'Iosevka Term'
    Object.defineProperty(document, 'fonts', {
      configurable: true,
      value: { check: () => false }
    })
    render(<AppearanceSettings />)

    // The family is in no enumeration here, so it is listed from the saved
    // value with the fallback hint rather than silently dropped.
    const systemSection = within(
      screen.getByLabelText('appearance.typography.fontFamily.sections.system')
    )
    expect(
      systemSection.getByText('appearance.typography.fontFamily.notInstalled')
    ).toBeInTheDocument()

    fireEvent.click(systemSection.getByText('Iosevka Term'))
    await waitFor(() =>
      expect(mocks.generalSettings.updateSettings).toHaveBeenCalledWith({
        customFontFamily: 'Iosevka Term'
      })
    )
  })

  it('renders and updates calendar, editor, and journal settings', async () => {
    render(
      <>
        <CalendarSettingsSection />
        <EditorSettings />
        <JournalSettings />
      </>
    )

    fireEvent.click(screen.getAllByText('calendar.options.openCalendar')[0])
    await waitFor(() =>
      expect(mocks.calendarPreferences.updateSettings).toHaveBeenCalledWith({
        dayCellClickBehavior: 'calendar'
      })
    )

    fireEvent.click(screen.getByText('editor.width.options.full'))
    await waitFor(() =>
      expect(mocks.editorSettings.updateSettings).toHaveBeenCalledWith({ width: 'full' })
    )

    fireEvent.click(screen.getByRole('switch', { name: 'calendar.notifyExternalEvents.label' }))
    await waitFor(() =>
      expect(mocks.calendarPreferences.updateSettings).toHaveBeenCalledWith({
        notifyExternalEvents: true
      })
    )

    fireEvent.click(screen.getByRole('switch', { name: 'editor.v2.toolbarMode' }))
    await waitFor(() =>
      expect(mocks.editorSettings.updateSettings).toHaveBeenCalledWith({
        toolbarMode: 'sticky'
      })
    )

    fireEvent.click(screen.getByRole('switch', { name: 'editor.v2.spellCheck' }))
    await waitFor(() =>
      expect(mocks.editorSettings.updateSettings).toHaveBeenCalledWith({ spellCheck: true })
    )

    fireEvent.click(screen.getByText('editor.pdfDisplayMode.options.link'))
    await waitFor(() =>
      expect(mocks.editorSettings.updateSettings).toHaveBeenCalledWith({
        pdfDisplayMode: 'link'
      })
    )

    fireEvent.click(screen.getByRole('switch', { name: 'editor.v2.convertChecklists' }))
    await waitFor(() =>
      expect(mocks.editorSettings.updateSettings).toHaveBeenCalledWith({
        convertChecklistsToTasks: false
      })
    )

    fireEvent.click(screen.getByRole('switch', { name: 'editor.v2.convertAgentChecklists' }))
    await waitFor(() =>
      expect(mocks.editorSettings.updateSettings).toHaveBeenCalledWith({
        convertAgentChecklistsToTasks: true
      })
    )

    fireEvent.click(screen.getByText('Daily template'))
    await waitFor(() =>
      expect(mocks.journalSettings.setDefaultTemplate).toHaveBeenCalledWith('daily')
    )

    // The whole "Sidebar Visibility" group is gone: JournalDayPanel never reads showSchedule /
    // showTasks, and nothing renders AIConnectionsPanel, so none of the three toggles controlled
    // anything. The persisted values are untouched.
    expect(screen.queryByText('journal.groups.sidebarVisibility')).toBeNull()
    expect(screen.queryByText('journal.showSchedule.label')).toBeNull()
    expect(screen.queryByText('journal.showTasks.label')).toBeNull()
    expect(screen.queryByText('journal.showAIConnections.label')).toBeNull()

    fireEvent.click(screen.getByRole('switch', { name: 'journal.allYearsView.label' }))
    await waitFor(() =>
      expect(mocks.journalSettings.updateSettings).toHaveBeenCalledWith({ allYearsView: true })
    )

    // The footer switch is the last switch rendered by JournalSettings.
    const switches = screen.getAllByRole('switch')
    fireEvent.click(switches[switches.length - 1])
    await waitFor(() =>
      expect(mocks.journalSettings.updateSettings).toHaveBeenCalledWith({
        showStatsFooter: false
      })
    )
  })

  it('loads and updates local agent provider settings', async () => {
    render(<AgentProvidersSection />)

    expect(await screen.findByText('agentProviders.header.title')).toBeInTheDocument()
    expect(localProvider.agentGetLocalProviderSettings).toHaveBeenCalled()
    expect(localProvider.agentGetPreferences).toHaveBeenCalled()

    expect(await screen.findByText('agentProviders.v2.permissions.group')).toBeInTheDocument()

    // CLI agent detection status: Claude detected with a version, Codex and
    // Antigravity missing.
    expect(await screen.findByText('agentProviders.cliAgents.claude.label')).toBeInTheDocument()
    expect(
      await screen.findByText('agentProviders.cliAgents.status.detected {"version":"2.3.0"}')
    ).toBeInTheDocument()
    expect(screen.getByText('agentProviders.cliAgents.codex.label')).toBeInTheDocument()
    expect(screen.getByText('agentProviders.cliAgents.antigravity.label')).toBeInTheDocument()
    expect(screen.getAllByText('agentProviders.cliAgents.status.notDetected')).toHaveLength(2)

    fireEvent.click(screen.getByText('agentProviders.permissions.access.computerAccess'))
    await waitFor(() =>
      expect(localProvider.agentSetPreferences).toHaveBeenCalledWith({
        accessMode: 'computer_access'
      })
    )

    fireEvent.click(screen.getByText('agentProviders.permissions.confirm.askBeforeChanges'))
    await waitFor(() =>
      expect(localProvider.agentSetPreferences).toHaveBeenCalledWith({
        toolApprovalMode: 'ask'
      })
    )

    expect(screen.queryByText('agentProviders.presets.lmStudio')).not.toBeInTheDocument()
    fireEvent.click(
      screen.getByRole('button', {
        name: /agentProviders\.v2\.localModel\.label/,
        expanded: false
      })
    )
    fireEvent.click(screen.getByText('agentProviders.presets.lmStudio'))
    expect(screen.getByDisplayValue('http://localhost:1234/v1')).toBeInTheDocument()

    fireEvent.change(screen.getByDisplayValue('http://localhost:1234/v1'), {
      target: { value: 'https://models.example.com/v1' }
    })
    expect(screen.getByText('agentProviders.fields.allowNonLoopback.label')).toBeInTheDocument()

    fireEvent.click(
      screen.getByRole('switch', { name: 'agentProviders.fields.allowNonLoopback.label' })
    )
    fireEvent.click(
      screen.getByRole('button', { name: 'agentProviders.v2.localModel.fetchModels' })
    )
    expect(await screen.findByText('qwen2.5')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'qwen2.5' }))
    fireEvent.click(screen.getByRole('radio', { name: 'agentProviders.fields.thinking.off' }))
    const apiKeyInput = document.querySelector('input[type="password"]')
    expect(apiKeyInput).not.toBeNull()
    fireEvent.change(apiKeyInput as HTMLInputElement, { target: { value: 'local-secret' } })

    // Edits auto-save (debounced) — no Save button — then the connection is re-checked.
    await waitFor(
      () =>
        expect(localProvider.agentSetLocalProviderSettings).toHaveBeenCalledWith({
          preset: 'lm_studio',
          baseUrl: 'https://models.example.com/v1',
          model: 'qwen2.5',
          allowNonLoopback: true,
          thinking: 'off',
          apiKey: 'local-secret'
        }),
      { timeout: 2000 }
    )
    expect(localProvider.agentTestLocalProvider).toHaveBeenCalled()
    await screen.findAllByText('agentProviders.status.connected', undefined, { timeout: 2000 })

    expect(
      screen.getByRole('radio', { name: 'agentProviders.permissions.confirm.askBeforeChanges' })
    ).toHaveAttribute('aria-checked', 'true')

    fireEvent.click(screen.getByRole('button', { name: 'agentProviders.actions.test' }))
    await waitFor(() => expect(localProvider.agentTestLocalProvider).toHaveBeenCalledTimes(2))
  })

  // #2523: the lazy agent runtime rejects with runtimeStarting while it boots;
  // the section must retry instead of leaking an unhandled rejection.
  it('retries CLI status detection while the agent runtime is starting', async () => {
    localProvider.agentGetBackendStatuses.mockRejectedValueOnce(
      new Error(
        "Error invoking remote method 'agent:getBackendStatuses': errors:agent.runtimeStarting"
      )
    )
    render(<AgentProvidersSection />)

    expect(
      await screen.findByText('agentProviders.cliAgents.status.detected {"version":"2.3.0"}')
    ).toBeInTheDocument()
    expect(localProvider.agentGetBackendStatuses).toHaveBeenCalledTimes(2)
  })

  it('keeps the no-status fallback when CLI status detection fails', async () => {
    localProvider.agentGetBackendStatuses.mockRejectedValueOnce(new Error('boom'))
    render(<AgentProvidersSection />)

    expect(await screen.findByText('agentProviders.cliAgents.claude.label')).toBeInTheDocument()
    await waitFor(() => expect(localProvider.agentGetBackendStatuses).toHaveBeenCalledTimes(1))
    expect(screen.getAllByText('agentProviders.cliAgents.status.notDetected')).toHaveLength(3)
  })

  it('lists and revokes always-allowed agent tools', async () => {
    localProvider.agentGetToolGrants
      .mockResolvedValueOnce({ tools: ['vault_create_task', 'vault_tag_note'] })
      .mockResolvedValueOnce({ tools: ['vault_tag_note'] })
    localProvider.agentEditTrustList.mockResolvedValue(null)
    render(<AgentProvidersSection />)

    expect(await screen.findByText('vault_create_task')).toBeInTheDocument()
    fireEvent.click(
      screen.getByRole('button', {
        name: 'agentProviders.alwaysAllowed.revokeLabel {"tool":"vault_create_task"}'
      })
    )

    await waitFor(() => expect(screen.queryByText('vault_create_task')).not.toBeInTheDocument())
    expect(localProvider.agentEditTrustList).toHaveBeenCalledWith({
      remove: ['vault_create_task'],
      scope: 'vault'
    })
    expect(screen.getByText('vault_tag_note')).toBeInTheDocument()
  })

  it('clears agent memory and says so', async () => {
    localProvider.agentClearMemory.mockResolvedValue({ ok: true })
    render(<AgentProvidersSection />)

    fireEvent.click(await screen.findByRole('button', { name: 'agentProviders.memory.clear' }))
    expect(localProvider.agentClearMemory).not.toHaveBeenCalled()
    expect(await screen.findByText('agentProviders.memory.confirmTitle')).toBeInTheDocument()
    fireEvent.click(screen.getByText('agentProviders.memory.clear', { selector: 'button' }))

    expect(await screen.findByText('agentProviders.memory.cleared')).toBeInTheDocument()
    expect(localProvider.agentClearMemory).toHaveBeenCalledTimes(1)
  })

  it('shows why agent memory could not be cleared', async () => {
    // The serialized `CommandError` the command throws.
    localProvider.agentClearMemory.mockRejectedValue({
      kind: 'storage',
      code: 'agent_clear_memory',
      message: 'EACCES: permission denied'
    })
    render(<AgentProvidersSection />)

    fireEvent.click(await screen.findByRole('button', { name: 'agentProviders.memory.clear' }))
    expect(await screen.findByText('agentProviders.memory.confirmTitle')).toBeInTheDocument()
    fireEvent.click(screen.getByText('agentProviders.memory.clear', { selector: 'button' }))

    expect(await screen.findByText('EACCES: permission denied')).toBeInTheDocument()
  })

  it('installs the terminal command from command line settings', async () => {
    render(<CommandLineSettings />)

    await screen.findByText('commandLine.command.descriptionNotInstalled')
    fireEvent.click(screen.getByRole('switch'))

    await waitFor(() => expect(terminal.settingsInstallTerminalCommand).toHaveBeenCalled())
    expect(toast.success).toHaveBeenCalledWith('commandLine.status.installedToast')
  })

  it('shows the refusal when a file the app did not create is at the shim path', async () => {
    const refusal =
      '/Users/kaan/.local/bin/memrynote already exists and was not created by memrynote'
    terminal.settingsInstallTerminalCommand.mockResolvedValue({
      success: false,
      error: refusal,
      status: terminalStatus()
    })
    render(<CommandLineSettings />)

    await screen.findByText('commandLine.command.descriptionNotInstalled')
    fireEvent.click(screen.getByRole('switch'))

    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(refusal))
    expect(toast.success).not.toHaveBeenCalled()
    expect(screen.getByRole('switch')).not.toBeChecked()
  })

  it('sets the default CLI vault from command line settings', async () => {
    render(<CommandLineSettings />)

    await screen.findByText('work')
    fireEvent.click(screen.getByText('work'))

    await waitFor(() =>
      expect(terminal.settingsSetTerminalCommandDefaultVault).toHaveBeenCalledWith('/vaults/work')
    )
    expect(toast.success).toHaveBeenCalledWith('commandLine.status.defaultVaultUpdatedToast')
  })
})
