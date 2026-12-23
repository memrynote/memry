import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import { ReminderNotificationsGroup } from './reminder-notifications-group'
import type { ReminderSettings } from '@memry/contracts/settings-schemas'

const updateSettings = vi.fn().mockResolvedValue(true)
let currentSettings: ReminderSettings = {
  notificationsEnabled: true,
  repeatIntervalMinutes: null
}

vi.mock('@/hooks/use-reminder-preferences', () => ({
  useReminderPreferences: () => ({
    settings: currentSettings,
    isLoading: false,
    error: null,
    updateSettings
  })
}))

const toastSuccess = vi.fn()
const toastError = vi.fn()
vi.mock('sonner', () => ({
  toast: {
    success: (...args: unknown[]) => toastSuccess(...args),
    error: (...args: unknown[]) => toastError(...args)
  }
}))

const sendTestReminderNotification = vi.fn().mockResolvedValue({ supported: true })

describe('ReminderNotificationsGroup', () => {
  beforeEach(() => {
    currentSettings = { notificationsEnabled: true, repeatIntervalMinutes: null }
    updateSettings.mockClear().mockResolvedValue(true)
    toastSuccess.mockClear()
    toastError.mockClear()
    sendTestReminderNotification.mockClear().mockResolvedValue({ supported: true })
    window.api = { settings: { sendTestReminderNotification } } as never
  })

  it('shows the repeat selector when notifications are enabled and hides it when disabled', () => {
    const { rerender } = render(<ReminderNotificationsGroup />)
    expect(screen.getByTestId('reminder-notifications-toggle')).toBeInTheDocument()
    expect(screen.getByTestId('reminder-repeat-select')).toBeInTheDocument()

    currentSettings = { notificationsEnabled: false, repeatIntervalMinutes: 15 }
    rerender(<ReminderNotificationsGroup />)
    expect(screen.queryByTestId('reminder-repeat-select')).not.toBeInTheDocument()
  })

  it('toggles notificationsEnabled via updateSettings', async () => {
    render(<ReminderNotificationsGroup />)
    fireEvent.click(screen.getByTestId('reminder-notifications-toggle'))
    await waitFor(() =>
      expect(updateSettings).toHaveBeenCalledWith({ notificationsEnabled: false })
    )
  })

  it('sends a test reminder notification and reports supported vs unsupported', async () => {
    render(<ReminderNotificationsGroup />)
    fireEvent.click(screen.getByTestId('reminder-notifications-test'))
    expect(sendTestReminderNotification).toHaveBeenCalledTimes(1)
    await waitFor(() => expect(toastSuccess).toHaveBeenCalledTimes(1))

    sendTestReminderNotification.mockResolvedValueOnce({ supported: false })
    fireEvent.click(screen.getByTestId('reminder-notifications-test'))
    await waitFor(() => expect(toastError).toHaveBeenCalledTimes(1))
  })
})
