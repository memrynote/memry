import { useState, useEffect, useCallback, useRef } from 'react'
import { onSettingsChanged, settingsService } from '@/services/settings-service'
import { onVaultStatusChanged } from '@/services/vault-service'
import { extractErrorMessage } from '@/lib/ipc-error'
import { mergeSettingsPatch } from '@/lib/settings-patch'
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
  const [flags, setFlags] = useState<FeaturesSettings>(FEATURES_SETTINGS_DEFAULTS)
  const [isLoading, setIsLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  // Writes that land while the initial fetch is in flight; the fetch result is a
  // snapshot read before those writes, so they must win over it.
  const overridesRef = useRef<Partial<FeaturesSettings>>({})

  useEffect(() => {
    let revision = 0
    let stopRetry: (() => void) | undefined
    const load = async (): Promise<void> => {
      const request = ++revision
      try {
        const result = await settingsService.getFeaturesSettings()
        if (request !== revision) return
        stopRetry?.()
        stopRetry = undefined
        setFlags({ ...result, ...overridesRef.current })
        setError(null)
      } catch (err) {
        if (request !== revision) return
        setError(extractErrorMessage(err))
        // A deferred open publishes status after the Keychain recovers, not a settings write.
        stopRetry ??= onVaultStatusChanged(({ isOpen }) => {
          if (!stopRetry) return
          if (isOpen) void load()
          else revision++
        })
      } finally {
        if (request === revision) setIsLoading(false)
      }
    }
    void load()
    return () => {
      revision++
      stopRetry?.()
      stopRetry = undefined
    }
  }, [])

  useEffect(() => {
    const unsubscribe = onSettingsChanged((event) => {
      if (event.key === 'features') {
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- settings:changed event.value is unknown; the patch shape is fixed by the settings key this listener filtered on
        const value = event.value as Partial<FeaturesSettings>
        overridesRef.current = { ...overridesRef.current, ...value }
        setFlags((prev) => mergeSettingsPatch(prev, value))
      }
    })
    return unsubscribe
  }, [])

  const setFlag = useCallback(async (feature: FeatureKey, value: boolean): Promise<boolean> => {
    const updates = { [feature]: value } as Partial<FeaturesSettings>
    try {
      const result = await settingsService.setFeaturesSettings(updates)
      if (result.success) {
        overridesRef.current = { ...overridesRef.current, ...updates }
        setFlags((prev) => ({ ...prev, ...updates }))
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
  }, [])

  const isEnabled = useCallback((feature: FeatureKey) => flags[feature], [flags])

  return { flags, isLoading, error, isEnabled, setFlag }
}
