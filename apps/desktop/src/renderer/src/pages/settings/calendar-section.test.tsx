import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import { CalendarSettingsSection } from './calendar-section'
import {
  CALENDAR_SETTINGS_DEFAULTS,
  type CalendarSettings
} from '@memry/contracts/settings-schemas'

const updateSettings = vi.fn().mockResolvedValue(true)
let currentSettings: CalendarSettings = { ...CALENDAR_SETTINGS_DEFAULTS }

vi.mock('@/hooks/use-calendar-preferences', () => ({
  useCalendarPreferences: () => ({
    settings: currentSettings,
    isLoading: false,
    error: null,
    updateSettings
  })
}))

vi.mock('@/components/settings/calendar-provider-sections', () => ({
  CalendarProviderSections: () => <div data-testid="calendar-providers" />
}))

vi.mock('sonner', () => ({
  toast: {
    error: vi.fn()
  }
}))

describe('CalendarSettingsSection notifications', () => {
  beforeEach(() => {
    currentSettings = { ...CALENDAR_SETTINGS_DEFAULTS }
    updateSettings.mockClear().mockResolvedValue(true)
  })

  it('renders default event reminder select and external calendar reminders toggle', () => {
    render(<CalendarSettingsSection />)
    expect(screen.getByTestId('calendar-default-reminder-select')).toBeInTheDocument()
    expect(screen.getByTestId('calendar-notify-external-toggle')).toBeInTheDocument()
  })

  it('toggles notifyExternalEvents via updateSettings', async () => {
    render(<CalendarSettingsSection />)
    fireEvent.click(screen.getByTestId('calendar-notify-external-toggle'))
    await waitFor(() => expect(updateSettings).toHaveBeenCalledWith({ notifyExternalEvents: true }))
  })
})
