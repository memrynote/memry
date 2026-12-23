import { onSettingsChanged, settingsService } from '@/services/settings-service'
import { useState, useEffect, useCallback } from 'react'
import { extractErrorMessage } from '@/lib/ipc-error'
import { mergeSettingsPatch } from '@/lib/settings-patch'
import { getI18n } from 'react-i18next'
import { DEFAULT_STICKY_SHORTCUT, type KeyboardShortcuts } from '@memry/contracts/settings-schemas'

const DEFAULTS: KeyboardShortcuts = {
  overrides: {},
  globalCapture: null,
  folderNoteShortcuts: [],
  stickyShortcut: DEFAULT_STICKY_SHORTCUT
}

interface UseKeyboardSettingsReturn {
  settings: KeyboardShortcuts
  isLoading: boolean
  error: string | null
  updateSettings: (updates: Partial<KeyboardShortcuts>) => Promise<boolean>
  resetToDefaults: () => Promise<boolean>
}

export function useKeyboardSettings(): UseKeyboardSettingsReturn {
  const [settings, setSettings] = useState<KeyboardShortcuts>(DEFAULTS)
  const [isLoading, setIsLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let mounted = true
    const load = async (): Promise<void> => {
      try {
        const result = await settingsService.getKeyboardSettings()
        if (mounted) setSettings(result)
      } catch (err) {
        if (mounted)
          setError(
            extractErrorMessage(
              err,
              getI18n().getFixedT(null, 'settings')('phaseI.errors.failedToLoadKeyboardSettings')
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
      if (event.key === 'keyboard') {
        setSettings((prev) =>
          // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- settings:changed event.value is unknown; the patch shape is fixed by the settings key this listener filtered on
          mergeSettingsPatch(prev, event.value as Partial<KeyboardShortcuts>)
        )
      }
    })
    return unsubscribe
  }, [])

  const updateSettings = useCallback(
    async (updates: Partial<KeyboardShortcuts>): Promise<boolean> => {
      try {
        const result = await settingsService.setKeyboardSettings(updates)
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
            getI18n().getFixedT(null, 'settings')('phaseI.errors.failedToUpdateKeyboardSettings')
          )
        )
        return false
      }
    },
    []
  )

  const resetToDefaults = useCallback(async (): Promise<boolean> => {
    try {
      const result = await settingsService.resetKeyboardSettings()
      if (result.success) {
        setSettings((prev) => ({ ...DEFAULTS, folderNoteShortcuts: prev.folderNoteShortcuts }))
        return true
      }
      setError(result.error ?? 'Reset failed')
      return false
    } catch (err) {
      setError(
        extractErrorMessage(
          err,
          getI18n().getFixedT(null, 'settings')('phaseI.errors.failedToResetKeyboardSettings')
        )
      )
      return false
    }
  }, [])

  return { settings, isLoading, error, updateSettings, resetToDefaults }
}
