import { commands, type Value } from '../../../../generated/bindings'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { I18nextProvider } from 'react-i18next'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { i18n as I18nInstance } from 'i18next'
import { createRendererI18n } from '@memry/i18n/renderer'
import { TabProvider } from '@/contexts/tabs'
import { GeneralSettings } from './general-section'
import { toast } from 'sonner'

vi.mock('sonner', () => ({
  toast: {
    error: vi.fn(),
    info: vi.fn(),
    success: vi.fn()
  }
}))

const mocks = vi.hoisted(() => ({
  openIncidentReport: vi.fn()
}))

vi.mock('@/hooks/use-notes-query', () => ({
  useNoteFoldersQuery: () => ({ folders: [{ path: 'Inbox' }] })
}))

vi.mock('@/components/diagnostics/incident-report-provider', () => ({
  useReportIncident: () => mocks.openIncidentReport
}))

const updateState = {
  currentVersion: '1.0.0',
  status: 'unavailable' as const,
  updateSupported: false,
  availableVersion: null,
  releaseName: null,
  releaseDate: null,
  releaseNotes: null,
  downloadProgressPercent: null,
  releaseNotesHtml: null,
  installFailed: null,
  lastCheckedAt: null,
  error: null,
  autoDownloadEnabled: false,
  autoCheckEnabled: true
}

function renderGeneral(i18n: I18nInstance) {
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <I18nextProvider i18n={i18n}>
        <TabProvider>
          <GeneralSettings />
        </TabProvider>
      </I18nextProvider>
    </QueryClientProvider>
  )
}

