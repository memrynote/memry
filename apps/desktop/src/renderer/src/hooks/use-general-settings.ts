import { useCallback } from 'react'
import { getI18n } from 'react-i18next'
import { GENERAL_SETTINGS_DEFAULTS, type GeneralSettings } from '@memry/contracts/settings-schemas'
import { extractErrorMessage } from '@/lib/ipc-error'
import { trackRendererError } from '@/lib/telemetry-diagnostics'
import { settingsService } from '@/services/settings-service'
import { useVaultSettings } from './use-vault-settings'

function loadError(err: unknown): string {
  return extractErrorMessage(
    err,
    getI18n().getFixedT(null, 'settings')('phaseI.errors.failedToLoadGeneralSettings')
  )
}

interface UseGeneralSettingsReturn {
  settings: GeneralSettings
  isLoading: boolean
  error: string | null
  updateSettings: (updates: Partial<GeneralSettings>) => Promise<boolean>
}

export function useGeneralSettings(): UseGeneralSettingsReturn {
  const { settings, isLoading, error, setError, applyPatch } = useVaultSettings(
    'general',
    GENERAL_SETTINGS_DEFAULTS,
    settingsService.getGeneralSettings,
    loadError
  )

  const updateSettings = useCallback(
    async (updates: Partial<GeneralSettings>): Promise<boolean> => {
      try {
        const result = await settingsService.setGeneralSettings(updates)
        if (result.success) {
          applyPatch(updates)
          return true
        }
        trackRendererError('settings_save', result.error ?? 'Update failed')
        setError(result.error ?? 'Update failed')
        return false
      } catch (err) {
        trackRendererError('settings_save', err)
        setError(
          extractErrorMessage(
            err,
            getI18n().getFixedT(null, 'settings')('phaseI.errors.failedToUpdateGeneralSettings')
          )
        )
        return false
      }
    },
    [applyPatch, setError]
  )

  return { settings, isLoading, error, updateSettings }
}
