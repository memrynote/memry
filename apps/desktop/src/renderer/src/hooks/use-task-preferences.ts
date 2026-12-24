import { useState, useEffect, useCallback } from 'react'
import { extractErrorMessage } from '@/lib/ipc-error'
import { mergeSettingsPatch } from '@/lib/settings-patch'
import { onSettingsChanged, settingsService } from '@/services/settings-service'
import { TASK_SETTINGS_DEFAULTS, type TaskSettings } from '@memry/contracts/settings-schemas'
import { getI18n } from 'react-i18next'

interface UseTaskPreferencesReturn {
  settings: TaskSettings
  isLoading: boolean
  error: string | null
  updateSettings: (updates: Partial<TaskSettings>) => Promise<boolean>
}

export function useTaskPreferences(): UseTaskPreferencesReturn {
  const [settings, setSettings] = useState<TaskSettings>(TASK_SETTINGS_DEFAULTS)
  const [isLoading, setIsLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let mounted = true
    const load = async (): Promise<void> => {
      try {
        const result = await settingsService.getTaskSettings()
        if (mounted) setSettings(result)
      } catch (err) {
        if (mounted)
          setError(
            extractErrorMessage(
              err,
              getI18n().getFixedT(null, 'tasks')('phaseI.errors.failedToLoadTaskPreferences')
            )
          )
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
      if (event.key === 'tasks') {
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- settings-changed IPC event value is untyped; mergeSettingsPatch accepts a partial patch
        setSettings((prev) => mergeSettingsPatch(prev, event.value as Partial<TaskSettings>))
      }
    })
    return unsubscribe
  }, [])

  const updateSettings = useCallback(async (updates: Partial<TaskSettings>): Promise<boolean> => {
    try {
      const result = await settingsService.setTaskSettings(updates)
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
          getI18n().getFixedT(null, 'tasks')('phaseI.errors.failedToUpdateTaskPreferences')
        )
      )
      return false
    }
  }, [])

  return { settings, isLoading, error, updateSettings }
}