describe('GeneralSettings i18n', () => {
  let i18n: I18nInstance

  beforeEach(async () => {
    vi.clearAllMocks()
    i18n = await createRendererI18n({ locale: 'en' })

    if (!HTMLElement.prototype.hasPointerCapture) {
      HTMLElement.prototype.hasPointerCapture = vi.fn(() => false)
    }
    if (!HTMLElement.prototype.setPointerCapture) {
      HTMLElement.prototype.setPointerCapture = vi.fn()
    }
    if (!HTMLElement.prototype.releasePointerCapture) {
      HTMLElement.prototype.releasePointerCapture = vi.fn()
    }
    if (!HTMLElement.prototype.scrollIntoView) {
      HTMLElement.prototype.scrollIntoView = vi.fn()
    }

    vi.mocked(commands.settingsGetGroup).mockImplementation(async (name): Promise<Value> => {
      switch (name) {
        case 'general':
          return {
            theme: 'system',
            fontSize: 'medium',
            fontFamily: 'system',
            accentColor: '#6366f1',
            startOnBoot: false,
            language: 'en',
            onboardingCompleted: true,
            createInSelectedFolder: true,
            openPagesInNewTab: true,
            minimizeToTray: false,
            clockFormat: '12h'
          }
        case 'tabs':
          return {
            restoreSessionOnStart: true,
            tabCloseButton: 'hover'
          }
        case 'sticky':
          return {
            defaultKind: 'last',
            lastKind: 'note',
            tuckEdge: 'right'
          }
        default:
          return {}
      }
    })
    vi.mocked(commands.updaterGetState).mockResolvedValue(updateState)
    vi.mocked(commands.updaterCheckForUpdates).mockResolvedValue(updateState)
    vi.mocked(commands.updaterDownloadUpdate).mockResolvedValue(updateState)
    vi.mocked(commands.updaterQuitAndInstall).mockResolvedValue(null)
    vi.mocked(commands.updaterSetAutoDownload).mockResolvedValue(updateState)
    vi.mocked(commands.updaterSetAutoCheck).mockResolvedValue(updateState)
    vi.mocked(commands.localeSet).mockRejectedValue(new Error('locale failed'))
    vi.mocked(commands.telemetryGetSettings).mockResolvedValue({
      enabled: true,
      autoSendDiagnostics: false
    })
  })

  it('renders language and clock labels from the settings namespace', async () => {
    const user = userEvent.setup()

    renderGeneral(i18n)

    expect(await screen.findByText('Language & region')).toBeInTheDocument()
    expect(screen.getByText('Language')).toBeInTheDocument()
    expect(screen.getByText('Time format')).toBeInTheDocument()
    expect(screen.getByRole('radio', { name: '12h' })).toHaveAttribute('data-state', 'on')

    await user.click(screen.getByRole('radio', { name: '24h' }))
    await waitFor(() =>
      expect(commands.settingsSetGroup).toHaveBeenCalledWith('general', { clockFormat: '24h' })
    )
  })

  it('uses the settings namespace fallback when locale changes fail', async () => {
    const user = userEvent.setup()

    renderGeneral(i18n)

    await screen.findByText('Language & region')
    const languageSelect = document.querySelector('#language-select')
    if (!(languageSelect instanceof HTMLElement)) {
      throw new Error('Language select not found')
    }
    await user.click(languageSelect)
    await user.click(await screen.findByText('Türkçe'))

    await waitFor(() => {
      expect(toast.error).toHaveBeenCalledWith('Failed to change language. Please try again.')
    })
  })

  it('renders public date versions from updater state', async () => {
    vi.mocked(commands.updaterGetState).mockResolvedValue({
      ...updateState,
      currentVersion: 'v2026-05-06',
      status: 'available',
      updateSupported: true,
      availableVersion: 'v2026-05-06.2'
    })

    renderGeneral(i18n)

    expect(await screen.findByText('Version v2026-05-06.2 available')).toBeInTheDocument()
  })

  it('updates startup, tabs, file creation, telemetry, clock, and downloaded updater actions', async () => {
    const user = userEvent.setup()
    const supported = {
      ...updateState,
      currentVersion: 'v2026-05-06',
      status: 'downloaded' as const,
      updateSupported: true,
      availableVersion: 'v2026-05-06.2'
    }
    vi.mocked(commands.updaterGetState).mockResolvedValue(supported)
    // The toggles stay enabled only while updateSupported holds, so the setter
    // mocks must echo a supported state back into the hook after each click.
    vi.mocked(commands.updaterSetAutoCheck).mockResolvedValue({
      ...supported,
      autoCheckEnabled: false
    })
    vi.mocked(commands.updaterSetAutoDownload).mockResolvedValue({
      ...supported,
      autoDownloadEnabled: true
    })

    renderGeneral(i18n)

    await screen.findByText('Launch at login')
    const toggle = (name: string) => user.click(screen.getByRole('switch', { name }))

    await toggle('Launch at login')
    await waitFor(() =>
      expect(commands.settingsSetGroup).toHaveBeenCalledWith('general', { startOnBoot: true })
    )

    await toggle('Restore tabs on start')
    await waitFor(() =>
      expect(commands.settingsSetGroup).toHaveBeenCalledWith('tabs', {
        restoreSessionOnStart: false
      })
    )

    await toggle('Open pages in a new tab')
    await waitFor(() =>
      expect(commands.settingsSetGroup).toHaveBeenCalledWith('general', {
        openPagesInNewTab: false
      })
    )

    await toggle('Keep running in menu bar when closed')
    await waitFor(() =>
      expect(commands.settingsSetGroup).toHaveBeenCalledWith('general', { minimizeToTray: true })
    )

    await toggle('Create inside the selected folder')
    await waitFor(() =>
      expect(commands.settingsSetGroup).toHaveBeenCalledWith('general', {
        createInSelectedFolder: false
      })
    )

    await toggle('Share anonymous usage metrics')
    await waitFor(() => expect(commands.telemetrySetEnabled).toHaveBeenCalledWith(false))

    // The two persisted updater flags keep their own switches.
    await toggle('Automatically download updates')
    await waitFor(() => expect(commands.updaterSetAutoDownload).toHaveBeenCalledWith(true))
    expect(commands.updaterSetAutoCheck).not.toHaveBeenCalled()

    await toggle('Automatically check for updates')
    await waitFor(() => expect(commands.updaterSetAutoCheck).toHaveBeenCalledWith(false))

    const selects = screen.getAllByRole('combobox')
    await user.click(selects[2])
    await user.click(await screen.findByRole('option', { name: 'Always' }))
    await waitFor(() =>
      expect(commands.settingsSetGroup).toHaveBeenCalledWith('tabs', { tabCloseButton: 'always' })
    )

    await user.click(screen.getByRole('button', { name: 'Restart to Install' }))
    await waitFor(() => expect(commands.updaterQuitAndInstall).toHaveBeenCalled())
  })

  it('runs updater check/download branches and reports unsupported update checks', async () => {
    const user = userEvent.setup()

    const unsupported = renderGeneral(i18n)

    await screen.findByText('Check now')
    await user.click(screen.getByRole('button', { name: 'Check now' }))
    expect(toast.info).toHaveBeenCalledWith('Auto-updates are available in packaged releases only')
    unsupported.unmount()

    vi.mocked(commands.updaterGetState).mockResolvedValue({
      ...updateState,
      status: 'available',
      updateSupported: true,
      currentVersion: 'v2026-05-06',
      availableVersion: 'v2026-05-06.2'
    })
    vi.mocked(commands.updaterDownloadUpdate).mockResolvedValue({
      ...updateState,
      status: 'downloading',
      updateSupported: true,
      currentVersion: 'v2026-05-06',
      availableVersion: 'v2026-05-06.2',
      downloadProgressPercent: 42
    })

    const available = renderGeneral(i18n)
    await screen.findByText('Version v2026-05-06.2 available')
    await user.click(screen.getByRole('button', { name: 'Download Update' }))
    await waitFor(() => expect(commands.updaterDownloadUpdate).toHaveBeenCalled())
    available.unmount()

    vi.mocked(commands.updaterGetState).mockResolvedValue({
      ...updateState,
      status: 'idle',
      updateSupported: true,
      currentVersion: 'v2026-05-06'
    })
    vi.mocked(commands.updaterCheckForUpdates).mockResolvedValue({
      ...updateState,
      status: 'up-to-date',
      updateSupported: true,
      currentVersion: 'v2026-05-06'
    })

    renderGeneral(i18n)
    await screen.findByText('Not checked yet')
    await user.click(screen.getByRole('button', { name: 'Check now' }))
    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith('memrynote v2026-05-06 is up to date')
    )
  })

  it('opens the incident report dialog from the diagnostic report button when telemetry is on', async () => {
    const user = userEvent.setup()
    vi.mocked(commands.telemetryGetSettings).mockResolvedValue({
      enabled: true,
      autoSendDiagnostics: false
    })

    renderGeneral(i18n)

    await screen.findByText('Diagnostic report')
    const button = screen.getByRole('button', { name: 'Send report…' })
    expect(button).toBeEnabled()

    await user.click(button)
    expect(mocks.openIncidentReport).toHaveBeenCalledWith({ source: 'settings' })
  })

  it('opens the incident report dialog even when telemetry is off (per-incident consent)', async () => {
    // Path B always needs explicit per-incident consent (the preview dialog),
    // independent of the Path A telemetry ship gate — so the entry stays enabled.
    const user = userEvent.setup()
    vi.mocked(commands.telemetryGetSettings).mockResolvedValue({
      enabled: false,
      autoSendDiagnostics: false
    })

    renderGeneral(i18n)

    await screen.findByText('Diagnostic report')
    const button = screen.getByRole('button', { name: 'Send report…' })
    expect(button).toBeEnabled()

    await user.click(button)
    expect(mocks.openIncidentReport).toHaveBeenCalledWith({ source: 'settings' })
  })

  it('disables and unchecks automatic error reports when telemetry is off while keeping manual Send report enabled', async () => {
    vi.mocked(commands.telemetryGetSettings).mockResolvedValue({
      enabled: false,
      autoSendDiagnostics: true
    })

    renderGeneral(i18n)

    await screen.findByText('Diagnostic report')
    const autoSendSwitch = screen.getByRole('switch', {
      name: 'Send error reports automatically'
    })
    expect(autoSendSwitch).toBeDisabled()
    expect(autoSendSwitch).toHaveAttribute('data-state', 'unchecked')
    expect(screen.getByRole('button', { name: 'Send report…' })).toBeEnabled()
  })

  it('persists default note folder selection through vault config', async () => {
    const user = userEvent.setup()
    vi.mocked(commands.vaultGetStatus).mockResolvedValue({
      isOpen: true,
      path: '/vaults/personal',
      name: 'personal',
      isIndexing: false,
      indexProgress: 100,
      error: null
    })
    vi.mocked(commands.vaultGetConfig).mockResolvedValue({
      excludePatterns: [],
      defaultNoteFolder: '',
      journalFolder: 'journal',
      attachmentsFolder: 'attachments'
    })
    vi.mocked(commands.vaultUpdateConfig).mockImplementation(async (patch) => ({
      excludePatterns: [],
      defaultNoteFolder: patch.defaultNoteFolder ?? '',
      journalFolder: 'journal',
      attachmentsFolder: 'attachments'
    }))

    renderGeneral(i18n)

    const folderTrigger = await screen.findByRole('combobox', { name: 'Default location' })
    await waitFor(() => expect(folderTrigger).toBeEnabled())
    expect(folderTrigger).toHaveTextContent('/')

    await user.click(folderTrigger)
    await user.click(await screen.findByRole('option', { name: '/Inbox' }))

    await waitFor(() =>
      expect(commands.vaultUpdateConfig).toHaveBeenCalledWith({ defaultNoteFolder: 'Inbox' })
    )
  })
})
