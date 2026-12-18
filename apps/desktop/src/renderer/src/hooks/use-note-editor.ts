import { getI18n } from 'react-i18next'
/**
 * T029: Unified Note Editor Hook
 *
 * Provides consolidated state management for note editing with:
 * - Auto-save with debouncing (1 second delay)
 * - Save status tracking (idle, saving, saved, error)
 * - Unified interface for title, content, emoji, tags
 * - Error handling with recovery
 *
 * @module hooks/use-note-editor
 */

import { useState, useCallback, useRef, useEffect } from 'react'
import type { Note } from '@memry/rpc/notes'
import type { HeaderTagEdit } from '@memry/contracts/notes-api'
import { extractErrorMessage, unwrapIpcResult } from '@/lib/ipc-error'
import { trackRendererError } from '@/lib/telemetry-diagnostics'
import { notesService, onNoteDeleted, onNoteExternalChange } from '@/services/notes-service'
import { registerPendingSave, unregisterPendingSave } from '@/lib/save-registry'
import { useTrackedTimeout } from '@/hooks/use-tracked-timeout'
import { toast } from 'sonner'

// ============================================================================
// Types
// ============================================================================

export type SaveStatus = 'idle' | 'saving' | 'saved' | 'error'

export interface UseNoteEditorOptions {
  /** Debounce delay in milliseconds (default: 1000) */
  debounceMs?: number
  /** Auto-save on content change (default: true) */
  autoSave?: boolean
  /** Show toast notifications on errors (default: true) */
  showToasts?: boolean
}

export interface UseNoteEditorReturn {
  // State
  note: Note | null
  isLoading: boolean
  saveStatus: SaveStatus
  error: string | null
  isDeleted: boolean

  // Actions
  loadNote: () => Promise<void>
  updateTitle: (title: string) => Promise<void>
  updateContent: (content: string) => void
  updateEmoji: (emoji: string | null) => Promise<void>
  updateIconColor: (iconColor: string | null) => Promise<void>
  updateHeaderTags: (edit: HeaderTagEdit) => Promise<void>

  // Manual save (bypasses debounce)
  saveNow: () => Promise<void>

  // Clear error state
  clearError: () => void
}

// ============================================================================
// Hook Implementation
// ============================================================================

/**
 * Hook for unified note editor state management.
 *
 * @param noteId - The ID of the note to edit
 * @param options - Configuration options
 * @returns Object with note state and editor actions
 *
 * @example
 * ```tsx
 * function NoteEditor({ noteId }) {
 *   const {
 *     note,
 *     isLoading,
 *     saveStatus,
 *     updateTitle,
 *     updateContent,
 *     updateEmoji,
 *     updateHeaderTags
 *   } = useNoteEditor(noteId)
 *
 *   if (isLoading) return <Spinner />
 *
 *   return (
 *     <>
 *       <SaveStatus status={saveStatus} />
 *       <TitleInput value={note?.title} onChange={updateTitle} />
 *       <EmojiPicker value={note?.emoji} onChange={updateEmoji} />
 *       <ContentEditor value={note?.content} onChange={updateContent} />
 *     </>
 *   )
 * }
 * ```
 */
