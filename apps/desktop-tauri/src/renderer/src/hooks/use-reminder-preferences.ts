import { useState, useEffect, useCallback } from 'react'
import { extractErrorMessage } from '@/lib/ipc-error'
import { mergeSettingsPatch } from '@/lib/settings-patch'
import { onSettingsChanged, settingsService } from '@/services/settings-service'
import {
  REMINDER_SETTINGS_DEFAULTS,
  type ReminderSettings
} from '@memry/contracts/settings-schemas'
import { getI18n } from 'react-i18next'

interface UseReminderPreferencesReturn {
  settings: ReminderSettings
  isLoading: boolean
  error: string | null
  updateSettings: (updates: Partial<ReminderSettings>) => Promise<boolean>
}

export function useReminderPreferences(): UseReminderPreferencesReturn {
  const [settings, setSettings] = useState<ReminderSettings>(REMINDER_SETTINGS_DEFAULTS)
  const [isLoading, setIsLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let mounted = true
    const load = async (): Promise<void> => {
      try {
        const result = await settingsService.getReminderSettings()
        if (mounted) setSettings(result)
      } catch (err) {
        if (mounted) {
          setError(
            extractErrorMessage(
              err,
              getI18n().getFixedT(null, 'settings')('general.notifications.error')
            )
          )
        }
      } finally {
        if (mounted) setIsLoading(false)
      }
    }
    void load()
    return () => {
      mounted = false
    }
  }, [])

  useEffect(() => {
    const unsubscribe = onSettingsChanged((event) => {
      if (event.key === 'reminders') {
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- settings-changed event value is unknown; the patch shape is fixed by the settings key this listener filtered on
        setSettings((prev) => mergeSettingsPatch(prev, event.value as Partial<ReminderSettings>))
      }
    })
    return unsubscribe
  }, [])

  const updateSettings = useCallback(
    async (updates: Partial<ReminderSettings>): Promise<boolean> => {
      try {
        const result = await settingsService.setReminderSettings(updates)
        if (result.success) {
          setSettings((prev) => ({ ...prev, ...updates }))
          return true
        }
        setError(result.error ?? 'Update failed')
        return false
      } catch (err) {
        setError(
          extractErrorMessage(
            err,
            getI18n().getFixedT(null, 'settings')('general.notifications.error')
          )
        )
        return false
      }
    },
    []
  )

  return { settings, isLoading, error, updateSettings }
}
