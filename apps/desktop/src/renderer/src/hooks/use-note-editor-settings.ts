import { useCallback } from 'react'
import { getI18n } from 'react-i18next'
import { extractErrorMessage } from '@/lib/ipc-error'
import { settingsService, type NoteEditorSettings } from '@/services/settings-service'
import { useVaultSettings } from './use-vault-settings'

const DEFAULTS: NoteEditorSettings = { toolbarMode: 'floating' }

function loadError(err: unknown): string {
  return extractErrorMessage(
    err,
    getI18n().getFixedT(null, 'settings')('phaseI.errors.failedToLoadNoteEditorSettings')
  )
}

interface UseNoteEditorSettingsReturn {
  /** Current note editor settings */
  settings: NoteEditorSettings
  /** Whether settings are being loaded */
  isLoading: boolean
  /** Error message if settings failed to load */
  error: string | null
  /** Update note editor settings */
  updateSettings: (updates: Partial<NoteEditorSettings>) => Promise<boolean>
  /** Set the toolbar mode (convenience method) */
  setToolbarMode: (mode: 'floating' | 'sticky') => Promise<boolean>
}

export function useNoteEditorSettings(): UseNoteEditorSettingsReturn {
  const { settings, isLoading, error, setError, applyPatch } = useVaultSettings(
    'noteEditor',
    DEFAULTS,
    settingsService.getNoteEditorSettings,
    loadError
  )

  const updateSettings = useCallback(
    async (updates: Partial<NoteEditorSettings>): Promise<boolean> => {
      try {
        const result = await settingsService.setNoteEditorSettings(updates)
        if (result.success) {
          applyPatch(updates)
          return true
        }
        setError(
          extractErrorMessage(
            result.error,
            getI18n().getFixedT(null, 'settings')('phaseI.errors.failedToUpdateSettings')
          )
        )
        return false
      } catch (err) {
        setError(
          extractErrorMessage(
            err,
            getI18n().getFixedT(null, 'settings')('phaseI.errors.failedToUpdateSettings')
          )
        )
        return false
      }
    },
    [applyPatch, setError]
  )

  const setToolbarMode = useCallback(
    async (mode: 'floating' | 'sticky'): Promise<boolean> => updateSettings({ toolbarMode: mode }),
    [updateSettings]
  )

  return {
    settings,
    isLoading,
    error,
    updateSettings,
    setToolbarMode
  }
}

export default useNoteEditorSettings