export function useNoteEditor(
  noteId: string | null,
  options: UseNoteEditorOptions = {}
): UseNoteEditorReturn {
  const { debounceMs = 1000, autoSave = true, showToasts = true } = options

  // State
  const [note, setNote] = useState<Note | null>(null)
  const [isLoading, setIsLoading] = useState(true)
  const [saveStatus, setSaveStatus] = useState<SaveStatus>('idle')
  const [error, setError] = useState<string | null>(null)
  const [isDeleted, setIsDeleted] = useState(false)

  // Refs for tracking
  const saveTimeoutRef = useRef<NodeJS.Timeout | null>(null)
  const lastSavedContentRef = useRef<string>('')
  const pendingContentRef = useRef<string | null>(null)
  const performSaveRef = useRef<(content: string) => Promise<void>>(async () => {})

  // Cancels the "saved" -> "idle" status reset if the editor unmounts first
  const scheduleTimeout = useTrackedTimeout()

  // ============================================================================
  // Load Note
  // ============================================================================

  const loadNote = useCallback(async () => {
    if (!noteId) {
      setNote(null)
      setIsLoading(false)
      return
    }

    setIsLoading(true)
    setError(null)
    setIsDeleted(false)

    try {
      const loadedNote = await notesService.get(noteId)
      if (loadedNote) {
        setNote(loadedNote)
        lastSavedContentRef.current = loadedNote.content
      } else {
        setError('Note not found')
      }
    } catch (err) {
      trackRendererError('note_load_failed', err)
      const message = extractErrorMessage(
        err,
        getI18n().getFixedT(null, 'notes')('page.error.title')
      )
      setError(message)
      if (showToasts) {
        toast.error(message)
      }
    } finally {
      setIsLoading(false)
    }
  }, [noteId, showToasts])

  // Load note on mount and noteId change
  useEffect(() => {
    let cancelled = false
    void (async () => {
      await loadNote()
      if (cancelled) return
    })()
    return () => {
      cancelled = true
    }
  }, [loadNote])

  // ============================================================================
  // Event Listeners
  // ============================================================================

  // Listen for note deletion events
  useEffect(() => {
    if (!noteId) return undefined

    const handleDeleted = (event: { id: string }) => {
      if (event.id === noteId) {
        setIsDeleted(true)
      }
    }

    const handleExternalChange = (event: { id: string; type: string }) => {
      if (event.id === noteId && event.type === 'deleted') {
        setIsDeleted(true)
      }
    }

    const unsubDeleted = onNoteDeleted(handleDeleted)
    const unsubExternal = onNoteExternalChange(handleExternalChange)

    return () => {
      unsubDeleted()
      unsubExternal()
    }
  }, [noteId])

  // Register with save registry + flush on unmount
  useEffect(() => {
    if (!noteId) return undefined

    const registryKey = `note-editor:${noteId}`

    registerPendingSave(registryKey, async () => {
      const pending = pendingContentRef.current
      if (pending !== null) {
        pendingContentRef.current = null
        await performSaveRef.current(pending)
      }
    })

    return () => {
      if (saveTimeoutRef.current) {
        clearTimeout(saveTimeoutRef.current)
        saveTimeoutRef.current = null
      }

      const pending = pendingContentRef.current
      if (pending !== null) {
        pendingContentRef.current = null
        void performSaveRef.current(pending)
      }

      unregisterPendingSave(registryKey)
    }
  }, [noteId])

  // ============================================================================
  // Save Logic
  // ============================================================================

  const performSave = useCallback(
    async (content: string) => {
      if (!noteId || !note || isDeleted) return

      setSaveStatus('saving')

      try {
        const result = unwrapIpcResult(
          await notesService.update({ id: noteId, content }),
          getI18n().getFixedT(null, 'notes')('phaseI.errors.failedToSave')
        )
        if (result) {
          // oxlint-disable-next-line anti-slop/no-chained-type-assertions, typescript/no-unsafe-type-assertion -- notesService.update/create results are IPC payloads typed as a union; the Note shape is what the hook stores
          setNote(result as unknown as Note)
          lastSavedContentRef.current = content
          setSaveStatus('saved')

          // Reset to idle after 2 seconds
          scheduleTimeout(() => {
            setSaveStatus((current) => (current === 'saved' ? 'idle' : current))
          }, 2000)
        }
      } catch (err) {
        trackRendererError('note_save_failed', err)
        const message = extractErrorMessage(
          err,
          getI18n().getFixedT(null, 'notes')('phaseI.errors.failedToSave')
        )
        setError(message)
        setSaveStatus('error')
        if (showToasts) {
          toast.error(message)
        }
      }
    },
    [noteId, note, isDeleted, showToasts, scheduleTimeout]
  )

  // Keep ref in sync so cleanup always calls the latest version
  // oxlint-disable-next-line react/refs -- latest-value ref (callbacks/state mirrored for stable handlers); not render output
  performSaveRef.current = performSave

  // ============================================================================
  // Actions
  // ============================================================================

  const updateTitle = useCallback(
    async (title: string) => {
      if (!noteId || !note || title === note.title || isDeleted) return

      try {
        const result = unwrapIpcResult(
          await notesService.rename(noteId, title),
          getI18n().getFixedT(null, 'notes')('phaseI.errors.failedToRename')
        )
        if (result) {
          // oxlint-disable-next-line anti-slop/no-chained-type-assertions, typescript/no-unsafe-type-assertion -- notesService.update/create results are IPC payloads typed as a union; the Note shape is what the hook stores
          setNote(result as unknown as Note)
        }
      } catch (err) {
        trackRendererError('note_rename_failed', err)
        const message = extractErrorMessage(
          err,
          getI18n().getFixedT(null, 'notes')('phaseI.errors.failedToRename')
        )
        setError(message)
        if (showToasts) {
          toast.error(message)
        }
      }
    },
    [noteId, note, isDeleted, showToasts]
  )

  const updateContent = useCallback(
    (content: string) => {
      if (!noteId || !note || isDeleted) return

      // Skip if content hasn't changed
      if (content === lastSavedContentRef.current) return

      // Store pending content
      pendingContentRef.current = content

      if (!autoSave) return

      // Clear previous timeout
      if (saveTimeoutRef.current) {
        clearTimeout(saveTimeoutRef.current)
      }

      // Set status to indicate pending changes
      setSaveStatus('idle')

      // Schedule save
      saveTimeoutRef.current = setTimeout(() => {
        if (pendingContentRef.current !== null) {
          void performSave(pendingContentRef.current)
          pendingContentRef.current = null
        }
      }, debounceMs)
    },
    [noteId, note, isDeleted, autoSave, debounceMs, performSave]
  )

  const updateEmoji = useCallback(
    async (emoji: string | null) => {
      if (!noteId || !note || isDeleted) return

      try {
        const result = unwrapIpcResult(
          await notesService.update({ id: noteId, emoji }),
          getI18n().getFixedT(null, 'notes')('phaseI.errors.failedToUpdateEmoji')
        )
        if (result) {
          // oxlint-disable-next-line anti-slop/no-chained-type-assertions, typescript/no-unsafe-type-assertion -- notesService.update/create results are IPC payloads typed as a union; the Note shape is what the hook stores
          setNote(result as unknown as Note)
        }
      } catch (err) {
        trackRendererError('note_emoji_update_failed', err)
        const message = extractErrorMessage(
          err,
          getI18n().getFixedT(null, 'notes')('phaseI.errors.failedToUpdateEmoji')
        )
        setError(message)
        if (showToasts) {
          toast.error(message)
        }
      }
    },
    [noteId, note, isDeleted, showToasts]
  )

  const updateIconColor = useCallback(
    async (iconColor: string | null) => {
      if (!noteId || !note || isDeleted) return

      try {
        const result = unwrapIpcResult(
          await notesService.update({ id: noteId, iconColor }),
          getI18n().getFixedT(null, 'notes')('phaseI.errors.failedToUpdateEmoji')
        )
        if (result) {
          // oxlint-disable-next-line anti-slop/no-chained-type-assertions, typescript/no-unsafe-type-assertion -- notesService.update/create results are IPC payloads typed as a union; the Note shape is what the hook stores
          setNote(result as unknown as Note)
        }
      } catch (err) {
        trackRendererError('note_icon_color_update_failed', err)
        const message = extractErrorMessage(
          err,
          getI18n().getFixedT(null, 'notes')('phaseI.errors.failedToUpdateEmoji')
        )
        setError(message)
        if (showToasts) {
          toast.error(message)
        }
      }
    },
    [noteId, note, isDeleted, showToasts]
  )

  const updateHeaderTags = useCallback(
    async (headerTags: HeaderTagEdit) => {
      if (!noteId || !note || isDeleted) return

      try {
        const result = unwrapIpcResult(
          await notesService.update({ id: noteId, headerTags }),
          getI18n().getFixedT(null, 'notes')('phaseI.errors.failedToUpdateTags')
        )
        if (result) {
          // oxlint-disable-next-line anti-slop/no-chained-type-assertions, typescript/no-unsafe-type-assertion -- notesService.update/create results are IPC payloads typed as a union; the Note shape is what the hook stores
          setNote(result as unknown as Note)
        }
      } catch (err) {
        trackRendererError('note_tags_update_failed', err)
        const message = extractErrorMessage(
          err,
          getI18n().getFixedT(null, 'notes')('phaseI.errors.failedToUpdateTags')
        )
        setError(message)
        if (showToasts) {
          toast.error(message)
        }
      }
    },
    [noteId, note, isDeleted, showToasts]
  )

  const saveNow = useCallback(async () => {
    // Clear any pending timeout
    if (saveTimeoutRef.current) {
      clearTimeout(saveTimeoutRef.current)
      saveTimeoutRef.current = null
    }

    // Save pending content if any
    if (pendingContentRef.current !== null) {
      await performSave(pendingContentRef.current)
      pendingContentRef.current = null
    }
  }, [performSave])

  const clearError = useCallback(() => {
    setError(null)
    if (saveStatus === 'error') {
      setSaveStatus('idle')
    }
  }, [saveStatus])

  // ============================================================================
  // Return
  // ============================================================================

  return {
    // State
    note,
    isLoading,
    saveStatus,
    error,
    isDeleted,

    // Actions
    loadNote,
    updateTitle,
    updateContent,
    updateEmoji,
    updateIconColor,
    updateHeaderTags,
    saveNow,
    clearError
  }
}
