import { useCallback } from 'react'
import { settingsService } from '@/services/settings-service'
import { extractErrorMessage } from '@/lib/ipc-error'
import { useVaultSettings } from './use-vault-settings'
import { trackRendererError } from '@/lib/telemetry-diagnostics'
import {
  FEATURES_SETTINGS_DEFAULTS,
  type FeaturesSettings
} from '@memry/contracts/settings-schemas'
import type { FeatureKey } from '@memry/contracts/feature-flags'

interface UseFeatureFlagsReturn {
  flags: FeaturesSettings
  isLoading: boolean
  error: string | null
  isEnabled: (feature: FeatureKey) => boolean
  setFlag: (feature: FeatureKey, value: boolean) => Promise<boolean>
}

export function useFeatureFlags(): UseFeatureFlagsReturn {
  const {
    settings: flags,
    isLoading,
    error,
    setError,
    applyPatch
  } = useVaultSettings('features', FEATURES_SETTINGS_DEFAULTS, settingsService.getFeaturesSettings)

  const setFlag = useCallback(
    async (feature: FeatureKey, value: boolean): Promise<boolean> => {
      const updates = { [feature]: value } as Partial<FeaturesSettings>
      try {
        const result = await settingsService.setFeaturesSettings(updates)
        if (result.success) {
          applyPatch(updates)
          return true
        }
        trackRendererError('feature_flag_toggle', result.error ?? 'Update failed')
        setError(result.error ?? 'Update failed')
        return false
      } catch (err) {
        trackRendererError('feature_flag_toggle', err)
        setError(extractErrorMessage(err))
        return false
      }
    },
    [applyPatch, setError]
  )

  const isEnabled = useCallback((feature: FeatureKey) => flags[feature], [flags])

  return { flags, isLoading, error, isEnabled, setFlag }
}
