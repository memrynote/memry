import { useCallback } from 'react'
import { getI18n } from 'react-i18next'
import type { EditorSettings } from '@memry/contracts/settings-schemas'
import { extractErrorMessage } from '@/lib/ipc-error'
import { settingsService } from '@/services/settings-service'
import { useVaultSettings } from './use-vault-settings'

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

function loadError(err: unknown): string {
  return extractErrorMessage(
    err,
    getI18n().getFixedT(null, 'settings')('phaseI.errors.failedToLoadEditorSettings')
  )
}

interface UseEditorSettingsReturn {
  settings: EditorSettings
  isLoading: boolean
  error: string | null
  updateSettings: (updates: Partial<EditorSettings>) => Promise<boolean>
}

export function useEditorSettings(): UseEditorSettingsReturn {
  const { settings, isLoading, error, setError, applyPatch } = useVaultSettings(
    'editor',
    DEFAULTS,
    settingsService.getEditorSettings,
    loadError
  )

  const updateSettings = useCallback(
    async (updates: Partial<EditorSettings>): Promise<boolean> => {
      try {
        const result = await settingsService.setEditorSettings(updates)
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
            getI18n().getFixedT(null, 'settings')('phaseI.errors.failedToUpdateEditorSettings')
          )
        )
        return false
      }
    },
    [applyPatch, setError]
  )

  return { settings, isLoading, error, updateSettings }
}
