import { useCallback } from 'react'
import { getI18n } from 'react-i18next'
import { TASK_SETTINGS_DEFAULTS, type TaskSettings } from '@memry/contracts/settings-schemas'
import { extractErrorMessage } from '@/lib/ipc-error'
import { settingsService } from '@/services/settings-service'
import { useVaultSettings } from './use-vault-settings'

function loadError(err: unknown): string {
  return extractErrorMessage(
    err,
    getI18n().getFixedT(null, 'tasks')('phaseI.errors.failedToLoadTaskPreferences')
  )
}

interface UseTaskPreferencesReturn {
  settings: TaskSettings
  isLoading: boolean
  error: string | null
  updateSettings: (updates: Partial<TaskSettings>) => Promise<boolean>
}

export function useTaskPreferences(): UseTaskPreferencesReturn {
  const { settings, isLoading, error, setError, applyPatch } = useVaultSettings(
    'tasks',
    TASK_SETTINGS_DEFAULTS,
    settingsService.getTaskSettings,
    loadError
  )

  const updateSettings = useCallback(
    async (updates: Partial<TaskSettings>): Promise<boolean> => {
      try {
        const result = await settingsService.setTaskSettings(updates)
        if (result.success) {
          applyPatch(updates)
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
    },
    [applyPatch, setError]
  )

  return { settings, isLoading, error, updateSettings }
}
