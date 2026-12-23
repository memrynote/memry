import {
  onSettingsChanged,
  settingsService,
  type NoteEditorSettings
} from '@/services/settings-service'
import { getI18n } from 'react-i18next'
import { mergeSettingsPatch } from '@/lib/settings-patch'
/**
 * useNoteEditorSettings Hook
 *
 * Manages note editor settings including toolbar display mode.
 * Provides reactive updates when settings change.
 *
 * @module hooks/use-note-editor-settings
 */

import { useState, useEffect, useCallback } from 'react'
import { extractErrorMessage } from '@/lib/ipc-error'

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

/**
 * Hook for managing note editor settings.
 *
 * @example
 * ```tsx
 * const { settings, setToolbarMode } = useNoteEditorSettings()
 *
 * // Get the current toolbar mode
 * const isStickyToolbar = settings.toolbarMode === 'sticky'
 *
 * // Toggle toolbar mode
 * await setToolbarMode(isStickyToolbar ? 'floating' : 'sticky')
 * ```
 */
export function useNoteEditorSettings(): UseNoteEditorSettingsReturn {
  const [settings, setSettings] = useState<NoteEditorSettings>({ toolbarMode: 'floating' })
  const [isLoading, setIsLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  // Load settings on mount
  useEffect(() => {
    let mounted = true

    const loadSettings = async (): Promise<void> => {
      try {
        const result = await settingsService.getNoteEditorSettings()
        if (mounted) {
          setSettings(result)
        }
      } catch (err) {
        if (mounted) {
          setError(
            extractErrorMessage(
              err,
              getI18n().getFixedT(null, 'settings')('phaseI.errors.failedToLoadNoteEditorSettings')
            )
          )
        }
      } finally {
        if (mounted) {
          setIsLoading(false)
        }
      }
    }

    void loadSettings()

    return () => {
      mounted = false
    }
  }, [])

  // Listen for settings changes
  useEffect(() => {
    const unsubscribe = onSettingsChanged((event) => {
      if (event.key === 'noteEditor') {
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- settings-changed IPC event value is untyped; mergeSettingsPatch accepts a partial patch
        setSettings((prev) => mergeSettingsPatch(prev, event.value as Partial<NoteEditorSettings>))
      }
    })

    return unsubscribe
  }, [])

  // Update settings
  const updateSettings = useCallback(
    async (updates: Partial<NoteEditorSettings>): Promise<boolean> => {
      try {
        const result = await settingsService.setNoteEditorSettings(updates)
        if (result.success) {
          // Optimistically update local state
          setSettings((prev) => ({ ...prev, ...updates }))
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
    []
  )

  // Convenience method for setting toolbar mode
  const setToolbarMode = useCallback(
    async (mode: 'floating' | 'sticky'): Promise<boolean> => {
      return updateSettings({ toolbarMode: mode })
    },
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
