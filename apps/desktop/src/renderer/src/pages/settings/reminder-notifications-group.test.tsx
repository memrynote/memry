import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { I18nextProvider } from 'react-i18next'
import type { i18n as I18nInstance } from 'i18next'
import { createRendererI18n } from '@memry/i18n/renderer'
import { ReminderNotificationsGroup } from './reminder-notifications-group'

const toast = vi.hoisted(() => ({
  error: vi.fn(),
  success: vi.fn()
}))
vi.mock('sonner', () => ({ toast }))

const mockSettingsService = vi.hoisted(() => ({
  getReminderSettings: vi.fn(),
  setReminderSettings: vi.fn(),
  sendTestReminderNotification: vi.fn(),
  onSettingsChanged: vi.fn(() => () => {})
}))
vi.mock('@/services/settings-service', () => ({
  settingsService: mockSettingsService,
  onSettingsChanged: mockSettingsService.onSettingsChanged
}))

function renderGroup(i18n: I18nInstance) {
  return render(
    <I18nextProvider i18n={i18n}>
      <ReminderNotificationsGroup />
    </I18nextProvider>
  )
}

describe('ReminderNotificationsGroup', () => {
  let i18n: I18nInstance

  beforeEach(async () => {
    vi.clearAllMocks()
    i18n = await createRendererI18n({ locale: 'en' })
    mockSettingsService.getReminderSettings.mockResolvedValue({
      notificationsEnabled: true,
      repeatIntervalMinutes: null
    })
    mockSettingsService.setReminderSettings.mockResolvedValue({ success: true })
    mockSettingsService.sendTestReminderNotification.mockResolvedValue({ supported: true })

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
  })

  it('toggles desktop notifications and hides repeat select when disabled', async () => {
    const user = userEvent.setup()
    renderGroup(i18n)

    const toggle = await screen.findByTestId('reminder-notifications-toggle')
    expect(toggle).toHaveAttribute('data-state', 'checked')
    expect(screen.getByTestId('reminder-repeat-interval')).toBeInTheDocument()

    await user.click(toggle)
    await waitFor(() =>
      expect(mockSettingsService.setReminderSettings).toHaveBeenCalledWith({
        notificationsEnabled: false
      })
    )
    expect(screen.queryByTestId('reminder-repeat-interval')).not.toBeInTheDocument()
  })

  it('updates repeat interval selection', async () => {
    const user = userEvent.setup()
    renderGroup(i18n)

    const trigger = await screen.findByTestId('reminder-repeat-interval')
    await user.click(trigger)
    await user.click(await screen.findByRole('option', { name: 'Every 15 minutes' }))

    await waitFor(() =>
      expect(mockSettingsService.setReminderSettings).toHaveBeenCalledWith({
        repeatIntervalMinutes: 15
      })
    )
  })

  it('sends test notification and reports supported vs unsupported outcome', async () => {
    const user = userEvent.setup()
    renderGroup(i18n)

    const button = await screen.findByTestId('reminder-notifications-test')
    await user.click(button)
    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith('Test notification sent', {
        description: "If you didn't see it, check your system notification settings."
      })
    )

    mockSettingsService.sendTestReminderNotification.mockResolvedValueOnce({ supported: false })
    await user.click(button)
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        'Desktop notifications are not supported on this system.'
      )
    )
  })
})
