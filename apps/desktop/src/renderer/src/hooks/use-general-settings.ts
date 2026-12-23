import { onSettingsChanged, settingsService } from '@/services/settings-service'
import { useState, useEffect, useCallback } from 'react'
import { GENERAL_SETTINGS_DEFAULTS, type GeneralSettings } from '@memry/contracts/settings-schemas'
import { extractErrorMessage } from '@/lib/ipc-error'
import { mergeSettingsPatch } from '@/lib/settings-patch'
import { trackRendererError } from '@/lib/telemetry-diagnostics'
import { getI18n } from 'react-i18next'

const DEFAULTS: GeneralSettings = GENERAL_SETTINGS_DEFAULTS

interface UseGeneralSettingsReturn {
  settings: GeneralSettings
  isLoading: boolean
  error: string | null
  updateSettings: (updates: Partial<GeneralSettings>) => Promise<boolean>
}

export function useGeneralSettings(): UseGeneralSettingsReturn {
  const [settings, setSettings] = useState<GeneralSettings>(DEFAULTS)
  const [isLoading, setIsLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let mounted = true
    const load = async (): Promise<void> => {
      try {
        const result = await settingsService.getGeneralSettings()
        if (mounted) setSettings(result)
      } catch (err) {
        if (mounted)
          setError(
            extractErrorMessage(
              err,
              getI18n().getFixedT(null, 'settings')('phaseI.errors.failedToLoadGeneralSettings')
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
      if (event.key === 'general') {
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- settings:changed event.value is unknown; the patch shape is fixed by the settings key this listener filtered on
        setSettings((prev) => mergeSettingsPatch(prev, event.value as Partial<GeneralSettings>))
      }
    })
    return unsubscribe
  }, [])

  const updateSettings = useCallback(
    async (updates: Partial<GeneralSettings>): Promise<boolean> => {
      try {
        const result = await settingsService.setGeneralSettings(updates)
        if (result.success) {
          setSettings((prev) => ({ ...prev, ...updates }))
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
    []
  )

  return { settings, isLoading, error, updateSettings }
}
