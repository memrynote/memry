import { describe, it, expect, vi, beforeEach } from 'vitest'
import { renderHook, act, waitFor } from '@testing-library/react'
import { INBOX_SETTINGS_DEFAULTS } from '@memry/contracts/settings-schemas'
import { useInboxPreferences } from './use-inbox-preferences'

const mocks = vi.hoisted(() => ({
  getInboxSettings: vi.fn(),
  setInboxSettings: vi.fn(),
  onSettingsChanged: vi.fn()
}))

vi.mock('@/services/settings-service', () => ({
  settingsService: {
    getInboxSettings: mocks.getInboxSettings,
    setInboxSettings: mocks.setInboxSettings
  },
  onSettingsChanged: mocks.onSettingsChanged
}))

type SettingsChange = { key: string; value: unknown }

describe('useInboxPreferences', () => {
  let settingsChangedListener: ((event: SettingsChange) => void) | null

  beforeEach(() => {
    settingsChangedListener = null
    mocks.getInboxSettings.mockReset().mockResolvedValue({
      ...INBOX_SETTINGS_DEFAULTS,
      reviewReminderEnabled: true,
      reviewReminderTime: '18:00'
    })
    mocks.setInboxSettings.mockReset().mockResolvedValue({ success: true })
    mocks.onSettingsChanged
      .mockReset()
      .mockImplementation((cb: (event: SettingsChange) => void) => {
        settingsChangedListener = cb
        return () => {
          settingsChangedListener = null
        }
      })
  })

  it('loads settings', async () => {
    const { result } = renderHook(() => useInboxPreferences())
    await waitFor(() => expect(result.current.isLoading).toBe(false))
    expect(result.current.settings.reviewReminderEnabled).toBe(true)
    expect(result.current.settings.reviewReminderTime).toBe('18:00')
    expect(result.current.error).toBeNull()
  })

  it('keeps defaults and reports the error when the load fails', async () => {
    mocks.getInboxSettings.mockRejectedValue(new Error('DB read failed'))
    const { result } = renderHook(() => useInboxPreferences())
    await waitFor(() => expect(result.current.isLoading).toBe(false))
    expect(result.current.error).toBe('DB read failed')
    expect(result.current.settings).toEqual(INBOX_SETTINGS_DEFAULTS)
  })

  it('updates optimistically on success', async () => {
    const { result } = renderHook(() => useInboxPreferences())
    await waitFor(() => expect(result.current.isLoading).toBe(false))
    await act(async () => {
      await result.current.updateSettings({ reviewReminderTime: '06:30' })
    })
    expect(mocks.setInboxSettings).toHaveBeenCalledWith({ reviewReminderTime: '06:30' })
    expect(result.current.settings.reviewReminderTime).toBe('06:30')
  })

  it('keeps the old value and reports the error when the write fails', async () => {
    mocks.setInboxSettings.mockResolvedValue({ success: false, error: 'Validation failed' })
    const { result } = renderHook(() => useInboxPreferences())
    await waitFor(() => expect(result.current.isLoading).toBe(false))
    let success = true
    await act(async () => {
      success = await result.current.updateSettings({ reviewReminderTime: '25:00' })
    })
    expect(success).toBe(false)
    expect(result.current.error).toBe('Validation failed')
    expect(result.current.settings.reviewReminderTime).toBe('18:00')
  })

  it('applies settings-changed events for the inbox group only', async () => {
    const { result } = renderHook(() => useInboxPreferences())
    await waitFor(() => expect(result.current.isLoading).toBe(false))

    act(() => {
      settingsChangedListener!({ key: 'tasks', value: { reviewReminderTime: '07:00' } })
    })
    expect(result.current.settings.reviewReminderTime).toBe('18:00')

    act(() => {
      settingsChangedListener!({ key: 'inbox', value: { reviewReminderTime: '09:15' } })
    })
    expect(result.current.settings.reviewReminderTime).toBe('09:15')
  })

  it('unsubscribes from settings-changed on unmount', async () => {
    const { unmount } = renderHook(() => useInboxPreferences())
    await waitFor(() => expect(settingsChangedListener).not.toBeNull())
    unmount()
    expect(settingsChangedListener).toBeNull()
  })
})
