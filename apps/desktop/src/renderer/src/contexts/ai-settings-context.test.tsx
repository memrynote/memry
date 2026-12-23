import { commands, events, type AiSettings } from '../../../generated/bindings'
import { settingsService } from '@/services/settings-service'
import { act, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type React from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { AISettingsProvider, useAISettingsContext } from './ai-settings-context'

vi.mock('@/lib/logger', () => ({
  createLogger: () => ({ error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() })
}))

function Probe(): React.JSX.Element {
  const settings = useAISettingsContext()

  return (
    <div>
      <span data-testid="enabled">{String(settings.enabled)}</span>
      <span data-testid="loading">{String(settings.isLoading)}</span>
      <button type="button" onClick={() => void settings.reload()}>
        reload
      </button>
    </div>
  )
}

const enabled: AiSettings = {
  enabled: true,
  imageEmbeddings: false,
  summarizeLongNotes: false,
  summarizeAgent: 'auto'
}
describe('AISettingsProvider', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(commands.settingsGetAi).mockResolvedValue(enabled)
  })

  it('uses enabled fallback settings outside the provider', async () => {
    const user = userEvent.setup()

    render(<Probe />)

    expect(screen.getByTestId('enabled')).toHaveTextContent('true')
    expect(screen.getByTestId('loading')).toHaveTextContent('false')
    await user.click(screen.getByText('reload'))
  })

  it('loads AI settings and follows settings change events', async () => {
    render(
      <AISettingsProvider>
        <Probe />
      </AISettingsProvider>
    )

    await waitFor(() => expect(screen.getByTestId('loading')).toHaveTextContent('false'))
    expect(screen.getByTestId('enabled')).toHaveTextContent('true')

    const [[listener]] = vi.mocked(events.settingsChangedEvent.listen).mock.calls
    const changed = (key: string) =>
      listener({ event: 'settings-changed-event', id: 1, payload: { key, fields: ['enabled'] } })
    vi.mocked(commands.settingsGetGroup).mockResolvedValue({ enabled: false })
    vi.mocked(commands.settingsGetAi).mockResolvedValue({ ...enabled, enabled: false })
    await act(async () => {
      changed('theme')
    })
    expect(screen.getByTestId('enabled')).toHaveTextContent('true')

    act(() => changed('ai'))
    await waitFor(() => expect(screen.getByTestId('enabled')).toHaveTextContent('false'))
  })

  it('falls back safely when settings loading fails and reload recovers', async () => {
    const user = userEvent.setup()
    vi.mocked(commands.settingsGetAi)
      .mockRejectedValueOnce(new Error('settings failed'))
      .mockResolvedValueOnce(enabled)

    render(
      <AISettingsProvider>
        <Probe />
      </AISettingsProvider>
    )

    await waitFor(() => expect(screen.getByTestId('loading')).toHaveTextContent('false'))
    expect(screen.getByTestId('enabled')).toHaveTextContent('false')

    await user.click(screen.getByText('reload'))
    await waitFor(() => expect(screen.getByTestId('enabled')).toHaveTextContent('true'))
  })

  it('enables AI when the settings API is unavailable', async () => {
    const user = userEvent.setup()
    const read = settingsService.getAISettings
    Reflect.deleteProperty(settingsService, 'getAISettings')
    try {
      render(
        <AISettingsProvider>
          <Probe />
        </AISettingsProvider>
      )

      await waitFor(() => expect(screen.getByTestId('loading')).toHaveTextContent('false'))
      expect(screen.getByTestId('enabled')).toHaveTextContent('true')

      await user.click(screen.getByText('reload'))
      expect(screen.getByTestId('enabled')).toHaveTextContent('true')
    } finally {
      settingsService.getAISettings = read
    }
  })

  it('disables AI when a manual reload fails', async () => {
    const user = userEvent.setup()
    vi.mocked(commands.settingsGetAi)
      .mockResolvedValueOnce(enabled)
      .mockRejectedValueOnce(new Error('reload failed'))

    render(
      <AISettingsProvider>
        <Probe />
      </AISettingsProvider>
    )

    await waitFor(() => expect(screen.getByTestId('enabled')).toHaveTextContent('true'))

    await user.click(screen.getByText('reload'))
    await waitFor(() => expect(screen.getByTestId('enabled')).toHaveTextContent('false'))
  })

  it('loads without a settings change listener', async () => {
    vi.mocked(events.settingsChangedEvent.listen).mockRejectedValue(
      new Error('listener unavailable')
    )

    render(
      <AISettingsProvider>
        <Probe />
      </AISettingsProvider>
    )

    await waitFor(() => expect(screen.getByTestId('enabled')).toHaveTextContent('true'))
  })
})
