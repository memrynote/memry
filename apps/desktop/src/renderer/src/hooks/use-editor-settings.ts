import { onSettingsChanged, settingsService } from '@/services/settings-service'
import { useState, useEffect, useCallback } from 'react'
import { extractErrorMessage } from '@/lib/ipc-error'
import { mergeSettingsPatch } from '@/lib/settings-patch'
import type { EditorSettings } from '@memry/contracts/settings-schemas'
import { getI18n } from 'react-i18next'

const DEFAULTS: EditorSettings = {
  width: 'normal',
  toolbarMode: 'floating',
  spellCheck: false,
  pdfAdaptToTheme: false,
  pdfDisplayMode: 'embed',
  convertChecklistsToTasks: true,
  convertAgentChecklistsToTasks: false
}

/** Reading-column width applied when editor width is 'normal' (notes + journal). */
export const EDITOR_NORMAL_CONTENT_WIDTH = '640px'

interface UseEditorSettingsReturn {
  settings: EditorSettings
  isLoading: boolean
  error: string | null
  updateSettings: (updates: Partial<EditorSettings>) => Promise<boolean>
}

export function useEditorSettings(): UseEditorSettingsReturn {
  const [settings, setSettings] = useState<EditorSettings>(DEFAULTS)
  const [isLoading, setIsLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let mounted = true
    const load = async (): Promise<void> => {
      try {
        const result = await settingsService.getEditorSettings()
        if (mounted) setSettings(result)
      } catch (err) {
        if (mounted)
          setError(
            extractErrorMessage(
              err,
              getI18n().getFixedT(null, 'settings')('phaseI.errors.failedToLoadEditorSettings')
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
      if (event.key === 'editor') {
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- settings:changed event.value is unknown; the patch shape is fixed by the settings key this listener filtered on
        setSettings((prev) => mergeSettingsPatch(prev, event.value as Partial<EditorSettings>))
      }
    })
    return unsubscribe
  }, [])

  const updateSettings = useCallback(async (updates: Partial<EditorSettings>): Promise<boolean> => {
    try {
      const result = await settingsService.setEditorSettings(updates)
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
          getI18n().getFixedT(null, 'settings')('phaseI.errors.failedToUpdateEditorSettings')
        )
      )
      return false
    }
  }, [])

  return { settings, isLoading, error, updateSettings }
}
